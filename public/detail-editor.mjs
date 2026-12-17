import { userErrorMessage } from './error-messages.mjs';
import { uploadImage } from './image-upload.mjs';
import {imageCapabilities,resolveProtocolSize} from './image-protocol.mjs';
import {generationPreferences} from './generation-preferences.mjs';
import {createImageDownloads} from './image-downloads.mjs';
import {newDetail,normalizeDetail,detailModule,detailId,detailDimensions,validateDetailSize,imageRect,addDetailAsset,importDetailJob,duplicateDetailModule,DETAIL_SHAPES,DETAIL_SLOT_TYPES,addDetailSlot,moveDetailElement,validateDetailExport,detailImagePath} from './detail-model.mjs';

const clone=value=>JSON.parse(JSON.stringify(value));
const statuses={queued:'排队中',running:'生成中',failed:'生成失败',interrupted:'已中断',canceled:'已取消',succeeded:'已完成'};
const safeName=value=>String(value||'详情页').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100);
const fonts={sans:'"Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',serif:'"Noto Serif SC", "SimSun", serif'};

export function createDetailEditor({root,api,toast,icon,escape,getSettings,getSettingsBusy=()=>false,openPreview,confirmAction,onTasks=()=>{},downloads=createImageDownloads({api,toast,document:null})}){
  const state={doc:null,tab:'quick',leftTab:'assets',selectedModule:null,selectedElement:null,zoom:.7,fit:true,undo:[],redo:[],library:[],dirty:false,saveError:'',visible:false,uploading:false,exporting:false,submitting:false,clipboard:null,smartDraft:{prompt:'',category:'商品全貌',...generationPreferences.read('detail',getSettings?.()||{},{quality:'high'}),inputs:[]}};
  let initialized=false,saveTimer,pollTimer,savePromise,drawSequence=0,openSequence=0,editGroup=null,drag=null,polling=false;
  const imageCache=new Map(),pendingSaveTaskIds=new Set();
  const $=selector=>root.querySelector(selector);
  const button=(action,text,ico='',extra='')=>`<button type="button" data-de-action="${action}" ${extra}>${ico?icon(ico):''}<span>${escape(text)}</span></button>`;
  const docContent=()=>state.doc?.content;
  const currentModule=()=>docContent()?.modules.find(m=>m.id===state.selectedModule)||docContent()?.modules[0];
  const currentElement=()=>currentModule()?.elements.find(e=>e.id===state.selectedElement);
  const field=(label,key,value,type='number',extra='')=>`<label>${escape(label)}<input data-de-field="${key}" type="${type}" value="${escape(value)}" ${extra}></label>`;
  const options=(items,value)=>items.map(([id,label])=>`<option value="${escape(id)}" ${String(id)===String(value)?'selected':''}>${escape(label)}</option>`).join('');
  const select=(label,key,items,value)=>`<label>${escape(label)}<select data-de-field="${key}">${options(items,value)}</select></label>`;
  const selection=()=>{if(!currentModule())return;state.selectedModule=currentModule().id;if(!currentElement())state.selectedElement=null;};
  const providerKey=cfg=>JSON.stringify([cfg.activeProfileId,imageCapabilities(cfg)]);
  let controlsProvider=providerKey(getSettings?.()||{});
  function initialize(){
    if(initialized)return;initialized=true;root.classList.add('detail-editor');
    root.innerHTML=`<header class="de-header"><div class="de-tabs" role="tablist" aria-label="详情页工作区"></div><div class="de-exports">${button('export-modules','导出单图','download')}${button('export-png','导出PNG','download','class="de-primary"')}${button('favorite','收藏','star')}</div></header><div class="de-mobile-tools">${button('toggle-materials','素材与项目','panel')}${button('toggle-properties','属性与图层','settings')}</div><div class="de-body"><aside class="de-left"><div class="de-project-buttons">${button('open','打开项目','folder')}${button('new','新建项目','plus','class="de-gold"')}</div><div class="de-left-content"></div></aside><section class="de-work"><div class="de-toolbar"><div class="de-history-buttons">${button('undo','撤销','','aria-label="撤销 Ctrl+Z"')}${button('redo','重做','','aria-label="重做 Ctrl+Shift+Z"')}</div><div class="de-zoom">${button('zoom-out','缩小','minus','aria-label="缩小画布"')}<button type="button" data-de-action="zoom-reset" class="de-zoom-value">70%</button>${button('zoom-in','放大','plus','aria-label="放大画布"')}${button('fit','适合','fit')}</div>${button('text','文字','edit')}<select class="de-font" data-de-field="fontFamily" aria-label="文字字体"><option value="sans">黑体</option><option value="serif">宋体</option></select><input class="de-font-size" data-de-field="fontSize" type="number" aria-label="文字字号" min="8" max="300" value="36"><div class="de-toolbar-end">${button('save','保存','check')}</div></div><div class="de-document-bar"><input class="de-title" aria-label="项目名称" maxlength="120" placeholder="未命名详情页"><span class="de-save-state" role="status"></span></div><div class="de-stage" tabindex="0" aria-label="详情页画布，选择图层后可拖动，方向键微调"><div class="de-empty"><div>${icon('image')}</div><strong>尚未打开项目</strong><p>从左侧新建或打开项目，开始制作详情图</p></div><div class="de-pages"></div></div><div class="de-canvas-status"></div></section><aside class="de-right"><div class="de-properties"></div><div class="de-layers"></div></aside></div><input type="file" class="de-file" accept="image/png,image/jpeg,image/webp" multiple hidden>`;
    root.addEventListener('click',onClick);root.addEventListener('change',onChange);root.addEventListener('input',onInput);
    root.addEventListener('focusin',event=>{if(event.target.matches('[data-de-field="text"]'))editGroup=JSON.stringify(docContent());});
    root.addEventListener('focusout',event=>{if(event.target.matches('[data-de-field="text"]'))editGroup=null;});
    $('.de-file').addEventListener('change',event=>{void uploadFiles(event.target.files);event.target.value='';});
    $('.de-stage').addEventListener('pointerdown',onPointerDown);$('.de-stage').addEventListener('pointermove',onPointerMove);$('.de-stage').addEventListener('pointerup',onPointerEnd);$('.de-stage').addEventListener('pointercancel',onPointerEnd);
    $('.de-stage').addEventListener('dblclick',event=>{if(event.target.matches('canvas')&&currentElement()?.type==='text'){$('[data-de-field="text"]')?.focus();$('[data-de-field="text"]')?.select();}});
    $('.de-stage').addEventListener('keydown',onKeyDown);
    root.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void save(true);}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'&&!event.target.matches('input,textarea,select')){event.preventDefault();history(event.shiftKey?'redo':'undo');}});
    $('.de-stage').addEventListener('dragover',event=>{event.preventDefault();$('.de-stage').classList.add('is-dragover');});
    $('.de-stage').addEventListener('dragleave',()=>$('.de-stage').classList.remove('is-dragover'));
    $('.de-stage').addEventListener('drop',event=>{event.preventDefault();$('.de-stage').classList.remove('is-dragover');if(event.dataTransfer.files.length)void uploadFiles(event.dataTransfer.files);});
    new ResizeObserver(()=>{if(state.visible&&state.fit){fitZoom();void renderPages();}}).observe($('.de-stage'));
    window.addEventListener('beforeunload',event=>{if(state.dirty||state.uploading||state.submitting){event.preventDefault();event.returnValue='';}});
  }
  function render(){
    if(!initialized)return;selection();renderTabs();renderLeft();renderProperties();renderLayers();renderHeader();void renderPages();
  }
  function renderTabs(){
    $('.de-tabs').innerHTML=[['quick','快拼详情页','grid'],['smart','智能详情页','spark'],['templates','模板','grid'],['projects','我的创作','folder']].map(([id,label,ico])=>`<button type="button" role="tab" aria-selected="${state.tab===id}" data-de-tab="${id}">${icon(ico)}${label}</button>`).join('');
  }
  function renderHeader(){
    const exists=Boolean(state.doc),element=currentElement();
    if(document.activeElement!==$('.de-title'))$('.de-title').value=state.doc?.title||'';
    $('.de-title').disabled=!exists;$('.de-save-state').textContent=state.saveError||(!exists?'':savePromise?'正在保存…':state.dirty?'尚未保存':`已保存 · ${new Date(state.doc.updated||Date.now()).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}`);
    $('.de-save-state').classList.toggle('is-error',Boolean(state.saveError));
    for(const action of ['save','text','favorite','export-png','export-modules'])$(`[data-de-action="${action}"]`).disabled=!exists||state.exporting;
    $('[data-de-action="undo"]').disabled=!state.undo.length;$('[data-de-action="redo"]').disabled=!state.redo.length;
    $('[data-de-action="favorite"]').classList.toggle('de-gold',Boolean(state.doc?.favorite));$('[data-de-action="favorite"] span').textContent=state.doc?.favorite?'已收藏':'收藏';
    $('.de-zoom-value').textContent=`${Math.round(state.zoom*100)}%`;
    $('.de-font').disabled=element?.type!=='text';$('.de-font-size').disabled=element?.type!=='text';$('.de-font').value=element?.fontFamily||'sans';$('.de-font-size').value=element?.fontSize||36;
    $('.de-empty').hidden=exists;$('.de-pages').hidden=!exists;$('.de-document-bar').hidden=!exists;
    $('.de-canvas-status').textContent=exists?`${docContent().width} × ${detailDimensions(docContent()).height} px · ${docContent().modules.length} 个模块 · 拖动图层移动，右下角拖动缩放`:'原图素材与项目保存在本机';
  }
  function renderLeft({capture=true}={}){
    if(capture)captureSmartDraft();
    const target=$('.de-left-content'),content=docContent();
    if(['projects','templates'].includes(state.tab)){
      const templates=state.tab==='templates',list=state.library.filter(d=>!templates||d.content?.template);
      target.innerHTML=`<div class="de-section-heading"><strong>${templates?'详情页模板':'我的创作'}</strong>${button('refresh-library','刷新','refresh')}</div>${templates?`<p class="de-help">用空白版式起步，上传自己的商品图片填充。</p><div class="de-builtin-list">${[['simple','单图长详情','大图模块，适合展示商品全貌'],['editorial','图文介绍','标题、商品大图与卖点说明'],['features','细节展示','双图模块与细节文案']].map(([id,label,description])=>`<button type="button" data-de-template="${id}"><strong>${label}</strong><small>${description}</small></button>`).join('')}</div><h3>已保存的模板</h3>`:''}<div class="de-library">${list.length?list.map(d=>`<button type="button" data-de-document="${escape(d.id)}" ${templates?'data-de-as-template="true"':''} class="${d.id===state.doc?.id?'selected':''}"><span>${icon(d.favorite?'star':'folder')}<strong>${escape(d.title)}</strong></span><small>${escape(new Date(d.updated).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))} · ${d.content?.modules?.length||1} 个模块${d.content?.template?' · 模板':''}</small></button>`).join(''):`<p class="de-help">${templates?'将项目设为模板后，可在这里反复使用。':'尚无已保存的项目，点击上方新建项目。'}</p>`}</div>`;return;
    }
    target.innerHTML=`<div class="de-left-tabs" role="tablist" aria-label="详情页素材"><button type="button" role="tab" aria-selected="${state.leftTab==='assets'}" data-de-left-tab="assets">${icon('upload')}上传素材</button><button type="button" role="tab" aria-selected="${state.leftTab==='template'}" data-de-left-tab="template">${icon('grid')}编辑模板</button></div>${state.leftTab==='template'?`<div class="de-template-edit"><h3>模块版式</h3><p class="de-help">模块纵向拼接；图片和文字可在画布中拖动与缩放。</p>${button('add-module','添加空白模块','plus')}${button('text','添加文字','edit')}<label class="de-check"><input type="checkbox" data-de-project-template ${content?.template?'checked':''} ${!content?'disabled':''}>保存为可复用模板</label><p class="de-help">在「模板」中选择已保存版式，会新建一份项目。</p></div>`:`<div class="de-asset-panel">${button('upload',state.uploading?'正在上传…':'添加素材','plus',`class="de-add-asset" ${state.uploading?'disabled':''}`)}<p class="de-help">PNG / JPG / WebP，超过 15 MB 自动压缩。点击素材插入当前模块。</p><div class="de-assets">${content?.assets.map(a=>`<div class="de-asset"><button type="button" data-de-asset="${escape(a.id)}" title="插入 ${escape(a.name)}"><img src="${a.url}" alt="${escape(a.name)}" loading="lazy"><span>${escape(a.name)}</span></button><button type="button" data-de-preview="${escape(a.id)}" aria-label="预览 ${escape(a.name)}">${icon('image')}</button></div>`).join('')||''}</div></div>`}${state.tab==='smart'?smartPanel():''}${state.doc?`<div class="de-project-meta"><label>画布宽度<input type="number" min="320" max="3000" data-de-field="canvasWidth" value="${content.width}"></label><label>默认背景<input type="color" data-de-field="canvasBackground" value="${content.background}"></label></div>`:''}`;
    $('.de-template-edit>button')?.insertAdjacentHTML('beforebegin',button('image-slot','添加图片槽','image',content?'':'disabled'));
    restoreSmartDraft();
    updateGenerationControls();
    const jobs=docContent()?.generationJobs.filter(j=>!j.imported)||[];
    $('.de-generation-list')?.querySelectorAll(':scope>div').forEach((node,index)=>{
      const job=jobs[index];if(!job?.taskIds?.length)return;
      if(['生成失败','已中断','已取消'].includes(job.status)){
        const label=job.taskIds.every(id=>pendingSaveTaskIds.has(id))?'补保存图片':'核对后重试';
        node.insertAdjacentHTML('beforeend',button(`retry-job:${job.requestId}`,label));
      }else if(['排队中','生成中','已提交'].includes(job.status))node.insertAdjacentHTML('beforeend',button(`cancel-job:${job.requestId}`,'取消任务'));
    });
  }
  function captureSmartDraft(){const form=$('.de-smart');if(!form)return;for(const key of ['prompt','category','quality','ratio','resolution'])state.smartDraft[key]=form.elements[key].value;state.smartDraft.inputs=[...form.querySelectorAll('[name="input"]:checked')].map(node=>node.value);}
  function restoreSmartDraft(){const form=$('.de-smart');if(!form)return;for(const key of ['prompt','category','quality','ratio','resolution']){const node=form.elements[key],value=state.smartDraft[key];if(node.tagName!=='SELECT'||[...node.options].some(o=>o.value===value))node.value=value;}for(const node of form.querySelectorAll('[name="input"]'))node.checked=state.smartDraft.inputs.includes(node.value);}
  function updateGenerationControls(){
    const picker=$('[data-generation-profile]');if(!picker)return;
    const cfg=getSettings?.()||{},profiles=cfg.profiles||[],profileOptions=profiles.map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.model)}</option>`).join('')||'<option value="">请先配置接口</option>';
    if(picker.innerHTML!==profileOptions)picker.innerHTML=profileOptions;
    picker.value=cfg.activeProfileId||'';picker.dataset.profileBusy=String(state.submitting||state.uploading);
    picker.disabled=state.submitting||state.uploading||getSettingsBusy()||!profiles.length;
    const generate=$('[data-de-action="generate"]');if(generate)generate.disabled=state.submitting||state.uploading||getSettingsBusy();
  }
  function smartPanel(){
    const capabilities=imageCapabilities(getSettings?.()||{}),running=docContent()?.generationJobs.filter(j=>!j.imported)||[];
    return `<form class="de-smart"><h3>智能生成模块</h3><p class="de-help">选择参考素材并描述商品展示要求，生成后自动添加到详情页。</p><label>模块类型<select name="category">${options([['商品全貌','商品全貌'],['核心卖点','核心卖点'],['服装细节','服装细节'],['面料纹理','面料纹理'],['搭配展示','搭配展示']],'商品全貌')}</select></label><label>创作描述<textarea name="prompt" maxlength="6000" rows="4" required placeholder="例如：展示衬衫领口的面料与缝线，米白背景，保留原款式与颜色"></textarea></label><div class="de-smart-inputs">${docContent()?.assets.map(a=>`<label><input type="checkbox" name="input" value="${escape(a.id)}"><img src="${a.url}" alt=""><span>${escape(a.name)}</span></label>`).join('')||'<p class="de-help">可先上传服装参考图，也可直接用文字生成。</p>'}</div><label class="de-smart-profile">API接口<select data-generation-profile aria-label="智能详情页API接口"></select></label><div class="de-smart-options"><label>画质<select name="quality">${options(capabilities.qualities.map(([value,label])=>[value,label==='模型默认'?'自动画质':label]),capabilities.qualities.some(([v])=>v==='high')?'high':'auto')}</select></label><label>比例<select name="ratio">${options(capabilities.ratios.map(v=>[v,v==='auto'?'自动':v]),'3:4')}</select></label><label>分辨率<select name="resolution">${options(capabilities.resolutions,'2K')}</select></label></div>${button('generate',state.submitting?'正在提交…':'生成并加入详情页','spark',`class="de-primary" ${state.submitting?'disabled':''}`)}<p class="de-help">使用所选API接口，按接口设置计费；每次生成 1 张。</p><div class="de-generation-list">${running.map(j=>`<div><strong>${escape(j.status||'准备提交')}</strong><p>${escape(j.error?userErrorMessage(j.error):j.prompt||'')}</p>${j.taskIds?.length?button(`check-job:${j.requestId}`,'检查结果','refresh'):button(`recover-job:${j.requestId}`,'核对并恢复提交','refresh')}</div>`).join('')}</div></form>`;
  }
  function renderProperties(){
    const target=$('.de-properties'),module=currentModule(),element=currentElement();
    if(!module){target.innerHTML=`<h3>属性</h3><div class="de-property-empty">${icon('plus')}<p>选择画布中的图层<br>调整填充与排版</p></div>`;return;}
    const fields=element?`${field('横坐标','x',Math.round(element.x))}${field('纵坐标','y',Math.round(element.y))}${field('宽度','width',Math.round(element.width),'number','min="10"')}${field('高度','height',Math.round(element.height),'number','min="10"')}`:'';
    target.innerHTML=`<h3>${element?element.type==='image'?'图片属性':'文字属性':'模块属性'}</h3><div class="de-prop-grid">${field('模块名称','moduleName',module.name,'text','maxlength="80"')}${field('模块高度','moduleHeight',module.height,'number','min="100" max="6000"')}${field('模块背景','moduleBackground',module.background,'color')}${fields}</div>${element?.type==='image'?`<div class="de-prop-grid">${select('图片填充','fit',[['contain','完整适配'],['cover','填充裁剪']],element.fit)}${field('水平裁剪位置 %','cropX',Math.round(element.cropX*100),'number','min="0" max="100"')}${field('垂直裁剪位置 %','cropY',Math.round(element.cropY*100),'number','min="0" max="100"')}</div>${button('image-reset','铺满当前模块','fit')}`:element?.type==='text'?`<label class="de-text-label">文字内容<textarea data-de-field="text" maxlength="10000" rows="4">${escape(element.text)}</textarea></label><div class="de-prop-grid">${field('字号','fontSize',element.fontSize,'number','min="8" max="300"')}${field('颜色','color',element.color,'color')}${select('对齐','align',[['left','左对齐'],['center','居中'],['right','右对齐']],element.align)}${select('字重','bold',[['false','常规'],['true','加粗']],String(element.bold))}</div>`:''}${element?`<div class="de-element-actions">${button('layer-up','上移一层')}${button('layer-down','下移一层')}${button('copy-element','复制','copy')}${button('delete-element','删除','trash')}</div>`:''}<div class="de-module-actions">${button('module-up','模块上移')}${button('module-down','模块下移')}${button('copy-module','复制模块','copy')}${button('delete-module','删除模块','trash')}</div>`;
    if(element?.type==='image'){
      $('.de-element-actions').insertAdjacentHTML('beforebegin',`<div class="de-slot-properties"><div class="de-prop-grid">${select('图片槽形状','shape',DETAIL_SHAPES,element.shape||'rectangle')}${select('图片槽类型','slotType',DETAIL_SLOT_TYPES,element.slotType||'general')}</div><label class="de-check"><input type="checkbox" data-de-field="required" ${element.required?'checked':''}>此图片槽为必填</label><p class="de-help">${element.asset?'已填入素材；清除图片可保留此槽作为模板。':'上传或点击素材，会优先填入当前空槽。'}</p>${button('clear-image','清除图片，保留槽','close',element.asset?'':'disabled')}</div>`);
    }
    if(element)$('.de-module-actions').insertAdjacentHTML('beforebegin',`<div class="de-move-element">${select('移到模块（保持位置）','moduleDestination',docContent().modules.map(m=>[m.id,m.name]),module.id)}</div>`);
  }
  function renderLayers(){
    const label=element=>element.type==='image'?`${element.asset?.name||`${DETAIL_SLOT_TYPES.find(([key])=>key===element.slotType)?.[1]||'图片'}槽`}${element.required?'（必填）':''}`:element.text||'文字';
    $('.de-layers').innerHTML=`<div class="de-section-heading"><h3>图层</h3>${button('add-module','添加模块','plus',state.doc?'':'disabled')}</div>${docContent()?.modules.map((module,index)=>`<section class="de-module-layer ${module.id===state.selectedModule?'selected':''}"><button type="button" class="de-module-title" data-de-module="${escape(module.id)}"><span>${String(index+1).padStart(2,'0')}</span>${icon('grid')}<strong>${escape(module.name)}</strong><small>${module.height}px</small></button><div class="de-element-layers">${module.elements.slice().reverse().map(element=>`<button type="button" data-de-layer="${escape(element.id)}" data-de-owner="${escape(module.id)}" aria-pressed="${element.id===state.selectedElement}">${icon(element.type==='image'?'image':'edit')}<span>${escape(label(element))}</span></button>`).join('')||'<p>暂无图层</p>'}</div></section>`).join('')||''}`;
  }
  function change(mutator,{history=true,renderAll=true}={}){
    if(!state.doc)return false;const before=clone(docContent());
    try{mutator(docContent());validateDetailSize(docContent());}catch(error){state.doc.content=before;toast(userErrorMessage(error));return false;}
    if(JSON.stringify(before)===JSON.stringify(docContent()))return true;
    if(history){state.undo.push(before);if(state.undo.length>60)state.undo.shift();state.redo=[];}markDirty();
    if(renderAll)render();else {renderHeader();renderLayers();void renderPages();}return true;
  }
  function markDirty(){++openSequence;state.dirty=true;state.saveError='';clearTimeout(saveTimer);saveTimer=setTimeout(()=>void save(false).catch(()=>{}),1000);}
  function history(direction){
    if(!state.doc)return;const stack=state[direction],snapshot=stack.pop();if(!snapshot)return;
    state[direction==='undo'?'redo':'undo'].push(clone(docContent()));const jobs=docContent().generationJobs,assets=docContent().assets;
    state.doc.content=clone(snapshot);state.doc.content.generationJobs=jobs;for(const asset of assets)if(!state.doc.content.assets.some(a=>a.id===asset.id))state.doc.content.assets.push(asset);
    selection();markDirty();render();
  }
  async function save(explicit=false){
    clearTimeout(saveTimer);if(!state.doc)return true;if(savePromise){await savePromise;if(state.dirty)return save(explicit);return true;}if(!state.dirty){if(explicit)toast('项目已保存');return true;}
    const doc=state.doc,snapshot={id:doc.id,kind:'detail',title:doc.title.trim()||'未命名详情页',content:clone(doc.content),expectedRevision:doc.revision||0,favorite:doc.favorite},serialized=JSON.stringify([doc.title,doc.content,doc.favorite]);
    savePromise=api('/api/documents',{method:'POST',body:snapshot}).then(result=>{
      const stored=result.document||result;if(state.doc===doc){doc.revision=stored.revision;doc.updated=stored.updated;state.dirty=JSON.stringify([doc.title,doc.content,doc.favorite])!==serialized;state.saveError='';}
      const index=state.library.findIndex(d=>d.id===stored.id);if(index<0)state.library.unshift(stored);else state.library[index]=stored;
      if(explicit)toast('详情页项目已保存');return true;
    }).catch(async error=>{
      // A timeout may follow a committed write. Read it back before declaring a conflict.
      if(!error.status||error.status>=500){try{const result=await api(`/api/documents/${snapshot.id}`),stored=result.document||result;if(stored.kind==='detail'&&stored.title===snapshot.title&&JSON.stringify(stored.content)===JSON.stringify(snapshot.content)&&Boolean(stored.favorite)===Boolean(snapshot.favorite)){if(state.doc===doc){doc.revision=stored.revision;doc.updated=stored.updated;state.dirty=JSON.stringify([doc.title,doc.content,doc.favorite])!==serialized;state.saveError='';}return true;}}catch{}}
      state.saveError=error.status===409?'保存冲突：草稿已保留，请另存副本':`保存失败：${userErrorMessage(error)}`;if(explicit||error.status===409)toast(state.saveError);if(error.status===409)showConflictCopy();throw error;
    }).finally(()=>{savePromise=null;renderHeader();if(state.dirty&&!state.saveError){clearTimeout(saveTimer);saveTimer=setTimeout(()=>void save().catch(()=>{}),1000);}});
    renderHeader();return savePromise;
  }
  async function prepareSwitch(ownedSubmission=false){
    if(state.uploading||state.submitting&&!ownedSubmission){toast('请等待当前上传或提交完成');return false;}
    const owner=state.doc;
    if(owner&&state.dirty){try{await save();}catch{toast('请先保存项目；如有保存冲突，可点击「另存副本」保留当前草稿');showConflictCopy();return false;}}
    if(state.doc!==owner||state.dirty){toast('项目有新的编辑，已保留当前草稿；保存后可再次打开目标项目');return false;}return true;
  }
  function showConflictCopy(){if(!$('[data-de-action="save-copy"]')){const button=document.createElement('button');button.type='button';button.dataset.deAction='save-copy';button.textContent='另存副本';$('.de-save-state').after(button);}}
  async function saveCopy(){if(!state.doc)return;state.doc={...state.doc,id:detailId(),title:`${state.doc.title} 副本`.slice(0,120),revision:0,updated:null};markDirty();try{await save(true);$('[data-de-action="save-copy"]')?.remove();render();}catch{};}
  function loadDoc(doc){const content=normalizeDetail(doc.content);pendingSaveTaskIds.clear();state.doc={...doc,content};$('[data-de-action="save-copy"]')?.remove();state.selectedModule=content.modules[0].id;state.selectedElement=null;state.undo=[];state.redo=[];state.dirty=false;state.saveError='';state.fit=true;fitZoom();render();void pollJobs();}
  async function createProject(template,ownedSubmission=false){
    const sequence=++openSequence;if(!await prepareSwitch(ownedSubmission)||sequence!==openSequence)return;const content=template?normalizeDetail(clone(template)):newDetail();content.template=false;content.generationJobs=[];
    if(['projects','templates'].includes(state.tab))state.tab='quick';
    loadDoc({id:detailId(),kind:'detail',title:'未命名详情页',revision:0,favorite:false,content});markDirty();renderHeader();$('.de-title').focus();$('.de-title').select();try{await save();}catch{}
  }
  async function library(){try{const result=await api('/api/documents?kind=detail&limit=200');state.library=result.documents||[];renderLeft();}catch(error){toast(`项目列表载入失败：${userErrorMessage(error)}`);}}
  async function openDocument(id,asTemplate=false){
    const sequence=++openSequence;if(!await prepareSwitch()||sequence!==openSequence)return;try{const result=await api(`/api/documents/${id}`),doc=result.document||result;if(sequence!==openSequence)return;if(asTemplate)return createProject(doc.content);loadDoc(doc);state.tab='quick';render();}catch(error){if(sequence===openSequence)toast(userErrorMessage(error));}
  }
  function builtinTemplate(kind){
    const content=newDetail(),module=content.modules[0];module.name=kind==='simple'?'商品展示':kind==='editorial'?'商品介绍':'细节展示';
    if(kind!=='simple'){
      module.height=1100;module.elements.push({id:detailId(),type:'text',text:kind==='editorial'?'商品名称':'细节之处，看见品质',x:50,y:50,width:650,height:90,fontSize:42,fontFamily:'sans',bold:true,color:'#292b28',align:'left'});
      module.elements.push({id:detailId(),type:'text',text:'在这里填写商品特点与卖点',x:50,y:150,width:650,height:80,fontSize:25,fontFamily:'sans',bold:false,color:'#626a5a',align:'left'});
      const second=detailModule();second.name='商品细节';second.height=750;content.modules.push(second);
    }
    if(kind==='simple'){Object.assign(addDetailSlot(content,module.id),{x:0,y:0,width:content.width,height:module.height,required:true,slotType:'product'});}
    else {Object.assign(addDetailSlot(content,module.id),{x:50,y:270,width:650,height:750,required:true,slotType:'product'});const second=content.modules[1];Object.assign(addDetailSlot(content,second.id),{required:true,slotType:'detail'});if(kind==='features'){const first=module.elements.find(e=>e.type==='image');first.width=310;first.height=600;Object.assign(addDetailSlot(content,module.id),{x:390,y:270,width:310,height:600,slotType:'detail'});}}
    return content;
  }
  async function uploadFiles(files){
    const incoming=[...files].slice(0,40);
    if(!incoming.length||state.uploading)return;if(!state.doc){await createProject();if(!state.doc)return;}const owner=state.doc,errors=[];let success=0;state.uploading=true;renderLeft();
    try{for(const file of incoming){try{
      if(docContent().modules.length>=40&&currentModule().elements.some(e=>e.type==='image'&&e.asset)&&!currentModule().elements.some(e=>e.type==='image'&&!e.asset))throw new Error(`${file.name}：模块已达 40 个上限，请先删除不需要的模块`);
      const asset=await uploadImage(api,file),{width,height}=asset;if(owner!==state.doc)throw new Error('项目已切换，请重新添加图片');
      const added=change(content=>{let module=currentModule();if(module.elements.some(e=>e.type==='image'&&e.asset)&&!module.elements.some(e=>e.type==='image'&&!e.asset)){module=detailModule(content.width);module.height=Math.max(100,Math.min(6000,Math.round(content.width*height/width)));module.name=file.name.slice(0,80);content.modules.push(module);}else if(!module.elements.length){module.height=Math.max(100,Math.min(6000,Math.round(content.width*height/width)));module.name=file.name.slice(0,80);}const e=addDetailAsset(content,asset,module.id,state.selectedElement);state.selectedModule=module.id;state.selectedElement=e.id;});if(added)success++;else errors.push(`${file.name}：素材已上传，但模块容量不足，未插入画布`);
    }catch(error){errors.push(userErrorMessage(error));}}}finally{state.uploading=false;render();}
    if(success){toast(`已添加 ${success} 张素材${errors.length?`；${errors.join('；')}`:''}`);try{await save();}catch{}}else if(errors.length)toast(errors.join('；'));
  }
  function fitZoom(){if(!state.doc)return;state.zoom=Math.max(.1,Math.min(1,($('.de-stage').clientWidth-72)/docContent().width));}
  function imageFor(asset){
    if(!asset?.url)return Promise.reject(new Error('图片素材缺失，请重新添加'));
    if(!imageCache.has(asset.id))imageCache.set(asset.id,new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>{imageCache.delete(asset.id);reject(new Error(`无法载入素材：${asset.name||asset.id}`));};img.src=asset.url;}));return imageCache.get(asset.id);
  }
  async function paintModule(canvas,module,{selection=false,scale=1,strict=false,content=docContent()}={}){
    canvas.width=Math.round(content.width*scale);canvas.height=Math.round(module.height*scale);const ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle=module.background||content.background;ctx.fillRect(0,0,content.width,module.height);
    for(const element of module.elements){ctx.save();if(element.type==='image')detailImagePath(ctx,element);else{ctx.beginPath();ctx.rect(element.x,element.y,element.width,element.height);}ctx.clip();
      if(element.type==='image'){
        if(!element.asset){if(selection){ctx.fillStyle='#f0ede5';ctx.fillRect(element.x,element.y,element.width,element.height);ctx.strokeStyle='#b7a179';ctx.lineWidth=2/scale;ctx.setLineDash([7/scale,5/scale]);detailImagePath(ctx,element);ctx.stroke();ctx.fillStyle='#79551f';ctx.font=`${Math.max(10,Math.min(24,element.width/10))}px ${fonts.sans}`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(`${DETAIL_SLOT_TYPES.find(([key])=>key===element.slotType)?.[1]||'图片'}槽${element.required?' · 必填':''}`,element.x+element.width/2,element.y+element.height/2);}}
        else try{const img=await imageFor(element.asset),r=imageRect(img.naturalWidth,img.naturalHeight,element.width,element.height,element.fit,element.cropX,element.cropY);ctx.drawImage(img,element.x+r.x,element.y+r.y,r.width,r.height);}catch(error){if(strict)throw error;ctx.fillStyle='#f4f2ec';ctx.fillRect(element.x,element.y,element.width,element.height);ctx.fillStyle='#626a5a';ctx.font=`22px ${fonts.sans}`;ctx.fillText('图片载入失败，请重新添加素材',element.x+16,element.y+40);}
      }
      else {ctx.fillStyle=element.color;ctx.font=`${element.bold?'700':'400'} ${element.fontSize}px ${fonts[element.fontFamily]||fonts.sans}`;ctx.textBaseline='top';ctx.textAlign=element.align;const x=element.x+(element.align==='center'?element.width/2:element.align==='right'?element.width:0),lineHeight=element.fontSize*1.4;let y=element.y;for(const paragraph of element.text.split('\n')){let line='';for(const char of paragraph){if(line&&ctx.measureText(line+char).width>element.width){ctx.fillText(line,x,y);y+=lineHeight;line='';}line+=char;}ctx.fillText(line,x,y);y+=lineHeight;}}
      ctx.restore();if(selection&&element.id===state.selectedElement){ctx.save();ctx.strokeStyle='#8f692d';ctx.lineWidth=2/scale;ctx.setLineDash([6/scale,4/scale]);ctx.strokeRect(element.x,element.y,element.width,element.height);ctx.setLineDash([]);ctx.fillStyle='#8f692d';ctx.fillRect(element.x+element.width-5/scale,element.y+element.height-5/scale,10/scale,10/scale);ctx.restore();}
    }
  }
  async function renderPages(){
    if(!initialized||!state.doc)return;const sequence=++drawSequence,content=docContent(),pages=$('.de-pages');
    const focused=document.activeElement===pages||document.activeElement?.matches('.de-module-page canvas');
    pages.innerHTML=content.modules.map((module,index)=>`<section class="de-module-page ${module.id===state.selectedModule?'selected':''}" data-de-page="${escape(module.id)}"><div class="de-page-caption"><button type="button" data-de-module="${escape(module.id)}">${escape(module.name)}<span>${content.width} × ${module.height}</span></button><button type="button" data-de-export-module="${escape(module.id)}" title="导出此模块" aria-label="导出模块 ${index+1}">${icon('download')}</button></div><canvas tabindex="0" aria-label="${escape(module.name)}画布" data-de-canvas="${escape(module.id)}"></canvas></section>`).join('');
    for(const node of pages.querySelectorAll('.de-module-page'))node.style.width=`${Math.round(content.width*state.zoom)}px`;
    for(const module of content.modules){if(sequence!==drawSequence)return;const canvas=pages.querySelector(`[data-de-canvas="${CSS.escape(module.id)}"]`);if(!canvas)continue;await paintModule(canvas,module,{selection:true,scale:Math.min(1,Math.max(.15,state.zoom)*(window.devicePixelRatio||1))});}
    if(focused)$('.de-stage').focus({preventScroll:true});
  }
  function point(event,canvas){const rect=canvas.getBoundingClientRect(),module=docContent().modules.find(m=>m.id===canvas.dataset.deCanvas);return {x:(event.clientX-rect.left)/rect.width*docContent().width,y:(event.clientY-rect.top)/rect.height*module.height};}
  function onPointerDown(event){
    const canvas=event.target.closest('[data-de-canvas]');if(!canvas||event.button!==0)return;event.preventDefault();$('.de-stage').focus({preventScroll:true});
    const module=docContent().modules.find(m=>m.id===canvas.dataset.deCanvas),p=point(event,canvas),element=module.elements.slice().reverse().find(e=>p.x>=e.x&&p.x<=e.x+e.width&&p.y>=e.y&&p.y<=e.y+e.height);
    state.selectedModule=module.id;state.selectedElement=element?.id||null;
    if(element){const threshold=14/state.zoom;drag={pointerId:event.pointerId,canvas,moduleId:module.id,elementId:element.id,start:p,original:clone(element),snapshot:clone(docContent()),resize:Math.abs(p.x-element.x-element.width)<threshold&&Math.abs(p.y-element.y-element.height)<threshold,moved:false};$('.de-stage').setPointerCapture(event.pointerId);}
    renderProperties();renderLayers();renderHeader();if(!drag)void renderPages();
  }
  function onPointerMove(event){if(!drag||event.pointerId!==drag.pointerId)return;const p=point(event,drag.canvas),module=docContent().modules.find(m=>m.id===drag.moduleId),element=module?.elements.find(e=>e.id===drag.elementId);if(!element)return;const dx=p.x-drag.start.x,dy=p.y-drag.start.y;drag.moved=drag.moved||Math.abs(dx)+Math.abs(dy)>2;if(drag.resize){element.width=Math.max(10,Math.min(docContent().width*3,drag.original.width+dx));element.height=Math.max(10,Math.min(module.height*3,drag.original.height+dy));}else{element.x=Math.round(Math.max(-docContent().width,Math.min(docContent().width,drag.original.x+dx)));element.y=Math.round(Math.max(-module.height,Math.min(module.height,drag.original.y+dy)));}void paintModule(drag.canvas,module,{selection:true,scale:Math.min(1,Math.max(.15,state.zoom)*(window.devicePixelRatio||1))});}
  function onPointerEnd(event){if(!drag||event.pointerId!==drag.pointerId)return;const previous=drag;drag=null;if($('.de-stage').hasPointerCapture(event.pointerId))$('.de-stage').releasePointerCapture(event.pointerId);if(previous.moved){state.undo.push(previous.snapshot);state.redo=[];markDirty();}renderProperties();renderLayers();renderHeader();void renderPages();}
  function onKeyDown(event){
    if(event.target.matches('input,textarea,select'))return;const key=event.key.toLowerCase(),element=currentElement();
    if((event.ctrlKey||event.metaKey)&&['c','v'].includes(key)){event.preventDefault();if(key==='c'&&element)state.clipboard=clone(element);if(key==='v'&&state.clipboard)change(()=>{const pasted={...clone(state.clipboard),id:detailId(),x:state.clipboard.x+20,y:state.clipboard.y+20};currentModule().elements.push(pasted);state.selectedElement=pasted.id;});return;}
    if(event.key==='Escape'){state.selectedElement=null;render();return;}if(!element)return;
    if(['Delete','Backspace'].includes(event.key)){event.preventDefault();change(()=>{currentModule().elements=currentModule().elements.filter(e=>e.id!==element.id);state.selectedElement=null;});}
    const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};if(directions[event.key]){event.preventDefault();change(()=>{const [x,y]=directions[event.key],amount=event.shiftKey?10:1;element.x+=x*amount;element.y+=y*amount;});}
  }
  function applyField(node){
    if(!state.doc)return;const key=node.dataset.deField,module=currentModule(),element=currentElement(),value=node.type==='number'?Number(node.value):node.type==='checkbox'?node.checked:node.value;
    if(key==='text')return;
    change(content=>{
      if(key==='canvasWidth'){const width=Math.round(value);if(width<320||width>3000)throw new Error('画布宽度为 320–3000 像素');const scale=width/content.width;content.width=width;for(const m of content.modules){m.height=Math.max(100,Math.round(m.height*scale));for(const e of m.elements){for(const k of ['x','y','width','height'])e[k]*=scale;if(e.type==='text')e.fontSize*=scale;}}}
      else if(key==='canvasBackground'){const previous=content.background;content.background=value;for(const m of content.modules)if(m.background===previous)m.background=value;}
      else if(key==='moduleHeight'){if(value<100||value>6000)throw new Error('模块高度为 100–6000 像素');module.height=Math.round(value);}
      else if(key==='moduleName')module.name=String(value).trim()||'模块';else if(key==='moduleBackground')module.background=value;
      else if(key==='moduleDestination'&&element){if(moveDetailElement(content,element.id,module.id,value))state.selectedModule=value;}
      else if(element){if(['width','height'].includes(key)&&value<10)throw new Error('图层尺寸至少为 10 像素');if(key==='fontSize'&&(value<8||value>300))throw new Error('字号为 8–300');element[key]=['cropX','cropY'].includes(key)?Math.max(0,Math.min(1,value/100)):key==='bold'?value==='true':value;}
    });if(state.fit){fitZoom();void renderPages();}
  }
  function onChange(event){
    const node=event.target;if(node.matches('[data-generation-profile]'))return;
    if(node.classList.contains('de-title')&&state.doc){state.doc.title=node.value.trim()||'未命名详情页';markDirty();renderHeader();}
    else if(node.matches('[data-de-project-template]'))change(content=>{content.template=node.checked;});
    else if(node.dataset.deField)applyField(node);
    else if(node.closest('.de-smart')&&['quality','ratio','resolution'].includes(node.name)){captureSmartDraft();generationPreferences.save('detail',getSettings?.()||{},state.smartDraft);}
  }
  function onInput(event){const node=event.target;if(node.dataset.deField==='text'&&currentElement()?.type==='text'){
    if(editGroup){state.undo.push(JSON.parse(editGroup));state.redo=[];editGroup=null;}currentElement().text=node.value;markDirty();renderHeader();renderLayers();void renderPages();
  }}
  async function onClick(event){
    const tab=event.target.closest('[data-de-tab]');if(tab){state.tab=tab.dataset.deTab;renderTabs();renderLeft();if(['projects','templates'].includes(state.tab))await library();return;}
    const leftTab=event.target.closest('[data-de-left-tab]');if(leftTab){state.leftTab=leftTab.dataset.deLeftTab;renderLeft();return;}
    const documentButton=event.target.closest('[data-de-document]');if(documentButton){await openDocument(documentButton.dataset.deDocument,Boolean(documentButton.dataset.deAsTemplate));return;}
    const templateButton=event.target.closest('[data-de-template]');if(templateButton){await createProject(builtinTemplate(templateButton.dataset.deTemplate));state.tab='quick';render();return;}
    const moduleButton=event.target.closest('[data-de-module]');if(moduleButton){state.selectedModule=moduleButton.dataset.deModule;state.selectedElement=null;render();return;}
    const layer=event.target.closest('[data-de-layer]');if(layer){state.selectedModule=layer.dataset.deOwner;state.selectedElement=layer.dataset.deLayer;render();return;}
    const preview=event.target.closest('[data-de-preview]');if(preview){const assets=docContent().assets;openPreview?.(assets,assets.findIndex(a=>a.id===preview.dataset.dePreview));return;}
    const assetButton=event.target.closest('[data-de-asset]');if(assetButton){change(content=>{const e=addDetailAsset(content,content.assets.find(a=>a.id===assetButton.dataset.deAsset),currentModule().id,state.selectedElement);state.selectedElement=e.id;});return;}
    const exportModule=event.target.closest('[data-de-export-module]');if(exportModule){try{await exportImages(exportModule.dataset.deExportModule);}catch(error){toast(userErrorMessage(error));}return;}
    const action=event.target.closest('[data-de-action]')?.dataset.deAction;if(!action)return;
    try{await runAction(action);}catch(error){toast(userErrorMessage(error));}
  }
  async function runAction(action){
    if(action==='new')return createProject();if(action==='open'){state.tab='projects';render();return library();}if(action==='refresh-library')return library();
    if(action==='toggle-materials'){root.classList.toggle('de-show-materials');root.classList.remove('de-show-properties');return;}if(action==='toggle-properties'){root.classList.toggle('de-show-properties');root.classList.remove('de-show-materials');return;}
    if(action==='save')return save(true);if(action==='save-copy')return saveCopy();if(action==='upload'){$('.de-file').click();return;}
    if(action.startsWith('recover-job:'))return submitJob(docContent()?.generationJobs.find(j=>j.requestId===action.split(':')[1]),true);
    if(action.startsWith('retry-job:')||action.startsWith('cancel-job:')){
      const job=docContent()?.generationJobs.find(j=>j.requestId===action.split(':')[1]),retry=action.startsWith('retry');if(!job?.taskIds?.length)return;
      const saveIds=retry?job.taskIds.filter(id=>pendingSaveTaskIds.has(id)):[];
      if(retry&&saveIds.length<job.taskIds.length&&!await confirmAction('重试这次模块生成','请先核对服务商记录与计费。确认后沿用原任务参数与接口重试，已完成图片会保留。','已核对，重试'))return;
      for(const id of job.taskIds){
        const body=saveIds.includes(id)?{downloadOnly:true}:{acknowledge:retry};
        await api(`/api/tasks/${id}/${retry?'retry':'cancel'}`,{method:'POST',body});
      }
      job.status=retry?'已提交':'已取消';job.error='';markDirty();renderLeft();await save();return pollJobs(true);
    }
    if(action.startsWith('check-job:'))return pollJobs(true);if(action==='generate')return generate();
    if(action==='undo'||action==='redo')return history(action);if(action==='zoom-in'||action==='zoom-out'){state.fit=false;state.zoom=Math.max(.1,Math.min(2,state.zoom*(action==='zoom-in'?1.2:1/1.2)));renderHeader();void renderPages();return;}
    if(action==='zoom-reset'){state.fit=false;state.zoom=1;renderHeader();void renderPages();return;}if(action==='fit'){state.fit=true;fitZoom();renderHeader();void renderPages();return;}
    if(!state.doc){toast('请先新建或打开项目');return;}
    if(action==='favorite'){state.doc.favorite=!state.doc.favorite;markDirty();renderHeader();return save();}
    if(action==='export-png')return exportImages();if(action==='export-modules')return exportImages('all');
    if(action==='delete-module'&&docContent().modules.length===1){toast('请保留至少一个模块');return;}
    if(action==='delete-module'&&!await confirmAction('删除当前模块',`「${currentModule().name}」中的图片与文字会一起移除，可通过撤销恢复。`,'删除模块'))return;
    change(content=>{
      const module=currentModule(),element=currentElement(),index=content.modules.indexOf(module);
      if(action==='add-module'){const added=detailModule(content.width);added.name=`模块 ${content.modules.length+1}`;added.background=content.background;content.modules.push(added);state.selectedModule=added.id;state.selectedElement=null;}
      if(action==='image-slot'){const slot=addDetailSlot(content,module.id);state.selectedElement=slot.id;}
      if(action==='text'){const text={id:detailId(),type:'text',text:'双击编辑文字',x:40,y:40,width:content.width-80,height:100,fontSize:36,fontFamily:'sans',color:'#292b28',align:'left',bold:false};module.elements.push(text);state.selectedElement=text.id;}
      if(action==='copy-module'){const duplicate=duplicateDetailModule(module);content.modules.splice(index+1,0,duplicate);state.selectedModule=duplicate.id;state.selectedElement=null;}
      if(action==='delete-module'){content.modules.splice(index,1);state.selectedModule=content.modules[Math.min(index,content.modules.length-1)].id;state.selectedElement=null;}
      if(action==='module-up'&&index>0)[content.modules[index-1],content.modules[index]]=[module,content.modules[index-1]];
      if(action==='module-down'&&index<content.modules.length-1)[content.modules[index+1],content.modules[index]]=[module,content.modules[index+1]];
      if(!element)return;const elementIndex=module.elements.indexOf(element);
      if(action==='delete-element'){module.elements.splice(elementIndex,1);state.selectedElement=null;}
      if(action==='copy-element'){const copy={...clone(element),id:detailId(),x:element.x+20,y:element.y+20};module.elements.push(copy);state.selectedElement=copy.id;}
      if(action==='layer-up'&&elementIndex<module.elements.length-1)[module.elements[elementIndex+1],module.elements[elementIndex]]=[element,module.elements[elementIndex+1]];
      if(action==='layer-down'&&elementIndex>0)[module.elements[elementIndex-1],module.elements[elementIndex]]=[element,module.elements[elementIndex-1]];
      if(action==='image-reset'){element.x=0;element.y=0;element.width=content.width;element.height=module.height;element.cropX=.5;element.cropY=.5;}
      if(action==='clear-image'&&element.type==='image')delete element.asset;
    });
  }
  async function generate(){
    if(state.submitting||state.uploading||getSettingsBusy())return;state.submitting=true;
    try{
      const form=$('.de-smart'),prompt=form?.elements.prompt.value.trim();if(!prompt){toast('请填写模块创作描述');form?.elements.prompt.focus();return;}
      const inputs=[...form.querySelectorAll('[name="input"]:checked')].map(node=>node.value),settings=getSettings?.()||{},capabilities=imageCapabilities(settings);
      if(inputs.length>Math.min(10,capabilities.maxInputImages))throw new Error(`当前接口最多支持 ${Math.min(10,capabilities.maxInputImages)} 张参考图`);
      const request={mode:'free',profileId:settings.activeProfileId,prompt:`为商品详情页制作一个「${form.elements.category.value}」图片模块。${prompt}`,inputIds:inputs,count:1,quality:form.elements.quality.value,ratio:form.elements.ratio.value,resolution:form.elements.resolution.value};resolveProtocolSize(settings,request.ratio,request.resolution);
      generationPreferences.save('detail',settings,request);
      if(!state.doc){await createProject(undefined,true);if(!state.doc)return;}
      const job={requestId:detailId(),request,prompt,status:'等待提交',taskIds:[],imported:false};docContent().generationJobs.push(job);markDirty();renderLeft();await save();await submitJob(job,false,true);
    }finally{state.submitting=false;renderLeft();}
  }
  async function submitJob(job,recover=false,ownedSubmission=false){
    if(!job||getSettingsBusy()||state.submitting&&!ownedSubmission)return;
    state.submitting=true;const owner=state.doc;renderLeft();
    try{
      if(recover&&!await confirmAction('恢复这次生成提交','将使用原来的提交标识核对任务。已有任务会直接恢复；未创建的任务会按原参数提交一次。','核对并恢复'))return;
      job.status='正在提交';job.error='';markDirty();renderLeft();const result=await api('/api/tasks',{method:'POST',body:{requestId:job.requestId,request:job.request}});job.taskIds=result.tasks.map(t=>t.id);job.status='已提交';markDirty();await save();if(state.doc===owner)await pollJobs();}
    catch(error){job.status='提交结果待核对';job.error=error.message;markDirty();try{await save();}catch{}toast(`生成提交未确认：${userErrorMessage(error)}。原参数已保留，可核对并恢复。`);}
    finally{state.submitting=false;if(state.doc===owner)renderLeft();}
  }
  async function pollJobs(explicit=false){
    if(polling||!state.doc)return;const owner=state.doc,jobs=docContent().generationJobs.filter(j=>!j.imported&&j.taskIds?.length);if(!jobs.length)return;polling=true;
    try{
      const ids=[...new Set(jobs.flatMap(j=>j.taskIds))],results=await Promise.allSettled(ids.map(id=>api(`/api/tasks/${id}`))),found=[];
      for(const result of results){if(result.status==='fulfilled'){const task=result.value.task||result.value;found.push(task);onTasks({tasks:[task],balance:result.value.balance||task.balance});}else if(explicit)toast(`任务状态读取失败：${userErrorMessage(result.reason)}`);}
      if(state.doc!==owner)return;let changed=false,recoveryChanged=false;
      for(const task of found){
        const pending=Boolean(task.hasPendingSave);
        if(pending===pendingSaveTaskIds.has(task.id))continue;
        if(pending)pendingSaveTaskIds.add(task.id);else pendingSaveTaskIds.delete(task.id);
        recoveryChanged=true;
      }
      for(const job of jobs){const tasks=found.filter(t=>job.taskIds.includes(t.id));if(!tasks.length)continue;const task=tasks[0],status=statuses[task.status]||task.status;const oldError=job.error||'',nextError=task.error||'',model=task.request?.provider?.model;const errorChanged=oldError!==nextError&&oldError!==userErrorMessage(nextError,{model})&&nextError!==userErrorMessage(oldError,{model});if(job.status!==status||errorChanged){job.status=status;job.error=nextError;changed=true;}
        if(task.images?.length&&['succeeded','failed','interrupted','canceled'].includes(task.status)){try{const images=await Promise.all(task.images.map(async asset=>{const image=await imageFor(asset);return {...asset,width:image.naturalWidth,height:image.naturalHeight};}));if(state.doc!==owner)return;const before=clone(docContent());if(importDetailJob(docContent(),job.requestId,images)){state.undo.push(before);state.redo=[];changed=true;toast('智能生成图片已加入详情页');}}catch(error){if(state.doc!==owner)return;const original=docContent().generationJobs.find(j=>j.requestId===job.requestId);if(original){original.error=`图片已生成，插入失败：${error.message}。缩小项目后检查结果。`;original.status='等待插入';changed=true;}}}
      }
      if(changed){markDirty();render();await save();}else if(recoveryChanged)renderLeft();
      if(!changed&&explicit)toast('任务状态已更新');
    }catch(error){if(explicit)toast(userErrorMessage(error));}finally{polling=false;clearTimeout(pollTimer);if(state.visible&&state.doc?.content.generationJobs.some(j=>!j.imported&&j.taskIds?.length&&['已提交','排队中','生成中','等待插入'].includes(j.status)))pollTimer=setTimeout(()=>void pollJobs(),4000);}
  }
  const png=canvas=>new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG导出失败，请缩小详情页后重试')),'image/png'));
  async function exportImages(moduleId){
    if(state.exporting||!state.doc)return;state.exporting=true;renderHeader();const owner=state.doc,content=clone(owner.content),title=owner.title;
    try{validateDetailExport(content,moduleId&&moduleId!=='all'?[moduleId]:undefined);await save();const modules=moduleId&&moduleId!=='all'?content.modules.filter(m=>m.id===moduleId):content.modules;if(!modules.length)throw new Error('没有可以导出的模块');
      if(moduleId==='all'){const files=[];for(let index=0;index<modules.length;index++){const canvas=document.createElement('canvas');await paintModule(canvas,modules[index],{strict:true,content});files.push({name:`${safeName(title)}_${String(index+1).padStart(2,'0')}_${safeName(modules[index].name)}.png`,blob:await png(canvas)});canvas.width=canvas.height=1;}await downloads.saveFiles(files);}
      else {const size=moduleId?{width:content.width,height:modules[0].height}:detailDimensions(content),canvas=document.createElement('canvas');canvas.width=size.width;canvas.height=size.height;const ctx=canvas.getContext('2d');let top=0;for(const module of modules){const piece=document.createElement('canvas');await paintModule(piece,module,{strict:true,content});ctx.drawImage(piece,0,top);top+=module.height;piece.width=piece.height=1;}await downloads.saveFiles([{name:`${safeName(title)}${moduleId?`_${safeName(modules[0].name)}`:''}.png`,blob:await png(canvas)}]);canvas.width=canvas.height=1;}
    }catch(error){if(error.moduleId){state.selectedModule=error.moduleId;state.selectedElement=error.elementId;root.classList.add('de-show-properties');render();requestAnimationFrame(()=>$(`[data-de-page="${CSS.escape(error.moduleId)}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'}));}throw error;}
    finally{state.exporting=false;renderHeader();}
  }
  return {
    get busy(){return state.uploading||state.submitting||state.exporting;},
    settingsChanged(){
      const cfg=getSettings?.()||{},key=providerKey(cfg);
      if(controlsProvider!==key){captureSmartDraft();state.smartDraft={...state.smartDraft,...generationPreferences.read('detail',cfg,state.smartDraft)};controlsProvider=key;if(initialized)renderLeft({capture:false});}
      else if(initialized)updateGenerationControls();
    },
    async show(){initialize();state.visible=true;root.hidden=false;render();await library();if(!state.doc&&state.library.length){try{loadDoc(state.library[0]);}catch(error){toast(userErrorMessage(error));}}if(state.fit){fitZoom();renderHeader();void renderPages();}void pollJobs();},
    hide(){state.visible=false;clearTimeout(pollTimer);root.hidden=true;if(state.dirty)void save().catch(()=>{});},
    async refresh(){if(!initialized)return;await library();if(state.tab==='smart')renderLeft();void pollJobs();}
  };
}
