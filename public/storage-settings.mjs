import { userErrorMessage } from './error-messages.mjs';
export function createStorageSettings({dialog,api,applySettings,toast,getBusy=()=>false}){
  const $=id=>dialog.querySelector(`#${id}`),form=$('storage-form');
  let busy=false,current=null;
  const fields={download:$('storage-download'),diagnostics:$('storage-diagnostics'),output:$('setting-output'),data:$('storage-data')};
  const outputMax=$('storage-output-max'),outputMaxSection=$('storage-output-max-section');
  function feedback(message,success=false,error=false){$('storage-feedback').textContent=message;$('storage-feedback').classList.toggle('success',success);$('storage-feedback').classList.toggle('error',error);}
  function setBusy(value){busy=value;for(const control of dialog.querySelectorAll('button,input'))control.disabled=value||!current&&!control.matches('[data-close-dialog]');if(!value&&current)fields.data.disabled=!current.canChangeDataDir;}
  function fill(value){
    current=value;fields.download.value=value.configuredDownloadDir||'';fields.download.placeholder=value.defaultDownloadDir;
    const diagnosticsSupported=typeof value.defaultDiagnosticsDownloadDir==='string';
    $('storage-diagnostics-section').hidden=!diagnosticsSupported;
    fields.diagnostics.value=value.configuredDiagnosticsDownloadDir||'';fields.diagnostics.placeholder=value.defaultDiagnosticsDownloadDir||'';
    $('storage-default-diagnostics').textContent=diagnosticsSupported?`未填写时保存到：${value.defaultDiagnosticsDownloadDir}`:'';
    fields.output.value=value.outputDir;fields.data.value=value.pendingDataDir||value.dataDir;
    outputMaxSection.hidden=!Object.hasOwn(value,'outputMaxMB');
    outputMax.value=String(value.outputMaxMB??0);
    $('storage-default-download').textContent=`未填写时保存到桌面：${value.defaultDownloadDir}`;
    $('data-path').textContent=value.dataDir;
    $('storage-data-status').textContent=value.pendingDataDir?`待迁移到 ${value.pendingDataDir}。请安全退出软件，再重新打开；启动时会先备份并迁移现有记录与上传图。`:value.migrationError||'修改后需安全退出软件，再重新打开；启动时会先备份并迁移现有记录与上传图。';
    fields.data.disabled=!value.canChangeDataDir;
  }
  async function open(){
    if(busy||getBusy())return toast('请等待当前上传、提交或设置操作完成');
    if(dialog.open)return;
    current=null;dialog.showModal();setBusy(true);feedback('正在读取软件存储设置…');
    try{fill(await api('/api/storage'));feedback(current.migrationError?userErrorMessage(current.migrationError):'所有接口和创作模块共用以下设置。',false,!!current.migrationError);}
    catch(error){feedback(userErrorMessage(error),false,true);}finally{setBusy(false);if(dialog.open&&current)fields.download.focus({preventScroll:true});}
  }
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('click',async event=>{
    const choose=event.target.closest('[data-storage-choose]');if(!choose||busy||!current)return;
    const field=fields[choose.dataset.storageChoose];if(!field)return;
    const defaultPath={download:current.defaultDownloadDir,diagnostics:current.defaultDiagnosticsDownloadDir};
    const initialPath=field.value||defaultPath[choose.dataset.storageChoose]||'';
    setBusy(true);feedback('请在系统窗口选择文件夹，取消后保留当前填写内容。');
    try{const result=await api('/api/storage/pick',{method:'POST',body:{initialPath},timeout:190000});if(!result.cancelled)field.value=result.path;feedback(result.cancelled?'已取消选择，当前内容保留。':'目录已选择，点击“保存设置”后生效。',true);}
    catch(error){feedback(userErrorMessage(error),false,true);}finally{setBusy(false);}
  });
  $('reset-download-folder').onclick=()=>{fields.download.value='';feedback('已恢复桌面默认值，保存设置后生效。',true);};
  $('reset-diagnostics-folder').onclick=()=>{fields.diagnostics.value='';feedback('已恢复默认诊断日志目录，保存设置后生效。',true);};
  $('reset-output-folder').onclick=()=>{fields.output.value=current.defaultOutputDir;feedback('已填入默认作品目录，保存设置后对新任务生效。',true);};
  form.onsubmit=async event=>{
    event.preventDefault();if(busy||!current)return;setBusy(true);feedback('正在保存软件存储设置…');
    try{
      const body={downloadDir:fields.download.value,outputDir:fields.output.value===current.defaultOutputDir?'':fields.output.value,dataDir:fields.data.value};
      if(!$('storage-diagnostics-section').hidden)body.diagnosticsDownloadDir=fields.diagnostics.value;
      if(!outputMaxSection.hidden)body.outputMaxMB=Number(outputMax.value);
      const result=await api('/api/storage',{method:'POST',body});
      applySettings(result.settings);fill(result.storage);
      const message=current.pendingDataDir?'存储设置已保存。任务数据目录将在安全退出并重新打开软件后迁移。':'软件存储设置已保存，所有接口统一使用。';
      feedback(message,true);toast(message);if(!current.pendingDataDir)dialog.close();
    }catch(error){feedback(userErrorMessage(error),false,true);}finally{setBusy(false);}
  };
  return {open,get busy(){return busy;}};
}
