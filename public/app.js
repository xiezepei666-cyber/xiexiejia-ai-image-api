import {createResolutionSettings} from './resolution-settings.mjs';
import {resolutionStatus,taskResolutionWarning} from './resolution-support.mjs';
import { userErrorMessage } from './error-messages.mjs';
import { MAX_TASK_IMAGES } from './image-options.mjs';
import { generationPreferences, creationPromptPreferences } from './generation-preferences.mjs';
import { normalizeDownloadError } from './downloads.mjs';
import { createImageDownloads } from './image-downloads.mjs';
import { createStorageSettings } from './storage-settings.mjs';
import { createPlanningSettings } from './planning-settings.mjs';
import { backupSwitchText, createBackupSettings, taskBackupLabel } from './backup-settings.mjs';
import { IMAGE_PROTOCOL_OPTIONS, resolveImageProtocol, imageCapabilities, resolveProtocolSize } from './image-protocol.mjs';
import { creationTemplate, inputImages, promptDraftKey, MODEL_GENDERS, MODEL_AGES, AUTO_DESIGN_OPTIONS, DEFAULT_AUTO_DESIGN_OPTIONS, WATERMARK_RATIOS } from './creation-prompt.mjs';
import { DEFAULT_SERIES_PLAN, DEFAULT_SERIES_STRATEGY, MAX_SERIES_IMAGES, SERIES_ANGLES, SERIES_BACKGROUNDS, seriesPlanCount, resizeSeriesPlan, isPlannedSeriesStrategy } from './series-plan.mjs';
import { createImageViewer, taskSources, thumbnailUrl } from './image-viewer.mjs';
import { taskTimingText } from './task-timing.mjs';
import { createResultDesign } from './result-design.mjs';
import { parseCents, formatCents, LOW_BALANCE_CENTS } from './money.mjs';
import { createCreationControls } from './creation-controls.mjs';
import { createImageEditor } from './image-editor.mjs';
import { createHistoryBrowser, syncTaskCards } from './history-browser.mjs';
import { createFreeCreation } from './free-creation.mjs';
import { hasPendingFreePlan, freePlanningStatus } from './free-plan.mjs';
import { PLANNING_TIMEOUT_MS, PLANNING_SUBMISSION_TIMEOUT_MS } from './planning-options.mjs';
import { createDetailEditor } from './detail-editor.mjs';
import { createBatchProcessing } from './batch-processing.mjs';
import { createWatermarkBatch } from './watermark-batch.mjs';
import { uploadImage } from './image-upload.mjs';
const $=id=>document.getElementById(id);
const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const modes={watermark:'主图加水印',change:'自由换衣',model:'模特图',group:'多人模特',series:'模特套图',flat:'服装转平铺',volume:'服装转3D',detail:'细节图',scene:'换头换背景'};
const taskModes={...modes,prompt:'提示词换图',free:'自由创作'};
const singleSourceModes=['scene','prompt','watermark'];
let freeCreation,detailEditor,batchProcessing,watermarkBatch,storageSettings,planningSettings,backupSettings,resolutionSettings;
let watermarkBatchSelected=false;
let watermarkBatchRatios=[...WATERMARK_RATIOS];
const states={queued:'排队中',running:'生成中',succeeded:'已完成',failed:'生成失败',interrupted:'已中断',canceled:'已取消'};
const state={mode:null,view:'all',garment:null,watermarkSourceId:null,details:[],references:[],modelAsset:null,referenceMode:'upload',autoDesignOptions:{platform:'淘宝',composition:'不限',background:'非白底图'},scenePerson:null,seriesLegacy:false,seriesStrategy:DEFAULT_SERIES_STRATEGY,tasks:[],total:0,offset:0,selected:new Set(),batch:false,settings:null,balance:null,submitting:false,uploading:false,from:'',to:'',promptEntries:new Map(),promptSelection:'garment',analysing:false,modeSpecs:{},creationDrafts:new Map(),creationEditing:false,modeValues:new Map()};
const commonFields=['prompt','count','garment-type','gender','age','quality','ratio','resolution'];
const modeFields=['people','focus','scene-action','series-front','series-side','series-back','series-background'];
let initialFields;
let historySequence=0,lastHistory='',pollTimer,toastTimer,submitPending=null,creationControls,modelLibraryBusy=false,modelLibrarySequence=0,systemReferenceBusy=false,systemRefreshBusy=false;
let taskClockTimer,historyConnected=false;
const systemTasks=new Map();let systemHistory=[],modelLibraryRows=[],editingAsset=null,systemImageSignature='';
const historyBrowser=createHistoryBrowser({state,$,icon,escape,modes:taskModes,states,loadTasks,invalidate:()=>{historySequence++;},renderSelection});
const designChoices=AUTO_DESIGN_OPTIONS,modelAges=MODEL_AGES;
function modelEnabled(){return ['change','model','group','series'].includes(state.mode);}
function autoDesignEnabled(){return ['change','model','group'].includes(state.mode);}
function autoDesign(){return autoDesignEnabled()&&state.referenceMode==='auto-design';}
function effectiveReferences(){return autoDesign()?[]:state.references;}
function modelFields(){return modelEnabled()&&state.modelAsset?{modelId:state.modelAsset.id}:{};}
function autoFields(){return autoDesign()?{referenceMode:'auto-design',autoDesignOptions:{...state.autoDesignOptions}}:{};}
function refreshEditor(){renderAssets();updateSummary();scheduleAnalysis();}
async function api(path,{method='GET',body,raw=false,timeout=raw?60000:30000,signal}={}){
  const deadline=AbortSignal.timeout(timeout);
  const res=await fetch(path,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-Local-Studio':'1'},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:signal?AbortSignal.any([signal,deadline]):deadline});
  if(!res.ok){let error;try{error=await res.json();}catch{}throw Object.assign(new Error(userErrorMessage(error?.error||`本地服务响应异常（${res.status}）`,{httpStatus:res.status})),{status:res.status,detail:error});}
  return raw?res:res.json();
}
function toast(message,action){clearTimeout(toastTimer);$('toast-message').textContent=message;$('toast').hidden=false;$('toast-action').hidden=!action;$('toast-action').onclick=action?async()=>{try{await action();$('toast').hidden=true;}catch(e){toast(userErrorMessage(e));}}:null;toastTimer=setTimeout(()=>$('toast').hidden=true,action?15000:6500);}
$('toast-close').onclick=()=>$('toast').hidden=true;
const backupNotice=document.createElement('div');
backupNotice.className='backup-notice';backupNotice.hidden=true;
const backupNoticeText=document.createElement('span');
backupNoticeText.setAttribute('role','status');
const closeBackupNotice=document.createElement('button');
closeBackupNotice.type='button';closeBackupNotice.className='text-button';
closeBackupNotice.textContent='关闭提示';
closeBackupNotice.onclick=()=>{backupNotice.hidden=true;};
backupNotice.append(backupNoticeText,closeBackupNotice);
document.querySelector('.topbar').after(backupNotice);
let lastBackupNoticeId='',backupNoticePending=false;
async function pollBackupNotice(){
  if(backupNoticePending)return;
  backupNoticePending=true;
  try{
    const event=await api('/api/image-backup-notice',{timeout:2500});
    if(!event||event.id===lastBackupNoticeId)return;
    lastBackupNoticeId=event.id;
    if(Date.now()-Date.parse(event.at)>10*60*1000)return;
    backupNoticeText.textContent=`生图备用 · 批次 ${event.batchId} · ${backupSwitchText(event.from,event.to)}`;
    backupNotice.hidden=false;
  }catch{/* Local service may be restarting. */}
  finally{backupNoticePending=false;}
}
const diagnosticsButton=$('diagnostics-export');
diagnosticsButton.onclick=async()=>{
  diagnosticsButton.disabled=true;
  try{
    const {files}=await api('/api/diagnostics/export',{method:'POST',body:{}});
    toast(`诊断日志已保存到：${files[0].path}`);
  }catch(error){toast(error.status===404?'请重新打开软件加载诊断日志保存功能。':userErrorMessage(error));}
  finally{diagnosticsButton.disabled=false;}
};
function confirmAction(title,message,label='确认'){
  return new Promise(resolve=>{const dialog=$('confirm-dialog');$('confirm-title').textContent=title;$('confirm-message').textContent=message;$('confirm-ok').textContent=label;
    let settled=false;const finish=value=>{if(settled)return;settled=true;dialog.oncancel=null;dialog.onclose=null;dialog.close();resolve(value);};$('confirm-ok').onclick=()=>finish(true);$('confirm-cancel').onclick=()=>finish(false);dialog.oncancel=()=>finish(false);dialog.onclose=()=>{if(!dialog.open)finish(false);};dialog.showModal();});
}
const imageDownloads=createImageDownloads({api,toast,onError:showDownloadError});
const viewer=createImageViewer({dialog:$('preview-dialog'),icon,escape,modes:taskModes,states,onAction:runTaskAction,onDesignAction:runResultDesignAction,onDownload:handleAssetDownload,onCopy:async text=>{try{await navigator.clipboard.writeText(text);toast('提示词已复制');}catch{toast('复制失败，请选中描述文字后复制');}}});
const resultDesign=createResultDesign({api,toast,onApply:async(task,draft)=>{
  if(state.view!=='free')setView('free',false);
  return state.view==='free'&&await freeCreation.continueDesign(task,draft);
}});
async function runResultDesignAction(task,asset,action){
  if(settingsBusy||editorBusy()||freeCreation?.busy)return toast('请等待当前操作完成');
  try{
    if(await resultDesign.open(task,asset,action)){
      viewer.close();
      $('free-workspace').querySelector('#free-prompt').focus();
    }
  }catch(error){toast(userErrorMessage(error));}
}
function openPreview(assets,index=0){viewer.openAssets(assets,index);}
function openComparison(options){viewer.openComparison(options);}

let downloadErrorDirectory='';
function showDownloadError(error){
  const help=normalizeDownloadError(error);$('download-error-title').textContent=help.title;$('download-error-message').textContent=help.message;
  $('download-error-steps').replaceChildren(...help.steps.map(text=>{const item=document.createElement('li');item.textContent=text;return item;}));
  $('download-error-location').hidden=!help.location;downloadErrorDirectory=help.location?.directory||'';
  $('download-error-directory').textContent=downloadErrorDirectory;$('download-error-filename').textContent=help.location?.filename||'';
  $('download-error-directory-label').textContent=help.locationLabel;$('download-error-filename-label').hidden=!help.location?.filename;$('download-error-filename').parentElement.hidden=!help.location?.filename;
  $('download-location-copy').hidden=!downloadErrorDirectory;$('download-help-feedback').textContent='';
  if(!$('download-error-dialog').open)$('download-error-dialog').showModal();
}
async function handleAssetDownload(asset,button,options){
  try{await imageDownloads.saveAssets([asset.id],options);return true;}catch(error){showDownloadError(error);return false;}
}
$('download-location-copy').onclick=async()=>{
  if(!downloadErrorDirectory)return;
  try{await navigator.clipboard.writeText(downloadErrorDirectory);$('download-help-feedback').textContent='文件夹路径已复制。打开文件资源管理器，粘贴到地址栏即可查找。';}
  catch{$('download-help-feedback').textContent='复制失败，请选中上方的文件夹路径，手动复制。';}
};
document.querySelectorAll('[data-close-dialog]').forEach(b=>b.onclick=()=>{const dialog=b.closest('dialog');if(dialog.id==='balance-dialog'&&balanceBusy||dialog.id==='model-library-dialog'&&modelLibraryBusy||dialog.id==='watermark-library-dialog'&&watermarkLibraryBusy||dialog.id==='storage-dialog'&&storageSettings?.busy)return;dialog.close();});
for(const dialog of document.querySelectorAll('dialog')){
  dialog.addEventListener('click',e=>{if(e.target===dialog){if(dialog.id==='settings-dialog'&&settingsBusy||dialog.id==='balance-dialog'&&balanceBusy||dialog.id==='model-library-dialog'&&modelLibraryBusy||dialog.id==='watermark-library-dialog'&&watermarkLibraryBusy||dialog.id==='storage-dialog'&&storageSettings?.busy)return;const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}});
}
document.addEventListener('close',()=>queueMicrotask(maybeWarnLowBalance),true);

let balanceBusy=false,balanceExpectedRevision=null,lowBalanceWarned=false,lowBalancePending=false;
function applyBalance(balance){
  if(!balance||!Number.isSafeInteger(balance.balanceCents)||!Number.isSafeInteger(balance.revision)||state.balance&&balance.revision<state.balance.revision)return;
  state.balance={...balance};const low=balance.configured&&balance.balanceCents<LOW_BALANCE_CENTS;
  $('balance-value').textContent=balance.configured?`¥${formatCents(balance.balanceCents)}`:'未设置';
  $('balance-button').disabled=balanceBusy;$('balance-button').classList.toggle('is-low',low);
  $('balance-button').title=`本地记账余额${balance.configured?`：${formatCents(balance.balanceCents)} 元`:'尚未设置'}，点击修改；与服务商账户独立`;
  $('balance-button').setAttribute('aria-label',`修改本地余额，当前${balance.configured?`${formatCents(balance.balanceCents)}元`:'未设置'}`);
  $('balance-current').textContent=`当前本地余额：${balance.configured?`${formatCents(balance.balanceCents)} 元`:'未设置'}`;
  if(!low){lowBalanceWarned=false;lowBalancePending=false;if($('low-balance-dialog').open)$('low-balance-dialog').close();}
  else if(!lowBalanceWarned)lowBalancePending=true;
  maybeWarnLowBalance();
}
function maybeWarnLowBalance(){
  if(!lowBalancePending||lowBalanceWarned||balanceBusy||!state.balance?.configured||state.balance.balanceCents>=LOW_BALANCE_CENTS||document.querySelector('dialog[open]'))return;
  lowBalanceWarned=true;lowBalancePending=false;$('low-balance-value').textContent=formatCents(state.balance.balanceCents);$('low-balance-dialog').showModal();
}
function openBalance(){
  if(!state.balance)return toast('本地余额尚未载入，请稍后重试');if(balanceBusy||document.querySelector('dialog[open]'))return;
  balanceExpectedRevision=state.balance.revision;$('balance-input').value=formatCents(state.balance.balanceCents);$('balance-feedback').textContent='';$('balance-dialog').showModal();$('balance-input').focus();$('balance-input').select();
}
function setBalanceBusy(value){balanceBusy=value;for(const node of $('balance-form').querySelectorAll('button,input'))node.disabled=value;$('balance-button').disabled=value||!state.balance;}
$('balance-button').onclick=openBalance;
$('balance-dialog').addEventListener('cancel',event=>{if(balanceBusy)event.preventDefault();});
$('low-balance-edit').onclick=()=>{$('low-balance-dialog').close();openBalance();};
$('balance-form').onsubmit=async event=>{
  event.preventDefault();if(balanceBusy)return;let balanceCents;
  try{balanceCents=parseCents($('balance-input').value,{allowNegative:true});}catch(error){$('balance-feedback').textContent=userErrorMessage(error);return;}
  setBalanceBusy(true);$('balance-feedback').textContent='正在保存…';
  try{
    const result=await api('/api/balance',{method:'POST',body:{balanceCents,expectedRevision:balanceExpectedRevision}});applyBalance(result.balance||result);$('balance-dialog').close();toast('本地余额已更新');
  }catch(error){
    if(error.status===409){
      try{applyBalance(await api('/api/balance'));balanceExpectedRevision=state.balance.revision;$('balance-feedback').textContent=`余额已变化，当前为 ${formatCents(state.balance.balanceCents)} 元。已保留输入金额，请核对后再次保存。`;}
      catch{$('balance-feedback').textContent='余额已变化，刷新失败。输入金额已保留，请稍后再次保存。';}
    }else $('balance-feedback').textContent=userErrorMessage(error);
  }finally{setBalanceBusy(false);maybeWarnLowBalance();}
};

function modeOption(label,id,values){return `<label>${escape(label)}<select id="${id}">${values.map(v=>`<option>${escape(v)}</option>`).join('')}</select></label>`;}
function editorBusy(){return state.uploading||state.submitting||Boolean(watermarkBatch?.busy);}
function watermarkMode(){return state.mode==='watermark';}
function watermarkFolderMode(){return watermarkMode()&&watermarkBatchSelected&&state.view==='all';}
function syncWatermarkMethod(){
  const folder=watermarkFolderMode();
  $('workspace').classList.toggle('watermark-folder-mode',folder);
  $('watermark-method').hidden=!watermarkMode();
  $('watermark-method-single').setAttribute('aria-pressed',String(!watermarkBatchSelected));
  $('watermark-method-batch').setAttribute('aria-pressed',String(watermarkBatchSelected));
  $('watermark-batch-source').hidden=!folder;
  $('watermark-batch-history').hidden=!folder;
  $('watermark-slot').hidden=folder;
  $('watermark-batch-selection').hidden=!folder;
  $('open-watermark-library').hidden=folder||!state.watermark;
  document.querySelector('.garment-panel').hidden=folder;
  document.querySelector('.history-panel').hidden=folder;
  $('watermark-formats-caption').textContent='每个比例 1 张';
  $('clear-form').textContent=folder?'清空批量水印':'清空表单';
  if(watermarkMode())$('mode-notice').textContent=folder?'按子文件夹名称分配水印，为匹配的原图生成三个比例的水印副图。':'保留原图人物和服饰，只扩展背景并调整水印。';
  if(folder)watermarkBatch?.seed(state.watermark);
  watermarkBatch?.setVisible(folder);
}
function setWatermarkMethod(batch){
  if(editorBusy()||settingsBusy||!watermarkMode()||batch===watermarkBatchSelected)return;
  watermarkBatchSelected=batch;syncWatermarkMethod();renderCreationPrompt();updateSummary();
}
$('watermark-method-single').onclick=()=>setWatermarkMethod(false);
$('watermark-method-batch').onclick=()=>setWatermarkMethod(true);
function manualPromptMode(){return state.mode==='prompt'||watermarkMode();}
function selectedWatermarkRatios(){return WATERMARK_RATIOS.filter(ratio=>state.watermarkRatios.includes(ratio));}
function watermarkResolutions(capabilities){return capabilities.resolutions.filter(([value])=>capabilities.protocol!=='openai'||value!=='auto');}
$('watermark-ratios').innerHTML=WATERMARK_RATIOS.map(ratio=>`<label><input type="checkbox" name="watermark-ratio" value="${ratio}"><span>${ratio}</span></label>`).join('');
$('watermark-ratios').addEventListener('input',event=>{
  if(!event.target.matches('[name="watermark-ratio"]')||editorBusy())return;
  const ratios=[...$('watermark-ratios').querySelectorAll('input:checked')].map(input=>input.value);
  if(watermarkFolderMode()){watermarkBatchRatios=ratios;watermarkBatch?.ratiosChanged();updateSummary();}
  else state.watermarkRatios=ratios;
});
function plannedSeries(){return state.mode==='series'&&!state.seriesLegacy;}
function usesSeriesPlanning(){return plannedSeries()&&isPlannedSeriesStrategy(state.seriesStrategy);}
function seriesFields(){return plannedSeries()?{seriesPlan:{...Object.fromEntries(SERIES_ANGLES.map(([key])=>[key,Number($(`series-${key}`).value)])),background:$('series-background').value},...(state.seriesStrategy?{seriesStrategy:state.seriesStrategy}:{})}:{};}
function renderModeOptions(plan=DEFAULT_SERIES_PLAN){
  const series=plannedSeries();$('workspace').classList.toggle('series-mode',series);
  (series?document.querySelector('.reference-panel'):$('creation-prompt-section')).after($('mode-options'));
  $('mode-options').classList.toggle('series-options',state.mode==='series');
  $('mode-options').innerHTML=state.mode==='group'?modeOption('人物数量','people',['2人','3人','4人']):state.mode==='detail'?modeOption('特写位置','focus',['自动','面料纹理','领口','袖口','纽扣与缝线','下摆']):state.mode==='scene'?modeOption('编辑范围','scene-action',['仅换背景','仅换头','换头与背景']):state.mode==='series'?(state.seriesLegacy?'<p class="series-note">旧套图：保留原来的正面、侧面、背面、半身镜头顺序。</p><button type="button" class="text-button gold" id="enable-series-plan">改用角度计划</button>':`<section class="input-panel series-background-panel" aria-labelledby="series-background-title"><div class="section-title"><h2 id="series-background-title">选择方式</h2></div><select id="series-background" aria-label="背景策略" hidden>${SERIES_BACKGROUNDS.map(([key,label])=>`<option value="${key}">${escape(label)}</option>`).join('')}</select><div class="series-background-options">${SERIES_BACKGROUNDS.map(([key,label])=>`<label><span>${escape(label)}</span><input type="radio" name="series-background-choice" value="${key}" aria-label="${escape(label)}"></label>`).join('')}</div></section><section class="input-panel series-angle-panel" aria-labelledby="series-angle-title"><div class="section-title series-heading"><h2 id="series-angle-title">选择生成图角度</h2><span id="series-total" aria-live="polite"></span></div><div class="series-angles">${SERIES_ANGLES.map(([key,label])=>`<label><span>${escape(label)}</span><select id="series-${key}" aria-label="${escape(label)}生成张数">${Array.from({length:MAX_SERIES_IMAGES+1},(_,value)=>`<option value="${value}">${value}张</option>`).join('')}</select></label>`).join('')}</div></section>`):'';
  const minimum=series?2:1,maximum=series?MAX_SERIES_IMAGES:state.mode==='series'?4:MAX_TASK_IMAGES;
  $('count').innerHTML=Array.from({length:maximum-minimum+1},(_,i)=>`<option value="${i+minimum}">${i+minimum}张</option>`).join('');$('count').disabled=editorBusy();$('count').setCustomValidity('');
  if(plannedSeries()){
    const note=document.createElement('div');note.className='series-planning-note';
    note.innerHTML=usesSeriesPlanning()?`<p>${state.seriesStrategy===DEFAULT_SERIES_STRATEGY?'先规划自然且明显不同的动作，再逐张生成；“背景完全不变”锁定原机位、取景和物体布局。':'此历史套图保留原整套规划方案。'}解析使用“解析设置”中的接口与文本模型，可能单独计费。</p><button type="button" class="text-button gold" data-open-planning>解析设置</button>${state.seriesStrategy!==DEFAULT_SERIES_STRATEGY?'<button type="button" class="text-button gold" id="enable-series-planning">升级动作差异方案</button>':''}`:'<p>此历史套图沿用原生成方式。</p><button type="button" class="text-button gold" id="enable-series-planning">使用动作差异整套规划</button><small>启用后会额外解析整套拍摄计划，文本请求可能收费。</small>';
    $('mode-options').append(note);for(const [key]of SERIES_ANGLES)$(`series-${key}`).value=String(plan[key]);$('series-background').value=plan.background;syncSeriesCount();
  }
}
function syncSeriesCount(){
  if(!plannedSeries())return;
  const total=seriesPlanCount(seriesFields().seriesPlan),valid=Number.isInteger(total)&&total>=2&&total<=MAX_SERIES_IMAGES;
  $('count').value=valid?String(total):'';$('count').setCustomValidity(valid?'':`套图合计须为 2 至 ${MAX_SERIES_IMAGES} 张，请调整总张数或角度。`);
  $('series-total').textContent=`合计 ${total} 张${valid?'':` · 须为 2–${MAX_SERIES_IMAGES} 张`}`;
  for(const input of document.querySelectorAll('[name="series-background-choice"]')){input.checked=input.value===$('series-background').value;input.closest('label').classList.toggle('is-selected',input.checked);}
  return valid;
}
$('mode-options').addEventListener('input',event=>{if(!event.target.matches('[name="series-background-choice"]'))return;event.stopPropagation();if(editorBusy()){syncSeriesCount();return;}$('series-background').value=event.target.value;$('series-background').dispatchEvent(new Event('change',{bubbles:true}));});
function saveModeValues(){if(!state.mode)return;state.modeValues.set(state.mode,{garment:state.garment,watermarkSourceId:state.watermarkSourceId,details:[...state.details],references:[...state.references],modelAsset:state.modelAsset,referenceMode:state.referenceMode,autoDesignOptions:{...state.autoDesignOptions},scenePerson:state.scenePerson,seriesLegacy:state.seriesLegacy,seriesStrategy:state.seriesStrategy,promptSelection:state.promptSelection,watermark:state.watermark,watermarkRatios:[...state.watermarkRatios],fields:Object.fromEntries(commonFields.map(id=>[id,$(id).value])),controls:Object.fromEntries(modeFields.filter(id=>$(id)).map(id=>[id,$(id).value]))});}
function setMode(mode){
  if((!modes[mode]&&mode!=='prompt')||state.mode===mode)return;
  if(editorBusy())return toast('请等待当前上传或提交完成后再切换模式');
  saveModeValues();
  const saved=state.modeValues.get(mode);state.garment=saved?.garment||null;state.details=[...(saved?.details||[])];state.references=[...(saved?.references||[])];state.scenePerson=saved?.scenePerson||null;state.seriesLegacy=saved?.seriesLegacy||false;state.seriesStrategy=saved?.seriesStrategy??DEFAULT_SERIES_STRATEGY;state.promptSelection=saved?.promptSelection||'garment';
  state.modelAsset=saved?.modelAsset||null;state.referenceMode=saved?.referenceMode||'upload';state.autoDesignOptions={platform:'淘宝',composition:'不限',background:'非白底图',...saved?.autoDesignOptions};
  state.mode=mode;state.creationEditing=false;
  state.watermark=saved?.watermark||null;state.watermarkRatios=saved?.watermarkRatios||[...WATERMARK_RATIOS];
  state.watermarkSourceId=saved?.watermarkSourceId||null;
  const direct=mode==='prompt',watermark=watermarkMode(),simple=manualPromptMode();
  if(simple){state.details=[];state.references=[];state.scenePerson=null;state.modelAsset=null;state.referenceMode='upload';}
  $('workspace').classList.toggle('prompt-only',direct);
  $('workspace').classList.toggle('watermark-mode',watermark);
  $('watermark-panel').hidden=!watermark;$('watermark-formats').hidden=!watermark;$('watermark-resolution').hidden=!watermark;
  document.querySelector('.reference-panel').hidden=simple;document.querySelector('.attribute-row').hidden=simple;
  $('details-slot').hidden=simple;$('add-detail').hidden=simple;$('count').hidden=watermark;
  document.querySelector('.garment-panel .section-caption').textContent=simple?'本地上传 · 1 张':'主图 + 细节补充';
  document.querySelector('.creation-prompt-heading strong').textContent=watermark?'水印提示词':'创作提示词';
  $('prompt').required=direct;$('prompt').setAttribute('aria-label',direct?'图片修改提示词':'补充创作描述');
  const tabs=direct?{prompt:'提示词换图（历史）',...modes}:modes;
  $('mode-tabs').innerHTML=Object.entries(tabs).map(([id,title])=>`<button role="tab" aria-selected="${mode===id}" tabindex="${mode===id?0:-1}" class="${mode===id?'active':''}" data-mode="${id}" id="mode-${id}">${title}</button>`).join('');
  const referenceRequired=['change','scene'].includes(mode)||plannedSeries(),isObject=['flat','volume','detail'].includes(mode);
  $('reference-required').hidden=!referenceRequired;
  $('reference-hint').textContent=referenceRequired?'每张参考图，独立生成':'可选；不上传时按服装与描述生成';
  if(!watermark)$('mode-notice').innerHTML=direct?'上传一张<strong>原图</strong>，填写提示词后直接生成。':referenceRequired?'可上传多张<strong>参考图</strong>；提交后，每张参考图分别创建一个任务。':`<strong>${modes[mode]}</strong>：上传服装即可创作，也可添加本地参考图。`;
  $('garment-title').innerHTML=`${watermark?'图 2 · 模特图':singleSourceModes.includes(mode)?'选择原图':'选择服装'} <span class="required">*</span>`;
  $('garment-hint').textContent=watermark?'保留商品颜色、版型和细节':direct?'上传你要修改的原图，仅发送这一张图片':mode==='scene'?'上传待编辑照片，保留服装与身体姿态':'上传服装主图，保留原始款式与细节';
  $('gender').disabled=isObject;$('age').disabled=isObject;
  const placeholders={prompt:'描述你想如何修改原图，例如：将上衣改为深蓝色，保留人物、姿态和背景…',change:'可继续补充描述，例如：保持人物姿态和背景，真实还原服装颜色…',model:'描述你希望的人物、姿态和摄影场景…',group:'描述人物数量、站位与互动方式…',series:'请输入您的需求，例如模特姿势幅度大一些等',flat:'描述平铺背景、摆放方式与光线…',volume:'描述立体展示角度与背景…',detail:'描述需要展示的服装细节、部位与构图…',scene:'描述要替换的头部或背景，说明哪些部分需要保持…'};
  $('prompt').placeholder=watermark?'可补充背景留白或水印大小，例如：水印文字稍小一些。':placeholders[mode];
  renderModeOptions();
  for(const id of commonFields)if(!['quality','ratio','resolution'].includes(id))$(id).value=saved?.fields[id]??initialFields[id];
  restoreGenerationParameters();
  for(const [id,value]of Object.entries(saved?.controls||{}))if($(id))$(id).value=value;
  syncSeriesCount();
  syncWatermarkMethod();
  renderAssets();updateSummary();scheduleAnalysis();
}
$('mode-tabs').addEventListener('click',e=>{const b=e.target.closest('[data-mode]');if(b)setMode(b.dataset.mode);});
$('mode-tabs').addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const ids=[...$('mode-tabs').querySelectorAll('[data-mode]')].map(button=>button.dataset.mode),i=ids.indexOf(state.mode),next=e.key==='Home'?0:e.key==='End'?ids.length-1:(i+(e.key==='ArrowRight'?1:-1)+ids.length)%ids.length;setMode(ids[next]);$(`mode-${ids[next]}`).focus();});
function uploadTile(kind,label,klass=''){return `<button type="button" class="upload-tile ${klass}" data-upload="${kind}" ${kind==='watermark'?'aria-label="打开本地水印图库" aria-haspopup="dialog"':`aria-label="上传${label}"`}>${icon('plus')}<span>${label}</span>${kind==='garment'?'<small>PNG / JPG / WebP</small>':''}</button>`;}
function thumb(asset,kind,klass){return `<div class="asset-thumb ${klass}"><img src="${asset.url}" alt="${escape(asset.name)}" data-preview-asset="${asset.id}" loading="lazy"><span class="asset-name">${escape(asset.name)}</span><button class="edit-asset" type="button" data-edit-asset="${asset.id}" data-edit-kind="${kind}" aria-label="编辑${escape(asset.name)}">${icon('edit')}</button><button class="remove-asset" type="button" data-remove="${kind}" data-id="${asset.id}" aria-label="移除${escape(asset.name)}">${icon('close')}</button></div>`;}
function dualScene(){return state.mode==='scene'&&$('scene-action')?.value==='换头与背景';}
function personSource(){return dualScene()?state.scenePerson:null;}
function editorAssets(){return [state.watermark,state.garment,...state.details,...(modelEnabled()?[state.modelAsset]:[]),personSource(),...effectiveReferences()].filter(Boolean);}
function renderAssets(){
  const watermark=watermarkMode();
  document.querySelector('.editor-help span').textContent=watermark?'支持 PNG、JPG、WebP，超过 15 MB 自动压缩。':usesSeriesPlanning()?'模特图提供人物身份，参考图提供场景与光照；动作由整套拍摄计划决定。':state.mode==='prompt'?'只发送原图和你填写的提示词，修改范围由描述决定。':'模特图提供人物身份，参考图提供姿态与场景；服装设计以主图和细节图为准。';
  $('watermark-slot').innerHTML=state.watermark?thumb(state.watermark,'watermark','garment-thumb'):uploadTile('watermark','从图库选择','garment-upload');
  $('open-watermark-library').hidden=watermarkFolderMode()||!state.watermark;
  $('garment-slot').innerHTML=state.garment?thumb(state.garment,'garment','garment-thumb'):uploadTile('garment',watermark?'模特图':singleSourceModes.includes(state.mode)?'原图':'服装图','garment-upload');
  $('details-slot').innerHTML=state.details.map(a=>thumb(a,'detail','detail-thumb')).join('');
  $('detail-count').textContent=`${state.details.length}/4`;
  $('source-pair').classList.toggle('has-model',modelEnabled());$('model-panel').hidden=!modelEnabled();
  $('model-slot').innerHTML=state.modelAsset?thumb(state.modelAsset,'model','model-thumb'):uploadTile('model','本地上传模特');
  $('save-current-model').hidden=!state.modelAsset;
  document.querySelector('.auto-prompt-panel').hidden=manualPromptMode()||autoDesign()||usesSeriesPlanning();
  $('reference-grid').classList.toggle('empty',!state.references.length);
  const referenceLimit=plannedSeries()?1:8;
  $('reference-grid').innerHTML=state.references.map(a=>thumb(a,'reference','reference-thumb')).join('')+(state.references.length<referenceLimit?uploadTile('reference',state.references.length?'添加参考图':'上传参考图'):'');
  $('reference-count').textContent=`${state.references.length}/${referenceLimit}`;$('reference-multiple').textContent=autoDesign()?'':plannedSeries()?'（单张）':'（多选）';$('reference-file').multiple=!plannedSeries();$('reference-required').hidden=autoDesign()||!(['change','scene'].includes(state.mode)||plannedSeries());
  for(const button of document.querySelectorAll('[data-reference-mode]')){button.hidden=button.dataset.referenceMode==='auto-design'&&!autoDesignEnabled();const selected=button.dataset.referenceMode===state.referenceMode;button.classList.toggle('selected',selected);button.setAttribute('aria-selected',String(selected));}
  $('reference-upload-panel').hidden=autoDesign();$('auto-design-options').hidden=!autoDesign();$('open-system-references').hidden=!plannedSeries()&&state.referenceMode!=='system';$('open-system-references').textContent=plannedSeries()?'从本地作品选择 / 生成参考图':'从本地生成作品选择 / 生成新参考图';
  for(const [id,label,original]of [['garment-type','类型','服装类型 · 自动'],['gender','性别','性别 · 自动'],['age','年龄','年龄 · 成年']])$(id).options[0].textContent=plannedSeries()?label:original;
  for(const key of Object.keys(designChoices))$('auto-'+key).value=state.autoDesignOptions[key];
  const scene=state.mode==='scene',action=$('scene-action')?.value;
  $('scene-person-panel').hidden=!dualScene();$('person-slot').innerHTML=state.scenePerson?thumb(state.scenePerson,'person','scene-person-thumb'):uploadTile('person','人物图');
  $('reference-title').textContent=plannedSeries()?'上传套图参考图':scene?(action==='仅换头'?'人物参考图':'背景参考图'):'选择参考图';
  $('reference-hint').textContent=dualScene()?'每张背景与上方人物图组合，独立生成':scene&&action==='仅换头'?'每张参考图提供头部与发型，独立生成':scene?'每张参考图提供背景，独立生成':['change'].includes(state.mode)?'每张参考图，独立生成':'可选；不上传时按服装与描述生成';
  if(dualScene())$('mode-notice').textContent='上传原图、人物参考图和背景参考图；每张背景分别创建一个组合任务。';
  else if(scene)$('mode-notice').textContent=action==='仅换头'?'用人物参考图替换头部与发型，保留原图的服装、姿态和背景。':'用背景参考图替换场景，保留原图的人物、服装与姿态。';
  if(plannedSeries()){$('reference-hint').textContent='提供整套照片的人物与场景依据 · 必填 1 张';$('mode-notice').textContent='上传服装与一张套图参考，分别设置正面、侧面、背面张数；整套作为一个任务生成。';}
  if(autoDesign())$('mode-notice').textContent='自动设计：根据服装、所选模特和平台偏好生成拍摄方案，不发送参考图。';
  renderCreationPrompt();
}
function updateUploadControls(){
  for(const button of document.querySelectorAll('[data-upload]')){
    const kind=button.dataset.upload,full=kind==='reference'&&state.references.length>=(plannedSeries()?1:8)||kind==='detail'&&state.details.length>=4;
    button.disabled=editorBusy()||full&&(!button.dataset.referenceMode||state.referenceMode==='upload');button.classList.toggle('is-uploading',state.uploading);
  }
  $('add-detail').disabled=editorBusy()||state.details.length>=4;
  $('open-watermark-library').disabled=editorBusy();
  for(const node of document.querySelectorAll('[data-edit-asset],[data-remove],[data-reference-mode]:not([data-upload]),#open-model-library,#save-current-model,#open-system-references,#auto-design-options select,[name="series-background-choice"],[name="watermark-ratio"]'))node.disabled=editorBusy();
  for(const node of $('watermark-ratios').querySelectorAll('input'))node.disabled=editorBusy()||Boolean(watermarkFolderMode()&&watermarkBatch?.pending);
}
let imageControlSignature='';
function generationScope(mode=state.mode){return mode==='free'?'free':mode==='watermark'?'watermark':'main';}
function generationParameters(){return Object.fromEntries(['quality','ratio','resolution'].map(id=>[id,$(id).value]));}
function restoreGenerationParameters(){syncImageControls();for(const [id,value]of Object.entries(generationPreferences.read(generationScope(),state.settings||{})))$(id).value=value;}
function rememberGenerationParameters(){if(state.settings)generationPreferences.save(generationScope(),state.settings,generationParameters());}
function syncGenerationProfiles(){
  if(!state.settings)return;
  const options=profileOptions(state.settings.activeProfileId);
  for(const select of document.querySelectorAll('#generation-profile')){
    if(select.innerHTML!==options)select.innerHTML=options;
    select.value=state.settings.activeProfileId;
    select.disabled=settingsBusy||state.submitting||Boolean(watermarkBatch?.busy)||select.dataset.profileBusy==='true';
    select.title=`本次生成接口：${state.settings.name} · ${state.settings.model}`;
  }
  $('generation-model').textContent=state.settings.model;
}
function syncImageControls(){
  const capabilities=imageCapabilities(state.settings||{});
  const choices={quality:capabilities.qualities.map(([value,label])=>[value,label==='模型默认'?'自动画质':label]),ratio:capabilities.ratios.map(value=>[value,value==='auto'?'自动':value]),resolution:capabilities.resolutions.map(([value,label])=>[value,value==='4K'?'4K':label])};
  const signature=JSON.stringify([capabilities.protocol,choices]);
  for(const [id,options]of Object.entries(choices)){
    const select=$(id),current=select.value;
    if(signature!==imageControlSignature)select.innerHTML=options.map(([value,label])=>`<option value="${escape(value)}">${escape(label)}</option>`).join('');
    const fallback={quality:'auto',ratio:'3:4',resolution:'1K'}[id];
    select.value=options.some(([value])=>value===current)?current:options.some(([value])=>value===fallback)?fallback:options[0][0];
  }
  imageControlSignature=signature;return capabilities;
}
function updateSummary(){
  const capabilities=syncImageControls();
  const watermark=watermarkMode(),folder=watermarkFolderMode(),ratios=folder?watermarkBatchRatios:watermark?selectedWatermarkRatios():[];
  if(watermark){
    const resolution=$('watermark-resolution');
    const options=watermarkResolutions(capabilities);
    const markup=options.map(([value,label])=>`<option value="${escape(value)}">${escape(label)}</option>`).join('');
    if(resolution.innerHTML!==markup)resolution.innerHTML=markup;
    if(!options.some(([value])=>value===$('resolution').value))$('resolution').value='2K';
    resolution.value=$('resolution').value;
    resolution.disabled=editorBusy()||settingsBusy;
    for(const input of $('watermark-ratios').querySelectorAll('input'))input.checked=ratios.includes(input.value);
  }
  const seriesValid=syncSeriesCount()!==false;
  const referenceCount=Math.max(1,effectiveReferences().length),total=referenceCount*Number($('count').value);
  const size=resolveProtocolSize(state.settings||{},$('ratio').value,$('resolution').value),pixels=size==='auto'?0:size.split('x').map(Number).reduce((a,b)=>a*b,1);
  const resolutionNote=resolutionStatus(state.settings||{},{kind:'edit',ratio:$('ratio').value,resolution:$('resolution').value});
  const dimensions=capabilities.protocol==='openai'?`${size==='auto'?'尺寸自动':size.replace('x',' × ')}${pixels>3686400?' · 实验性':''}`:`${$('ratio').value==='auto'?'比例自动':$('ratio').value} · ${$('resolution').value==='auto'?'分辨率自动':$('resolution').value} · 实际像素以成图为准`;
  $('prompt-length').textContent=`${$('prompt').value.length} / 6000`;
  $('generation-summary').textContent=state.uploading?'正在上传图片，请稍候…':state.submitting?submissionLabel():watermark?(!state.watermark||!state.garment?'请上传水印图和模特图':ratios.length?`共 ${ratios.length} 张 · ${ratios.join(' / ')}`:'请选择至少一个出图比例') : !seriesValid?`请将套图合计调整为 2 至 ${MAX_SERIES_IMAGES} 张。`:`${referenceCount} 个任务 · ${total} 张 · ${dimensions} · ${resolutionNote}${state.analysing&&!manualPromptMode()&&!autoDesign()?' · 识图中':''}`;
  const analysisPending=!autoDesign()&&!usesSeriesPlanning()&&state.settings?.hasKey&&state.settings?.autoPrompt&&promptItems().some(item=>!state.promptEntries.has(item.key));
  const missingPromptImages=promptItems().some(item=>creationDraft(item).missing?.length);
  $('generate').disabled=settingsBusy||state.uploading||state.submitting||state.analysing&&!manualPromptMode()||analysisPending||!seriesValid||missingPromptImages||watermark&&(!state.watermark||!state.garment||!ratios.length);
  $('count').disabled=editorBusy();
  $('active-profile').disabled=settingsBusy||state.submitting||Boolean(watermarkBatch?.busy);
  syncGenerationProfiles();
  document.querySelectorAll('[data-mode]').forEach(button=>button.disabled=editorBusy());$('clear-form').disabled=editorBusy()||Boolean(folder&&watermarkBatch?.pending);
  updateUploadControls();
  $('generate').querySelector('span').textContent=state.submitting?submissionLabel():'开始生成';
  for(const id of ['watermark-method-single','watermark-method-batch'])$(id).disabled=editorBusy()||settingsBusy;
  if(folder&&watermarkBatch){
    $('generation-summary').textContent=state.uploading?'正在上传水印图…':watermarkBatch.summary();
    $('generate').disabled=!watermarkBatch.canSubmit();
    $('generate').querySelector('span').textContent=watermarkBatch.pending?'核对提交结果':watermarkBatch.busy?'处理中…':'开始批量生成';
    watermarkBatch.updateControls();
  }
  creationControls?.refresh();
}
$('watermark-resolution').addEventListener('input',()=>{
  $('resolution').value=$('watermark-resolution').value;
  rememberGenerationParameters();updateSummary();
});
document.querySelector('.editor').addEventListener('input',event=>{
  if(event.target.matches('[data-generation-profile]'))return;
  if(event.target.id==='count'&&plannedSeries()){
    if(editorBusy()){syncSeriesCount();return;}
    const plan=resizeSeriesPlan(seriesFields().seriesPlan,Number(event.target.value));
    for(const [key]of SERIES_ANGLES)$(`series-${key}`).value=String(plan[key]);
    scheduleAnalysis();
  }
  updateSummary();
});
const uploadImageFile=file=>uploadImage(api,file);
async function pickWatermarkSource(){
  if(editorBusy())return;
  state.uploading=true;updateSummary();
  try{
    const result=await api('/api/watermark-source',{method:'POST',body:{},timeout:250000});
    if(result.cancelled)return;
    state.garment=result.asset;state.watermarkSourceId=result.sourceId;
  }catch(error){toast(userErrorMessage(error));}
  finally{state.uploading=false;refreshEditor();}
}
async function uploadFiles(kind,files){
  if(state.mode==='prompt'&&kind!=='garment')return toast('提示词换图只上传一张原图');
  if(watermarkMode()&&!['garment','watermark'].includes(kind))return toast('请分别上传一张水印图和模特图');
  if(kind==='watermark'&&!watermarkMode())return;
  if(editorBusy())return toast('请等待当前上传或提交完成');
  let incoming=Array.from(files);const limit=['garment','person','model','watermark'].includes(kind)?1:kind==='detail'?4-state.details.length:(plannedSeries()?1:8)-state.references.length;
  if(!incoming.length)return;if(incoming.length>limit){incoming=incoming.slice(0,limit);toast(`本次最多可添加 ${limit} 张图片`);}if(!incoming.length)return;
  state.uploading=true;renderAssets();updateSummary();let successes=0,errors=[];
  try{for(const file of incoming){try{
    const asset=await uploadImageFile(file);
    if(kind==='garment'){state.garment=asset;state.watermarkSourceId=null;}
    else if(kind==='watermark')state.watermark=asset;else if(kind==='person')state.scenePerson=asset;else if(kind==='model')state.modelAsset=asset;else {const list=kind==='detail'?state.details:state.references;if(!list.some(a=>a.id===asset.id))list.push(asset);}
    successes++;
  }catch(error){errors.push(userErrorMessage(error));}}}finally{state.uploading=false;renderAssets();updateSummary();scheduleAnalysis();}
  if(errors.length)toast(errors.join('；'));else if(successes)toast(`已上传 ${successes} 张图片`);
}
for(const kind of ['garment','detail','reference','person','model'])$(kind+'-file').onchange=async e=>{await uploadFiles(kind,e.target.files);e.target.value='';};
$('add-detail').onclick=()=>$('detail-file').click();
document.querySelector('.editor').addEventListener('click',e=>{
  const source=e.target.closest('[data-reference-mode]');
  if(source&&!editorBusy()){
    state.referenceMode=source.dataset.referenceMode;state.creationEditing=false;refreshEditor();
    if(state.referenceMode==='system')openSystemReferences();
    if(state.referenceMode==='upload'&&state.references.length<(plannedSeries()?1:8))$('reference-file').click();
    return;
  }
  const upload=e.target.closest('[data-upload]');if(upload&&!editorBusy()){
    if(upload.dataset.upload==='watermark')openWatermarkLibrary();
    else if(upload.dataset.upload==='garment'&&watermarkMode()&&!watermarkFolderMode())void pickWatermarkSource();
    else $(upload.dataset.upload+'-file').click();
  }
  const remove=e.target.closest('[data-remove]');if(remove&&!editorBusy()){const kind=remove.dataset.remove;if(kind==='garment'){state.garment=null;state.watermarkSourceId=null;}else if(kind==='watermark')state.watermark=null;else if(kind==='person')state.scenePerson=null;else if(kind==='model')state.modelAsset=null;else if(kind==='detail')state.details=state.details.filter(a=>a.id!==remove.dataset.id);else state.references=state.references.filter(a=>a.id!==remove.dataset.id);refreshEditor();}
  const edit=e.target.closest('[data-edit-asset]');if(edit&&!editorBusy())openAssetEditor(edit.dataset.editKind,edit.dataset.editAsset);
  if(e.target.closest('#enable-series-plan')&&!editorBusy()){state.seriesLegacy=false;state.seriesStrategy=DEFAULT_SERIES_STRATEGY;renderModeOptions();renderAssets();updateSummary();scheduleAnalysis();}
  if(e.target.closest('#enable-series-planning')&&!editorBusy()){const plan=seriesFields().seriesPlan;state.seriesStrategy=DEFAULT_SERIES_STRATEGY;renderModeOptions(plan);renderAssets();updateSummary();scheduleAnalysis();}
  const preview=e.target.closest('[data-preview-asset]');if(preview){const assets=editorAssets();openPreview(assets,assets.findIndex(a=>a.id===preview.dataset.previewAsset));}
});
document.querySelector('.editor').addEventListener('dragover',e=>{const tile=e.target.closest('[data-upload],#reference-grid,#garment-slot,#details-slot,#person-slot,#model-slot,#watermark-slot');if(tile){e.preventDefault();tile.classList.add('drag-over');}});
document.querySelector('.editor').addEventListener('dragleave',e=>e.target.closest('.drag-over')?.classList.remove('drag-over'));
document.querySelector('.editor').addEventListener('drop',e=>{const tile=e.target.closest('[data-upload],#reference-grid,#garment-slot,#details-slot,#person-slot,#model-slot,#watermark-slot');if(!tile)return;e.preventDefault();document.querySelectorAll('.drag-over').forEach(n=>n.classList.remove('drag-over'));const kind=tile.dataset.upload||({ 'reference-grid':'reference','garment-slot':'garment','details-slot':'detail','person-slot':'person','model-slot':'model','watermark-slot':'watermark' }[tile.id]);uploadFiles(kind,e.dataTransfer.files);});
$('upload-rules').onclick=()=>confirmAction('上传规则',`支持 PNG、JPG、WebP，超过 15 MB 自动压缩，单张最多 5000 万像素。\n服装主图 1 张、细节图最多 4 张，均应属于同一套服装。\n${plannedSeries()?'套图必须上传 1 张参考图，按镜头计划创建一个任务。':'参考图最多 8 张，每张参考图分别创建一个任务。'}\n人物、姿势与场景以参考图及补充描述为依据。`,'知道了');
$('clear-form').onclick=async()=>{if(editorBusy())return toast('请等待当前上传或提交完成');if(watermarkFolderMode()){if(await confirmAction('清空批量水印','移除本批已选水印和匹配规则。水印图库仍可用。','清空')&&watermarkFolderMode()&&!editorBusy())watermarkBatch.clearSelection();return;}const mode=state.mode;if(await confirmAction('清空当前模式','清空当前模式的图片、未保存草稿、识图补充与补充描述。已保存的提示词、其他模式和创作记录仍会保留。','清空')){if(editorBusy()||mode!==state.mode)return;state.garment=null;state.watermarkSourceId=null;state.details=[];state.references=[];state.modelAsset=null;state.referenceMode='upload';state.autoDesignOptions={...DEFAULT_AUTO_DESIGN_OPTIONS};state.scenePerson=null;state.watermark=null;state.watermarkRatios=[...WATERMARK_RATIOS];for(const key of state.creationDrafts.keys())if(JSON.parse(key)[0]===mode)state.creationDrafts.delete(key);for(const key of state.promptEntries.keys())if(JSON.parse(key)[0].mode===mode)state.promptEntries.delete(key);state.modeValues.delete(mode);state.creationEditing=false;state.promptSelection='garment';$('prompt').value='';removeSubmissionCard(submitPending);submitPending=null;refreshEditor();}};
function editorAttributes(){if(state.mode==='prompt')return {};const objectMode=['flat','volume','detail'].includes(state.mode);return {garmentType:$('garment-type').value,...(!objectMode?{gender:$('gender').value,age:$('age').value}:{}),...($('people')?{people:$('people').value}:{}),...($('focus')?{focus:$('focus').value}:{}),...($('scene-action')?{sceneAction:$('scene-action').value}:{})};}
function sceneSources(){return state.mode==='scene'?{sceneSources:true,...(personSource()?{personId:personSource().id}:{})}:{};}
function watermarkRequest(){
  const {quality,resolution}=generationParameters();
  return {mode:'watermark',garmentId:state.garment.id,watermarkId:state.watermark.id,...(state.watermarkSourceId?{watermarkSourceId:state.watermarkSourceId}:{}),ratios:selectedWatermarkRatios(),quality,resolution,prompt:$('prompt').value,creationPrompt:creationText(creationPromptItem())};
}
function currentRequest(){if(state.mode==='prompt')return {mode:state.mode,garmentId:state.garment?.id,detailIds:[],referenceIds:[],prompt:$('prompt').value,quality:$('quality').value,ratio:$('ratio').value,resolution:$('resolution').value,count:Number($('count').value),attributes:{}};return {mode:state.mode,garmentId:state.garment?.id,detailIds:state.details.map(a=>a.id),referenceIds:effectiveReferences().map(a=>a.id),...modelFields(),...autoFields(),...sceneSources(),...seriesFields(),prompt:$('prompt').value,creationPrompts:Object.fromEntries(promptItems().map(item=>[item.id,creationText(item)])),imagePrompts:autoDesign()?{}:Object.fromEntries(promptItems().map(item=>[item.id,state.promptEntries.get(item.key)?.prompt||''])),quality:$('quality').value,ratio:$('ratio').value,resolution:$('resolution').value,count:Number($('count').value),attributes:editorAttributes()};}
function planningSubmission(request){return request.mode==='series'&&isPlannedSeriesStrategy(request.seriesStrategy)&&request.seriesShots===undefined;}
function submissionLabel(){
  const attempt=submitPending?.attempt;if(!attempt?.active||!attempt.planning)return '正在创建任务…';
  return ({confirm:'等待重新解析确认…',submitting:'正在提交套图…',planning:'正在解析套图…',planned:'正在创建生图任务…',loading:'正在载入生成记录…',unknown:'正在确认提交结果…',failed:'正在确认提交结果…',interrupted:'正在确认提交结果…',canceled:'正在确认取消结果…'})[attempt.stage]||'正在提交套图…';
}
function currentSubmission(pending,attempt){return submitPending===pending&&pending.attempt===attempt;}
function stopSubmissionMonitor(attempt){clearTimeout(attempt.pollTimer);attempt.statusController?.abort();}
function submissionElapsed(attempt){
  if(attempt.finalElapsedMs!==undefined)return attempt.finalElapsedMs;
  const now=attempt.finishedAt||Date.now();return Math.max(0,attempt.serverElapsedMs!==undefined?attempt.serverElapsedMs+(attempt.finishedAt?0:now-attempt.serverElapsedAt):now-attempt.startedAt);
}
function updateSubmissionTimer(pending){const node=pending.card?.querySelector('[data-submit-elapsed]');if(node&&pending.attempt)node.textContent=`已等待 ${Math.floor(submissionElapsed(pending.attempt)/1000)} 秒`;}
function renderSubmissionCard(){
  const pending=submitPending,attempt=pending?.attempt,list=$('task-list');
  if(!pending?.card||!attempt?.planning)return;
  const visible=!pending.dismissed&&state.view==='all'&&!pending.tasks?.some(task=>state.tasks.some(row=>row.id===task.id));
  if(!visible){removeSubmissionCard(pending);if(pending.completed&&!attempt.active)submitPending=null;return;}
  if(pending.card.parentNode!==list)list.prepend(pending.card);
  const labels={confirm:['等待确认','等待重新解析确认','请在确认窗口决定是否重新解析；确认前不会调用文本接口。'],submitting:['正在提交','正在提交套图','正在等待本地服务确认；尚未自动重发本次提交。'],planning:['正在解析','正在解析整套拍摄计划','解析完成后进入原生图队列，目前尚未开始生图。'],planned:['计划已完成','拍摄计划已完成','正在创建生图任务，随后显示逐张生成进度。'],loading:['载入记录','正在载入生成记录','生图任务已创建，正在载入本次任务。'],submitted:['任务已创建','生图任务已创建','暂未载入记录，连接恢复后会自动显示；请勿重复提交。'],unknown:['正在确认','正在确认提交结果','暂时无法确认后台状态，仍在等待本次提交结果，不会自动重发。'],failed:['解析未完成','套图解析未完成','图片和提示词已保留，可核对原因后重新提交。'],interrupted:['提交中断','本次提交已中断','图片和提示词已保留，请先核对生成记录和接口结果。'],canceled:['已取消','本次提交已取消','图片和提示词已保留。']};
  const [status,title,note]=labels[attempt.stage]||labels.submitting;
  pending.card.dataset.stage=attempt.stage;pending.card.querySelector('[data-submit-state]').textContent=status;
  pending.card.querySelector('[data-submit-title]').textContent=title;pending.card.querySelector('[data-submit-note]').textContent=note;
  pending.card.querySelector('[data-submit-limit]').textContent=`${attempt.stage==='confirm'?'确认后':''}解析等待上限 ${PLANNING_TIMEOUT_MS/1000} 秒`;
  const error=pending.card.querySelector('[data-submit-error]');error.textContent=userErrorMessage(attempt.error);error.hidden=!attempt.error;
  const cancel=pending.card.querySelector('[data-submit-cancel]');cancel.hidden=!attempt.active||attempt.stage==='confirm'||attempt.stage==='loading'||Boolean(pending.tasks?.length);cancel.disabled=attempt.canceling===true;cancel.textContent=attempt.canceling?'正在取消…':'取消本次提交';
  pending.card.querySelector('[data-submit-dismiss]').hidden=attempt.active;
  pending.card.querySelector('[data-submit-state]').className=`task-state ${attempt.active?'running':attempt.stage==='failed'?'failed':attempt.stage==='submitted'?'queued':'interrupted'}`;
  pending.card.classList.toggle('submission-active',attempt.active);updateSubmissionTimer(pending);
  if(list.querySelector('.empty-state'))list.querySelector('.empty-state').hidden=true;
}
function removeSubmissionCard(pending){pending?.card?.remove();const empty=$('task-list').querySelector('.empty-state');if(empty)empty.hidden=false;}
function createSubmissionCard(pending){
  const card=document.createElement('article');card.className='task-card submission-card';card.setAttribute('aria-label','本次套图提交进度');
  const plan=pending.request.seriesPlan;
  card.innerHTML=`<div class="task-inputs"><div class="submission-mark">${icon('spark')}</div><div class="task-info"><strong>模特套图</strong><span class="task-date">${SERIES_ANGLES.map(([key,label])=>`${label} ${plan[key]} 张`).join(' · ')}</span></div><span class="task-state running" data-submit-state></span></div><div class="submission-progress" role="status">${icon('refresh')}<div><strong data-submit-title></strong><p data-submit-note></p></div></div><p class="task-error" data-submit-error hidden></p><div class="task-meta-footer"><span data-submit-elapsed aria-live="off"></span><span data-submit-limit></span></div><div class="task-actions"><button type="button" class="mini-button" data-submit-cancel>取消本次提交</button><button type="button" class="mini-button" data-submit-dismiss hidden>关闭</button></div>`;
  card.querySelector('[data-submit-cancel]').onclick=()=>cancelSubmission(pending,pending.attempt);
  card.querySelector('[data-submit-dismiss]').onclick=()=>{if(pending.attempt?.active)return;pending.dismissed=true;renderSubmissionCard();};
  return card;
}
function acceptSubmissionTasks(pending,attempt,tasks){
  if(!currentSubmission(pending,attempt)||!attempt.active||!Array.isArray(tasks)||!tasks.length)return;
  pending.tasks=tasks;attempt.stage='loading';attempt.resolveKnown?.({result:{tasks}});renderSubmissionCard();updateSummary();
}
async function observeSubmission(pending,attempt){
  if(!currentSubmission(pending,attempt)||!attempt.active||attempt.postSucceeded)return;
  try{
    const status=await api(`/api/submissions/${pending.requestId}`,{timeout:5000,signal:attempt.statusController.signal});
    if(!currentSubmission(pending,attempt)||!attempt.active||attempt.postSucceeded)return;
    attempt.lastStatus=status.stage;
    if(status.stage!=='unknown')attempt.bound=true;
    if(status.canRetryPlanning===true)pending.retryPlanningRequired=true;
    if(status.stage==='canceled'||status.cancelled===true){pending.canceled=true;pending.retryPlanningRequired=true;}
    if(status.stage!=='unknown'&&Number.isFinite(status.elapsedMs)){attempt.serverElapsedMs=status.elapsedMs;attempt.serverElapsedAt=Date.now();}
    if(status.tasks?.length)acceptSubmissionTasks(pending,attempt,status.tasks);
    else if(['planning','planned','failed','interrupted','canceled','unknown'].includes(status.stage)){attempt.stage=status.stage;attempt.error=status.error||'';renderSubmissionCard();updateSummary();}
  }catch{/* The original POST decides failure; an observation request never resubmits. */}
  if(currentSubmission(pending,attempt)&&attempt.active&&!attempt.postSucceeded)attempt.pollTimer=setTimeout(()=>observeSubmission(pending,attempt),1000);
}
async function cancelSubmission(pending,attempt){
  if(!currentSubmission(pending,attempt)||!attempt?.active||attempt.canceling||attempt.postSucceeded)return;
  attempt.canceling=true;renderSubmissionCard();
  try{
    const result=await api(`/api/submissions/${pending.requestId}/cancel`,{method:'POST',body:{},timeout:15000});
    if(!currentSubmission(pending,attempt)||!attempt.active||attempt.postSucceeded)return;
    if(result.tasks?.length){acceptSubmissionTasks(pending,attempt,result.tasks);return;}
    if(result.cancelled!==true)throw Error('取消尚未确认，仍在等待本次提交结果');
    acknowledgeSubmissionCancel(pending,attempt,{shared:result.shared});
  }catch(error){
    if(!currentSubmission(pending,attempt)||!attempt.active||attempt.postSucceeded)return;
    if(error.status===409&&error.detail?.tasks?.length){acceptSubmissionTasks(pending,attempt,error.detail.tasks);return;}
    if(error.status===404&&error.detail?.code==='submission_unknown'){acknowledgeSubmissionCancel(pending,attempt,{localOnly:true});return;}
    attempt.error=`取消未确认：${userErrorMessage(error)}。仍在等待提交结果。`;toast(attempt.error);
  }finally{if(currentSubmission(pending,attempt)){attempt.canceling=false;renderSubmissionCard();}}
}
function acknowledgeSubmissionCancel(pending,attempt,{shared=false,localOnly=false}={}){
  attempt.expectedCanceled=true;attempt.stage='canceled';
  attempt.error=localOnly?'已停止本机等待；后台处理结果尚未确认，请核对生成记录和接口结果后再提交。':shared?'已取消本次提交；其他提交共享的解析可能仍在处理，本次不会开始生图。':'本次解析已取消，尚未开始生图；已发送的文本请求可能仍会计费。';
  pending.canceled=!localOnly;pending.retryPlanningRequired=true;
  attempt.resolveKnown?.({result:{cancelled:true,tasks:[],localOnly}});attempt.controller.abort();
}
function openSubmittedHistory(){state.offset=0;$('status-filter').value='';state.from='';state.to='';$('date-label').textContent='日期筛选';setView('all',false,{internal:true});}
async function submitRequest(request,{retryFreePlanning=false}={}){
  request={...request,profileId:request.profileId??state.settings.activeProfileId};
  generationPreferences.save(generationScope(request.mode),state.settings.profiles.find(profile=>profile.id===request.profileId)||state.settings,request);
  const signature=JSON.stringify(request);if(!submitPending||submitPending.signature!==signature||submitPending.completed){removeSubmissionCard(submitPending);submitPending={signature,requestId:crypto.randomUUID()};}
  const pending=submitPending,retryPlanning=pending.retryPlanningRequired===true;
  const previous=pending.attempt,attempt={planning:planningSubmission(request),active:true,stage:retryPlanning?'confirm':'submitting',startedAt:Date.now(),controller:new AbortController(),statusController:new AbortController()};pending.attempt=attempt;pending.request=request;pending.dismissed=false;pending.tasks=null;
  if(attempt.planning){pending.card??=createSubmissionCard(pending);renderSubmissionCard();attempt.timer=setInterval(()=>{if(currentSubmission(pending,attempt))updateSubmissionTimer(pending);},1000);}updateSummary();
  try{
    if(retryPlanning&&!await confirmAction('重新解析套图','上次套图解析失败或中断，尚未开始生成图片。继续会重新调用文本接口，可能再次收费。','重新解析')){attempt.stage=previous?.stage||'canceled';attempt.error=previous?.error||'已取消重新解析，未调用文本接口。';attempt.finalElapsedMs=previous?.finalElapsedMs??0;return {cancelled:true,tasks:[]};}
    if(pending.canceled){pending.requestId=crypto.randomUUID();pending.canceled=false;}
    attempt.stage='submitting';attempt.startedAt=Date.now();renderSubmissionCard();updateSummary();
    const known=new Promise(resolve=>attempt.resolveKnown=resolve);
    const posted=api('/api/tasks',{method:'POST',body:{requestId:pending.requestId,request,...(hasPendingFreePlan({mode:request.mode,request})?{deferPlanning:true}:{}),...(retryPlanning||retryFreePlanning?{retryPlanning:true}:{})},timeout:attempt.planning?PLANNING_SUBMISSION_TIMEOUT_MS:30000,signal:attempt.controller.signal}).then(result=>({result}),error=>({error}));
    if(attempt.planning)void observeSubmission(pending,attempt);
    let outcome=await Promise.race([posted,known]);
    if(outcome.error&&attempt.planning&&!attempt.expectedCanceled){
      const remaining=PLANNING_SUBMISSION_TIMEOUT_MS-(Date.now()-attempt.startedAt);
      if(remaining>0)try{const status=await api(`/api/submissions/${pending.requestId}`,{timeout:Math.min(3000,remaining)});if(status.tasks?.length)outcome={result:{tasks:status.tasks}};}catch{}
    }
    if(currentSubmission(pending,attempt)&&pending.tasks?.length)outcome={result:{tasks:pending.tasks}};
    if(outcome.error){
      if(outcome.error.detail?.code==='series_planning_canceled'){pending.canceled=true;pending.retryPlanningRequired=true;attempt.stage='canceled';attempt.error=userErrorMessage(outcome.error);return {cancelled:true,tasks:[]};}
      if(attempt.expectedCanceled)return {cancelled:true,tasks:[]};throw outcome.error;
    }
    const result=outcome.result;if(result.cancelled){attempt.stage='canceled';if(!result.localOnly)pending.canceled=true;pending.retryPlanningRequired=true;return result;}
    attempt.postSucceeded=true;pending.completed=true;pending.tasks=result.tasks;stopSubmissionMonitor(attempt);
    if(attempt.planning){attempt.stage='loading';renderSubmissionCard();updateSummary();openSubmittedHistory();await loadTasks(true);return {...result,historyLoaded:true};}
    if(submitPending===pending)submitPending=null;return result;
  }catch(error){
    if(currentSubmission(pending,attempt)){
      if(error.detail?.code==='series_planning_failed')pending.retryPlanningRequired=true;
      attempt.stage=error.detail?.planningStatus==='interrupted'||['AbortError','TimeoutError','TypeError'].includes(error.name)?'interrupted':'failed';
      attempt.error=error.name==='TimeoutError'?'提交等待超时，结果尚未确认。请核对生成记录和接口结果；不会自动重发。':error.name==='TypeError'?'本地服务连接中断，结果尚未确认。请核对生成记录后再提交；原提交标识会保留。':userErrorMessage(error);
    }
    throw error;
  }finally{
    attempt.finalElapsedMs=submissionElapsed(attempt);attempt.active=false;attempt.finishedAt=Date.now();clearInterval(attempt.timer);stopSubmissionMonitor(attempt);
    if(currentSubmission(pending,attempt)){
      if(attempt.postSucceeded){attempt.stage='submitted';if(!attempt.planning||pending.tasks?.some(task=>state.tasks.some(row=>row.id===task.id))){removeSubmissionCard(pending);submitPending=null;}}
      renderSubmissionCard();
    }
  }
}
$('generate-form').onsubmit=async e=>{e.preventDefault();if(watermarkFolderMode())return watermarkBatch.submit();if(editorBusy()||state.analysing&&!manualPromptMode()||$('generate').disabled)return;if(!state.garment)return toast(state.mode==='prompt'?'请先上传原图':'请先上传服装主图');if(state.mode==='prompt'&&!$('prompt').value.trim())return toast('请填写图片修改提示词');if(dualScene()&&!state.scenePerson)return toast('请先上传提供头部与发型的人物参考图');if(plannedSeries()&&state.references.length!==1)return toast('套图计划请上传一张本地参考图');if(['change','scene'].includes(state.mode)&&!autoDesign()&&!state.references.length)return toast('请至少上传一张参考图，或使用自动设计');if(!state.settings?.hasKey){openSettings();return toast('请先在接口设置中保存 API Key');}
  state.submitting=true;try{updateSummary();const result=await submitRequest(watermarkMode()?watermarkRequest():currentRequest());if(result.cancelled)return;openSubmittedHistory();if(!result.historyLoaded)await loadTasks(true);toast(`已创建 ${result.tasks.length} 个任务，正在本地队列处理`);}catch(error){toast(userErrorMessage(error));}finally{state.submitting=false;updateSummary();}
};
for(const prefix of ['auto','system'])for(const [key,choices]of Object.entries(designChoices))$(prefix+'-'+key).innerHTML=choices.map(value=>`<option>${escape(value)}</option>`).join('');
for(const key of Object.keys(designChoices))$('auto-'+key).onchange=()=>{state.autoDesignOptions[key]=$('auto-'+key).value;refreshEditor();};
for(const [id,values,label]of [['library-model-gender',MODEL_GENDERS,'未分类'],['library-filter-gender',MODEL_GENDERS,'全部性别'],['library-model-age',modelAges,'未分类'],['library-filter-age',modelAges,'全部年龄']])$(id).innerHTML=`<option value="">${label}</option>`+values.map(value=>`<option>${escape(value)}</option>`).join('');
function setModelLibraryBusy(value){modelLibraryBusy=value;for(const node of $('model-library-dialog').querySelectorAll('button,input,select'))node.disabled=value;}
async function loadModelLibrary(){
  const seq=++modelLibrarySequence;$('model-library-feedback').textContent='正在读取本地模特…';
  try{const result=await api('/api/model-library?'+new URLSearchParams({gender:$('library-filter-gender').value,age:$('library-filter-age').value}));if(seq!==modelLibrarySequence)return;modelLibraryRows=result.models;$('model-library-grid').innerHTML=modelLibraryRows.map(row=>`<article class="source-library-item"><button type="button" data-select-model="${row.id}" aria-label="选择模特 ${escape(row.name)}"><img src="${row.asset.url}" alt="${escape(row.name)}" loading="lazy"><strong>${escape(row.name)}</strong><small>${escape([row.gender,row.age].filter(Boolean).join(' · ')||'未分类')}</small></button><button type="button" class="text-button" data-hide-model="${row.id}" aria-label="从模特库移除 ${escape(row.name)}">${icon('trash')}移除</button></article>`).join('');$('model-library-feedback').textContent=modelLibraryRows.length?`共 ${modelLibraryRows.length} 位模特，点击图片选择`:'暂无符合筛选的模特；可先本地上传，再存入模特库。';}catch(error){if(seq===modelLibrarySequence)$('model-library-feedback').textContent=userErrorMessage(error);}
}
async function openModelLibrary(save=false){if(editorBusy()||modelLibraryBusy)return;const form=$('save-model-form');form.hidden=!save||!state.modelAsset;if(!form.hidden){$('library-model-name').value=state.modelAsset.name.replace(/\.[^.]+$/,'').slice(0,80);$('library-model-gender').value='';$('library-model-age').value='';}$('model-library-dialog').showModal();await loadModelLibrary();if(!form.hidden)$('library-model-name').focus();}
$('open-model-library').onclick=()=>openModelLibrary();$('save-current-model').onclick=()=>openModelLibrary(true);
$('refresh-model-library').onclick=loadModelLibrary;
for(const id of ['library-filter-gender','library-filter-age'])$(id).onchange=loadModelLibrary;
$('model-library-dialog').addEventListener('cancel',event=>{if(modelLibraryBusy)event.preventDefault();});
$('save-model-form').onsubmit=async event=>{event.preventDefault();if(modelLibraryBusy||!state.modelAsset)return;setModelLibraryBusy(true);try{await api('/api/model-library',{method:'POST',body:{assetId:state.modelAsset.id,name:$('library-model-name').value,gender:$('library-model-gender').value,age:$('library-model-age').value}});$('save-model-form').hidden=true;await loadModelLibrary();toast('已保存到本地模特库');}catch(error){$('model-library-feedback').textContent=userErrorMessage(error);}finally{setModelLibraryBusy(false);}};
$('model-library-grid').onclick=async event=>{
  if(modelLibraryBusy||editorBusy())return;const choose=event.target.closest('[data-select-model]'),remove=event.target.closest('[data-hide-model]');
  if(choose){const row=modelLibraryRows.find(row=>row.id===choose.dataset.selectModel);if(row){state.modelAsset=row.asset;refreshEditor();$('model-library-dialog').close();toast(`已选择模特：${row.name}`);}return;}
  if(remove){const row=modelLibraryRows.find(row=>row.id===remove.dataset.hideModel);if(!row)return;setModelLibraryBusy(true);try{if(!await confirmAction('移除本地模特',`从模特库移除“${row.name}”？当前已选图片和创作记录仍会保留。`,'移除'))return;await api(`/api/model-library/${row.id}/hide`,{method:'POST',body:{}});await loadModelLibrary();}catch(error){$('model-library-feedback').textContent=userErrorMessage(error);}finally{setModelLibraryBusy(false);}}
};
const watermarkLibraryDialog=$('watermark-library-dialog');
const watermarkLibraryGrid=$('watermark-library-grid');
let watermarkLibraryRows=[],watermarkLibraryRevision=0,watermarkLibraryReady=false,watermarkLibraryBusy=false;
const watermarkLibraryIsBatch=()=>watermarkFolderMode();
function updateWatermarkLibraryControls(){
  const batch=watermarkLibraryIsBatch();
  const full=batch&&!watermarkBatch.remaining();
  $('watermark-library-add').disabled=watermarkLibraryBusy||!watermarkLibraryReady||full;
  $('save-current-watermark').disabled=$('watermark-library-add').disabled;
  $('save-current-watermark').hidden=batch||!state.watermark||watermarkLibraryRows.some(asset=>asset.id===state.watermark.id);
  $('watermark-library-retry').disabled=watermarkLibraryBusy;
  for(const button of watermarkLibraryDialog.querySelectorAll('[data-close-dialog]'))button.disabled=watermarkLibraryBusy;
  $('watermark-library-done').hidden=!batch;
  watermarkLibraryGrid.inert=watermarkLibraryBusy;
  if(batch)for(const button of watermarkLibraryGrid.querySelectorAll('[data-select-watermark]')){
    const selected=watermarkBatch.selected(button.dataset.selectWatermark);
    button.setAttribute('aria-pressed',String(selected));
    button.disabled=full&&!selected;
  }
}
function renderWatermarkLibrary(){
  const batch=watermarkLibraryIsBatch();
  watermarkLibraryGrid.innerHTML=watermarkLibraryRows.map(asset=>`<article class="source-library-item"><button type="button" data-select-watermark="${asset.id}" aria-label="${batch?'选择':'使用'}水印 ${escape(asset.name)}"${!batch&&asset.id===state.watermark?.id?' aria-current="true"':''}><img src="${escape(thumbnailUrl(asset))}" alt="" loading="lazy"><strong>${escape(asset.name)}</strong></button></article>`).join('');
  updateWatermarkLibraryControls();
}
function watermarkLibraryBatchMessage(){
  return `已选 ${99-watermarkBatch.remaining()} / 99 张。点击图片可选中或取消。`;
}
async function loadWatermarkLibrary(){
  const revision=++watermarkLibraryRevision;
  watermarkLibraryReady=false;watermarkLibraryRows=[];
  $('watermark-library-retry').hidden=true;
  $('watermark-library-feedback').textContent='正在读取水印图库…';
  renderWatermarkLibrary();
  try{
    const {watermarks}=await api('/api/watermark-library');
    if(revision!==watermarkLibraryRevision||!watermarkLibraryDialog.open)return;
    watermarkLibraryRows=watermarks;watermarkLibraryReady=true;renderWatermarkLibrary();
    $('watermark-library-feedback').textContent=watermarks.length?watermarkLibraryIsBatch()?watermarkLibraryBatchMessage():`共 ${watermarks.length} 张水印，点击图片使用。`:'图库为空，点击「添加图片」存入第一张水印。';
  }catch(error){
    if(revision!==watermarkLibraryRevision||!watermarkLibraryDialog.open)return;
    $('watermark-library-feedback').textContent=error.status===404?'请重新打开软件加载水印图库。':userErrorMessage(error);
    $('watermark-library-retry').hidden=false;
  }
}
function openWatermarkLibrary(){
  if(!watermarkMode()||editorBusy()||watermarkLibraryDialog.open)return;
  const batch=watermarkLibraryIsBatch();
  $('watermark-file').multiple=batch;
  $('watermark-library-help').textContent=batch?'选择已有水印，或多选本地图片添加到本批。':'添加自己的水印图片，之后点击图片即可使用。';
  watermarkLibraryDialog.showModal();
  void loadWatermarkLibrary();
}
async function storeWatermarkInLibrary(asset){
  const saved=await api('/api/watermark-library',{method:'POST',body:{assetId:asset.id}});
  const existing=watermarkLibraryRows.some(row=>row.id===saved.id);
  if(!existing)watermarkLibraryRows.unshift(saved);
  return {saved,existing};
}
async function saveWatermarkToLibrary(assetOrUpload){
  if(watermarkLibraryBusy||!watermarkLibraryReady||!watermarkLibraryDialog.open)return;
  watermarkLibraryBusy=true;updateWatermarkLibraryControls();
  $('watermark-library-feedback').textContent='正在保存水印…';
  let saved;
  try{
    const asset=await assetOrUpload();
    const result=await storeWatermarkInLibrary(asset);
    saved=result.saved;
    renderWatermarkLibrary();
    $('watermark-library-feedback').textContent=result.existing?'这张水印已在图库，点击图片即可使用。':'已保存到水印图库，点击图片即可使用。';
  }catch(error){$('watermark-library-feedback').textContent=userErrorMessage(error);}
  finally{watermarkLibraryBusy=false;updateWatermarkLibraryControls();}
  if(saved)watermarkLibraryGrid.querySelector(`[data-select-watermark="${saved.id}"]`)?.focus({preventScroll:true});
}
async function addBatchWatermarkFiles(files){
  if(watermarkLibraryBusy||!watermarkLibraryReady||!watermarkLibraryDialog.open)return;
  const remaining=watermarkBatch.remaining();
  if(files.length>remaining){$('watermark-library-feedback').textContent=`本批还可添加 ${remaining} 张水印，请减少所选文件。`;return;}
  watermarkLibraryBusy=true;updateWatermarkLibraryControls();
  const saved=[],errors=[];
  try{
    for(const [index,file] of files.entries()){
      $('watermark-library-feedback').textContent=`正在添加水印 ${index+1} / ${files.length}…`;
      try{const result=await storeWatermarkInLibrary(await uploadImageFile(file));saved.push(result.saved);}
      catch(error){errors.push(`${file.name}：${userErrorMessage(error)}`);}
    }
    const count=watermarkBatch.addWatermarks(saved);
    $('watermark-library-feedback').textContent=`已添加 ${count} 张。 ${watermarkLibraryBatchMessage()}${errors.length?` 失败 ${errors.length} 张。 ${errors.slice(0,3).join(' · ')}`:''}`;
  }finally{watermarkLibraryBusy=false;renderWatermarkLibrary();updateSummary();}
}
$('open-watermark-library').onclick=openWatermarkLibrary;
$('watermark-batch-add').onclick=openWatermarkLibrary;
$('watermark-library-add').onclick=()=>$('watermark-file').click();
$('watermark-library-retry').onclick=loadWatermarkLibrary;
$('save-current-watermark').onclick=()=>saveWatermarkToLibrary(()=>state.watermark);
$('watermark-file').onchange=async event=>{
  const files=Array.from(event.target.files);event.target.value='';
  if(!files.length)return;
  if(watermarkLibraryDialog.open&&watermarkLibraryIsBatch())await addBatchWatermarkFiles(files);
  else if(watermarkLibraryDialog.open)await saveWatermarkToLibrary(()=>uploadImageFile(files[0]));
  else await uploadFiles('watermark',files);
};
watermarkLibraryDialog.addEventListener('cancel',event=>{if(watermarkLibraryBusy)event.preventDefault();});
watermarkLibraryGrid.onclick=event=>{
  const button=event.target.closest('[data-select-watermark]');
  if(!button||watermarkLibraryBusy||!watermarkMode()||editorBusy())return;
  const asset=watermarkLibraryRows.find(row=>row.id===button.dataset.selectWatermark);
  if(!asset)return;
  if(watermarkLibraryIsBatch()){
    if(watermarkBatch.selected(asset.id))watermarkBatch.removeWatermark(asset.id);
    else watermarkBatch.addWatermarks([asset]);
    $('watermark-library-feedback').textContent=watermarkLibraryBatchMessage();updateWatermarkLibraryControls();return;
  }
  state.watermark=asset;refreshEditor();watermarkLibraryDialog.close();
  $('open-watermark-library').focus({preventScroll:true});
  toast('已选用图库水印');
};
function addReference(asset){if(editorBusy()||autoDesign())return false;const limit=plannedSeries()?1:8;if(state.references.some(row=>row.id===asset.id)){toast('这张图片已在参考图中');return false;}if(state.references.length>=limit){toast(`当前模式最多选择 ${limit} 张参考图`);return false;}state.references.push(asset);refreshEditor();return true;}
function systemReferenceImages(){return [...new Map([...systemTasks.values(),...systemHistory].flatMap(task=>task.images||[]).map(asset=>[asset.id,asset])).values()];}
function renderSystemReferences(){
  if(!$('system-reference-dialog').open)return;const pending=[...systemTasks.values()].filter(task=>['queued','running'].includes(task.status));
  $('system-reference-pending').innerHTML=pending.map(task=>`<p class="system-reference-progress">${icon('refresh')}${states[task.status]} · ${task.images.length}/${task.request.count} 张 · ${escape(task.id.slice(0,8))}</p>`).join('');
  const failed=[...systemTasks.values()].filter(task=>['failed','interrupted','canceled'].includes(task.status)&&!task.images.length);
  if(failed.length)$('system-reference-feedback').textContent=failed.map(task=>userErrorMessage(task.error,{model:task.request?.provider?.model})||states[task.status]).join('；');
  const images=systemReferenceImages(),signature=JSON.stringify(images);if(signature!==systemImageSignature){systemImageSignature=signature;$('system-reference-grid').innerHTML=images.map(asset=>`<article class="source-library-item"><button type="button" data-add-system-reference="${asset.id}" aria-label="添加参考图 ${escape(asset.name)}"><img src="${asset.url}" alt="${escape(asset.name)}" loading="lazy"><strong>添加为参考图</strong><small>${escape(asset.name)}</small></button></article>`).join('')||'<p class="library-empty">暂无本地生成作品，可先生成新参考图。</p>';}
  $('system-reference-price').textContent=`${$('count').value} 张 · ¥${formatCents(state.settings?.priceCents||0)}/张，成功保存后扣本地余额`;
}
async function refreshSystemReferences(){
  if(systemRefreshBusy)return;systemRefreshBusy=true;$('refresh-system-references').disabled=true;
  try{const result=await api('/api/tasks?limit=100&hidden=false');systemHistory=result.tasks;applyBalance(result.balance);for(const task of result.tasks)if(systemTasks.has(task.id))systemTasks.set(task.id,task);$('system-reference-feedback').textContent='点击生成作品，将原图添加到当前参考图中。';renderSystemReferences();}catch(error){$('system-reference-feedback').textContent=userErrorMessage(error);}finally{systemRefreshBusy=false;$('refresh-system-references').disabled=false;}
}
let systemReferencePicker=null;
async function openSystemReferences(options={}){
  if(editorBusy())return;systemReferencePicker=typeof options.onSelect==='function'?options.onSelect:null;
  const picking=Boolean(systemReferencePicker);$('system-reference-title').textContent=picking?'从本地作品选择':'系统生成参考图';
  $('system-reference-title').nextElementSibling.textContent=picking?'选择已生成的原图，添加到当前设计素材':'从本地生成作品选择，或按当前服装生成新的模特参考图';
  $('system-reference-dialog').querySelector('.system-design-options').hidden=picking;$('generate-system-reference').hidden=picking;$('system-reference-price').hidden=picking;
  $('system-reference-dialog').showModal();renderSystemReferences();await refreshSystemReferences();
}
$('system-reference-dialog').addEventListener('close',()=>{systemReferencePicker=null;});
$('open-system-references').onclick=openSystemReferences;$('refresh-system-references').onclick=refreshSystemReferences;
$('generate-system-reference').onclick=async()=>{
  if(systemReferenceBusy||editorBusy()||settingsBusy)return;if(!state.garment)return toast('请先上传服装主图');if(!state.settings?.hasKey)return toast('请先保存图片接口密钥');
  if(Number($('count').value)>MAX_TASK_IMAGES){$('system-reference-feedback').textContent=`参考图每任务最多 ${MAX_TASK_IMAGES} 张，请先将当前镜头总数调整到此范围。`;return;}
  systemReferenceBusy=true;state.submitting=true;updateSummary();$('generate-system-reference').disabled=true;$('system-reference-feedback').textContent='正在创建参考图任务…';
  try{const mode=autoDesignEnabled()?state.mode:'model',request={mode,garmentId:state.garment.id,detailIds:state.details.map(asset=>asset.id),...(state.modelAsset&&modelEnabled()?{modelId:state.modelAsset.id}:{}),referenceIds:[],referenceMode:'auto-design',autoDesignOptions:Object.fromEntries(Object.keys(designChoices).map(key=>[key,$('system-'+key).value])),prompt:$('prompt').value,quality:$('quality').value,ratio:$('ratio').value,resolution:$('resolution').value,count:Number($('count').value),attributes:editorAttributes()};const result=await submitRequest(request);for(const task of result.tasks)systemTasks.set(task.id,task);$('system-reference-feedback').textContent='任务已进入本地队列；关闭此窗口不会取消生成，完成后点击图片添加参考。';await loadTasks();renderSystemReferences();}catch(error){$('system-reference-feedback').textContent=userErrorMessage(error);}finally{systemReferenceBusy=false;state.submitting=false;$('generate-system-reference').disabled=false;updateSummary();}
};
$('system-reference-grid').onclick=event=>{const button=event.target.closest('[data-add-system-reference]');if(!button)return;const asset=systemReferenceImages().find(asset=>asset.id===button.dataset.addSystemReference);if(asset&&(systemReferencePicker?systemReferencePicker(asset):addReference(asset)))toast('已添加参考图，可继续选择或关闭窗口');};
async function updateSystemPending(tasks){
  if(!$('system-reference-dialog').open)return;for(const task of tasks)if(systemTasks.has(task.id))systemTasks.set(task.id,task);
  const missing=[...systemTasks.values()].filter(task=>['queued','running'].includes(task.status)&&!tasks.some(row=>row.id===task.id));
  const result=await Promise.allSettled(missing.map(task=>api(`/api/tasks/${task.id}`)));for(const row of result)if(row.status==='fulfilled')systemTasks.set(row.value.id,row.value);renderSystemReferences();
}
const imageEditor=createImageEditor({onConfirm:async(result,sourceAsset)=>{
  const target=editingAsset,selected=['garment','watermark'].includes(target?.kind)?state[target.kind]:target?.kind==='model'?state.modelAsset:target?.kind==='person'?state.scenePerson:(target?.kind==='detail'?state.details:state.references).find(asset=>asset.id===target?.id);if(!target||sourceAsset.id!==target.id||selected?.id!==sourceAsset.id||target.mode!==state.mode)throw new Error('原图已变化，请关闭编辑器后重新打开');
  state.uploading=true;updateSummary();try{const asset=await uploadImage(api,result.blob,result.name);if(target.kind==='garment'||target.kind==='watermark')state[target.kind]=asset;else if(target.kind==='model')state.modelAsset=asset;else if(target.kind==='person')state.scenePerson=asset;else {const key=target.kind==='detail'?'details':'references';state[key]=state[key].map(old=>old.id===target.id?asset:old);}refreshEditor();toast('已应用编辑，新图片用于当前创作，原图与历史记录保留');}finally{state.uploading=false;updateSummary();}
}});
async function openAssetEditor(kind,id){const asset=editorAssets().find(asset=>asset.id===id);if(!asset)return;editingAsset={kind,id,mode:state.mode};try{await imageEditor.open(asset);}catch(error){toast(userErrorMessage(error));}finally{editingAsset=null;maybeWarnLowBalance();}}
function mini(asset,label,key){return asset?`<button class="input-mini" data-preview-id="${asset.id}" data-preview-key="${key}" title="${escape(asset.name)}"><img src="${escape(thumbnailUrl(asset))}" alt="${escape(label)}" loading="lazy"><span>${escape(label)}</span></button>`:'';}
function syncTaskClocks(){
  clearTimeout(taskClockTimer);
  if(document.hidden||!historyConnected||!['all','favorites','trash'].includes(state.view))return;
  const nodes=$('task-list').querySelectorAll('[data-task-started]'),now=Date.now();
  for(const node of nodes){
    const text=taskTimingText({status:'running',started:node.dataset.taskStarted,attempts:node.dataset.taskAttempts},now);
    if(node.textContent!==text)node.textContent=text;
  }
  if(nodes.length)taskClockTimer=setTimeout(syncTaskClocks,1000);
}
function markTaskRefresh(next,previous){
  if(!next.matches('.task-card:not(.asset-card)'))return;
  next.classList.add('task-updated');
  const resultKey=button=>`${button.getAttribute('aria-label')}:${button.querySelector('img').getAttribute('src')}`;
  const saved=new Set([...previous.querySelectorAll('.result-image')].map(resultKey));
  for(const button of next.querySelectorAll('.result-image')){
    const image=button.querySelector('img');if(saved.has(resultKey(button)))continue;
    const reveal=()=>button.classList.add('result-reveal');
    if(image.complete&&image.naturalWidth)reveal();else image.addEventListener('load',reveal,{once:true});
  }
}
function taskDate(task){
  return new Date(task.created).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
}
function taskCard(t,inWatermarkBatch=false){
  if(state.view==='history')return historyBrowser.card(t);
  const running=['queued','running'].includes(t.status), retry=!t.superseded_by&&['failed','interrupted','canceled'].includes(t.status),selected=state.selected.has(t.id);
  const [ratioWidth,ratioHeight]=String(t.request.ratio||'').split(':').map(Number),compactProgress=ratioWidth/ratioHeight>=2;
  const downloading=running&&t.hasPendingDownload;
  const downloadStatus=t.hasPendingSave?(t.status==='queued'?'等待保存图片':'正在保存图片'):t.status==='queued'?'等待下载原图':compactProgress?'正在下载原图':'图片已生成，正在下载原图';
  const generationStatus=t.request.parallelOutputs?`生成中 · 已完成 ${t.images.length}/${t.request.count} 张`:
    compactProgress?`生成 ${t.images.length+1}/${t.request.count}`:`正在生成第 ${t.images.length+1}/${t.request.count} 张`;
  const statusText=t.superseded_by?'已另建补跑任务':downloading?(t.hasPendingSave?downloadStatus:t.status==='queued'?'等待下载原图':'下载原图'):freePlanningStatus(t)||states[t.status];
  const sources=taskSources(t),sourceKey=(role,i=0)=>sources.filter(a=>a.role===role)[i]?.key;
  const select=state.batch?`<input type="checkbox" data-select="${t.id}" aria-label="选择任务 ${t.id.slice(0,8)}" ${selected?'checked':''}>`:'';
  const backupLabel=taskBackupLabel(t);
  const badge=`<span class="task-state ${t.status}${downloading?' downloading':''}">${statusText}</span>`;
  const title=inWatermarkBatch?`<strong class="watermark-column-ratio">${escape(t.request.ratio)}</strong>`:
    `${mini(t.watermark,'水印图',sourceKey('watermark'))}${t.reference?mini(t.reference,'参考图',sourceKey('reference')):''}${t.person?mini(t.person,'人物图',sourceKey('person')):''}${t.model?mini(t.model,'模特图',sourceKey('model')):''}${t.mode==='free'?(t.inputs||[]).map((a,i)=>mini(a,'参考图'+(i+1),sources[i]?.key)).join(''):''}${mini(t.garment,t.mode==='watermark'?'模特图':singleSourceModes.includes(t.mode)?'原图':'服装图',sourceKey('garment'))}${t.details.map((a,i)=>mini(a,'细节图',sourceKey('detail',i))).join('')}<div class="task-info"><span class="task-id">批次 ID ${t.batch_id.slice(0,8)}</span><span class="task-date">${taskDate(t)} · ${taskModes[t.mode]}</span></div>`;
  const ratioClass={'1:1':'ratio-square','4:3':'ratio-landscape','16:9':'ratio-wide','9:16':'ratio-tall','2:3':'ratio-2-3','3:2':'ratio-3-2','1:2':'ratio-1-2','2:1':'ratio-2-1','1:3':'ratio-1-3','3:1':'ratio-3-1','4:5':'ratio-4-5','5:4':'ratio-5-4','21:9':'ratio-21-9','1:4':'ratio-1-4','4:1':'ratio-4-1','1:8':'ratio-1-8','8:1':'ratio-8-1','19.5:9':'ratio-19-5-9','9:19.5':'ratio-9-19-5','20:9':'ratio-20-9','9:20':'ratio-9-20','5:2':'ratio-5-2'}[t.request.ratio]||'';
  const editActions=t.request.batchReferenceIds?.length
    ? `<button class="mini-button" data-action="open-batch" data-id="${t.id}">${icon('folder')}打开批量处理</button>`
    : `${running?'':`<button class="mini-button" data-action="regenerate" data-id="${t.id}">${icon('refresh')}重新生成</button>`}<button class="mini-button" data-action="edit" data-id="${t.id}">${icon('edit')}重新编辑</button>`;
  return `<article class="task-card ${selected?'selected':''}" id="task-${t.id}" data-task-id="${t.id}"><div class="task-inputs">${select}${title}${badge}</div><div class="result-grid">${t.images.map((a,i)=>{const number=(t.request.outputIndices?.[i]??i)+1;return `<button class="result-image ${ratioClass}" data-preview-result="${t.id}"${t.mode==='watermark'?` data-download-task="${escape(t.id)}"`:''} data-index="${i}" aria-label="预览第 ${number} 张生成图片"><img src="${a.url}" alt="${taskModes[t.mode]}生成结果 ${number}" loading="lazy"><span class="result-index">${number} / ${t.request.count}</span></button>`;}).join('')}${t.images.length<t.request.count?`<div class="result-placeholder ${t.status} ${ratioClass}">${icon(running?'refresh':'image')}<span>${running?(downloading?downloadStatus:freePlanningStatus(t)||(t.status==='queued'?'等待生成':generationStatus)):`已生成 ${t.images.length}/${t.request.count}`}</span></div>`:''}</div>${taskResolutionWarning(t)?`<p class="task-backup-label">${escape(taskResolutionWarning(t))}</p>`:''}${t.error?`<p class="task-error">${escape(userErrorMessage(t.error,{model:t.request.provider?.model}))}</p>`:''}${!inWatermarkBatch&&t.request.prompt?`<p class="task-prompt" title="${escape(t.request.prompt)}">${escape(t.request.prompt)}</p>`:''}<div class="task-actions">${state.view==='trash'?`<button class="mini-button" data-action="restore" data-id="${t.id}">${icon('refresh')}恢复记录</button>`:`${t.images.length?`<button class="mini-button" data-action="download" data-id="${t.id}">${icon('download')}下载</button>`:''}<button class="mini-button ${t.favorite?'favorite':''}" data-action="favorite" data-id="${t.id}" aria-label="${t.favorite?'取消收藏':'收藏'}">${icon('star')}</button>${running?`<button class="mini-button" data-action="cancel" data-id="${t.id}">${icon('close')}取消</button>`:''}${retry?`<button class="mini-button" data-action="retry" data-id="${t.id}">${icon('refresh')}${t.hasPendingSave?'补保存图片':t.hasPendingDownload?'补下载原图':hasPendingFreePlan(t)?'重新解析':'重试缺失图片'}</button>`:''}${editActions}${!running?`<button class="mini-button" data-action="hide" data-id="${t.id}" aria-label="移入回收站">${icon('trash')}</button>`:''}`}</div><div class="task-meta-footer">${inWatermarkBatch?'':`<span>${escape(t.request.provider.profileName||'原有接口')} · ${escape(t.request.provider.model)} · ${escape(t.request.ratio)} ${escape(t.request.resolution)}</span>`}${backupLabel?`<span class="task-backup-label" title="${escape(backupLabel)}">${escape(backupLabel)}</span>`:''}<span data-task-timing aria-live="off"${t.status==='running'&&Number.isFinite(Date.parse(t.started))?` data-task-started="${escape(t.started)}" data-task-attempts="${t.attempts}"`:''}>${taskTimingText(t)}</span></div></article>`;
}
function taskListEntries(tasks){
  const batches=new Map(),historySignature=historyBrowser.signature();
  const taskEntry=(task,inBatch=false)=>({id:task.id,html:taskCard(task,inBatch),signature:JSON.stringify([task,state.batch,state.view,historySignature,inBatch])});
  if(state.view==='history')return tasks.map(task=>taskEntry(task));
  for(const task of tasks){
    if(task.mode!=='watermark')continue;
    if(!batches.has(task.batch_id))batches.set(task.batch_id,[]);
    batches.get(task.batch_id).push(task);
  }
  const entries=[];
  for(const task of tasks){
    const siblings=task.mode==='watermark'?batches.get(task.batch_id):null;
    if(!siblings||siblings.length===1){entries.push(taskEntry(task));continue;}
    if(siblings[0]!==task)continue;
    const sorted=[...siblings].sort((a,b)=>WATERMARK_RATIOS.indexOf(a.request.ratio)-WATERMARK_RATIOS.indexOf(b.request.ratio));
    const id=`watermark-batch-${task.batch_id}`,first=sorted[0];
    const sources=taskSources(first).map(asset=>mini(asset,asset.label,asset.key)).join('');
    const download=state.view==='all'?`<button type="button" class="mini-button" data-watermark-batch-download disabled>${icon('download')}一键下载（${sorted.length} 张）</button>`:'';
    const html=`<section class="watermark-batch" id="${id}" data-watermark-batch="${task.batch_id}" aria-labelledby="${id}-title"><div class="task-inputs watermark-batch-heading" data-preview-task="${first.id}">${sources}<div class="task-info"><span class="task-id">批次 ID ${task.batch_id.slice(0,8)}</span><span class="task-date" id="${id}-title">${taskDate(task)} · ${taskModes.watermark}</span><span class="task-date">${escape(task.request.provider.profileName||'原有接口')} · ${escape(task.request.provider.model)} · ${escape(task.request.resolution)}</span></div>${download}</div>${task.request.prompt?`<p class="task-prompt">${escape(task.request.prompt)}</p>`:''}<div class="watermark-batch-columns" data-columns="${sorted.length}"></div></section>`;
    entries.push({id,html,children:sorted.map(sibling=>taskEntry(sibling,true)),downloadReady:sorted.every(sibling=>sibling.images.length>0)});
  }
  return entries;
}
function renderHistory(result,force){
  state.tasks=result.tasks;state.total=result.total;state.pageTotal=result.pageTotal??result.total;historyBrowser.sync(result);const signature=JSON.stringify([result.tasks,state.batch,[...state.selected],state.view,historyBrowser.signature()]);
  viewer.updateTasks(result.tasks);
  if(force||signature!==lastHistory){
    const scroll=$('task-list').scrollTop;lastHistory=signature;
    const empty={all:['暂无创作记录','上传服装和参考图，开始你的第一张图片创作。'],favorites:['暂无收藏作品','点击创作记录中的星标，将作品收进这里。'],history:['暂无创作记录','你的图片和任务记录将保存在本机。'],trash:['回收站为空','移入回收站的记录可在这里恢复。']}[state.view];
    const list=$('task-list'),progress=submitPending?.card;
    const entries=result.tasks.length?taskListEntries(result.tasks):[{id:'empty',html:`<div class="empty-state"><svg class="icon empty-icon"><use href="#i-image"/></svg><h3>${empty[0]}</h3><p>${state.from||state.to||$('status-filter').value||historyBrowser.filtered()?'没有符合筛选条件的记录，请调整筛选条件。':empty[1]}</p>${!state.settings?.hasKey&&state.view==='all'?'<button class="quiet-button" data-open-settings>配置生成接口</button>':''}</div>`}];
    syncTaskCards(list,entries,{preserve:progress?[progress]:[],onReplace:markTaskRefresh});
    for(const {id,children,downloadReady} of entries){
      if(!children)continue;
      const group=$(id),download=group.querySelector('[data-watermark-batch-download]');
      syncTaskCards(group.querySelector('.watermark-batch-columns'),children,{onReplace:markTaskRefresh});
      if(download){
        download.dataset.ready=String(downloadReady);
        download.title=downloadReady?'将这组主图按比例命名并保存':'等这组图片全部生成后可下载';
        download.disabled=!downloadReady||download.hasAttribute('data-downloading');
      }
    }
    $('task-list').scrollTop=force?0:scroll;
    syncTaskCards($('rail-items'),result.tasks.map(t=>({id:t.id,html:`<button class="rail-item" data-scroll-task="${t.id}" aria-label="定位 ${taskModes[t.mode]} ${t.id.slice(0,8)}"><img src="${escape(thumbnailUrl(t.images[0]||t.reference||t.inputs?.[0]||t.garment))}" alt="任务缩略图" loading="lazy"><span class="rail-status ${t.status}">${t.hasPendingDownload&&['queued','running'].includes(t.status)?(t.hasPendingSave?'保存中':'下载中'):freePlanningStatus(t)||states[t.status]}</span></button>`})));
  }
  syncTaskClocks();renderSubmissionCard();$('task-list').setAttribute('aria-busy','false');$('history-total').textContent=`共 ${result.total} 个任务`;
  $('history-pagination').hidden=state.pageTotal<=30;$('page-label').textContent=`${Math.floor(state.offset/30)+1} / ${Math.max(1,Math.ceil(state.pageTotal/30))}`;$('previous-page').disabled=state.offset===0;$('next-page').disabled=state.offset+30>=state.pageTotal;
  const active=(result.stats.running||0),queued=result.stats.queued||0;$('queue-status').textContent=active||queued?`${active} 个生成中 · ${queued} 个排队中`:'本地任务队列就绪';
  renderSelection();
}
async function loadTasks(force=false){
  if(['free','detail-page','batch'].includes(state.view))return;const view=state.view;
  const seq=++historySequence;const params=new URLSearchParams({offset:String(state.offset),limit:'30',status:$('status-filter').value,from:state.from,to:state.to,favorite:String(state.view==='favorites'),hidden:String(state.view==='trash')});
  if(view!=='history')params.set('keepWatermarkBatches','true');
  for(const [key,value]of Object.entries(historyBrowser.query()))params.set(key,value);
  try{const result=await api(`/api/tasks?${params}`);applyBalance(result.balance);if(seq!==historySequence||view!==state.view)return;const pageTotal=result.pageTotal??result.total;if(state.offset>0&&state.offset>=pageTotal){state.offset=Math.max(0,Math.floor((pageTotal-1)/30)*30);return loadTasks(true);}historyConnected=true;renderHistory(result,force);await updateSystemPending(result.tasks);$('connection-banner').hidden=true;$('local-status').textContent='本地服务已连接';}
  catch(error){if(seq!==historySequence)return;historyConnected=false;clearTimeout(taskClockTimer);$('connection-banner').textContent='本地服务连接失败。请运行“启动图片创作.cmd”，页面会自动重连。';$('connection-banner').hidden=false;$('local-status').textContent='本地服务未连接';$('task-list').setAttribute('aria-busy','false');}
}
let lastResolutionRefresh=0;
async function poll(){clearTimeout(pollTimer);if(!document.hidden){void pollBackupNotice();try{await resolutionSettings?.poll();if(Date.now()-lastResolutionRefresh>10000&&!settingsBusy&&!state.submitting){lastResolutionRefresh=Date.now();const status=await api('/api/status');if(JSON.stringify(status.settings)!==JSON.stringify(state.settings))applySettings(status.settings);}}catch{}await loadTasks();}pollTimer=setTimeout(poll,2500);}
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(taskClockTimer);else poll();});
function setView(view,load=true,{internal=false,freeHome=false}={}){
  if(!internal&&view!==state.view&&(editorBusy()||freeCreation?.busy||detailEditor?.busy||batchProcessing?.busy))return toast('请等待当前上传或提交完成');
  const special=['free','detail-page','batch'].includes(view);state.view=view;syncTaskClocks();state.offset=0;state.selected.clear();
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
  $('page-title').textContent={all:'图片创作',favorites:'全部收藏',history:'创作记录',trash:'回收站',free:'自由创作','detail-page':'详情页',batch:'图片批量处理'}[view];
  $('workspace').hidden=special;$('mode-tabs').hidden=special;$('workspace').classList.toggle('history-view',view!=='all');
  syncWatermarkMethod();
  updateSummary();
  historyBrowser.setView();
  if(view==='free')void freeCreation.show({home:freeHome});else freeCreation?.hide();
  if(view==='detail-page')void detailEditor.show();else detailEditor?.hide();
  if(view==='batch')void batchProcessing.show();else batchProcessing?.hide();
  $('batch-trash').querySelector('span').textContent=view==='trash'?'恢复记录':'移入回收站';
  if(load&&!special)loadTasks(true);if(sidebarMedia.matches){mobileSidebarOpen=false;renderSidebar();}
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view,true,{freeHome:true}));
const sidebarMedia=matchMedia('(max-width:800px)'),sidebarPreferenceKey='xiaoxiejia-sidebar-collapsed-v1';
let desktopSidebarCollapsed=false,mobileSidebarOpen=false;
try{desktopSidebarCollapsed=localStorage.getItem(sidebarPreferenceKey)==='1';}catch{}
function renderSidebar(){
  const expanded=sidebarMedia.matches?mobileSidebarOpen:!desktopSidebarCollapsed,label=expanded?'收起导航':'展开导航';
  document.body.classList.toggle('sidebar-collapsed',sidebarMedia.matches?expanded:!expanded);
  $('sidebar').inert=!expanded;$('sidebar').setAttribute('aria-hidden',String(!expanded));
  $('toggle-sidebar').setAttribute('aria-expanded',String(expanded));$('toggle-sidebar').setAttribute('aria-label',label);$('toggle-sidebar').title=label;$('sidebar-toggle-label').textContent=label;
}
function setSidebarExpanded(expanded){
  if(sidebarMedia.matches)mobileSidebarOpen=expanded;
  else {desktopSidebarCollapsed=!expanded;try{localStorage.setItem(sidebarPreferenceKey,desktopSidebarCollapsed?'1':'0');}catch{}}
  const focusInside=$('sidebar').contains(document.activeElement);renderSidebar();if(!expanded&&focusInside)$('toggle-sidebar').focus({preventScroll:true});
}
$('toggle-sidebar').onclick=()=>setSidebarExpanded(sidebarMedia.matches?!mobileSidebarOpen:desktopSidebarCollapsed);
$('collapse-sidebar').onclick=()=>setSidebarExpanded(false);
sidebarMedia.addEventListener('change',()=>{mobileSidebarOpen=false;renderSidebar();});
renderSidebar();
$('status-filter').onchange=()=>{state.offset=0;loadTasks(true);};
$('apply-dates').onclick=()=>{const from=$('date-from').value,to=$('date-to').value;if(from&&to&&from>to)return toast('开始日期不能晚于结束日期');state.from=from;state.to=to;state.offset=0;$('date-label').textContent=from||to?`${from?.slice(5)||'最早'} → ${to?.slice(5)||'至今'}`:'日期筛选';$('date-picker').open=false;loadTasks(true);};
$('clear-dates').onclick=()=>{$('date-from').value='';$('date-to').value='';$('apply-dates').click();};
$('previous-page').onclick=()=>{state.offset=Math.max(0,state.offset-30);loadTasks(true);};$('next-page').onclick=()=>{state.offset+=30;loadTasks(true);};
function renderSelection(){
  // Selection is local UI state; toggling it does not replace a focused task card.
  $('task-list').querySelectorAll('[data-task-id]').forEach(card=>{const selected=state.selected.has(card.dataset.taskId);card.classList.toggle('selected',selected);const input=card.querySelector('[data-select]');if(input)input.checked=selected;});
  $('selected-count').textContent=`已选 ${state.selected.size} 项`;$('select-all').checked=state.tasks.length>0&&state.tasks.every(t=>state.selected.has(t.id));$('select-all').indeterminate=state.selected.size>0&&!$('select-all').checked;
}
$('batch-toggle').onclick=()=>{state.batch=!state.batch;if(!state.batch)state.selected.clear();$('batch-bar').hidden=!state.batch;$('batch-toggle').classList.toggle('active',state.batch);renderHistory({tasks:state.tasks,total:state.total,pageTotal:state.pageTotal,stats:{}},true);};
$('select-all').onchange=e=>{state.selected=e.target.checked?new Set(state.tasks.map(t=>t.id)):new Set();renderHistory({tasks:state.tasks,total:state.total,pageTotal:state.pageTotal,stats:{}},false);};
async function downloadTasks(ids,mayPickFolder=ids.some(id=>state.tasks.find(task=>task.id===id)?.mode==='watermark')){return imageDownloads.saveTasks(ids,{mayPickFolder});}
$('batch-download').onclick=async()=>{if(!state.selected.size)return toast('请先选择任务');try{await downloadTasks([...state.selected]);}catch(e){showDownloadError(e);}};
$('batch-trash').onclick=async()=>{const ids=[...state.selected];if(!ids.length)return toast('请先选择任务');const verb=state.view==='trash'?'restore':'hide';if(verb==='hide'&&ids.some(id=>['running','queued'].includes(state.tasks.find(t=>t.id===id)?.status)))return toast('请先取消正在进行的任务');
  try{for(const id of ids)await api(`/api/tasks/${id}/${verb}`,{method:'POST',body:{}});state.selected.clear();await loadTasks();toast(verb==='hide'?'已移入回收站，可在左侧回收站恢复':'已恢复记录');}catch(e){toast(userErrorMessage(e));loadTasks();}
};
$('rail-items').onclick=e=>{const b=e.target.closest('[data-scroll-task]');if(b)$(`task-${b.dataset.scrollTask}`)?.scrollIntoView({behavior:'smooth',block:'start'});};
$('task-list').addEventListener('change',e=>{if(e.target.dataset.select){const id=e.target.dataset.select;if(e.target.checked)state.selected.add(id);else state.selected.delete(id);e.target.closest('.task-card').classList.toggle('selected',e.target.checked);renderSelection();}});
$('task-list').addEventListener('click',async e=>{
  const batchDownload=e.target.closest('[data-watermark-batch-download]');
  if(batchDownload){
    if(batchDownload.disabled)return;
    const ids=[...batchDownload.closest('.watermark-batch').querySelectorAll('.watermark-batch-columns > [data-task-id]')].map(card=>card.dataset.taskId);
    batchDownload.disabled=true;batchDownload.dataset.downloading='';
    try{await downloadTasks(ids);}catch(error){showDownloadError(error);}
    finally{delete batchDownload.dataset.downloading;batchDownload.disabled=batchDownload.dataset.ready!=='true';}
    return;
  }
  const miniButton=e.target.closest('[data-preview-id]');if(miniButton){const owner=miniButton.closest('[data-task-id],[data-preview-task]').dataset;const t=state.tasks.find(t=>t.id===(owner.taskId||owner.previewTask));if(t)viewer.openTask(t,{sourceKey:miniButton.dataset.previewKey});return;}
  const result=e.target.closest('[data-preview-result]');if(result){const t=state.tasks.find(t=>t.id===result.dataset.previewResult);if(t)viewer.openTask(t,{resultIndex:Number(result.dataset.index)});return;}
  const b=e.target.closest('[data-action]');if(!b)return;const task=state.tasks.find(t=>t.id===b.dataset.id),action=b.dataset.action;if(!task)return;
  await runTaskAction(task,action,b);
});
async function runTaskAction(task,action,b){
  b.disabled=true;
  let updated;
  try{
    if(action==='download'){await downloadTasks([task.id],task.mode==='watermark');return;}
    if(action==='open-batch'){
      setView('batch',false);
      if(state.view==='batch')viewer.close();
      return;
    }
    if(action==='edit'){
      if(editorBusy())return toast('请等待当前上传或提交完成后再载入历史任务');
      if(task.mode==='free'){setView('free',false);await freeCreation.restoreTask(task);viewer.close();return;}
      if(task.mode==='watermark')watermarkBatchSelected=false;
      setView('all',false);setMode(task.mode);state.garment=task.garment;state.details=[...task.details];state.references=task.reference?[task.reference]:[];state.scenePerson=task.person||null;state.modelAsset=task.model||null;state.referenceMode=task.request.referenceMode==='auto-design'?'auto-design':'upload';state.autoDesignOptions={...DEFAULT_AUTO_DESIGN_OPTIONS,...task.request.autoDesignOptions};
      if(task.mode==='watermark'){state.watermark=task.watermark;state.watermarkRatios=[task.request.ratio];state.watermarkSourceId=task.request.watermarkSourceId||null;}
      if(task.mode==='series'){state.seriesLegacy=!task.request.seriesPlan;state.seriesStrategy=task.request.seriesStrategy||'';renderModeOptions(task.request.seriesPlan);}
      for(const [id,key]of [['prompt','prompt'],['quality','quality'],['ratio','ratio'],['resolution','resolution'],['count','count']])$(id).value=String(task.request[key]);
      for(const [id,key]of [['garment-type','garmentType'],['gender','gender'],['age','age'],['people','people'],['focus','focus'],['scene-action','sceneAction']])if($(id))$(id).value=task.request.attributes?.[key]??initialFields[id]??$(id).options[0].value;
      syncSeriesCount();
      {const item=promptItems()[0];if(item)state.promptEntries.set(item.key,{status:'succeeded',prompt:task.request.imagePrompt||'',restored:true});}
      state.promptSelection=task.reference?.id||'garment';state.creationEditing=false;
      if(typeof task.request.creationPrompt==='string'){const item=creationPromptItem();if(item)state.creationDrafts.set(promptDraftKey(item.request),{text:task.request.creationPrompt,edited:true});}
      renderAssets();updateSummary();scheduleAnalysis();viewer.close();if(innerWidth<=800)document.querySelector('.editor').scrollIntoView({behavior:'smooth'});toast('已载入原始图片与参数；生成时将使用当前接口设置');return;
    }
    if(action==='regenerate'){
      let resolution=task.request.resolution;
      if(task.mode==='watermark'){
        const resolutions=watermarkResolutions(imageCapabilities(state.settings));
        if(!resolutions.some(([value])=>value===resolution))resolution=resolutions.some(([value])=>value==='2K')?'2K':'1K';
      }
      const message=hasPendingFreePlan(task)?'将使用相同图片和创作参数，以当前接口设置创建新任务，后台重新解析后生成。可能再次产生文字解析和图片生成费用。':resolution!==task.request.resolution?`将沿用原图片和比例，按当前接口改用 ${resolution} 分辨率重新生成。此操作会再次调用图片生成接口。`:'将使用相同图片和创作参数，以当前接口设置创建一个新任务。此操作会再次调用图片生成接口。';
      if(!await confirmAction('重新生成',message,'重新生成'))return;
      if(editorBusy()||settingsBusy)return toast('请等待当前接口操作或任务提交完成');
      const r={...task.request,resolution,referenceIds:task.request.referenceId?[task.request.referenceId]:[],imagePrompts:{[task.request.referenceId||'garment']:task.request.imagePrompt||''}};delete r.provider;delete r.referenceId;
      if(typeof task.request.creationPrompt==='string')r.creationPrompts={[task.request.referenceId||'garment']:task.request.creationPrompt};
      state.submitting=true;updateSummary();try{const result=await submitRequest(r,{retryFreePlanning:hasPendingFreePlan(task)&&task.request.freePlanningAttempted===true});if(result.cancelled)return;toast('已创建新的生成任务');}finally{state.submitting=false;updateSummary();}
    }else if(action==='retry'){
      if(task.hasPendingDownload){
        updated=await api(`/api/tasks/${task.id}/retry`,{method:'POST',body:{downloadOnly:true}});toast(task.hasPendingSave?'正在使用已生成结果补保存图片':'正在补下载原图，不会重新生图');
      }else{
        if(hasPendingFreePlan(task)&&task.request.freePlanningAttempted&&!await confirmAction('重新解析自由创作','上次需求解析失败或中断，尚未请求生成图片。继续会重新调用文字或识图接口，可能再次收费。','重新解析'))return;
        if(task.attempts>0&&!await confirmAction('重试缺失图片',`已完成 ${task.images.length}/${task.request.count} 张，仅补生成缺失部分。生图备用按当前设置重新匹配。\n上次请求可能已在服务商处完成或计费，请先核对结果，确认后再重试。`,'已核对，重试'))return;
        updated=await api(`/api/tasks/${task.id}/retry`,{method:'POST',body:{acknowledge:true}});toast('任务已重新排队');
      }
    }else if(action==='cancel'){
      if(task.status==='running'&&!await confirmAction('取消本地等待','已发送的请求可能仍会在服务商处完成并计费，取消只会停止本地等待及后续图片请求。','取消任务'))return;
      updated=await api(`/api/tasks/${task.id}/cancel`,{method:'POST',body:{}});
    }else if(action==='favorite')updated=await api(`/api/tasks/${task.id}/favorite`,{method:'POST',body:{value:!task.favorite}});
    else if(action==='hide'||action==='restore'){
      await api(`/api/tasks/${task.id}/${action}`,{method:'POST',body:{}});viewer.close();toast(action==='hide'?'记录已移入回收站':'记录已恢复',action==='hide'?async()=>{await api(`/api/tasks/${task.id}/restore`,{method:'POST',body:{}});await loadTasks();}:undefined);
    }
    if(updated)viewer.updateTasks([updated]);
    await loadTasks();
  }catch(error){if(action==='download')showDownloadError(error);else toast(userErrorMessage(error));}finally{b.disabled=false;}
}
let settingsBusy=false,editingProfileId=null,settingsSuspended=false,preservedSettingsCloses=0;
const settingsDrafts=new Map(),NEW_PROFILE='__new__';
function profileOptions(selected){return state.settings.profiles.map(p=>`<option value="${escape(p.id)}" ${p.id===selected?'selected':''}>${escape(p.name)}${p.id===state.settings.activeProfileId?' · 当前使用':''}</option>`).join('');}
function applySettings(settings){const previous=state.settings;state.settings=settings;if(!previous||previous.activeProfileId!==settings.activeProfileId||previous.model!==settings.model||previous.imageProtocol!==settings.imageProtocol)restoreGenerationParameters();freeCreation?.settingsChanged();detailEditor?.settingsChanged();batchProcessing?.settingsChanged();$('connection-dot').classList.toggle('ready',settings.hasKey);$('model-name').textContent=/^gpt-image-2\.5/i.test(settings.model)?'GPT Image 2.5':settings.model;$('model-name').title=settings.model;$('model-price').textContent=`¥${formatCents(settings.priceCents??0)}/张`;$('data-path').textContent=settings.dataDir;$('local-status').textContent='本地服务已连接';$('active-profile').innerHTML=profileOptions(settings.activeProfileId);$('active-profile').title=`当前生成接口：${settings.name}`;$('active-profile').disabled=settingsBusy;updateSummary();}
function settingsDraft(){return {name:$('setting-name').value,baseUrl:$('setting-base').value,model:$('setting-model').value,priceText:$('setting-price').value,imageProtocol:$('setting-protocol').value,promptModel:$('setting-prompt-model').value,autoPrompt:$('setting-auto-prompt').checked,concurrency:Number($('setting-concurrency').value),timeout:Number($('setting-timeout').value),editFormat:$('setting-format').value,apiKey:$('setting-key').value,clearKey:$('clear-key').checked,resolutionSupport:resolutionSettings?.support()||{}};}
function updateProfileStatus(){const active=state.settings.profiles.find(p=>p.id===state.settings.activeProfileId);$('profile-status').textContent=editingProfileId===NEW_PROFILE?'新增配置保存后会设为当前接口。':`当前使用：${active.name}。编辑其他配置不会切换接口。${state.settings.profiles.length===1?' 至少保留一套接口，可清除不用的密钥。':''}`;$('activate-profile').disabled=settingsBusy||editingProfileId===NEW_PROFILE||editingProfileId===active.id;$('delete-profile').hidden=editingProfileId===NEW_PROFILE;$('delete-profile').disabled=settingsBusy||editingProfileId===NEW_PROFILE||state.settings.profiles.length===1;}
function showSettingsProfile(id){editingProfileId=id;const s=settingsDrafts.get(id)||state.settings.profiles.find(p=>p.id===id)||{name:'',baseUrl:'https://api.openai.com/v1',model:'gpt-image-2.5-sunburst',priceCents:0,imageProtocol:'auto',promptModel:'gpt-5.6-luna',autoPrompt:false,timeout:600,editFormat:'multipart',hasKey:false};$('setting-profile').innerHTML=profileOptions(id)+(settingsDrafts.has(NEW_PROFILE)||id===NEW_PROFILE?`<option value="${NEW_PROFILE}" ${id===NEW_PROFILE?'selected':''}>新增接口（未保存）</option>`:'');for(const [field,key]of [['name','name'],['base','baseUrl'],['model','model'],['prompt-model','promptModel'],['timeout','timeout'],['format','editFormat']])$('setting-'+field).value=s[key];$('setting-price').value=s.priceText??formatCents(s.priceCents??0);$('setting-protocol').value=s.imageProtocol||'auto';$('setting-concurrency').value=String(s.concurrency??state.settings.concurrency);$('setting-auto-prompt').checked=s.autoPrompt;$('setting-key').value=s.apiKey||'';const saved=state.settings.profiles.find(p=>p.id===id);$('setting-key').placeholder=saved?.hasKey?'已保存密钥，留空保留':'填写服务商的 API Key';$('key-hint').textContent=saved?.hasKey?'此接口密钥已配置；留空保留，输入新值可替换':'密钥仅保存在本机，不会显示在历史记录中';$('clear-key').checked=s.clearKey===true;updateProfileStatus();resolutionSettings?.show(s);updateSettingsProtocol();}
function updateSettingsProtocol(){
  const protocol=resolveImageProtocol({imageProtocol:$('setting-protocol').value||'auto',model:$('setting-model').value});
  $('setting-protocol-hint').textContent=`${$('setting-protocol').value==='auto'?'已识别':'当前选择'}：${{openai:'OpenAI Images（GPT）',gemini:'Gemini（Banana）',grok:'xAI Images（Grok）'}[protocol]}。服务商需支持对应的生图协议。`;
  $('setting-base-hint').textContent=protocol==='gemini'?'填写服务商根地址或 /v1beta 地址；Gemini 请求路径会自动补齐。':protocol==='grok'?'填写服务商根地址或 /v1 地址；Grok 请求路径会自动补齐。':'填写 API 基础地址，通常以 /v1 结尾；按此地址调用图片编辑接口。';
  $('setting-format').disabled=settingsBusy||protocol!=='openai';
  resolutionSettings?.update();
}
function discardSettingsDrafts(){settingsSuspended=false;$('setting-key').value='';settingsDrafts.clear();}
function openSettings({resume=false}={}){if(!state.settings)return toast('本地服务尚未连接');if(settingsBusy||planningSettings?.busy||backupSettings?.busy||storageSettings?.busy||state.submitting||batchProcessing?.busy||watermarkBatch?.busy)return toast('请等待当前接口操作或任务提交完成');if($('settings-dialog').open)return true;const restoring=resume&&settingsSuspended;if(restoring)showSettingsProfile(editingProfileId);else {settingsDrafts.clear();showSettingsProfile(state.settings.activeProfileId);$('settings-feedback').textContent='';if(!resume)planningSettings?.discardDraft();}settingsSuspended=false;$('settings-dialog').showModal();if(!restoring)$('settings-dialog').querySelector('.settings-body').scrollTop=0;return true;}
function suspendSettings(){
  settingsDrafts.set(editingProfileId,settingsDraft());
  settingsSuspended=true;preservedSettingsCloses++;
  $('settings-dialog').close();
}
function setSettingsBusy(value){settingsBusy=value;for(const node of $('settings-form').querySelectorAll('button,input,select'))node.disabled=value;updateProfileStatus();updateSettingsProtocol();freeCreation?.settingsChanged();detailEditor?.settingsChanged();batchProcessing?.settingsChanged();updateSummary();renderAnalysis();if(!value)scheduleAnalysis();}
function settingsFeedback(message,success=false){$('settings-feedback').textContent=message;$('settings-feedback').classList.toggle('success',success);}
async function switchProfile(id){const result=await api('/api/settings',{method:'POST',body:{action:'switchProfile',profileId:id}});applySettings(result);scheduleAnalysis();return result;}
storageSettings=createStorageSettings({dialog:$('storage-dialog'),api,applySettings,toast,getBusy:()=>settingsBusy||state.submitting||freeCreation?.busy||detailEditor?.busy||batchProcessing?.busy||watermarkBatch?.busy});
const apiSettingsBusy=()=>settingsBusy||storageSettings?.busy||editorBusy()||freeCreation?.busy||detailEditor?.busy||batchProcessing?.busy;
planningSettings=createPlanningSettings({
  api,toast,onSettings:applySettings,onClose:discardSettingsDrafts,
  onGeneration:()=>{if(planningSettings.suspend())openSettings({resume:true});},
  onBackup:()=>{if(backupSettings.canOpen&&planningSettings.suspend())backupSettings.open();},
  getBusy:()=>apiSettingsBusy()||backupSettings?.busy
});
backupSettings=createBackupSettings({
  api,toast,getSettings:()=>state.settings,onSettings:applySettings,
  onGeneration:()=>openSettings({resume:true}),
  onPlanning:()=>void planningSettings.open({resume:true}),
  onClose:()=>{discardSettingsDrafts();planningSettings.discardDraft();},
  getBusy:()=>apiSettingsBusy()||planningSettings.busy
});
$('settings-dialog').classList.add('api-settings-dialog');
const settingsHeader=$('settings-dialog').querySelector('.dialog-header');settingsHeader.classList.add('api-settings-header');
const settingsSwitch=document.createElement('div');settingsSwitch.className='api-settings-switch';settingsSwitch.setAttribute('role','group');settingsSwitch.setAttribute('aria-label','接口类型');settingsSwitch.innerHTML='<button type="button" aria-pressed="true">生图接口</button><button type="button" id="settings-open-planning" aria-pressed="false">解析接口</button><button type="button" id="settings-open-backup" aria-pressed="false">备用接口</button>';settingsHeader.append(settingsSwitch);
const planningSwitch=$('settings-open-planning');
planningSwitch.onclick=()=>{if(!$('settings-dialog').open)return;if(settingsBusy||!planningSettings.canOpen)return toast('请等待当前接口操作或任务提交完成');suspendSettings();void planningSettings.open({resume:true});};
$('settings-open-backup').onclick=()=>{
  if(!$('settings-dialog').open)return;
  if(!backupSettings.canOpen)return toast('请等待当前接口操作或任务提交完成');
  suspendSettings();backupSettings.open();
};
document.addEventListener('click',e=>{if(e.target.closest('[data-open-settings]'))openSettings();if(e.target.closest('[data-open-storage]'))void storageSettings.open();});
$('settings-dialog').addEventListener('cancel',e=>{if(settingsBusy)e.preventDefault();});
$('settings-dialog').addEventListener('close',()=>{if(preservedSettingsCloses){preservedSettingsCloses--;return;}discardSettingsDrafts();planningSettings.discardDraft();});
$('setting-profile').onchange=()=>{settingsDrafts.set(editingProfileId,settingsDraft());showSettingsProfile($('setting-profile').value);settingsFeedback('');};
$('add-profile').onclick=()=>{settingsDrafts.set(editingProfileId,settingsDraft());showSettingsProfile(NEW_PROFILE);$('setting-name').focus();settingsFeedback('');};
$('delete-profile').onclick=async()=>{
  if(settingsBusy||state.settings.profiles.length===1)return;
  const profile=state.settings.profiles.find(p=>p.id===editingProfileId);if(!profile)return;
  const next=state.settings.profiles.find(p=>p.id!==profile.id),active=profile.id===state.settings.activeProfileId;
  const message=`删除「${profile.name}」及其保存的密钥？${active?`\n删除后使用「${next.name}」。`:''}\n图片和历史记录保留；原任务将无法补图重试，可使用当前接口重新生成。`;
  settingsDrafts.set(editingProfileId,settingsDraft());setSettingsBusy(true);
  try{
    if(!await confirmAction('删除接口',message,'删除接口'))return;
    settingsFeedback('正在删除接口…');
    const result=await api('/api/settings',{method:'POST',body:{action:'deleteProfile',profileId:profile.id}});
    settingsDrafts.delete(profile.id);applySettings(result);showSettingsProfile(result.activeProfileId);
    settingsFeedback(`已删除「${profile.name}」${active?`，当前使用「${result.name}」`:''}。`,true);
  }catch(error){settingsFeedback(userErrorMessage(error));}finally{setSettingsBusy(false);}
};
$('activate-profile').onclick=async()=>{if(settingsBusy)return;setSettingsBusy(true);settingsFeedback('正在切换接口…');try{await switchProfile(editingProfileId);$('setting-profile').innerHTML=profileOptions(editingProfileId)+(settingsDrafts.has(NEW_PROFILE)?`<option value="${NEW_PROFILE}">新增接口（未保存）</option>`:'');settingsFeedback('已切换接口。表单中的编辑仍需点击“保存设置”。',true);}catch(error){settingsFeedback(userErrorMessage(error));}finally{setSettingsBusy(false);}};
document.addEventListener('change',async event=>{
  const select=event.target;if(!select.matches('#active-profile,[data-generation-profile]'))return;
  if(settingsBusy||state.submitting||freeCreation?.busy||detailEditor?.busy||watermarkBatch?.busy){select.value=state.settings.activeProfileId;return toast('请等待当前上传、接口操作或任务提交完成');}
  const id=select.value;if(id===state.settings.activeProfileId)return;
  setSettingsBusy(true);try{const result=await switchProfile(id);toast(`已切换到 ${result.name}`);}catch(error){$('active-profile').value=state.settings.activeProfileId;syncGenerationProfiles();toast(userErrorMessage(error));}finally{setSettingsBusy(false);}
});
async function saveSettings(){const creating=editingProfileId===NEW_PROFILE,{priceText,...draft}=settingsDraft(),config={...draft,priceCents:parseCents(priceText),...(creating?{action:'createProfile'}:{profileId:editingProfileId})};const result=await api('/api/settings',{method:'POST',body:config});applySettings(result);settingsDrafts.delete(editingProfileId);showSettingsProfile(creating?result.activeProfileId:editingProfileId);scheduleAnalysis();return result;}
$('settings-form').onsubmit=async e=>{e.preventDefault();if(settingsBusy)return;setSettingsBusy(true);try{const result=await saveSettings();$('settings-dialog').close();toast(editingProfileId===result.activeProfileId?'接口设置已保存':`接口设置已保存；当前使用 ${result.name}`);lastHistory='';await loadTasks();}catch(error){settingsFeedback(userErrorMessage(error));}finally{setSettingsBusy(false);}};
resolutionSettings=createResolutionSettings({dialog:$('settings-dialog'),api,getDraft:settingsDraft,getProfile:()=>state.settings.profiles.find(p=>p.id===editingProfileId),saveSettings,applySettings,confirmAction,setBusy:setSettingsBusy,isBusy:()=>settingsBusy});
$('test-connection').onclick=async()=>{if(settingsBusy||!$('settings-form').reportValidity())return;setSettingsBusy(true);settingsFeedback('正在保存接口并测试连接…');try{await saveSettings({includeOutput:false});const result=await api('/api/settings/test',{method:'POST',body:{profileId:editingProfileId}});settingsFeedback(result.message,true);}catch(error){settingsFeedback(userErrorMessage(error));}finally{setSettingsBusy(false);}};
// Parameter selectors and server validation share the current model capabilities.
$('setting-protocol').innerHTML=IMAGE_PROTOCOL_OPTIONS.map(([value,label])=>`<option value="${value}">${escape(label)}</option>`).join('');
$('setting-protocol').onchange=updateSettingsProtocol;
for(const event of ['input','change'])$('setting-model').addEventListener(event,updateSettingsProtocol);
restoreGenerationParameters();
$('quality').addEventListener('change',()=>{rememberGenerationParameters();updateSummary();});
$('ratio').addEventListener('change',()=>{if(resolveImageProtocol(state.settings||{})==='openai'){if($('ratio').value==='auto')$('resolution').value='auto';else if($('resolution').value==='auto')$('resolution').value='2K';}rememberGenerationParameters();updateSummary();});
$('resolution').addEventListener('change',()=>{if(resolveImageProtocol(state.settings||{})==='openai'){if($('resolution').value==='auto')$('ratio').value='auto';else if($('ratio').value==='auto')$('ratio').value='3:4';}rememberGenerationParameters();updateSummary();});
let analysisRevision=0,analysisTimer;
function promptItems(){if(manualPromptMode())return [];const references=effectiveReferences();if(!state.garment||dualScene()&&(!state.scenePerson||!references.length)||plannedSeries()&&(references.length!==1||!Number($('count').value)))return [];const base={mode:state.mode,garmentId:state.garment.id,detailIds:state.details.map(a=>a.id),...modelFields(),...autoFields(),...sceneSources(),...seriesFields(),attributes:editorAttributes()};return (references.length?references:[null]).map((ref,i)=>({id:ref?.id||'garment',label:ref?`${dualScene()?'背景':'参考图'} ${i+1}`:autoDesign()?'自动设计':'服装主图',request:{...base,referenceId:ref?.id||null},key:JSON.stringify([base,ref?.id||null,state.settings?.activeProfileId,state.settings?.baseUrl,state.settings?.promptModel])}));}
function selectedPromptItem(){const items=promptItems();return items.find(item=>item.id===state.promptSelection)||items[0];}
function creationPromptItem(){
  return watermarkMode()?{id:'garment',request:{mode:'watermark',watermarkBatch:watermarkBatchSelected}}:selectedPromptItem();
}
function creationContextRequest(){return {mode:state.mode,garmentId:state.garment?.id,detailIds:state.details.map(asset=>asset.id),referenceId:effectiveReferences()[0]?.id,...modelFields(),...autoFields(),...sceneSources(),...seriesFields(),attributes:editorAttributes()};}
function creationDraft(item){return state.creationDrafts.get(promptDraftKey(item.request))||creationPromptPreferences.read(item.request)||{text:creationTemplate(item.request,state.modeSpecs[item.request.mode]?.instruction),edited:false};}
function creationText(item){const draft=creationDraft(item);if(draft.missing?.length)throw new Error(`已保存的提示词缺少${draft.missing.join('、')}，请补充图片或编辑提示词后保存。`);if(item.request.mode==='watermark'&&!draft.text.trim())throw new Error('请填写水印提示词，或点击重填恢复默认');return draft.text;}
function creationPromptStatus(draft){return draft.missing?.length?`提示词缺少${draft.missing.join('、')}，请补充图片或编辑后保存。`:state.creationEditing?'编辑中 · 点击保存后持续复用':draft.saved?'已保存 · 本模式持续复用':draft.edited?'尚未保存 · 点击编辑后保存，可持续复用':null;}
const promptExpansionKey='xiaoxiejia:creation-prompt-expanded:v1';
let promptSectionExpanded=false;
try{promptSectionExpanded=sessionStorage.getItem(promptExpansionKey)==='1';}catch{/* The section still works without browser storage. */}
$('creation-prompt-section').open=promptSectionExpanded;
function rememberPromptExpansion(){promptSectionExpanded=$('creation-prompt-section').open;try{sessionStorage.setItem(promptExpansionKey,promptSectionExpanded?'1':'0');}catch{/* Keep the current expansion state in this window. */}}
$('creation-prompt-section').addEventListener('toggle',rememberPromptExpansion);
function updatePromptEditorSummary(){
  const supplement=$('prompt').value.trim(),direct=state.mode==='prompt',item=creationPromptItem(),draft=item?creationDraft(item):null;
  const status=direct?(supplement?`已填写 ${supplement.length} 字`:'填写图片修改要求'):draft?.missing?.length?'请补全图片引用':draft?.saved?'已保存':draft?.edited?'有未保存修改':watermarkMode()?'默认提示词 · 可编辑':item?'按图片角色预填':'可添加补充描述';
  $('prompt-editor-summary').textContent=status+(!direct&&supplement?` · 补充 ${supplement.length} 字`:'');
}
function expandPromptEditor({focusPrompt=false}={}){
  $('creation-prompt-section').open=true;rememberPromptExpansion();
  renderCreationPrompt();
  const target=focusPrompt||state.mode==='prompt'?'prompt':state.creationEditing?'creation-prompt-text':$('creation-prompt-edit').disabled?'prompt':'creation-prompt-edit';
  $(target).focus();
}
$('prompt').addEventListener('input',updatePromptEditorSummary);
$('prompt').addEventListener('invalid',event=>{event.preventDefault();expandPromptEditor({focusPrompt:true});});
function renderCreationPrompt(){
  const direct=state.mode==='prompt';$('creation-template-panel').hidden=direct;
  $('prompt-description-label').textContent=direct?'图片修改提示词':'补充描述（仅本次）';
  updatePromptEditorSummary();
  if(direct){$('creation-prompt-preview').hidden=true;$('creation-prompt-text').hidden=true;$('creation-prompt-state').hidden=true;updateUploadControls();return;}
  $('creation-prompt-state').hidden=false;
  const items=promptItems(),item=creationPromptItem();if(item)state.promptSelection=item.id;
  $('creation-prompt-select').innerHTML=items.map(entry=>`<option value="${entry.id}">${entry.label}</option>`).join('');$('creation-prompt-select').value=state.promptSelection;$('creation-prompt-select').hidden=items.length<2;
  const request=item?.request||creationContextRequest(),saved=creationPromptPreferences.read(request),draft=item?creationDraft(item):saved||{text:'',edited:false},initial=item?creationTemplate(item.request,state.modeSpecs[state.mode]?.instruction):'';
  const assets=editorAssets(),images=item?inputImages(item.request):[];
  const chunks=draft.text.split(/(@图\d+)/g);
  $('creation-prompt-preview').innerHTML=draft.text?chunks.map(chunk=>{const number=/^@图(\d+)$/.exec(chunk);if(!number)return escape(chunk);const image=images.find(image=>image.number===Number(number[1])),asset=assets.find(asset=>asset.id===image?.id);return asset?`<button type="button" class="prompt-image-mention ${image.role}" data-prompt-image="${asset.id}" title="${escape(asset.name)}"><img src="${asset.url}" alt=""><span>图${image.number}</span><span class="sr-only"> · ${image.role==='reference'?(dualScene()?'背景参考图':'参考图'):image.role==='person'?'人物参考图':image.role==='model'?'模特图':image.role==='detail'?'细节图':'服装主图'} · ${escape(asset.name)}</span></button>`:escape(chunk);}).join(''):`<span class="prompt-placeholder">${item&&initial?'提示词已清除，可重填或直接编辑。':state.garment?'<button type="button" class="text-button gold prompt-upload" data-upload="reference">上传本地参考图</button>，自动填入图片角色提示词。':'上传服装与参考图后，自动填入创作提示词。'}</span>`;
  $('creation-prompt-text').value=draft.text;$('creation-prompt-text').hidden=!state.creationEditing;$('creation-prompt-preview').hidden=state.creationEditing;
  $('creation-prompt-edit').textContent=state.creationEditing?'保存':'编辑';$('creation-prompt-edit').disabled=!item;
  $('creation-prompt-clear').hidden=watermarkMode();$('creation-prompt-clear').disabled=!draft.text;$('creation-prompt-reset').disabled=!saved&&(!initial||draft.text===initial);
  $('creation-prompt-state').textContent=creationPromptStatus(draft)||(watermarkMode()?'单次和批量共用已保存的提示词':dualScene()&&!state.scenePerson?'请先上传人物参考图，再选择背景参考图。':item?(initial?'按图片角色预填 · 无需识图调用':'等待参考图'):'按图片角色自动预填');
  updateUploadControls();
}
$('creation-prompt-select').onchange=()=>{state.promptSelection=$('creation-prompt-select').value;state.creationEditing=false;renderCreationPrompt();renderAnalysis();};
$('creation-prompt-edit').onclick=()=>{const item=creationPromptItem();if(!item)return;if(state.creationEditing){try{const text=$('creation-prompt-text').value;if(!creationPromptPreferences.save(item.request,text))throw new Error('未能保存提示词，请保留当前文字，并检查浏览器是否允许本地存储。');const key=promptDraftKey(item.request);if(watermarkMode())state.creationDrafts.delete(key);else state.creationDrafts.set(key,{text,edited:true,saved:true});state.creationEditing=false;toast('提示词已保存，本模式后续持续复用');}catch(error){return toast(userErrorMessage(error));}}else state.creationEditing=true;renderCreationPrompt();updateSummary();if(state.creationEditing)$('creation-prompt-text').focus();};
$('creation-prompt-text').oninput=()=>{const item=creationPromptItem(),text=$('creation-prompt-text').value,draft={text,edited:true,missing:[...new Set([...text.matchAll(/【缺少([^】]+)】/g)].map(match=>match[1]))]};if(item)state.creationDrafts.set(promptDraftKey(item.request),draft);$('creation-prompt-state').textContent=creationPromptStatus(draft);$('creation-prompt-clear').disabled=!text;$('creation-prompt-reset').disabled=false;updatePromptEditorSummary();};
$('creation-prompt-clear').onclick=()=>{const item=selectedPromptItem(),request=item?.request||creationContextRequest();try{if(!creationPromptPreferences.save(request,''))throw new Error('未能保存清除结果，请检查浏览器是否允许本地存储。');if(item)state.creationDrafts.set(promptDraftKey(request),{text:'',edited:true,saved:true});state.creationEditing=false;renderCreationPrompt();updateSummary();}catch(error){toast(userErrorMessage(error));}};
$('creation-prompt-reset').onclick=()=>{const item=creationPromptItem(),request=item?.request||creationContextRequest();if(!creationPromptPreferences.reset(request))return toast('未能重填提示词，请检查浏览器是否允许本地存储。');if(item)state.creationDrafts.delete(promptDraftKey(request));state.creationEditing=false;renderCreationPrompt();updateSummary();};
$('creation-prompt-preview').onclick=e=>{
  const mention=e.target.closest('[data-prompt-image]');if(!mention)return;const asset=editorAssets().find(asset=>asset.id===mention.dataset.promptImage);if(!asset)return;
  openPreview([asset]);
};
function renderAnalysis(){
  const items=promptItems(),item=selectedPromptItem();if(item)state.promptSelection=item.id;
  $('auto-prompt-select').innerHTML=items.map(item=>`<option value="${item.id}">${item.label}</option>`).join('');$('auto-prompt-select').value=state.promptSelection;$('auto-prompt-select').hidden=items.length<2;
  const entry=item?state.promptEntries.get(item.key):null;
  $('auto-prompt-text').value=entry?.prompt||'';$('auto-prompt-text').hidden=!entry?.prompt;$('auto-prompt-text').disabled=entry?.status==='running';
  $('auto-prompt-refresh').disabled=autoDesign()||usesSeriesPlanning()||settingsBusy||!item||state.uploading||state.analysing||!state.settings?.hasKey;
  $('auto-prompt-status').textContent=!item?'可选：识别实际服装细节，补充到下方创作提示词。':entry?.status==='running'?'正在识别图片并生成提示词…':entry?.status==='succeeded'?(entry.edited?'已手动修改，此文字仅用于当前图片任务。':entry.restored?'已载入任务保存的识图补充，可继续编辑。':'提示词已生成，可直接修改；每张参考图分别使用。'):userErrorMessage(entry?.error)||(!state.settings?.autoPrompt?'模板已自动预填；如需识图补充，可配置密钥后点击重新识图。':!state.settings?.hasKey?'保存 API Key 后自动识图；识图模型可在高级选项中修改。':'等待识图…');
}
function scheduleAnalysis(){analysisRevision++;clearTimeout(analysisTimer);renderCreationPrompt();renderAnalysis();if(manualPromptMode()||usesSeriesPlanning())return;analysisTimer=setTimeout(()=>runAnalysis(),600);}
async function runAnalysis(forceId=null){
  if(manualPromptMode()||autoDesign()||usesSeriesPlanning()||settingsBusy||state.analysing||state.uploading)return;if(!state.garment||!state.settings?.hasKey||!forceId&&!state.settings.autoPrompt){renderAnalysis();return;}
  const revision=analysisRevision,profileId=state.settings.activeProfileId,items=forceId?promptItems().filter(item=>item.id===forceId):promptItems();state.analysing=true;updateSummary();
  try{for(const item of items){if(revision!==analysisRevision)break;const old=state.promptEntries.get(item.key);const force=item.id===forceId;if(old&&!force)continue;
    const pending={...old,status:'running'};state.promptEntries.set(item.key,pending);renderAnalysis();
    try{const result=await api('/api/prompts',{method:'POST',body:{...item.request,profileId,force},timeout:100000});if(state.promptEntries.get(item.key)===pending)state.promptEntries.set(item.key,{...result,edited:false});}catch(error){if(state.promptEntries.get(item.key)===pending)state.promptEntries.set(item.key,{status:'failed',prompt:'',error:userErrorMessage(error)});}
    if(revision===analysisRevision)renderAnalysis();
  }}finally{state.analysing=false;updateSummary();if(revision!==analysisRevision)scheduleAnalysis();else renderAnalysis();}
}
$('auto-prompt-select').onchange=()=>{state.promptSelection=$('auto-prompt-select').value;state.creationEditing=false;renderAnalysis();renderCreationPrompt();};
$('auto-prompt-text').oninput=()=>{const item=selectedPromptItem();if(!item)return;const old=state.promptEntries.get(item.key)||{};state.promptEntries.set(item.key,{...old,status:'succeeded',prompt:$('auto-prompt-text').value,edited:true});$('auto-prompt-status').textContent='已手动修改，此文字仅用于当前图片任务。';};
$('auto-prompt-refresh').onclick=async()=>{const item=selectedPromptItem();if(!item)return;const old=state.promptEntries.get(item.key);if(old&&!await confirmAction('重新识图','会再次调用识图文本模型，并替换这张图片当前的提示词。','重新识图'))return;analysisRevision++;await runAnalysis(item.id);};
document.querySelector('.editor').addEventListener('change',e=>{if(['garment-type','gender','age',...modeFields].includes(e.target.id)){if(e.target.id==='scene-action')renderAssets();updateSummary();scheduleAnalysis();}});
initialFields=Object.fromEntries(commonFields.map(id=>[id,$(id).value]));
freeCreation=createFreeCreation({openLibrary:onSelect=>openSystemReferences({onSelect}),root:$('free-workspace'),api,toast,icon,escape,getSettings:()=>state.settings,getSettingsBusy:()=>settingsBusy,openPreview,openTaskPreview:(task,options)=>viewer.openTask(task,options),confirmAction,onTaskAction:runTaskAction,onTasks:result=>{applyBalance(result.balance);viewer.updateTasks(result.tasks);},openSettings,onDownload:handleAssetDownload});
detailEditor=createDetailEditor({root:$('detail-workspace'),api,toast,icon,escape,getSettings:()=>state.settings,getSettingsBusy:()=>settingsBusy||storageSettings?.busy,openPreview,confirmAction,downloads:imageDownloads,onTasks:result=>{applyBalance(result.balance);viewer.updateTasks(result.tasks);}});
batchProcessing=createBatchProcessing({root:$('batch-workspace'),api,toast,icon,escape,getSettings:()=>state.settings,getSettingsBusy:()=>settingsBusy||storageSettings?.busy,openPreview,openComparison,confirmAction,openSettings,onTasks:result=>{applyBalance(result.balance);viewer.updateTasks(result.tasks);}});
watermarkBatch=createWatermarkBatch({
  $,api,escape,icon,confirmAction,openPreview,openComparison,onBusy:updateSummary,onBalance:applyBalance,
  getBusy:()=>state.uploading||state.submitting||settingsBusy||watermarkLibraryBusy||storageSettings?.busy,
  getCreationPrompt:()=>creationText(creationPromptItem()),
  getConfig:()=>({profileId:state.settings?.activeProfileId,hasKey:state.settings?.hasKey,quality:$('quality').value,resolution:$('resolution').value,prompt:$('prompt').value,ratios:watermarkBatchRatios})
});
setMode('change');
creationControls=createCreationControls({onChange:updateSummary,getPrice:()=>`¥${formatCents(state.settings?.priceCents||0)}/张`});
setView('free',false,{internal:true,freeHome:true});
try{const status=await api('/api/status');state.modeSpecs=status.modes;applySettings(status.settings);applyBalance(status.balance);renderCreationPrompt();renderAnalysis();}catch(error){toast('请启动本地服务后再使用');}
void pollBackupNotice();await loadTasks(true);pollTimer=setTimeout(poll,2500);
