import { userErrorMessage } from './error-messages.mjs';

const labels={image:'生图备用',planning:'解析备用'};

const providerName=provider=>provider?.profileName||provider?.model||'原有接口';

export function backupSwitchText(from,to){
  const reason=from.status===403?'API Key 所属分组已删除（HTTP 403）':
    from.status===429?'请求限流（HTTP 429）':
    from.status>=500?`服务异常（HTTP ${from.status}）`:'服务商拒绝了本次请求';
  return `${from.name}：${reason}，已尝试备用接口 ${to}`;
}

export function taskBackupLabel(task){
  const request=task.request;
  const attempts=Object.values(request.backupAttempts||{}).map(attempt=>{
    const name=providerName(attempt.provider);
    return attempt.switchedFrom?backupSwitchText(attempt.switchedFrom,name):name;
  });
  const counts=new Map();
  task.images.forEach((_,position)=>{
    const index=request.outputIndices?.[position]??position;
    const name=providerName(request.outputProviders?.[index]??request.provider);
    counts.set(name,(counts.get(name)||0)+1);
  });
  const active=task.status==='running'?[request.activeBackup?.provider,...Object.values(request.activeBackups||{})]:[];
  const activeNames=[...new Set(active.filter(Boolean).map(providerName))];
  if(!attempts.length&&!activeNames.length&&!Object.keys(request.outputProviders||{}).length)return '';
  const outputs=[...counts].map(([name,count])=>`${name} ${count} 张`).join('、');
  return [
    attempts.length&&`备用记录 · ${attempts.join('；')}`,
    activeNames.length&&`正在使用备用 · ${activeNames.join('、')}`,
    attempts.length&&task.status==='failed'&&!task.images.length&&'备用尝试后仍未出图',
    outputs&&`实际出图 · ${outputs}`
  ].filter(Boolean).join(' · ');
}

export function createBackupSettings({api,getSettings,onSettings,onGeneration,onPlanning,onClose,getBusy,toast}){
  const dialog=document.createElement('dialog');
  dialog.id='backup-settings-dialog';
  dialog.className='settings-dialog api-settings-dialog';
  dialog.setAttribute('aria-labelledby','backup-settings-title');
  dialog.innerHTML=`<form><header class="dialog-header api-settings-header">
    <div><h2 id="backup-settings-title">备用接口</h2><p>限流或服务故障时按优先级尝试备用接口。新 4K 任务仅匹配相同比例、调用类型下已实测通过的 4K 备用。</p></div>
    <button type="button" class="icon-button" data-backup-close aria-label="关闭备用接口"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button>
    <div class="api-settings-switch" role="group" aria-label="接口类型">
      <button type="button" id="backup-open-generation" aria-pressed="false">生图接口</button>
      <button type="button" id="backup-open-planning" aria-pressed="false">解析接口</button>
      <button type="button" aria-pressed="true">备用接口</button>
    </div>
  </header><div class="settings-body backup-settings-body">
    <div class="backup-setting"><button type="button" class="quiet-button" id="backup-configure-image" data-backup-kind="image">生图备用</button><p id="backup-summary-image"></p></div>
    <div class="backup-setting"><button type="button" class="quiet-button" id="backup-configure-planning" data-backup-kind="planning">解析备用</button><p id="backup-summary-planning"></p></div>
  </div></form>`;
  const picker=document.createElement('dialog');
  picker.id='backup-profile-dialog';
  picker.className='settings-dialog api-settings-dialog';
  picker.setAttribute('aria-labelledby','backup-profile-title');
  picker.innerHTML=`<form><header class="dialog-header">
    <div><h2 id="backup-profile-title"></h2><p>勾选已保存的接口。列表从上到下依次尝试。</p></div>
    <button type="button" class="icon-button" data-backup-picker-close aria-label="关闭接口选择"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button>
  </header><div class="settings-body">
    <ul class="backup-profile-list" aria-label="接口与优先级"></ul>
    <p class="settings-feedback" role="status"></p>
  </div><footer class="dialog-footer">
    <button type="button" class="quiet-button" data-backup-picker-close>取消</button>
    <button type="submit" class="gold-button" id="backup-save-profiles">保存备用接口</button>
  </footer></form>`;
  document.body.append(dialog,picker);
  const rows=picker.querySelector('ul'),feedback=picker.querySelector('[role=status]');
  let kind,selectedIds=[],busy=false,switchingCloses=0;

  function refreshSummary(){
    const settings=getSettings();
    for(const type of Object.keys(labels)){
      const profiles=(settings?.backupProfiles?.[type]||[]).map(id=>settings.profiles.find(profile=>profile.id===id)).filter(Boolean);
      const summary=dialog.querySelector(`#backup-summary-${type}`);
      summary.textContent=profiles.map(profile=>profile.name+(profile.hasKey?'':'（缺少密钥）')).join(' → ')||'未设置';
    }
  }
  function renderProfiles(){
    const profiles=getSettings().profiles;
    const orderedIds=[...new Set([...selectedIds,...profiles.map(profile=>profile.id)])];
    const byId=new Map(profiles.map(profile=>[profile.id,profile]));
    rows.replaceChildren();
    for(const id of orderedIds){
      const profile=byId.get(id);
      if(!profile)continue;
      const priority=selectedIds.indexOf(id),selected=priority>=0;
      const row=document.createElement('li');
      row.dataset.backupProfile=id;
      const label=document.createElement('label'),checkbox=document.createElement('input'),description=document.createElement('span');
      checkbox.type='checkbox';
      checkbox.checked=selected;
      checkbox.disabled=busy||(!profile.hasKey&&!selected);
      const name=document.createElement('strong'),model=document.createElement('small');
      name.textContent=profile.name;
      model.textContent=profile.hasKey?(kind==='image'?profile.model:profile.planningModel||profile.promptModel):'未配置密钥';
      description.append(name,model);
      label.append(checkbox,description);
      row.append(label);
      checkbox.onchange=()=>{
        if(checkbox.checked)selectedIds.push(id);
        else selectedIds=selectedIds.filter(item=>item!==id);
        feedback.textContent='';
        renderProfiles();
        findRow(id)?.querySelector('input:not(:disabled)')?.focus();
      };
      if(selected){
        const rank=document.createElement('span'),actions=document.createElement('div');
        rank.className='backup-priority';
        rank.textContent=`优先级 ${priority+1}`;
        actions.className='backup-priority-actions';
        for(const [caption,delta] of [['上移',-1],['下移',1]]){
          const button=document.createElement('button'),target=priority+delta;
          button.type='button';
          button.className='quiet-button';
          button.textContent=caption;
          button.setAttribute('aria-label',`${caption}${profile.name}`);
          button.disabled=busy||target<0||target>=selectedIds.length;
          button.onclick=()=>{
            [selectedIds[priority],selectedIds[target]]=[selectedIds[target],selectedIds[priority]];
            renderProfiles();
            const updated=findRow(id);
            (updated?.querySelector(`button[aria-label="${CSS.escape(caption+profile.name)}"]:not(:disabled)`)||updated?.querySelector('input'))?.focus();
          };
          actions.append(button);
        }
        row.append(rank,actions);
      }
      rows.append(row);
    }
  }
  function findRow(id){return [...rows.children].find(row=>row.dataset.backupProfile===id);}
  function openPicker(type){
    if(busy||getBusy()||!dialog.open||picker.open)return;
    const settings=getSettings(),available=new Set(settings.profiles.map(profile=>profile.id));
    kind=type;
    selectedIds=(settings.backupProfiles?.[type]||[]).filter(id=>available.has(id));
    picker.querySelector('h2').textContent=labels[kind];
    feedback.textContent='';
    renderProfiles();
    picker.showModal();
  }
  function setBusy(value){
    busy=value;
    for(const button of picker.querySelectorAll('[data-backup-picker-close], #backup-save-profiles'))button.disabled=value;
    renderProfiles();
  }
  function switchTo(next){
    if(busy||getBusy()||!dialog.open||picker.open)return;
    switchingCloses++;
    dialog.close();
    next();
  }

  dialog.querySelector('#backup-open-generation').onclick=()=>switchTo(onGeneration);
  dialog.querySelector('#backup-open-planning').onclick=()=>switchTo(onPlanning);
  dialog.querySelector('[data-backup-close]').onclick=()=>{if(!busy&&!picker.open)dialog.close();};
  for(const button of dialog.querySelectorAll('[data-backup-kind]'))button.onclick=()=>openPicker(button.dataset.backupKind);
  dialog.addEventListener('close',()=>{if(switchingCloses){switchingCloses--;return;}onClose();});
  dialog.addEventListener('cancel',event=>{if(busy||picker.open)event.preventDefault();});
  for(const button of picker.querySelectorAll('[data-backup-picker-close]'))button.onclick=()=>{if(!busy)picker.close();};
  picker.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  picker.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    if(busy||getBusy())return;
    const keyed=new Set(getSettings().profiles.filter(profile=>profile.hasKey).map(profile=>profile.id));
    if(selectedIds.some(id=>!keyed.has(id))){
      feedback.textContent='请取消勾选缺少密钥的接口，或在接口设置中补充密钥。';
      return;
    }
    setBusy(true);
    feedback.textContent='';
    try{
      const result=await api('/api/settings',{method:'POST',body:{action:'saveBackupProfiles',kind,profileIds:selectedIds}});
      onSettings(result);
      refreshSummary();
      picker.close();
      toast(`${labels[kind]}已保存`);
    }catch(error){feedback.textContent=userErrorMessage(error);}
    finally{setBusy(false);}
  };
  return {
    open(){if(!getSettings()||busy||getBusy())return false;if(!dialog.open){refreshSummary();dialog.showModal();}return true;},
    get busy(){return busy;},
    get canOpen(){return Boolean(getSettings())&&!busy&&!getBusy();}
  };
}
