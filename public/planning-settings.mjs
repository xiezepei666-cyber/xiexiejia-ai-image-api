import { userErrorMessage } from './error-messages.mjs';
export function createPlanningSettings({api,toast,onSettings=()=>{},onGeneration=()=>{},onBackup=()=>{},onClose=()=>{},getBusy=()=>false,document=globalThis.document}){
  const dialog=document.createElement('dialog');dialog.className='settings-dialog api-settings-dialog';dialog.id='planning-dialog';dialog.setAttribute('aria-labelledby','planning-title');
  dialog.innerHTML=`<form id="planning-form"><header class="dialog-header api-settings-header"><div><h2 id="planning-title">解析设置</h2><p>软件共用的解析接口与文本模型</p></div><button type="button" class="icon-button" data-planning-close aria-label="关闭解析设置"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button><div class="api-settings-switch" role="group" aria-label="接口类型"><button type="button" id="planning-open-generation" aria-pressed="false">生图接口</button><button type="button" aria-pressed="true">解析接口</button><button type="button" id="planning-open-backup" aria-pressed="false">备用接口</button></div></header>
    <div class="settings-body"><div class="settings-info"><svg class="icon" aria-hidden="true"><use href="#i-info"/></svg><p>解析可使用单独的 API 地址、密钥和模型。生图继续使用创作区选择的接口。</p></div>
      <div class="profile-picker"><label>解析接口<select id="planning-profile" required aria-describedby="planning-profile-status"></select></label><button type="button" class="quiet-button" id="planning-add-provider">新增解析接口</button></div><p id="planning-profile-status" class="storage-description"></p>
      <div id="planning-provider-fields" hidden><label>接口名称<input id="planning-provider-name" type="text" maxlength="40" autocomplete="off" placeholder="例如：高质量解析接口"></label></div>
      <label>解析 API 地址<input id="planning-base" type="url" maxlength="2048" autocomplete="off" placeholder="https://你的服务商地址/v1" readonly><small id="planning-base-help">所选接口已保存的地址。需要使用另一家的 API 时，点击“新增解析接口”。</small></label>
      <div id="planning-key-field" hidden><label>API Key<input id="planning-key" type="password" maxlength="4096" autocomplete="new-password" spellcheck="false" placeholder="填写解析服务商的 API Key"><small>使用现有本机加密方式保存，保存后不回显密钥。</small></label></div>
      <label>解析模型<input id="planning-model" type="text" required maxlength="200" autocomplete="off" placeholder="填写服务商提供的模型名称"><small>填写该接口支持的文本模型；需要解析图片时，选择支持图片输入的模型。</small></label>
      <p class="storage-description">接口需支持 OpenAI Chat Completions 格式。解析可能单独计费；保存设置不会发起解析或生成请求。</p><p class="settings-feedback" id="planning-feedback" role="status"></p>
    </div><footer class="dialog-footer"><button type="button" class="quiet-button" data-planning-close>取消</button><button type="submit" class="gold-button" id="save-planning">保存解析设置</button></footer></form>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector(`#${id}`),form=$('planning-form'),profile=$('planning-profile'),model=$('planning-model'),base=$('planning-base'),key=$('planning-key'),name=$('planning-provider-name'),NEW_PROFILE='__new__';
  let busy=false,current=null,profiles=[],activeSelection='',newDraft={baseUrl:'',model:''},pendingCreate=null,suspended=false,preservedCloses=0;
  function feedback(message,{error=false}={}){$('planning-feedback').textContent=message;$('planning-feedback').classList.toggle('error',error);}
  const selected=()=>profiles.find(item=>item.id===profile.value);
  const creating=()=>profile.value===NEW_PROFILE;
  function selectionState(){
    const item=selected(),isNew=creating();$('save-planning').disabled=busy||!current||!isNew&&!item?.hasKey;$('planning-add-provider').disabled=busy||!current;
    $('planning-provider-fields').hidden=!isNew;$('planning-key-field').hidden=!isNew;
    for(const input of [name,key]){input.disabled=busy||!isNew;input.required=isNew;}
    base.readOnly=!isNew;base.required=isNew;
    $('planning-base-help').textContent=isNew?'填写服务商的 API 基础地址，例如 https://api.example.com/v1；不要填写完整的 /chat/completions 路径。':'所选接口已保存的地址。需要使用另一家的 API 时，点击“新增解析接口”。';
    $('planning-profile-status').textContent=isNew?'新增接口会与解析模型一起保存，当前生图接口保持所选。':item?.hasKey?`使用「${item.name}」已保存的密钥。`:!item&&current?.configuredProfileId?'已保存的解析接口已不存在，请重新选择或新增接口。':'尚无可用密钥，可点击“新增解析接口”填写地址和 API Key。';
  }
  function setBusy(value){busy=value;for(const control of dialog.querySelectorAll('button,input,select'))control.disabled=value;if(!value)selectionState();}
  function fill(value){
    current=value.planning;profiles=Array.isArray(value.profiles)?value.profiles:[];profile.replaceChildren(...profiles.map(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=`${item.name}${item.hasKey?'':' · 未配置密钥'}`;option.disabled=!item.hasKey;return option;}));
    const add=document.createElement('option');add.value=NEW_PROFILE;add.textContent='新增解析接口…';profile.append(add);
    profile.value=current.configuredProfileId||current.profileId||'';activeSelection=profile.value;model.value=current.configuredModel||current.model||selected()?.promptModel||'';base.value=selected()?.baseUrl||'';selectionState();
    if(!profiles.some(item=>item.hasKey))feedback('可直接新增解析接口，填写 API 地址、密钥和模型后保存。');
  }
  async function open({resume=false}={}){
    if(busy||getBusy()){toast('请等待当前上传、提交或设置操作完成');return false;}if(dialog.open)return true;
    if(resume&&suspended){suspended=false;dialog.showModal();return true;}
    discardDraft();
    current=null;dialog.showModal();setBusy(true);feedback('正在读取解析设置…');
    try{fill(await api('/api/planning-settings'));if(profiles.some(item=>item.hasKey))feedback('设置由所有创作模块共用；可选择已有接口，或直接新增解析 API。');}
    catch(error){feedback(userErrorMessage(error),{error:true});}
    finally{setBusy(false);if(dialog.open&&current)profile.focus({preventScroll:true});}
    return true;
  }
  const close=()=>{if(!busy)dialog.close();};
  function discardDraft(){suspended=false;key.value='';name.value='';base.value='';newDraft={baseUrl:'',model:''};pendingCreate=null;}
  function suspend(){if(busy||getBusy()||!dialog.open)return false;suspended=true;preservedCloses++;dialog.close();return true;}
  dialog.addEventListener('close',()=>{if(preservedCloses){preservedCloses--;return;}discardDraft();onClose();});
  $('planning-open-generation').addEventListener('click',()=>{if(!busy&&!getBusy())onGeneration();});
  $('planning-open-backup').addEventListener('click',()=>{if(!busy&&!getBusy())onBackup();});
  dialog.querySelectorAll('[data-planning-close]').forEach(button=>button.addEventListener('click',close));
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('click',event=>{if(event.target!==dialog||busy)return;const box=dialog.getBoundingClientRect();if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)close();});
  function changeProfile(){
    if(activeSelection===NEW_PROFILE)newDraft.model=model.value;
    activeSelection=profile.value;base.value=creating()?newDraft.baseUrl:selected()?.baseUrl||'';
    model.value=creating()?newDraft.model||current?.model||'':profile.value===current?.profileId?current.model:selected()?.planningModel||selected()?.promptModel||'';
    selectionState();feedback(creating()?'填写新的解析 API 地址、密钥和模型，保存后即可使用。':'已填入所选接口的解析模型，可修改后保存。');
  }
  profile.addEventListener('change',changeProfile);
  $('planning-add-provider').addEventListener('click',()=>{if(busy||!current)return;if(!creating()){profile.value=NEW_PROFILE;changeProfile();}name.focus({preventScroll:true});});
  base.addEventListener('input',()=>{if(creating())newDraft.baseUrl=base.value;});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||!current)return;if(getBusy())return feedback('请等待当前上传、提交或设置操作完成。',{error:true});if(!form.reportValidity()||!creating()&&!selected()?.hasKey)return;
    let input={profileId:profile.value,model:model.value.trim()};
    if(creating()){
      const draft={name:name.value.trim(),baseUrl:base.value.trim(),apiKey:key.value.trim(),model:model.value.trim()},signature=JSON.stringify(draft);
      if(!pendingCreate||pendingCreate.signature!==signature)pendingCreate={signature,requestId:crypto.randomUUID()};
      input={action:'createProfile',requestId:pendingCreate.requestId,...draft};
    }
    setBusy(true);feedback('正在保存解析设置…');
    try{const value=await api('/api/planning-settings',{method:'POST',body:input});if(value.settings)onSettings(value.settings);toast('解析设置已保存，当前生图接口保持所选。');dialog.close();}
    catch(error){feedback(userErrorMessage(error),{error:true});}
    finally{setBusy(false);}
  });
  function openFromDocument(event){if(event.target.closest?.('[data-open-planning]')){event.preventDefault();void open();}}
  document.addEventListener('click',openFromDocument);
  return {open,suspend,discardDraft,get canOpen(){return !busy&&!getBusy();},get busy(){return busy;},destroy(){discardDraft();document.removeEventListener('click',openFromDocument);dialog.remove();}};
}
