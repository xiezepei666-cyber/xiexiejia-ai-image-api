import {resolutionStatus,taskResolutionWarning} from './resolution-support.mjs';
import { FASHION_PRESETS, FASHION_OUTPUTS, FASHION_GARMENTS, FASHION_VARIANT_GARMENTS, fashionPreset, normalizeFashionDesign, fashionPrompt, fashionTemplate, fashionRoles, fashionAssetSlots, newFashionDesign } from './fashion-design.mjs';
import { createImageEditor, normalizeEditDocument } from './image-editor.mjs';
import { createDesignColorPicker } from './design-color-picker.mjs';
import { PLANNING_SUBMISSION_TIMEOUT_MS } from './planning-options.mjs';
import { userErrorMessage } from './error-messages.mjs';
import { taskBackupLabel } from './backup-settings.mjs';
import { uploadImage } from './image-upload.mjs';
import { hasPendingFreePlan, freePlanningStatus } from './free-plan.mjs';
import {imageCapabilities,resolveProtocolSize} from './image-protocol.mjs';
import {generationPreferences} from './generation-preferences.mjs';
import {syncTaskCards} from './history-browser.mjs';
import {thumbnailUrl} from './image-viewer.mjs';
import {taskElapsedText,taskRunSeconds} from './task-timing.mjs';

function restoredContext(value){
  return value&&/^[a-f0-9-]{36}$/.test(value.id||'')&&/^[a-f0-9]{64}$/.test(value.image?.id||'')&&typeof value.prompt==='string'?{id:value.id,prompt:value.prompt.slice(0,6000),image:{id:value.image.id,url:`/media/${value.image.id}`,name:String(value.image.name||'上轮结果').slice(0,150)}}:null;
}
function imageEditDraft(value){
  if(!value||!/^[a-f0-9]{64}$/.test(value.sourceId||''))throw new Error('原始编辑素材无效');
  return {sourceId:value.sourceId,sourceName:String(value.sourceName||'参考图片').slice(0,150),sourceMarked:value.sourceMarked===true,document:normalizeEditDocument(value.document)};
}
export function restoreFreeDraft(value){
  const content=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const seen=new Set(),assets=[];
  for(const a of Array.isArray(content.assets)?content.assets:[]){if(!a||typeof a.id!=='string'||!/^[a-f0-9]{64}$/.test(a.id)||seen.has(a.id))continue;seen.add(a.id);let edit;try{if(a.edit)edit=imageEditDraft(a.edit);}catch{}assets.push({id:a.id,url:`/media/${a.id}`,name:String(a.name||'参考图片').slice(0,150),...(edit?{edit}:{})});if(assets.length===10)break;}
  const params=content.parameters&&typeof content.parameters==='object'?content.parameters:{};
  const pendingValue=content.pending&&/^[a-f0-9-]{36}$/.test(content.pending.requestId||'')&&typeof content.pending.signature==='string'?content.pending:null;
  const pending=pendingValue?{requestId:pendingValue.requestId,signature:pendingValue.signature,...(pendingValue.retryPlanningRequired===true?{retryPlanningRequired:true}:{}),...(restoredContext(pendingValue.contextSnapshot)?{contextSnapshot:restoredContext(pendingValue.contextSnapshot)}:{})}:null;
  let fashionDesign=null;try{fashionDesign=normalizeFashionDesign(content.fashionDesign);}catch{}
  const recipes={};for(const [key,value] of Object.entries(content.designRecipes||{})){try{const d=normalizeFashionDesign(value);if(d?.preset===key)recipes[key]=d;}catch{}}
  const options=content.intelligence||{},selected=options.selected;
  const selectedContext=restoredContext(selected);
  return {fashionDesign,designRecipes:recipes,prompt:typeof content.prompt==='string'?content.prompt.slice(0,6000):'',assets,parameters:{quality:params.quality,ratio:params.ratio,resolution:params.resolution,count:Number.isInteger(params.count)&&params.count>=1&&params.count<=10?params.count:1},intelligence:{enabled:options.enabled!==false,continuePrevious:options.continuePrevious!==false,selected:selectedContext},pending};
}
export function remapFreeMentions(text,before,after){return text.replace(/@图(\d+)/g,(token,n)=>{const asset=before[Number(n)-1],index=after.findIndex(a=>a.id===asset?.id);return index<0?`@已移除图${n}`:`@图${index+1}`;});}

export function createFreeCreation({root,api,toast,icon,escape,getSettings,getSettingsBusy=()=>false,openPreview,openTaskPreview,confirmAction,onTaskAction,onTasks,openSettings,onDownload,openLibrary}) {
  let documents=[],current=null,assets=[],tasks=[],visible=false,documentsLoad,busy=false,saveTimer,pollTimer,clockTimer,pending=null,dirty=false,saveChain=Promise.resolve(),historySignature='',initialized=false,dragIndex=null,conflicted=false,openSequence=0,viewSequence=0,creationId=crypto.randomUUID();
  const $=id=>root.querySelector(`#free-${id}`),states={queued:'排队中',running:'生成中',succeeded:'已完成',failed:'生成失败',interrupted:'已中断',canceled:'已取消'};
  const providerKey=cfg=>JSON.stringify([cfg.activeProfileId,imageCapabilities(cfg)]);
  let controlsProvider='',selectedContext=null,fashion=null,designGroup='free',recipes={},uploadSlot=null,examplesLoaded=false,exampleSignature='';const examples=new Map();
  const assetSlots=()=>fashionAssetSlots(fashion,assets),inputAssets=()=>assetSlots().filter(Boolean);
  root.innerHTML=`<aside class="free-history"><header><h2>历史创作</h2><button class="text-button" id="free-collapse" aria-label="收起历史">${icon('panel')}</button></header><button class="quiet-button free-new" id="free-new">${icon('plus')} 新建对话</button><div id="free-conversations" class="free-conversations"></div><p class="free-history-note">对话与作品保存在本机</p></aside><section class="free-stage"><button class="quiet-button free-history-toggle" id="free-history-toggle">${icon('panel')} 历史创作</button><div class="free-thread" id="free-thread" aria-live="polite"></div><div class="free-welcome" id="free-welcome"><span class="free-eyebrow">小谢家 · 灵感工作台</span><h2>让灵感，成为下一款。</h2><p>从一张参考图、一个细节，开始你的创作。</p></div><form class="free-composer" id="free-form"><div class="free-inputs" id="free-inputs"></div><label class="sr-only" for="free-prompt">图片创作要求</label><textarea id="free-prompt" maxlength="6000" placeholder="上传参考图片、输入文字或 @图片，描述你的图片创作要求。" rows="2"></textarea><div class="free-composer-toolbar"><button class="free-add" id="free-upload" type="button" aria-label="上传自由创作参考图片">${icon('plus')}</button><span class="free-kind">${icon('image')} 图片生成</span><label class="free-api"><span>API接口</span><select id="free-profile" data-generation-profile aria-label="自由创作API接口"></select></label><select id="free-quality" aria-label="自由创作画质"></select><select id="free-ratio" aria-label="自由创作比例"></select><select id="free-resolution" aria-label="自由创作分辨率"></select><select id="free-count" aria-label="自由创作张数">${Array.from({length:10},(_,i)=>`<option value="${i+1}">${i+1}张</option>`).join('')}</select><button type="submit" class="free-send" id="free-send" aria-label="开始自由创作">${icon('upload')}</button></div><div class="free-composer-meta"><span id="free-summary"></span><span id="free-saved" role="status"></span><button type="button" class="text-button gold" id="free-copy" hidden>保存副本</button></div></form><input type="file" id="free-file" accept="image/png,image/jpeg,image/webp" multiple hidden></section>`;
  root.classList.add('history-collapsed','design-panel-right');
  const stageActions=document.createElement('div');stageActions.className='free-stage-actions';
  $('history-toggle').before(stageActions);stageActions.append($('history-toggle'),$('new'));
  const garment='<svg viewBox="0 0 100 110" aria-hidden="true"><path d="M34 12 15 22 5 46 23 54 29 42 25 98 75 98 71 42 77 54 95 46 85 22 66 12Q50 31 34 12Z" fill="currentColor"/><path d="M34 12Q50 40 66 12M50 28V96M29 42 34 22M71 42 66 22" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="2"/></svg>';
  $('form').insertAdjacentHTML('beforebegin','<section class="design-tools" id="free-design-tools"><nav class="design-tabs" aria-label="创作分类"><button type="button" data-design-group="free" aria-pressed="true">'+icon('spark')+' 自由创作</button><button type="button" data-design-group="remix" aria-pressed="false">'+icon('shirt')+' 改款设计</button><button type="button" data-design-group="create" aria-pressed="false">'+icon('plus')+' 新款创作</button><button type="button" class="design-fold" id="free-design-fold" aria-controls="free-design-gallery" aria-expanded="false" hidden>展开工具</button></nav><div id="free-design-gallery" class="design-gallery" hidden><header><div><span class="design-kicker">从这里开始</span><h3 id="free-gallery-title">为你的灵感，找到合适的工具</h3></div><p id="free-gallery-note">保留心动的细节，探索更多可能</p></header><div id="free-design-cards" class="design-cards"></div><p class="design-footnote">图形为功能示意 · 使用你自己的素材开始设计</p></div></section>');
  stageActions.after(root.querySelector('.design-tabs'));
  $('design-gallery').insertAdjacentHTML('afterbegin','<div class="design-panel-controls"><button type="button" data-design-layout="top" aria-label="工具放在上方" aria-pressed="false">'+icon('panel')+' 上方</button><button type="button" data-design-layout="right" aria-label="工具放在右侧" aria-pressed="true">'+icon('panel')+' 右侧</button></div>');
  $('form').insertAdjacentHTML('afterend','<section class="design-inspiration" id="free-inspiration" hidden><header><h3>灵感</h3><p>来自你的本机设计作品</p></header><div id="free-inspiration-grid"></div></section>');
  function acceptExamples(rows){
    for(const task of rows)if(task.request?.fashionDesign?.version===2&&task.status==='succeeded'&&task.images?.length)examples.set(task.id,task);
    const sorted=[...examples.values()].sort((a,b)=>String(b.created).localeCompare(String(a.created))).slice(0,50);examples.clear();for(const task of sorted)examples.set(task.id,task);
    const signature=JSON.stringify([...examples.values()].map(t=>[t.id,t.images.map(a=>a.id)]));if(signature===exampleSignature)return;exampleSignature=signature;renderCards();
    const list=[...examples.values()].slice(0,15);$('inspiration').hidden=!list.length;
    $('inspiration-grid').innerHTML=list.map(t=>`<article><button type="button" data-design-example="${t.id}" aria-label="预览${escape(fashionPreset(t.request.fashionDesign.preset)?.title||'设计作品')}"><img src="${escape(thumbnailUrl(t.images[0]))}" alt="${escape(fashionPreset(t.request.fashionDesign.preset)?.title||'设计作品')}" loading="lazy"></button><footer><span>${escape(fashionPreset(t.request.fashionDesign.preset)?.title||'设计作品')}</span><button type="button" data-design-same="${t.id}">一键同款</button></footer></article>`).join('');updateSummary();
  }
  function renderCards(){
    const preset=fashionPreset(fashion?.preset),list=FASHION_PRESETS.filter(p=>p.group===designGroup);
    $('design-cards').innerHTML=list.map((p,i)=>{
      const roles=fashionRoles({version:2,preset:p.id}),sample=[...examples.values()].find(t=>t.request.fashionDesign.preset===p.id),thumb=(asset,label)=>`<span class="design-example-thumb"><img src="${escape(thumbnailUrl(asset))}" alt="${escape(label)}" loading="lazy"></span>`;
      const diagram=sample?[...(sample.inputs||[]).slice(0,2).map((a,n)=>thumb(a,roles[n]||'参考图')),'<span class="design-arrow">→</span>',thumb(sample.images[0],'生成结果')].join(''):`<span class="design-swatch design-source">${roles.length?garment:icon('edit')}</span>${roles.length>1?`<span class="design-mini-material ${p.id}">${p.id==='recolor'?'色':p.id==='reference-edit'?'款':'纹'}</span>`:''}<span class="design-arrow">→</span><span class="design-swatch design-result ${p.group}">${p.group==='create'?`<span class="design-mini-series">${Array.from({length:p.id==='bestseller-variants'?4:p.id==='bestseller-proposal'?3:6},()=>garment).join('')}</span>`:garment}</span>`;
      return `<article class="design-card ${p.id===preset?.id?'selected':''}"><button type="button" class="design-card-select" data-design-preset="${p.id}" aria-pressed="${p.id===preset?.id}"><div class="design-card-top"><strong>${p.title}</strong><span>${String(i+1).padStart(2,'0')}</span></div><div class="design-illustration">${diagram}</div><p>${p.hint}</p><span class="design-card-link">${roles.length?roles.join(' + '):'文字描述'} ${icon('plus')}</span></button>${sample?`<button type="button" class="design-example-preview" data-design-example="${sample.id}">查看本机示例</button>`:''}</article>`;
    }).join('');
  }
  $('prompt').insertAdjacentHTML('beforebegin','<details id="free-template-editor" class="design-template" hidden><summary>完整设计提示词 · 可编辑</summary><textarea id="free-design-prompt" maxlength="5500" aria-label="完整设计提示词"></textarea><div><span id="free-template-status"></span><button type="button" id="free-template-reset" class="text-button">恢复模板</button></div></details>');
  $('form').insertAdjacentHTML('afterend',`<dialog class="settings-dialog free-settings-dialog" id="free-settings-dialog" aria-labelledby="free-settings-title">
    <header class="dialog-header"><h2 id="free-settings-title">创作设置</h2><button type="button" class="icon-button" id="free-settings-close" aria-label="关闭创作设置">${icon('close')}</button></header>
    <div class="settings-body">
      <div id="free-settings-tools"><button type="button" class="quiet-button" id="free-library">${icon('folder')} 从本地作品选择</button></div>
      <section id="free-design-options" class="design-options" aria-labelledby="free-design-title" hidden>
        <h3 id="free-design-title"></h3>
        <div id="free-design-fields" class="design-fields"></div>
        <div id="free-color-label" class="design-color-setting" hidden>
          <label for="free-design-color">目标颜色</label><input type="color" id="free-design-color" value="#584638"><span id="free-color-value">#584638</span>
        </div>
        <label id="free-strength-label" hidden>变化程度<select id="free-design-strength"><option>保守变化</option><option selected>适度创新</option><option>大胆创新</option></select></label>
      </section>
    </div>
  </dialog>`);
  const composerSettings=$('settings-dialog');
  const settingsBody=composerSettings.querySelector('.settings-body');
  settingsBody.prepend(root.querySelector('.free-api'));
  $('upload').insertAdjacentHTML('afterend',`<button type="button" class="free-add" id="free-settings-open" aria-label="创作设置" title="创作设置" aria-haspopup="dialog">${icon('settings')}</button>`);
  $('settings-open').onclick=()=>{if(!busy&&!getSettingsBusy())composerSettings.showModal();};
  $('settings-close').onclick=()=>composerSettings.close();
  $('color-label').insertAdjacentHTML('beforeend','<button type="button" id="free-pick-color" class="quiet-button">色板 / 取色</button><button type="button" id="free-apply-color" class="quiet-button">用作颜色图</button>');
  function designValue(){return fashion?{...fashion,brief:$('prompt').value}:null;}
  function designError(){if(!fashion)return '';try{fashionPrompt(designValue(),inputAssets().map(a=>a.id));return '';}catch(error){return error.message;}}
  function renderTemplate(){
    const v2=fashion?.version===2;$('template-editor').hidden=!v2;if(!v2)return;
    $('design-prompt').value=fashion.promptOverride||fashionTemplate(fashion);
    $('template-status').textContent=fashion.promptOverride?'使用自定义提示词；恢复模板后可调整参数':'参数会同步到此提示词，补充要求会一并发送';
    for(const node of $('design-fields').querySelectorAll('input,select'))node.disabled=busy||Boolean(fashion.promptOverride);
  }
  function renderFields(){
    const p=fashionPreset(fashion?.preset);$('design-fields').innerHTML='';if(fashion?.version!==2)return;
    const field=(key,label,placeholder='')=>`<label>${label}<input data-design-field="${key}" value="${escape(fashion[key])}" placeholder="${placeholder}" maxlength="400"></label>`;
    const choose=(key,label,values)=>`<label>${label}<select data-design-field="${key}">${values.map(v=>`<option ${fashion[key]===v?'selected':''}>${escape(v)}</option>`).join('')}</select></label>`;
    let html='';
    if(p.group==='remix'&&p.id!=='reference-edit')html+=field('part','修改部位','整件服装 / 领口 / 袖子 / 红框区域');
    if(p.id==='description-edit')html+=field('newStyle','改成什么款式','例如：方领、短泡泡袖');
    if(p.id==='reference-edit')html+=field('referenceElement','图2的设计元素','例如：领口的蝴蝶结')+field('targetLocation','放到图1哪里','例如：领口中央');
    if(p.group==='create')html+=`<label>每张图款数<input type="number" min="1" max="24" data-design-field="looks" value="${fashion.looks}"></label>`;
    if(['detail-create','fabric-create','description-create'].includes(p.id))html+=field('style','风格 / 品牌参考','例如：法式复古、简约通勤');
    if(p.group==='create'&&p.id!=='bestseller-proposal')html+=choose('garmentType','设计品类',p.id==='bestseller-variants'?FASHION_VARIANT_GARMENTS:['',...FASHION_GARMENTS])+choose('outputType','展示形式',FASHION_OUTPUTS);
    $('design-fields').innerHTML=html;renderTemplate();
  }
  function renderDesign(){
    const preset=fashionPreset(fashion?.preset),wasDesign=root.classList.contains('has-design');
    root.classList.toggle('has-design',Boolean(preset));
    $('design-fold').hidden=!preset;
    if(!preset||!wasDesign)setDesignToolsOpen(Boolean(preset));
    root.classList.toggle('design-text-only',Boolean(preset&&fashion.version===1&&!preset.roles.length));
    $('design-options').hidden=!preset;root.querySelector('.free-intelligence').hidden=Boolean(preset);$('context-toggle').hidden=Boolean(preset);
    $('prompt').maxLength=preset?4000:6000;
    $('prompt').placeholder=preset?(preset.briefRequired?'写下你的设计要求，例如：短款夹克，翻领，宽松落肩，适合早春。':'补充你的设计要求（可选），例如：仅修改袖子，其他细节保持不变。'):'上传参考图片、输入文字或 @图片，描述你的图片创作要求。';
    if(preset){$('design-title').textContent=preset.title;$('design-color').value=fashion.color;$('color-value').textContent=fashion.color;$('design-strength').value=fashion.strength||'适度创新';}
    $('color-label').hidden=preset?.id!=='recolor';$('strength-label').hidden=preset?.group!=='create'||fashion?.version===2;$('apply-color').hidden=fashion?.version!==2;$('pick-color').hidden=fashion?.version!==2;renderFields();renderTemplate();
    const count=$('count').value||'1',max=fashion?.version===2?6:10;$('count').innerHTML=Array.from({length:max},(_,i)=>`<option value="${i+1}">${i+1}张</option>`).join('');$('count').value=String(Math.min(Number(count),max));
    for(const b of root.querySelectorAll('[data-design-group]'))b.setAttribute('aria-pressed',String(b.dataset.designGroup===designGroup));
    $('gallery-title').textContent=designGroup==='remix'?'改款工具':'新款工具';
    $('gallery-note').textContent=designGroup==='remix'?'6 种改款方式':'5 种创作方式';
    renderCards();
  }
  function selectDesign(group,id){
    if(busy||getSettingsBusy())return;
    setComposerCompact(false);
    setDesignToolsOpen(group!=='free');
    if(fashion)recipes[fashion.preset]=designValue();
    designGroup=group;const p=fashionPreset(id)||FASHION_PRESETS.find(p=>p.group===group);
    if(group==='free')fashion=null;else {
      const previous=recipes[p.id];fashion=previous?.version===2?normalizeFashionDesign(previous):newFashionDesign(p.id);
      fashion.slots=fashionRoles(fashion).map((_,i)=>assets[i]?.id||'');fashion.markedIds=fashion.markedIds.filter(id=>assets.some(a=>a.id===id));$('prompt').value=fashion.brief;
    }
    pending=null;selectedContext=null;uploadSlot=null;
    renderDesign();renderAssets();changed();
  }
  $('design-color').oninput=()=>{if(fashion){fashion.color=$('design-color').value;$('color-value').textContent=fashion.color;changed();}};
  $('design-strength').onchange=()=>{if(fashion){fashion.strength=$('design-strength').value;changed();}};
  $('design-fields').oninput=e=>{const key=e.target.dataset.designField;if(!key||fashion?.version!==2||busy)return;fashion[key]=key==='looks'?Number(e.target.value):e.target.value;try{renderTemplate();}catch{}changed();};
  $('design-prompt').oninput=()=>{if(fashion?.version===2){fashion.promptOverride=$('design-prompt').value;for(const node of $('design-fields').querySelectorAll('input,select'))node.disabled=Boolean(fashion.promptOverride);$('template-status').textContent='使用自定义提示词；恢复模板后可调整参数';changed();}};
  $('template-reset').onclick=()=>{if(fashion?.version===2&&!busy){fashion.promptOverride='';renderTemplate();changed();}};
  async function applyColor(){
    if(busy||fashion?.preset!=='recolor'||fashion.version!==2)return false;const recipe=fashion;
    const color=fashion.color,canvas=document.createElement('canvas');canvas.width=canvas.height=256;canvas.getContext('2d').fillStyle=color;canvas.getContext('2d').fillRect(0,0,256,256);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(blob&&fashion===recipe)return upload([new File([blob],`颜色-${color.slice(1)}.png`,{type:'image/png'})],1);return false;
  }
  $('apply-color').onclick=applyColor;
  const colorPicker=createDesignColorPicker({onSelect:async color=>{if(busy||fashion?.preset!=='recolor')throw new Error('请先选择服装换色');fashion.color=color;$('design-color').value=color;$('color-value').textContent=color;if(!await applyColor())throw new Error('颜色图未添加成功，请重试');}});
  $('pick-color').onclick=()=>{if(!busy&&fashion?.version===2)colorPicker.open(fashion.color);};
  $('library').onclick=()=>{if(!busy){composerSettings.close();openLibrary?.(asset=>{if(busy)return false;const added=assignAsset(asset);if(added){setComposerCompact(false);renderAssets();changed();}return added;});}};
  $('settings-tools').insertAdjacentHTML('beforeend','<button type="button" class="quiet-button" id="free-writing">'+icon('edit')+' AI 帮写</button>');
  const writingDialog=document.createElement('dialog');writingDialog.className='design-writing-dialog';writingDialog.setAttribute('aria-label','AI帮写');document.body.append(writingDialog);
  writingDialog.innerHTML='<header><strong>AI 帮写</strong><button type="button" data-writing-close aria-label="关闭AI帮写">×</button></header><p>结合当前素材与需求完善设计描述，预览后应用。使用已配置的文字 / 识图接口。</p><textarea data-writing-input maxlength="4000" aria-label="帮写需求" placeholder="描述想要的服装风格、款式和细节"></textarea><textarea data-writing-result maxlength="5500" aria-label="帮写结果" hidden></textarea><p data-writing-status role="status"></p><footer><button type="button" data-writing-cancel hidden>停止帮写</button><button type="button" data-writing-start class="gold-button">开始帮写</button><button type="button" data-writing-apply class="gold-button" hidden>应用到设计</button></footer>';
  const w=selector=>writingDialog.querySelector(selector);let writing=false,writingId=null,writingFailed=false;
  $('writing').onclick=()=>{if(busy)return;composerSettings.close();writingFailed=false;w('[data-writing-start]').textContent='开始帮写';w('[data-writing-input]').value=$('prompt').value;w('[data-writing-result]').hidden=true;w('[data-writing-apply]').hidden=true;w('[data-writing-status]').textContent='';writingDialog.showModal();};
  w('[data-writing-close]').onclick=()=>{if(!writing)writingDialog.close();};writingDialog.addEventListener('cancel',e=>{if(writing)e.preventDefault();});
  w('[data-writing-input]').oninput=()=>{writingFailed=false;w('[data-writing-start]').textContent='开始帮写';};
  w('[data-writing-start]').onclick=async()=>{
    if(writing||busy)return;const prompt=w('[data-writing-input]').value.trim();if(!prompt)return w('[data-writing-status]').textContent='请填写帮写需求';
    if(fashion?.version===2&&fashion.slots.some(id=>!id))return w('[data-writing-status]').textContent='请先补齐当前功能的主要素材，避免图片角色错位';
    writing=true;busy=true;writingId=crypto.randomUUID();w('[data-writing-input]').disabled=true;w('[data-writing-start]').disabled=true;w('[data-writing-close]').disabled=true;w('[data-writing-cancel]').hidden=false;w('[data-writing-result]').hidden=true;w('[data-writing-apply]').hidden=true;w('[data-writing-status]').textContent='正在帮写…';updateSummary();
    try{const result=await api('/api/design-writing',{method:'POST',timeout:PLANNING_SUBMISSION_TIMEOUT_MS,body:{requestId:writingId,profileId:getSettings()?.activeProfileId,prompt,inputIds:inputAssets().map(a=>a.id),template:fashion?.version===2?(fashion.promptOverride||fashionTemplate(fashion)):'',force:writingFailed}});
      if(result.status!=='succeeded'||result.cancelled)throw new Error(result.error||'帮写未完成，请明确重新帮写');
      w('[data-writing-result]').value=result.text;w('[data-writing-result]').hidden=false;w('[data-writing-apply]').hidden=false;w('[data-writing-status]').textContent='帮写完成，请检查后应用';writingFailed=false;
    }catch(error){writingFailed=true;w('[data-writing-status]').textContent=userErrorMessage(error);}finally{writing=false;busy=false;writingId=null;w('[data-writing-input]').disabled=false;w('[data-writing-start]').disabled=false;w('[data-writing-close]').disabled=false;w('[data-writing-cancel]').hidden=true;w('[data-writing-start]').textContent=writingFailed?'重新帮写':'开始帮写';updateSummary();}
  };
  w('[data-writing-cancel]').onclick=async()=>{if(!writingId)return;try{await api(`/api/submissions/${writingId}/cancel`,{method:'POST',body:{}});w('[data-writing-status]').textContent='正在停止帮写…';}catch(error){w('[data-writing-status]').textContent=userErrorMessage(error);}};
  w('[data-writing-apply]').onclick=()=>{if(writing)return;const text=w('[data-writing-result]').value.trim();if(!text)return;if(fashion?.version===2){fashion.promptOverride=text;$('prompt').value='';renderTemplate();$('template-editor').open=true;}else $('prompt').value=text;changed();writingDialog.close();};
  function setDesignToolsOpen(open){
    $('design-tools').hidden=$('design-gallery').hidden=!open;
    $('design-fold').textContent=open?'收起工具':'展开工具';
    $('design-fold').setAttribute('aria-expanded',String(open));
  }
  $('design-fold').onclick=()=>setDesignToolsOpen($('design-gallery').hidden);
  function parameters(){return Object.fromEntries(['quality','ratio','resolution','count'].map(id=>[id,id==='count'?Number($(id).value):$(id).value]));}
  settingsBody.insertAdjacentHTML('beforeend','<div class="free-intelligence"><div class="free-intelligence-options"><label><input type="checkbox" id="free-planning" checked>智能创作</label><button type="button" class="text-button" data-open-planning>解析设置</button><span id="free-planning-note"></span></div></div>');
  $('count').insertAdjacentHTML('afterend','<label class="free-context-toggle" id="free-context-toggle"><input type="checkbox" id="free-context" checked>衔接上轮</label>');
  $('form').querySelector('.free-composer-toolbar').insertAdjacentHTML('afterend','<div id="free-context-preview" class="free-context-preview" hidden></div>');
  settingsBody.querySelector('[data-open-planning]').onclick=()=>composerSettings.close();
  function setComposerCompact(compact){
    $('form').classList.toggle('is-compact',compact);
    $('prompt').rows=compact?1:2;
    $('prompt').style.height='';
  }
  for(const event of ['focus','pointerdown'])$('prompt').addEventListener(event,()=>{if($('form').classList.contains('is-compact'))setComposerCompact(false);});
  function intelligence(){return {enabled:$('planning').checked,continuePrevious:$('context').checked,selected:selectedContext};}
  function draft(){return {prompt:$('prompt').value,assets:assets.map(a=>({id:a.id,url:a.url,name:a.name,...(a.edit?{edit:a.edit}:{})})),parameters:parameters(),intelligence:intelligence(),designRecipes:{...recipes,...(fashion?{[fashion.preset]:designValue()}:{})},...(fashion?{fashionDesign:designValue()}:{}),...(pending?{pending}:{} )};}
  function matchingPendingRequest(){
    if(!pending||!current)return null;
    let previous;try{previous=JSON.parse(pending.signature);}catch{return null;}
    if(!previous||typeof previous!=='object'||Array.isArray(previous))return null;
    const currentRequest={mode:'free',profileId:getSettings()?.activeProfileId,inputIds:assets.map(asset=>asset.id),prompt:$('prompt').value.trim(),...parameters(),...($('planning').checked?{freeStrategy:'planned-v1'}:{}),conversationId:current.id};
    return Object.keys(currentRequest).every(key=>JSON.stringify(previous[key])===JSON.stringify(currentRequest[key]))&&previous.freeStrategy===currentRequest.freeStrategy?previous:null;
  }
  function contextTask(){
    if(fashion||!$('planning').checked||!$('context').checked)return null;
    const previousPending=matchingPendingRequest();
    if(previousPending){
      const id=previousPending.freeContextTaskId;if(!id)return null;
      if(pending.contextSnapshot?.id===id)return pending.contextSnapshot;
      if(selectedContext?.id===id)return selectedContext;
      const task=tasks.find(task=>task.id===id&&task.status==='succeeded'&&task.images?.length);
      return task?{id:task.id,prompt:task.request.prompt,image:task.images.at(-1)}:null;
    }
    if(selectedContext)return selectedContext;
    const previous=[...tasks].reverse().find(task=>task.status==='succeeded'&&task.images?.length);
    return previous?{id:previous.id,prompt:previous.request.prompt,image:previous.images.at(-1)}:null;
  }
  function renderContext(){
    const context=contextTask(),preview=$('context-preview');preview.hidden=!context;
    const imageNumber=context?([...new Set([...assets.map(asset=>asset.id),context.image.id])].indexOf(context.image.id)+1):0;
    preview.innerHTML=context?`<button type="button" data-free-context-preview aria-label="预览衔接的上一轮结果"><img src="${escape(thumbnailUrl(context.image))}" alt="上轮结果"></button><span>图${imageNumber} · 衔接已完成的上一轮结果 · ${escape(context.prompt.slice(0,55))}</span>${selectedContext?'<button type="button" class="text-button" id="free-latest-context">改用最近结果</button>':''}`:'';
    $('planning-note').textContent=$('planning').checked?'提交后后台解析再生成，可继续添加任务；增加一次文字或识图请求':'原文直传 · 不解析，也不自动衔接上轮';
    $('context').disabled=busy||getSettingsBusy()||!$('planning').checked;
    return context;
  }
  function renderList(){
    $('conversations').innerHTML=documents.length?documents.map(d=>`<button class="free-conversation ${current?.id===d.id?'active':''}" data-conversation="${d.id}"><span>${escape(d.title)}</span><small>${new Date(d.updated).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'})}</small></button>`).join(''):'<p class="free-history-empty">还没有对话<br>写下第一个创意，开始创作</p>';
  }
  function syncControls(saved){
    const cfg=getSettings()||{},cap=imageCapabilities(cfg),values=saved||parameters();
    controlsProvider=providerKey(cfg);
    for(const [id,choices] of [['quality',cap.qualities],['ratio',cap.ratios.map(v=>[v,v==='auto'?'自动比例':v])],['resolution',cap.resolutions]]){
      $(id).innerHTML=choices.map(([value,label])=>`<option value="${escape(value)}">${escape(label==='模型默认'?'自动画质':label)}</option>`).join('');
      const fallback={quality:'auto',ratio:'3:4',resolution:'2K'}[id];
      $(id).value=choices.some(([v])=>v===values[id])?values[id]:choices.some(([v])=>v===fallback)?fallback:choices[0][0];
    }
    $('count').value=String(Math.min(values.count||1,fashion?.version===2?6:10));updateSummary();
  }
  function updateSummary(){
    const cfg=getSettings()||{},picker=$('profile'),profiles=cfg.profiles||[],profileOptions=profiles.map(p=>`<option value="${escape(p.id)}">${escape(p.name)} · ${escape(p.model)}</option>`).join('')||'<option value="">请先配置接口</option>';
    if(picker.innerHTML!==profileOptions)picker.innerHTML=profileOptions;
    picker.value=cfg.activeProfileId||'';picker.dataset.profileBusy=String(busy);
    let size='';try{const p=parameters();size=resolveProtocolSize(getSettings()||{},p.ratio,p.resolution);}catch{}
    const context=renderContext(),inputCount=fashion?inputAssets().length:new Set([...assets.map(a=>a.id),...(context?[context.image.id]:[])]).size;
    $('summary').textContent=busy?'正在处理，请稍候…':`本次 ${inputCount} 张参考图${context?'（含上轮结果）':''} · ${size&&size!=='auto'?size.replace('x',' × '):'尺寸自动'} · ${resolutionStatus(cfg,{kind:inputCount?'edit':'generation',ratio:$('ratio').value,resolution:$('resolution').value})} · Shift+Enter 换行`;
    const invalid=designError();$('send').disabled=busy||getSettingsBusy()||(fashion?Boolean(invalid):!$('prompt').value.trim());$('send').title=invalid||'开始生成';if(fashion&&!busy)$('summary').textContent=invalid||`${fashionPreset(fashion.preset).title} · ${inputCount} 张素材 · ${size.replace('x',' × ')} · 准备就绪`;
    for(const node of root.querySelectorAll('[data-design-group],[data-design-preset],#free-design-color,#free-design-strength'))node.disabled=busy||getSettingsBusy();
    for(const node of root.querySelectorAll('[data-design-field]'))node.disabled=busy||getSettingsBusy()||Boolean(fashion?.promptOverride);
    for(const node of root.querySelectorAll('#free-design-prompt,#free-template-reset,#free-apply-color,#free-pick-color,#free-library,[data-free-edit-image],[data-free-slot],[data-free-replace]'))node.disabled=busy||getSettingsBusy();
    $('writing').disabled=busy||getSettingsBusy();
    for(const node of root.querySelectorAll('.free-composer-toolbar select,#free-settings-open,#free-upload,[data-free-add],[data-free-remove],[data-free-mention],#free-new,[data-conversation],#free-planning,#free-latest-context,[data-open-planning]'))node.disabled=busy||getSettingsBusy();
    picker.disabled=busy||getSettingsBusy()||!profiles.length;
    $('prompt').disabled=busy;
    $('welcome').hidden=tasks.length>0;$('thread').hidden=!tasks.length;
    root.classList.toggle('has-conversation',tasks.length>0);
  }
  function renderAssets(){
    const slots=assetSlots(),roles=fashionRoles(fashion);
    $('inputs').innerHTML=slots.map((a,i)=>a?`<div class="free-reference" draggable="true" data-free-drag="${i}"><button type="button" data-free-preview="${i}" title="预览 ${escape(a.name)}"><img src="${escape(thumbnailUrl(a))}" alt="${escape(a.name)}"></button><button type="button" class="free-mention" data-free-mention="${i}">@图${i+1}${fashion?' · '+escape(roles[i]||'补充图'):''}</button>${fashion?.version===2?`<div class="design-image-actions"><button type="button" data-free-edit-image="${i}">编辑 / 框选</button><button type="button" data-free-replace="${i}">替换</button></div>`:''}<button type="button" class="free-remove" data-free-remove="${i}" aria-label="移除参考图${i+1}">${icon('close')}</button></div>`:`<button type="button" class="design-empty-slot" data-free-slot="${i}">${icon('plus')}<span>图${i+1} · ${escape(roles[i])}</span></button>`).join('')||`<button type="button" class="free-empty-upload" data-free-add aria-label="添加自由创作参考图片">${icon('plus')}</button>`;
    if(fashion?.version===2&&slots.length&&slots.length<10)$('inputs').insertAdjacentHTML('beforeend',`<button type="button" class="design-empty-slot supplemental" data-free-slot="${slots.length}">${icon('plus')}<span>补充图</span></button>`);
    root.classList.toggle('free-no-inputs',!slots.length);updateSummary();
  }
  function assignAsset(asset,slot){
    if(fashion?.version!==2){if(assets.some(a=>a.id===asset.id))return false;if(assets.length>=10){toast('参考图已满10张');return false;}assets.push(asset);return true;}
    const ordered=assetSlots();let index=slot??ordered.findIndex(a=>!a);if(index<0)index=ordered.length;
    if(index>=10){toast('设计素材最多 10 张');return false;}
    ordered[index]=asset;fashion.slots=ordered.slice(0,fashionRoles(fashion).length).map(a=>a?.id||'');assets=[...new Map(ordered.filter(Boolean).map(a=>[a.id,a])).values()];fashion.markedIds=fashion.markedIds.filter(id=>assets.some(a=>a.id===id));return true;
  }
  function changed(){initialized=true;++openSequence;dirty=true;$('saved').textContent='草稿待保存';clearTimeout(saveTimer);saveTimer=setTimeout(()=>void saveDraft().catch(error=>toast(userErrorMessage(error))),600);updateSummary();}
  function saveDraft(){
    clearTimeout(saveTimer);
    saveChain=saveChain.catch(()=>{}).then(async()=>{
      if(!dirty&&current)return current;
      if(!current&&!$('prompt').value.trim()&&!assets.length&&!pending&&!fashion)return null;
      const content=draft(),snapshot=JSON.stringify(content),title=current?.title||fashionPreset(fashion?.preset)?.title||$('prompt').value.trim().slice(0,32)||'新的创作';
      if(conflicted)throw new Error('此对话存在版本冲突，请先保存副本');
      const body={id:current?.id||creationId,expectedRevision:current?.revision||0,kind:'conversation',title,content};
      let value;
      try{value=await api('/api/documents',{method:'POST',body});}catch(error){
        // Read back an uncertain save; the same document ID never creates a second draft.
        try{const stored=await api(`/api/documents/${body.id}`);if(stored.title===title&&JSON.stringify(stored.content)===snapshot)value=stored;}catch{}
        if(!value)throw error;
      }
      current=value;documents=[value,...documents.filter(d=>d.id!==value.id)];dirty=JSON.stringify(draft())!==snapshot;
      $('saved').textContent=dirty?'草稿待保存':'已保存到本机';renderList();return current;
    }).catch(error=>{dirty=true;if(error.status===409)conflicted=true;$('saved').textContent=conflicted?'此对话已在另一页面修改；请保存副本':'保存失败，草稿仍保留';$('copy').hidden=!conflicted;throw error;});
    return saveChain;
  }
  async function newConversation({home=false}={}){
    if(busy)return;
    initialized=true;
    const token=++openSequence;
    try{
      if(dirty)await saveDraft();
      if(token!==openSequence)return;
      current=null;creationId=crypto.randomUUID();assets=[];tasks=[];pending=null;selectedContext=null;
      if(home){fashion=null;designGroup='free';recipes={};renderDesign();}
      else if(fashion?.version===2){fashion.slots=fashionRoles(fashion).map(()=>'');fashion.markedIds=[];}
      dirty=false;conflicted=false;historySignature='';$('prompt').value='';$('saved').textContent='';$('copy').hidden=true;
      setComposerCompact(false);
      syncControls({...generationPreferences.read('free',getSettings()||{}),count:1});renderAssets();renderList();renderThread();
      if(!home)$('prompt').focus();
      root.classList.remove('history-open');
    }catch(error){toast(userErrorMessage(error));}
  }
  async function openConversation(id){
    if(busy||current?.id===id)return;
    initialized=true;
    const token=++openSequence;
    try{if(dirty)await saveDraft();const value=await api(`/api/documents/${id}`);if(token!==openSequence)return;current=value;const d=restoreFreeDraft(value.content);assets=d.assets;fashion=d.fashionDesign;recipes=d.designRecipes;designGroup=fashionPreset(fashion?.preset)?.group||'free';renderDesign();setComposerCompact(false);pending=d.pending;selectedContext=d.intelligence.selected;$('planning').checked=d.intelligence.enabled;$('context').checked=d.intelligence.continuePrevious;$('prompt').value=d.prompt;dirty=false;conflicted=false;$('copy').hidden=true;$('saved').textContent='已恢复本机对话';syncControls(d.parameters);tasks=[];historySignature='';renderAssets();renderList();await refresh();root.classList.remove('history-open');}catch(error){if(token===openSequence)toast(userErrorMessage(error));}
  }
  async function continueDesign(task,{assets:inputs,prompt}={}){
    if(busy||getSettingsBusy()||!inputs?.length)return false;
    initialized=true;
    const conversationId=task.request.conversationId;
    if(conversationId&&current?.id!==conversationId){
      await openConversation(conversationId);
      if(current?.id!==conversationId)return false;
    }
    const needsCleanComposer=Boolean(fashion||pending||(prompt!==undefined&&(assets.length||$('prompt').value.trim())));
    if(needsCleanComposer){
      const previousId=creationId;
      await newConversation({home:true});
      if(current||previousId===creationId)return false;
    }
    if(busy||!visible)return false;
    const emptyComposer=!assets.length&&!$('prompt').value.trim();
    const next=[...new Map([...assets,...inputs].map(asset=>[asset.id,asset])).values()];
    if(next.length>10){toast('参考图已满10张');return false;}
    assets=next;
    selectedContext=null;
    $('context').checked=false;
    if(prompt!==undefined){$('prompt').value=prompt;$('planning').checked=false;}
    if(emptyComposer)syncControls({...task.request,count:1});
    setComposerCompact(false);renderAssets();changed();$('prompt').focus();
    return true;
  }
  function resultTiles(task){
    return task.images.map((asset,index)=>{
      const number=(task.request.outputIndices?.[index]??index)+1;
      return `<figure>
        <div class="free-result-tile">
          <button type="button" class="free-result-preview" data-free-result="${task.id}" data-index="${index}" aria-label="预览自由创作结果${number}"><img src="${escape(thumbnailUrl(asset))}" data-full-image="${escape(asset.url)}" alt="自由创作结果${number}" loading="lazy"></button>
          <span class="free-result-number">图${number}</span>
          <button type="button" class="free-result-continue" data-free-continue="${task.id}" data-index="${index}" aria-label="继续设计第${number}张">${icon('spark')}继续设计</button>
        </div>
        <figcaption><a href="${escape(asset.url)}?download=1" download data-free-download="${task.id}" data-index="${index}">下载原图</a><button type="button" data-free-use="${task.id}" data-index="${index}">用作参考</button></figcaption>
      </figure>`;
    }).join('');
  }
  function waitMessage(task){
    if(task.status==='queued')return '任务已保存，正在等待处理。';
    if(task.hasPendingSave)return '正在保存已生成的图片。';
    if(task.hasPendingDownload)return '正在取回原图，完成后自动保存到本机。';
    if(hasPendingFreePlan(task))return '正在整理创作要求，为每张图片安排生成方案。';
    return taskRunSeconds(task)>=60?'接口仍在处理，结果返回后会逐张展示。':'图片会陆续出现，可继续输入下一条创作。';
  }
  function syncFreeClocks(){
    clearTimeout(clockTimer);
    if(!visible||document.hidden)return;
    const now=Date.now();
    for(const task of tasks){
      const card=$('thread').querySelector(`[data-free-task="${task.id}"]`);
      if(!card)continue;
      const clock=card.querySelector('[data-free-timing]'),text=taskElapsedText(task,now);
      if(clock&&clock.textContent!==text)clock.textContent=text;
      const note=card.querySelector('[data-free-wait]');
      if(note){const message=waitMessage(task);if(note.textContent!==message)note.textContent=message;}
    }
    if(tasks.some(task=>['queued','running'].includes(task.status)))clockTimer=setTimeout(syncFreeClocks,1000);
  }
  document.addEventListener('visibilitychange',()=>{
    syncFreeClocks();
    if(visible&&!document.hidden)void polling();
  });
  function progressPanel(task){
    const queued=task.status==='queued',planning=hasPendingFreePlan(task),downloading=task.hasPendingDownload,saving=task.hasPendingSave;
    const phase=queued?'等待开始':saving?'正在保存图片':downloading?'正在下载原图':planning?'解析需求中':'正在生成图片';
    const stages=[
      ...(task.request.freeStrategy==='planned-v1'?[{label:'解析需求',active:!queued&&planning,done:!planning}]:[]),
      {label:'生成图片',active:!queued&&!planning,done:false},
      {label:'下载保存',active:!queued&&(downloading||saving),done:false}
    ];
    return `<section class="free-progress" aria-label="创作进度">
      <div class="free-progress-heading"><span class="free-progress-phase">${icon('refresh')}${phase}</span><span class="free-progress-count">已完成 <b>${task.images.length}</b> / ${task.request.count} 张</span></div>
      <ol class="free-progress-stages">${stages.map(stage=>`<li class="${stage.done?'done':stage.active?'active':'pending'}">${stage.done?icon('check'):'<span class="free-stage-dot"></span>'}${stage.label}</li>`).join('')}</ol>
      <progress class="free-progress-bar" max="${task.request.count}" value="${task.images.length}" aria-label="已保存图片进度"></progress>
      <p data-free-wait>${waitMessage(task)}</p>
    </section>`;
  }
  function renderThread(){
    const signature=JSON.stringify(tasks);if(signature===historySignature)return;historySignature=signature;
    const scroll=$('thread').scrollTop,atEnd=scroll+$('thread').clientHeight>=$('thread').scrollHeight-70;
    const cards=tasks.map(t=>{
      const backup=taskBackupLabel(t);
      const running=['queued','running'].includes(t.status),retry=['failed','interrupted','canceled'].includes(t.status);
      const downloading=running&&t.hasPendingDownload;
      const downloadStatus=t.hasPendingSave?(t.status==='queued'?'等待保存图片':'正在保存图片'):t.status==='queued'?'等待下载原图':`正在下载原图`;
      const plan=t.request.freeStrategy==='planned-v1'&&Array.isArray(t.request.freeShots)?`<details class="free-plan-summary"><summary>本次生成方案${t.request.freeContext?' · 已衔接上轮':''}</summary><ol>${t.request.freeShots.map(shot=>`<li>${escape(shot.prompt)}</li>`).join('')}</ol></details>`:'';
      return {id:t.id,signature:JSON.stringify(t),html:`<article class="free-turn" data-free-task="${t.id}"><div class="free-user-message"><p>${escape(t.request.prompt)}</p>${t.inputs?.length?`<div class="free-turn-inputs">${t.inputs.map((a,i)=>`<button data-free-source="${t.id}" data-index="${i}" title="参考图${i+1}"><img src="${escape(thumbnailUrl(a))}" alt="${escape(a.name)}"></button>`).join('')}</div>`:''}</div>${plan}<div class="free-turn-heading"><strong>${downloading?downloadStatus:freePlanningStatus(t)||states[t.status]}</strong><span>${escape(t.request.provider.profileName||'原有接口')} · ${escape(t.request.ratio)} ${escape(t.request.resolution)} · ${t.images.length}/${t.request.count} 张 · ${t.attempts} 次请求</span><span class="free-task-timing" data-free-timing aria-live="off">${taskElapsedText(t)}</span></div>${backup?`<p class="task-backup-label">${escape(backup)}</p>`:''}${running?progressPanel(t):''}<div class="free-results">${resultTiles(t)}</div>${taskResolutionWarning(t)?`<p class="task-backup-label">${escape(taskResolutionWarning(t))}</p>`:''}${t.error?`<p class="free-error">${escape(userErrorMessage(t.error,{model:t.request.provider?.model}))}</p>`:''}<div class="free-turn-actions"><button class="mini-button" data-free-edit="${t.id}">${icon('edit')}重新编辑</button><button class="mini-button ${t.favorite?'favorite':''}" data-free-action="favorite" data-id="${t.id}">${icon('star')}${t.favorite?'已收藏':'收藏'}</button>${running?`<button class="mini-button" data-free-action="cancel" data-id="${t.id}">取消</button>`:''}${retry?`<button class="mini-button" data-free-action="retry" data-id="${t.id}">${icon('refresh')}${t.hasPendingSave?'补保存图片':t.hasPendingDownload?'补下载原图':hasPendingFreePlan(t)?'重新解析':'重试缺失图片'}</button>`:''}${!running?`<button class="mini-button" data-free-action="regenerate" data-id="${t.id}">重新生成</button>`:''}</div></article>`};
    });
    syncTaskCards($('thread'),cards);
    $('thread').scrollTop=atEnd?$('thread').scrollHeight:scroll;updateSummary();syncFreeClocks();
  }
  async function refresh(){
    if(!current){tasks=[];renderThread();return;}
    const id=current.id,result=await api(`/api/tasks?mode=free&conversationId=${encodeURIComponent(id)}&limit=50`);
    if(current?.id!==id)return;tasks=result.tasks.slice().reverse();acceptExamples(result.tasks);onTasks?.(result);renderThread();
    $('summary').title=result.total>50?'显示最近50条创作；全部任务仍可在创作记录查看。':'';
  }
  async function polling(){clearTimeout(pollTimer);if(visible&&!document.hidden){try{await refresh();}catch(error){$('saved').textContent='连接中断，正在等待本地服务';}}if(visible)pollTimer=setTimeout(polling,2500);}
  async function submit(event){
    event?.preventDefault();if(busy||getSettingsBusy())return;if(fashion){const error=designError();if(error)return toast(error);}else if(!$('prompt').value.trim())return;
    const cfg=getSettings()||{},selected=parameters();
    if(!cfg.hasKey){openSettings?.();return toast('请先配置生成接口');}
    const context=contextTask(),cap=imageCapabilities(cfg),ordered=inputAssets(),inputCount=fashion?ordered.length:new Set([...assets.map(a=>a.id),...(context?[context.image.id]:[])]).size;if(inputCount>Math.min(10,cap.maxInputImages))return toast(`当前模型最多支持 ${Math.min(10,cap.maxInputImages)} 张参考图（包含衔接的上轮结果），请减少素材或关闭衔接上轮`);
    if(/@已移除图\d+/.test($('prompt').value))return toast('提示词引用的图片已移除，请删除标记或重新引用');
    const mentions=[...$('prompt').value.matchAll(/@图(\d+)/g)];if(mentions.some(m=>Number(m[1])<1||Number(m[1])>inputCount))return toast('提示词引用了不存在的图片，请核对 @图编号');
    const frozen={mode:'free',profileId:cfg.activeProfileId,inputIds:ordered.map(a=>a.id),prompt:fashion?fashionPrompt(designValue(),ordered.map(a=>a.id)):$('prompt').value.trim(),...selected,...(fashion?{fashionDesign:designValue()}:$('planning').checked?{freeStrategy:'planned-v1'}:{})};
    generationPreferences.save('free',cfg,selected);
    busy=true;updateSummary();
    try{
      dirty=true;await saveDraft();
      const request={...frozen,conversationId:current.id};
      if(frozen.freeStrategy&&$('context').checked&&context)request.freeContextTaskId=context.id;
      const signature=JSON.stringify(request),previousPending=pending;pending={requestId:pending?.signature===signature?pending.requestId:crypto.randomUUID(),signature,request,...(context?{contextSnapshot:context}:{}),...(previousPending?.signature===signature&&previousPending.retryPlanningRequired?{retryPlanningRequired:true}:{})};
      dirty=true;await saveDraft();
      const retryPlanning=pending.retryPlanningRequired===true;
      if(retryPlanning&&(!confirmAction||!await confirmAction('重新解析自由创作','上次需求解析失败或中断，尚未开始生成图片。继续会重新调用文字或识图接口，可能再次收费。','重新解析')))return;
      $('saved').textContent=frozen.freeStrategy?'正在创建任务，随后后台解析…':'正在提交创作…';
      await api('/api/tasks',{method:'POST',body:{requestId:pending.requestId,request:pending.request,...(frozen.freeStrategy?{deferPlanning:true}:{}),...(retryPlanning?{retryPlanning:true}:{})},timeout:30000});
      pending=null;selectedContext=null;$('prompt').value='';assets=[];if(fashion?.version===2){fashion.slots=fashionRoles(fashion).map(()=>'');fashion.markedIds=[];}
      $('prompt').blur();setComposerCompact(true);
      dirty=true;await saveDraft();renderAssets();
      await refresh();setDesignToolsOpen(false);toast(frozen.freeStrategy?'任务已创建，可继续提交；后台解析后生成':'已加入本机生成队列');
    }catch(error){if(error.detail?.code==='free_planning_failed'&&pending){pending.retryPlanningRequired=true;dirty=true;try{await saveDraft();}catch{}}toast(userErrorMessage(error));}finally{busy=false;updateSummary();}
  }
  async function upload(files,slot){
    if(busy)return;const incoming=[...files];if(!incoming.length)return;
    const replacing=slot!==undefined&&Boolean(assetSlots()[slot]);
    const max=fashion?.version===1?fashionRoles(fashion).length:10;
    if(incoming.length+inputAssets().length-(replacing?1:0)>max)return toast(`当前功能最多 ${max} 张素材`);
    setComposerCompact(false);
    initialized=true;++openSequence;busy=true;updateSummary();const errors=[];
    try{for(const [i,file] of incoming.entries()){try{
      const asset=await uploadImage(api,file);assignAsset(asset,slot===undefined?undefined:slot+i);
    }catch(error){errors.push(userErrorMessage(error));}}dirty=true;renderAssets();await saveDraft();}catch(error){errors.push(userErrorMessage(error));}finally{busy=false;renderAssets();if(errors.length)toast(errors.join('；'));}return !errors.length;
  }
  let editingSlot=null,editingAssetId=null,editingSourceMarked=false;
  const designImageEditor=createImageEditor({onConfirm:async(result,source)=>{
    if(editingSlot===null||assetSlots()[editingSlot]?.id!==editingAssetId)throw new Error('素材已变化，请重新打开图片编辑器');
    const edit=imageEditDraft({sourceId:source.id,sourceName:source.name,sourceMarked:editingSourceMarked,document:result.document});
    const asset={...await uploadImage(api,result.blob,result.name),edit},hasBoxes=edit.sourceMarked||edit.document.boxes.length>0;
    assignAsset(asset,editingSlot);
    if(fashion?.version===2&&hasBoxes){fashion.markedIds=[...new Set([...fashion.markedIds,asset.id])];if(editingSlot===0){if(fashion.preset==='reference-edit')fashion.targetLocation='红框标记的区域';else fashion.part='红框标记的区域';}}
    if(fashion?.version===2&&!hasBoxes&&editingSlot===0){if(fashion.targetLocation==='红框标记的区域')fashion.targetLocation='';if(fashion.part==='红框标记的区域')fashion.part='整件服装';}
    editingAssetId=asset.id;
    renderFields();dirty=true;renderAssets();await saveDraft();return asset;
  }});
  async function editImage(index){
    const asset=assetSlots()[index];if(!asset||busy)return;busy=true;editingSlot=index;editingAssetId=asset.id;updateSummary();
    try{const edit=asset.edit&&imageEditDraft(asset.edit);editingSourceMarked=edit?edit.sourceMarked:Boolean(fashion?.markedIds?.includes(asset.id));await designImageEditor.open(edit?{id:edit.sourceId,url:`/media/${edit.sourceId}`,name:edit.sourceName}:asset,{document:edit?.document});}catch(error){toast(userErrorMessage(error));}finally{editingSlot=null;editingAssetId=null;editingSourceMarked=false;busy=false;renderAssets();}
  }
  root.addEventListener('paste',e=>{const files=[...(e.clipboardData?.files||[])].filter(f=>f.type.startsWith('image/'));if(files.length){e.preventDefault();void upload(files);}});
  $('thread').addEventListener('error',event=>{
    const image=event.target;
    if(image.dataset?.fullImage&&image.getAttribute('src')!==image.dataset.fullImage)image.src=image.dataset.fullImage;
  },true);
  function remapMentions(before){const after=assetSlots(),remap=text=>text.replace(/@图(\d+)/g,(token,n)=>{const asset=before[Number(n)-1],index=asset?after.findIndex(a=>a?.id===asset.id):-1;return index<0?`@已移除图${n}`:`@图${index+1}`;});$('prompt').value=remap($('prompt').value);if(fashion?.version===2&&fashion.promptOverride){fashion.promptOverride=remap(fashion.promptOverride);renderTemplate();}}
  $('copy').onclick=async()=>{if(busy)return;busy=true;updateSummary();const previous=current;try{current=null;creationId=crypto.randomUUID();conflicted=false;pending=null;selectedContext=null;dirty=true;await saveDraft();tasks=[];historySignature='';renderThread();$('copy').hidden=true;toast('已保存为新的对话，原对话保留');}catch(error){current=previous;conflicted=true;toast(userErrorMessage(error));}finally{busy=false;updateSummary();}};
  function editTask(task){fashion=task.request.fashionDesign?normalizeFashionDesign(task.request.fashionDesign):null;designGroup=fashionPreset(fashion?.preset)?.group||'free';renderDesign();const context=task.request.freeContext;assets=[...(task.inputs||[])].slice(0,context?.primaryInputCount??task.inputs?.length??0);selectedContext=context?{id:context.taskId,prompt:context.prompt,image:(task.inputs||[]).find(asset=>asset.id===context.imageId)}:null;$('planning').checked=task.request.freeStrategy==='planned-v1';$('context').checked=Boolean(context);$('prompt').value=fashion?fashion.brief:task.request.prompt;pending=null;syncControls(task.request);renderAssets();changed();$('prompt').focus();}
  $('form').onsubmit=submit;$('prompt').oninput=changed;
  $('prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();void submit();}};
  for(const id of ['quality','ratio','resolution','count'])$(id).onchange=()=>{generationPreferences.save('free',getSettings()||{},parameters());changed();};
  for(const id of ['planning','context'])$(id).onchange=()=>{pending=null;selectedContext=null;changed();};
  $('upload').onclick=()=>{uploadSlot=null;$('file').click();};$('file').onchange=async e=>{const slot=uploadSlot;uploadSlot=null;await upload(e.target.files,slot??undefined);e.target.value='';};$('new').onclick=newConversation;
  $('collapse').onclick=()=>{if(innerWidth<=800)root.classList.remove('history-open');else root.classList.toggle('history-collapsed');};$('history-toggle').onclick=()=>{if(innerWidth<=800)root.classList.toggle('history-open');else root.classList.toggle('history-collapsed');};
  root.addEventListener('dragstart',e=>{const ref=e.target.closest('[data-free-drag]');if(ref&&!busy){dragIndex=Number(ref.dataset.freeDrag);e.dataTransfer.setData('text/plain',String(dragIndex));e.dataTransfer.effectAllowed='move';}});
  root.addEventListener('dragend',()=>{dragIndex=null;});
  root.addEventListener('dragover',e=>{e.preventDefault();});root.addEventListener('drop',e=>{e.preventDefault();if(dragIndex!==null&&!busy){const target=e.target.closest('[data-free-drag]');if(target){const before=assetSlots(),to=Number(target.dataset.freeDrag);if(fashion?.version===2){const ordered=[...before];[ordered[to],ordered[dragIndex]]=[ordered[dragIndex],ordered[to]];fashion.slots=ordered.slice(0,fashionRoles(fashion).length).map(a=>a?.id||'');assets=[...new Map(ordered.filter(Boolean).map(a=>[a.id,a])).values()];}else assets.splice(to,0,assets.splice(dragIndex,1)[0]);remapMentions(before);renderAssets();changed();}dragIndex=null;return;}void upload(e.dataTransfer.files);});
  root.addEventListener('click',async e=>{
    const link=e.target.closest('[data-free-download]');if(link&&onDownload){e.preventDefault();const image=tasks.find(task=>task.id===link.dataset.freeDownload)?.images[Number(link.dataset.index)];if(image)await onDownload({...image},link);return;}
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.designGroup)return selectDesign(b.dataset.designGroup);
    if(b.dataset.designExample){const sample=examples.get(b.dataset.designExample);if(sample)openPreview([...(sample.inputs||[]),...sample.images],sample.inputs?.length||0);return;}
    if(b.dataset.designSame){const sample=examples.get(b.dataset.designSame);if(sample&&!busy)editTask(sample);return;}
    if(b.dataset.designLayout){root.classList.toggle('design-panel-right',b.dataset.designLayout==='right');for(const node of root.querySelectorAll('[data-design-layout]'))node.setAttribute('aria-pressed',String(node===b));return;}
    if(b.dataset.designPreset){const p=fashionPreset(b.dataset.designPreset);return selectDesign(p.group,p.id);}
    if(b.hasAttribute('data-free-context-preview')){const context=contextTask();if(context)openPreview([context.image],0);return;}
    if(b.id==='free-latest-context'){if(!busy){selectedContext=null;pending=null;changed();}return;}
    if(b.hasAttribute('data-free-add')){if(!busy){uploadSlot=null;$('file').click();}return;}
    if(b.dataset.freeSlot!==undefined||b.dataset.freeReplace!==undefined){if(!busy){uploadSlot=Number(b.dataset.freeSlot??b.dataset.freeReplace);$('file').click();}return;}
    if(b.dataset.freeEditImage!==undefined){if(!busy)await editImage(Number(b.dataset.freeEditImage));return;}
    if(b.dataset.conversation)return openConversation(b.dataset.conversation);
    if(b.dataset.freePreview!==undefined){const a=assetSlots()[Number(b.dataset.freePreview)],list=inputAssets();if(a)openPreview(list,list.indexOf(a));return;}
    if(b.dataset.freeRemove!==undefined){if(busy)return;const before=assetSlots(),index=Number(b.dataset.freeRemove),a=before[index];if(fashion?.version===2){if(index<fashion.slots.length)fashion.slots[index]='';const remaining=before.filter((_,i)=>i!==index).filter(Boolean);assets=[...new Map(remaining.map(a=>[a.id,a])).values()];fashion.markedIds=fashion.markedIds.filter(id=>assets.some(a=>a.id===id));}else assets.splice(index,1);remapMentions(before);renderAssets();changed();return;}
    if(b.dataset.freeMention!==undefined){if(busy)return;const input=$('prompt'),text=`@图${Number(b.dataset.freeMention)+1} `;input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');input.focus();changed();return;}
    const id=b.dataset.freeResult||b.dataset.freeSource||b.dataset.freeContinue||b.dataset.freeUse||b.dataset.freeEdit||b.dataset.id,task=tasks.find(t=>t.id===id);if(!task)return;
    const index=Number(b.dataset.index);
    if(b.dataset.freeResult)return openTaskPreview?openTaskPreview(task,{resultIndex:index}):openPreview(task.images,index);
    if(b.dataset.freeSource)return openTaskPreview?openTaskPreview(task,{sourceKey:`input-${index+1}`}):openPreview(task.inputs,index);
    if(b.dataset.freeContinue){const asset=task.images[index];if(asset)await continueDesign(task,{assets:[asset]});return;}
    if(b.dataset.freeUse){if(busy)return;const a=task.images[Number(b.dataset.index)];if(assignAsset(a)){renderAssets();changed();$('prompt').focus();}return;}
    if(b.dataset.freeEdit){if(!busy)editTask(task);return;}
    if(b.dataset.freeAction){await onTaskAction(task,b.dataset.freeAction,b);await refresh();}
  });
  renderDesign();syncControls({...generationPreferences.read('free',getSettings()||{}),count:1});renderAssets();renderList();renderThread();
  return {
    async show({home=false}={}){
      if(home&&busy)return;
      const token=++viewSequence;visible=true;root.hidden=false;syncControls();syncFreeClocks();
      if(home&&fashion)await newConversation({home:true});
      if(token!==viewSequence||!visible)return;
      try{
        documentsLoad??=api('/api/documents?kind=conversation').then(result=>{documents=result.documents;renderList();}).finally(()=>{documentsLoad=null;});
        await documentsLoad;
        const latest=documents[0];
        if(token===viewSequence&&visible&&!initialized&&!current&&latest&&(!home||!latest.content?.fashionDesign))await openConversation(latest.id);
        if(token===viewSequence&&visible)initialized=true;
      }catch(error){if(token===viewSequence&&visible)toast(userErrorMessage(error));}
      if(token===viewSequence&&visible){renderDesign();void polling();if(!examplesLoaded){try{const result=await api('/api/tasks?mode=free&limit=50');acceptExamples(result.tasks);examplesLoaded=true;}catch{}}}
    },
    hide(){visible=false;++viewSequence;++openSequence;composerSettings.close();root.hidden=true;clearTimeout(pollTimer);clearTimeout(clockTimer);if(dirty)void saveDraft().catch(error=>toast(userErrorMessage(error)));},
    settingsChanged(){const cfg=getSettings()||{},current=parameters();syncControls(controlsProvider===providerKey(cfg)?current:{...generationPreferences.read('free',cfg,current),count:current.count});},
    async restoreTask(task){initialized=true;if(dirty)await saveDraft();if(task.request.conversationId)await openConversation(task.request.conversationId);editTask(task);},
    continueDesign,
    get busy(){return busy;},refresh
  };
}
