import { userErrorMessage } from './error-messages.mjs';
import { taskBackupLabel } from './backup-settings.mjs';
import { hasPendingFreePlan, freePlanningStatus } from './free-plan.mjs';
import { QUALITY_OPTIONS, resolveSize } from './image-options.mjs';
import { inputImages, plainImageMentions } from './creation-prompt.mjs';

const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
// Only small preview slots use this route; asset URLs stay original for actions.
export function thumbnailUrl(asset){
  const url=asset?.url||'/favicon.svg';
  return /^\/media\/[a-f0-9]{64}$/.test(url)?`${url}/thumbnail`:url;
}
export function fitView(width,height,vw,vh){return {scale:Math.min(1,vw/width,vh/height),x:0,y:0};}
export function boundView(view,width,height,vw,vh){
  const dx=Math.max(0,(width*view.scale-vw)/2),dy=Math.max(0,(height*view.scale-vh)/2);
  return {...view,x:clamp(view.x,-dx,dx),y:clamp(view.y,-dy,dy)};
}
export function zoomView(view,scale,point,width,height,vw,vh){
  const next=clamp(scale,Math.min(1,vw/width,vh/height)/4,8),factor=next/view.scale;
  return boundView({scale:next,x:point.x-(point.x-view.x)*factor,y:point.y-(point.y-view.y)*factor},width,height,vw,vh);
}
// Both dialog previews and inline comparisons use the same natural-pixel viewport.
// The owner controls image loading; snapshots survive a harmless DOM refresh.
export function createImageViewport({viewport,img,controls=null,isVisible=()=>true,initialState=null}){
  let ready=false,fit=true,view={scale:1,x:0,y:0},drag=null,pendingState=initialState,destroyed=false;
  const listeners=[],dimensions=()=>[img.naturalWidth,img.naturalHeight,viewport.clientWidth,viewport.clientHeight];
  const listen=(target,type,handler,options)=>{target.addEventListener(type,handler,options);listeners.push(()=>target.removeEventListener(type,handler,options));};
  const inControls=event=>Boolean(controls&&controls.contains(event.target));
  const zoomButtons=()=>controls?.querySelectorAll('[data-zoom]')||[];
  const stop=()=>{const active=drag;drag=null;viewport.classList.remove('dragging');if(active&&viewport.hasPointerCapture(active.id))viewport.releasePointerCapture(active.id);};
  function paint(){
    if(!ready)return;
    img.style.transform=`translate(calc(-50% + ${view.x}px),calc(-50% + ${view.y}px)) scale(${view.scale})`;
    const percent=controls?.querySelector('[data-zoom="actual"]');if(percent)percent.textContent=`${Math.round(view.scale*100)}%`;
    controls?.querySelector('[data-zoom="fit"]')?.classList.toggle('active',fit);
    viewport.classList.toggle('can-pan',img.naturalWidth*view.scale>viewport.clientWidth||img.naturalHeight*view.scale>viewport.clientHeight);
  }
  function resize(){if(!ready||!isVisible()||!viewport.clientWidth||!viewport.clientHeight)return;view=fit?fitView(...dimensions()):boundView(view,...dimensions());paint();}
  function zoom(scale,point={x:0,y:0}){if(!ready||!isVisible()||!viewport.clientWidth||!viewport.clientHeight)return;fit=false;view=zoomView(view,scale,point,...dimensions());paint();}
  function reset(){fit=true;resize();}
  function restore(state){
    if(!state||typeof state.fit!=='boolean'||!state.view||!['scale','x','y'].every(key=>Number.isFinite(state.view[key]))||state.view.scale<=0)return;
    if(!ready){pendingState={fit:state.fit,view:{...state.view}};return;}
    fit=state.fit;view={...state.view};resize();
  }
  function setReady(value){
    if(destroyed)return;
    if(value&&ready){resize();return;}
    stop();ready=Boolean(value&&img.naturalWidth&&img.naturalHeight);for(const button of zoomButtons())button.disabled=!ready;
    if(!ready){fit=true;view={scale:1,x:0,y:0};viewport.classList.remove('can-pan');return;}
    if(pendingState){const state=pendingState;pendingState=null;restore(state);}else reset();
  }
  if(controls)listen(controls,'click',event=>{const button=event.target.closest('[data-zoom]');if(!button||button.disabled)return;if(button.dataset.zoom==='fit')reset();else zoom(button.dataset.zoom==='actual'?1:view.scale*(button.dataset.zoom==='in'?1.25:.8));});
  listen(viewport,'wheel',event=>{if(!ready||!isVisible()||inControls(event))return;event.preventDefault();const rect=viewport.getBoundingClientRect();zoom(view.scale*Math.exp(-clamp(event.deltaY,-300,300)*.002),{x:event.clientX-rect.left-rect.width/2,y:event.clientY-rect.top-rect.height/2});},{passive:false});
  listen(viewport,'dblclick',event=>{if(!inControls(event))reset();});
  listen(viewport,'pointerdown',event=>{if(!ready||!isVisible()||event.button!==0||inControls(event))return;drag={id:event.pointerId,x:event.clientX,y:event.clientY,view:{...view}};viewport.setPointerCapture(event.pointerId);viewport.classList.add('dragging');});
  listen(viewport,'pointermove',event=>{if(!drag||drag.id!==event.pointerId)return;fit=false;view=boundView({...drag.view,x:drag.view.x+event.clientX-drag.x,y:drag.view.y+event.clientY-drag.y},...dimensions());paint();});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])listen(viewport,type,stop);
  listen(viewport,'keydown',event=>{if(!ready||event.altKey||event.ctrlKey||event.metaKey)return;const action=event.key==='+'||event.key==='='?()=>zoom(view.scale*1.25):event.key==='-'?()=>zoom(view.scale*.8):event.key==='0'?()=>zoom(1):event.key==='Home'?reset:null;if(action){event.preventDefault();event.stopPropagation();action();}});
  const observer=new ResizeObserver(resize);observer.observe(viewport);for(const button of zoomButtons())button.disabled=true;
  return {setReady,resize,zoom,reset,restore,snapshot:()=>ready?{fit,view:{...view}}:null,destroy(){if(destroyed)return;destroyed=true;stop();ready=false;observer.disconnect();for(const remove of listeners)remove();}};
}
// Roles, rather than asset IDs, distinguish repeated uploads of the same photo.
export function taskSources(task){
  if(task.mode==='free')return (task.inputs||[]).map((asset,i)=>({...asset,key:`input-${i+1}`,role:'reference',label:`参考图${i+1}`,number:i+1}));
  const garmentLabel=task.mode==='watermark'?'模特图':['scene','prompt'].includes(task.mode)?'原图':'服装图';
  const labels={garment:garmentLabel,watermark:'水印图',detail:'细节图',model:'模特图',person:'人物图',reference:'参考图'};
  return inputImages(task.request).map(image=>{
    const asset=image.role==='detail'?task.details?.[image.number-2]:task[image.role];
    return asset?{...asset,key:`${image.role}-${image.number}`,role:image.role,label:labels[image.role],number:image.number}:null;
  }).filter(Boolean);
}

const designTools=[
  ['whole-color','整图调色','settings'],
  ['garment-color','服装调色','shirt'],
  ['repair','细节修补','edit'],
  ['scene','换头换背景','image'],
  ['wrinkle','衣服去皱','shirt'],
  ['erase','消除笔','edit'],
  ['repaint','局部重绘','fit']
];

export function createImageViewer({dialog,icon,escape,modes,states,onAction,onCopy,onDownload,onDesignAction}){
  const $=id=>dialog.querySelector(`#${id}`);
  let task=null,comparison=null,signature='',active='result',busy=false;
  const paneHTML=(key,title)=>`<section class="viewer-pane" data-pane="${key}" aria-label="${title}">
    <div class="viewer-pane-head">
      <strong id="${key}-label">${title}</strong>
      <div class="viewer-pane-actions">
        <button id="${key}-continue" type="button" class="icon-button" data-viewer-design="continue" data-target-pane="${key}" aria-label="用当前${title}继续设计" title="继续设计" hidden>${icon('spark')}</button>
        ${key==='result'?`<button id="viewer-favorite" type="button" class="icon-button" aria-label="收藏任务" title="收藏任务" aria-pressed="false" hidden>${icon('star')}</button>`:''}
        <a id="${key==='result'?'preview-download':'source-download'}" class="icon-button" download aria-label="下载当前${title}原图" title="下载原图">${icon('download')}</a>
      </div>
    </div>
    <div class="viewer-viewport" id="${key}-viewport" tabindex="0" aria-label="${title}，滚轮缩放，拖动查看，双击适应窗口">
      <img id="${key==='result'?'preview-image':'source-image'}" draggable="false" alt=""><p class="viewer-image-state" id="${key}-state"></p>
      <div class="viewer-zoom" aria-label="${title}缩放工具">
        <button data-zoom="fit" aria-label="适应${title}窗口" title="适应窗口">${icon('fit')}</button>
        <button data-zoom="out" aria-label="缩小${title}" title="缩小">${icon('minus')}</button>
        <button data-zoom="actual" class="viewer-percent" aria-label="${title}原始像素100%" title="原始像素 100%">100%</button>
        <button data-zoom="in" aria-label="放大${title}" title="放大">${icon('plus')}</button>
      </div>
    </div>
    <div class="viewer-image-meta" id="${key}-meta" aria-live="polite"></div>
    <div class="viewer-strip">
      <button class="icon-button viewer-prev" id="${key==='result'?'preview-prev':'source-prev'}" aria-label="上一张${title}">${icon('chevron')}</button>
      <div class="viewer-thumbnails" id="${key}-thumbnails" aria-label="${title}缩略图"></div>
      <button class="icon-button" id="${key==='result'?'preview-next':'source-next'}" aria-label="下一张${title}">${icon('chevron')}</button>
    </div>
  </section>`;
  $('preview-content').innerHTML=paneHTML('source','输入图片')+paneHTML('result','生成图')+'<aside class="viewer-info" id="preview-info" aria-label="任务信息"></aside>';
  const panes={};
  for(const key of ['source','result']){
    const root=dialog.querySelector(`[data-pane="${key}"]`),viewport=$(`${key}-viewport`),img=$(key==='result'?'preview-image':'source-image');
    const pane=panes[key]={key,root,viewport,img,assets:[],index:0,token:0};
    pane.viewportController=createImageViewport({viewport,img,controls:root.querySelector('.viewer-zoom'),isVisible:()=>dialog.open});
    pane.resize=pane.viewportController.resize;
    const select=index=>{if(index>=0&&index<pane.assets.length&&index!==pane.index){pane.index=index;drawPane(pane);viewport.focus({preventScroll:true});}};
    $(key==='result'?'preview-prev':'source-prev').onclick=()=>select(pane.index-1);
    $(key==='result'?'preview-next':'source-next').onclick=()=>select(pane.index+1);
    $(`${key}-thumbnails`).onclick=e=>{const b=e.target.closest('[data-image-index]');if(b)select(Number(b.dataset.imageIndex));};
    $(`${key}-thumbnails`).addEventListener('error',event=>{
      const image=event.target;if(image.tagName==='IMG'&&image.getAttribute('src')!=='/favicon.svg')image.src='/favicon.svg';
    },true);
    root.addEventListener('pointerdown',()=>{active=key;});root.addEventListener('focusin',()=>{active=key;});
  }
  function drawStrip(pane){
    const {key}=pane;
    $(key==='result'?'preview-prev':'source-prev').disabled=pane.index===0;
    $(key==='result'?'preview-next':'source-next').disabled=pane.index>=pane.assets.length-1;
    $(`${key}-thumbnails`).innerHTML=pane.assets.map((a,i)=>{
      const label=isDesignComparison()?designImageLabel(pane,i):a.label;
      const accessibleLabel=isDesignComparison()?label:`${a.label||'图片'} ${i+1}`;
      return `<button data-image-index="${i}" aria-label="查看${escape(accessibleLabel)}" aria-pressed="${i===pane.index}" title="${escape(a.name)}"><img src="${escape(thumbnailUrl(a))}" alt="" loading="lazy"><span>${escape(label||String(i+1))}</span></button>`;
    }).join('');
  }
  function isDesignComparison(){return task?.mode==='free'&&Boolean(onDesignAction);}
  function designImageLabel(pane,index=pane.index){
    if(pane.key==='result')return `结果图 ${(task.request.outputIndices?.[index]??index)+1}`;
    return pane.assets.length>1?`原图 ${index+1}`:'原图';
  }
  function syncDesignActions(){
    const available=isDesignComparison()&&!task?.hidden;
    const favorite=$('viewer-favorite');
    favorite.hidden=!available;
    favorite.disabled=busy;
    favorite.classList.toggle('favorite',Boolean(task?.favorite));
    favorite.setAttribute('aria-pressed',String(Boolean(task?.favorite)));
    favorite.setAttribute('aria-label',task?.favorite?'取消收藏任务':'收藏任务');
    favorite.title=task?.favorite?'取消收藏任务':'收藏任务';
    if(available)favorite.dataset.viewerAction='favorite';
    else delete favorite.dataset.viewerAction;
    for(const pane of Object.values(panes)){
      const button=$(`${pane.key}-continue`);
      button.hidden=!available||!pane.assets[pane.index];
      button.disabled=busy;
    }
    const tools=$('viewer-design-tools');
    if(!tools)return;
    const pane=panes.result.assets.length?panes.result:panes.source;
    tools.hidden=!available||!pane.assets[pane.index];
    $('viewer-design-target').textContent=tools.hidden?'':designImageLabel(pane);
    tools.querySelectorAll('[data-viewer-design]').forEach(button=>{button.disabled=busy;});
  }
  function drawPane(pane){
    const {key,img,root}=pane,asset=pane.assets[pane.index],token=++pane.token;
    pane.viewportController.setReady(false);root.classList.remove('image-ready');
    root.hidden=isDesignComparison()&&key==='source'&&!asset;
    drawStrip(pane);
    syncDesignActions();
    const download=$(key==='result'?'preview-download':'source-download');download.hidden=!asset;
    const taskId=asset&&key==='result'?(task?.mode==='watermark'?task.id:asset.downloadTaskId):undefined;
    for(const element of [download,img]){
      if(taskId)element.dataset.downloadTask=taskId;
      else delete element.dataset.downloadTask;
    }
    $(`${key}-meta`).textContent='';img.hidden=true;img.onload=null;img.onerror=null;img.removeAttribute('src');
    const label=$(`${key}-label`);
    if(!asset){label.textContent=key==='source'?'输入图片':'生成图';$(`${key}-state`).textContent=task&&key==='result'?`${freePlanningStatus(task)||states[task.status]||'等待图片'} · 已完成 ${task.images.length}/${task.request.count}`:'没有图片';return;}
    label.textContent=isDesignComparison()?designImageLabel(pane):asset.number?`${asset.label} · 图${asset.number}`:task?'生成图':asset.label||'图片预览';
    download.href=`${asset.url}?download=1`;download.download=asset.name;
    download.onclick=onDownload?event=>{event.preventDefault();void onDownload({...asset},download,{taskId});}:null;
    $(`${key}-state`).textContent='正在载入原图…';img.alt=asset.name||'图片';
    const loaded=()=>{if(token!==pane.token||!dialog.open||!img.naturalWidth)return;img.hidden=false;root.classList.add('image-ready');$(`${key}-state`).textContent='';pane.viewportController.setReady(true);$(`${key}-meta`).textContent=`${pane.index+1} / ${pane.assets.length} · ${img.naturalWidth} × ${img.naturalHeight} px · ${Math.round((asset.bytes||0)/1024)} KB`;};
    img.onload=loaded;img.onerror=()=>{if(token!==pane.token)return;$(`${key}-state`).innerHTML=`图片载入失败，请检查文件是否仍在保存目录。<button class="text-button gold" data-reload>重新载入</button>`;$(`${key}-state`).querySelector('button').onclick=()=>drawPane(pane);};
    img.src=asset.url;if(img.complete&&img.naturalWidth)queueMicrotask(loaded);
  }
  function setAssets(pane,assets,index=0){pane.assets=assets;pane.index=clamp(index,0,Math.max(0,assets.length-1));drawPane(pane);}
  function info(){
    if(!task)return;
    const backup=taskBackupLabel(task);
    const r=task.request,provider=r.provider||{},running=['queued','running'].includes(task.status),retry=['failed','interrupted','canceled'].includes(task.status);
    const batchReferenceCount=r.batchReferenceIds?.length||0;
    const inputSummary=batchReferenceCount
      ? `${batchReferenceCount+1} 张 · 参考图 ${batchReferenceCount} 张`
      : `${taskSources(task).length} 张 · 细节 ${task.details?.length||0} 张`;
    const prompt=['prompt','free'].includes(task.mode)?r.prompt:typeof r.creationPrompt==='string'?plainImageMentions(r.creationPrompt):r.imagePrompt||'';
    let size=r.size;try{size||=resolveSize(r.ratio,r.resolution);}catch{}
    const row=(label,value)=>`<dt>${label}</dt><dd>${escape(value??'未记录')}</dd>`;
    const button=(action,label,symbol)=>`<button type="button" class="quiet-button ${action==='favorite'&&task.favorite?'favorite':''}" data-viewer-action="${action}" ${busy?'disabled':''}>${icon(symbol)}${label}</button>`;
    const design=isDesignComparison(),panel=$('preview-info');
    const previousScroll=panel.scrollTop;
    const descriptionOpen=panel.querySelector('.viewer-description')?.open??true;
    const facts=[
      row('创作模块',modes[task.mode]||task.mode),
      row('请求画质',`${QUALITY_OPTIONS.find(([v])=>v===r.quality)?.[1]||r.quality||'未记录'}${r.quality?` · ${r.quality}`:''}`),
      row('请求尺寸',`${r.ratio||'自动'} · ${r.resolution||'自动'} · ${size==='auto'?'自动像素':size||'未记录'}`),
      row('图片数量',`${task.images.length} / ${r.count} 张`),row('输入图片',inputSummary),
      row('主接口',provider.profileName||'原有接口'),row('模型',provider.model),
      backup?`<dt>出图与备用</dt><dd class="task-backup-label">${escape(backup)}</dd>`:'',
      row('请求次数',`${task.attempts||0} 次${task.elapsed_ms?` · ${(task.elapsed_ms/1000).toFixed(1)} 秒`:''}`),
      row('任务 ID',task.id),
      row('创建时间',new Date(task.created).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}))
    ].join('');
    const retryLabel=task.hasPendingSave?'补保存图片':task.hasPendingDownload?'补下载原图':hasPendingFreePlan(task)?'重新解析':'重试缺失图片';
    const actions=`<div class="viewer-task-actions">${task.hidden?button('restore','恢复记录','refresh'):[
      design?'':button('favorite',task.favorite?'取消收藏':'收藏任务','star'),
      task.images.length?button('download','下载全部','download'):'',
      batchReferenceCount?button('open-batch','打开批量处理','folder'):button('edit','重新编辑','edit'),
      running?button('cancel','取消任务','close'):[
        retry?button('retry',retryLabel,'refresh'):'',
        batchReferenceCount?'':button('regenerate','重新生成','refresh'),
        button('hide','移入回收站','trash')
      ].join('')
    ].join('')}</div>`;
    const tools=design?`<section class="viewer-design-tools" id="viewer-design-tools" aria-labelledby="viewer-design-heading" hidden>
        <div class="viewer-tools-heading"><h3 id="viewer-design-heading">去编辑</h3><span id="viewer-design-target"></span></div>
        <div class="viewer-design-actions">${designTools.map(([action,label,symbol])=>
          `<button type="button" class="quiet-button" data-viewer-design="${action}">${icon(symbol)}${label}</button>`).join('')}</div>
      </section>`:'';
    panel.innerHTML=`<div class="viewer-info-heading"><h3>信息</h3><span class="task-state ${escape(task.status)}">${escape(freePlanningStatus(task)||states[task.status]||task.status)}</span></div>
      <details class="viewer-description" ${descriptionOpen?'open':''}><summary>创作描述</summary><p>${escape(prompt||'此历史任务未记录角色提示词')}</p></details>
      ${r.prompt&&!['prompt','free'].includes(task.mode)?`<div class="viewer-note"><h4>补充描述</h4><p>${escape(r.prompt)}</p></div>`:''}
      ${r.imagePrompt&&typeof r.creationPrompt==='string'?`<details class="viewer-description"><summary>识图补充</summary><p>${escape(r.imagePrompt)}</p></details>`:''}
      <button class="text-button gold viewer-copy" id="viewer-copy" ${prompt?'':'disabled'}>${icon('copy')}复制提示词</button>
      <dl class="viewer-facts">${facts}</dl>
      ${task.error?`<p class="task-error">${escape(userErrorMessage(task.error,{model:provider.model}))}</p>`:''}
      ${design?tools:'<p class="viewer-pixel-note">图片下方显示文件实际像素。可按 100% 查看原始像素。</p>'}${actions}`;
    $('viewer-copy').onclick=()=>onCopy(prompt);
    syncDesignActions();
    panel.scrollTop=previousScroll;
  }
  function title(){ $('preview-title').textContent=comparison?comparison.title:task?`${modes[task.mode]||'图片创作'} · 图片对比`:'图片预览';$('preview-caption').textContent=comparison?comparison.caption:task?`任务 ${task.id.slice(0,8)}`:'滚轮缩放 · 拖动查看 · 双击适应窗口'; }
  function activatePane(key){active=key;dialog.dataset.mobilePane=key;dialog.querySelectorAll('[data-viewer-tab]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.viewerTab===key)));}
  function setMode(mode){
    dialog.classList.toggle('task-comparison',mode==='task'||mode==='design');
    dialog.classList.toggle('asset-comparison',mode==='assets');
    dialog.classList.toggle('design-comparison',mode==='design');
    const infoTab=dialog.querySelector('[data-viewer-tab="info"]');
    if(infoTab)infoTab.textContent=mode==='design'?'编辑与详情':'任务信息';
    dialog.querySelector('[data-viewer-tab="source"]')?.removeAttribute('hidden');
    $('preview-content').scrollTop=0;
    $('preview-info').replaceChildren();
    $('preview-info').scrollTop=0;
    syncDesignActions();
  }
  function show(){if(!dialog.open)dialog.showModal();}
  function clear(){
    task=null;comparison=null;signature='';
    setMode('single');activatePane('result');title();
    for(const pane of Object.values(panes)){
      pane.token++;pane.viewportController.setReady(false);pane.assets=[];
      pane.img.onload=null;pane.img.onerror=null;pane.img.removeAttribute('src');pane.img.hidden=true;
      $(`${pane.key}-thumbnails`).replaceChildren();
    }
  }
  function close(){if(dialog.open){dialog.close();clear();}}
  dialog.addEventListener('click',async event=>{
    const button=event.target.closest('[data-viewer-action],[data-viewer-design]');
    if(!task||busy||!button||button.disabled)return;
    const action=button.dataset.viewerDesign;
    const pane=panes[button.dataset.targetPane]||(panes.result.assets.length?panes.result:panes.source);
    const asset=pane.assets[pane.index];
    if(action&&(!onDesignAction||!asset))return;
    busy=true;
    syncDesignActions();
    $('preview-info').querySelectorAll('[data-viewer-action]').forEach(el=>el.disabled=true);
    try{
      if(action)await onDesignAction(task,asset,action,button);
      else await onAction(task,button.dataset.viewerAction,button);
    }finally{
      busy=false;
      if(dialog.open&&task){
        syncDesignActions();
        $('preview-info').querySelectorAll('[data-viewer-action]').forEach(el=>el.disabled=false);
      }
    }
  });
  for(const b of dialog.querySelectorAll('[data-viewer-tab]'))b.onclick=()=>{
    const key=b.dataset.viewerTab;dialog.dataset.mobilePane=key;active=key;
    dialog.querySelectorAll('[data-viewer-tab]').forEach(el=>el.setAttribute('aria-pressed',String(el===b)));panes[key]?.resize();
  };
  dialog.addEventListener('keydown',e=>{if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||!['ArrowLeft','ArrowRight'].includes(e.key))return;const pane=panes[active];if(!pane)return;const index=pane.index+(e.key==='ArrowLeft'?-1:1);if(index>=0&&index<pane.assets.length){e.preventDefault();pane.index=index;drawPane(pane);}});
  dialog.addEventListener('cancel',event=>{if(!event.defaultPrevented){event.preventDefault();close();}});
  dialog.addEventListener('close',()=>{if(!dialog.open&&(task||comparison||panes.result.assets.length))clear();});
  return {
    close,
    openAssets(assets,index=0){task=null;comparison=null;signature='';setMode('single');activatePane('result');title();show();setAssets(panes.source,[]);setAssets(panes.result,assets,index);},
    openComparison({sources,results,sourceIndex=0,resultIndex=0,activePane='result',title:heading='图片对比',caption='滚轮缩放 · 拖动查看 · 双击适应窗口'}){task=null;comparison={title:heading,caption};signature='';setMode('assets');activatePane(activePane==='source'?'source':'result');title();show();setAssets(panes.source,sources.map(asset=>({...asset})),sourceIndex);setAssets(panes.result,results.map(asset=>({...asset})),resultIndex);},
    openTask(next,{resultIndex=0,sourceKey}={}){
      task=next;comparison=null;signature=JSON.stringify(next);
      setMode(task.mode==='free'&&onDesignAction?'design':'task');
      const sources=taskSources(task);
      if(isDesignComparison()&&!sources.length)dialog.querySelector('[data-viewer-tab="source"]')?.setAttribute('hidden','');
      activatePane(sourceKey&&sources.length?'source':'result');title();show();
      setAssets(panes.source,sources,Math.max(0,sources.findIndex(a=>sourceKey?a.key===sourceKey:a.key.startsWith('garment-'))));
      setAssets(panes.result,task.images,resultIndex);info();
    },
    updateTasks(tasks){
      if(!dialog.open||!task)return;
      const next=tasks.find(t=>t.id===task.id);if(!next||JSON.stringify(next)===signature)return;
      const prev=task,pane=panes.result;
      task=next;signature=JSON.stringify(next);
      if(JSON.stringify(next.images)!==JSON.stringify(prev.images)||JSON.stringify(next.request.outputIndices)!==JSON.stringify(prev.request.outputIndices)){
        const index=next.images.findIndex(a=>a.id===pane.assets[pane.index]?.id);
        if(index<0)setAssets(pane,next.images,0);
        else{
          pane.assets=next.images;pane.index=index;drawStrip(pane);
          $(`${pane.key}-meta`).textContent=`${index+1} / ${next.images.length} · ${pane.img.naturalWidth} × ${pane.img.naturalHeight} px · ${Math.round((pane.assets[index].bytes||0)/1024)} KB`;
          if(isDesignComparison())$('result-label').textContent=designImageLabel(pane);
        }
      }else if(!next.images.length)drawPane(pane);
      info();
    }
  };
}
