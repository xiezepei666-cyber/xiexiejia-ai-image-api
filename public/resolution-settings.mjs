import {imageCapabilities} from './image-protocol.mjs';
import {resolutionStatus,taskResolutionWarning} from './resolution-support.mjs';
import {uploadImage} from './image-upload.mjs';

export function createResolutionSettings({dialog,api,getDraft,getProfile,saveSettings,applySettings,confirmAction,setBusy,isBusy}){
  const section=document.createElement('section');
  section.className='resolution-settings';
  section.innerHTML=`<h3>分辨率能力</h3>
    <p>按服务商说明设置。实测记录按当前地址、模型、密钥、比例及调用类型区分。</p>
    <div class="resolution-support-fields">${['1K','2K','4K'].map(tier=>`<label>${tier}<select data-resolution-support="${tier}" aria-label="${tier}支持情况"><option value="unknown">待确认</option><option value="supported">服务商声明支持</option><option value="unsupported">不支持，停用</option></select></label>`).join('')}</div>
    <div class="resolution-test-fields"><label>验证类型<select data-check-kind><option value="edit">图生图</option><option value="generation">文生图</option></select></label>
    <label>比例<select data-check-ratio></select></label><label>分辨率<select data-check-tier></select></label></div>
    <label data-check-upload>图生图参考图<input type="file" accept="image/png,image/jpeg,image/webp" data-check-file></label>
    <p data-check-status role="status"></p>
    <button type="button" class="quiet-button" data-check-start>试出 1 张（可能计费）</button>
    <p data-check-result role="status"></p><div data-check-preview></div>`;
  dialog.querySelector('.settings-feedback').before(section);
  const find=selector=>section.querySelector(selector);
  let taskId=null,pending=null;
  const support=()=>Object.fromEntries([...section.querySelectorAll('[data-resolution-support]')].map(select=>[select.dataset.resolutionSupport,select.value]));
  function selection(){return {kind:find('[data-check-kind]').value,ratio:find('[data-check-ratio]').value,resolution:find('[data-check-tier]').value};}
  function update(){
    const draft={...getDraft(),resolutionSupport:support()},cap=imageCapabilities(draft);
    for(const [selector,choices,fallback] of [['[data-check-ratio]',cap.ratios.filter(value=>value!=='auto').map(value=>[value,value]),'3:4'],['[data-check-tier]',cap.resolutions.filter(([value])=>value!=='auto'),'2K']]){
      const select=find(selector),previous=select.value;
      select.replaceChildren(...choices.map(([value,label])=>new Option(label,value)));
      select.value=choices.some(([value])=>value===previous)?previous:choices.some(([value])=>value===fallback)?fallback:choices[0]?.[0]||'';
    }
    const saved=getProfile(),same=saved&&draft.baseUrl===saved.baseUrl&&draft.model===saved.model&&draft.imageProtocol===saved.imageProtocol&&draft.editFormat===saved.editFormat&&!draft.apiKey&&!draft.clearKey;
    const provider={...draft,resolutionChecks:same?saved.resolutionChecks:[]};
    find('[data-check-status]').textContent=`${selection().ratio} · ${selection().resolution} · ${resolutionStatus(provider,selection())}`;
    find('[data-check-upload]').hidden=selection().kind!=='edit';
    find('[data-check-start]').disabled=isBusy()||Boolean(taskId)||!selection().resolution;
  }
  section.addEventListener('change',update);
  find('[data-check-start]').onclick=async()=>{
    if(isBusy()||taskId)return;
    const selected=selection(),file=find('[data-check-file]').files[0];
    if(selected.kind==='edit'&&!file){find('[data-check-result]').textContent='请先选择一张图生图参考图。';return;}
    setBusy(true);
    try{
      if(!await confirmAction('试出 1 张',`将使用“${getDraft().name}”进行一次 ${selected.kind==='edit'?'图生图':'文生图'}验证，比例 ${selected.ratio}、分辨率 ${selected.resolution}。服务商可能计费。`,'确认试出 1 张'))return;
      await saveSettings();
      const inputId=selected.kind==='edit'?(await uploadImage(api,file)).id:undefined;
      const request={profileId:getProfile().id,...selected,...(inputId?{inputId}:{})};
      const signature=JSON.stringify(request);
      if(pending?.signature!==signature)pending={signature,requestId:crypto.randomUUID()};
      const result=await api('/api/settings/resolution-test',{method:'POST',body:{...request,requestId:pending.requestId,acknowledge:true}});
      taskId=result.task.id;pending=null;
      find('[data-check-result]').textContent='单张验证已提交，正在等待结果…';
    }catch(error){find('[data-check-result]').textContent=error.message;}
    finally{setBusy(false);update();}
  };
  return {
    support,
    show(value){for(const select of section.querySelectorAll('[data-resolution-support]'))select.value=value.resolutionSupport?.[select.dataset.resolutionSupport]||'unknown';update();},
    update,
    async poll(){
      if(!taskId)return;
      const task=await api(`/api/tasks/${taskId}`);
      if(['queued','running'].includes(task.status))return;
      const result=taskResolutionWarning(task)||task.error||'验证通过，实际像素已记录。';
      find('[data-check-result]').textContent=result;
      const preview=find('[data-check-preview]');preview.replaceChildren();
      if(task.images[0]){const img=document.createElement('img');img.src=task.images[0].url;img.alt='单张验证结果';preview.append(img);}
      taskId=null;
      const status=await api('/api/status');applySettings(status.settings);update();
    }
  };
}
