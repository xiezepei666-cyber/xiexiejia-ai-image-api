import { userErrorMessage } from './error-messages.mjs';
// Local image edits create a new upload. The source asset and task snapshots stay immutable.
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
const finite=(n,fallback=0)=>Number.isFinite(Number(n))?Number(n):fallback;
const copy=value=>JSON.parse(JSON.stringify(value));
const FULL={x:0,y:0,width:1,height:1};
export const EDITOR_RATIOS=['自由','原始','1:1','3:4','4:3','9:16','16:9','2:3','3:2'];
export const COLOR_CONTROLS=[
  ['brightness','亮度',-100,100,1],['contrast','对比度',-100,100,1],['exposure','曝光度',-3,3,.1],
  ['vibrance','自然饱和度',-100,100,1],['hue','色相',-180,180,1],['saturation','饱和度',-100,100,1],
  ['blackWhite','黑白',0,100,1],['colorBalanceCyanRed','青转红',-100,100,1],
  ['colorBalanceMagentaGreen','洋红转绿',-100,100,1],['colorBalanceYellowBlue','黄转蓝',-100,100,1]
];
const colorDefaults=()=>Object.fromEntries(COLOR_CONTROLS.map(([key])=>[key,0]));
export function createEditDocument(){return {crop:{...FULL},cropApplied:false,showFullImage:false,boxes:[],brushStrokes:[],colorAdjustments:colorDefaults()};}
export function normalizeEditDocument(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('图片编辑草稿无效');
  const result=createEditDocument(),boxes=value.boxes??[],strokes=value.brushStrokes??[];
  if(!Array.isArray(boxes)||boxes.length>3||!Array.isArray(strokes)||strokes.length>256)throw new Error('图片编辑内容过多，请减少选区或笔画');
  const number=n=>Math.round(clamp(finite(n),0,1)*1000000)/1000000;
  const rect=r=>{if(!r||typeof r!=='object')throw new Error('图片编辑区域无效');return boundRect(Object.fromEntries(['x','y','width','height'].map(k=>[k,number(r[k])])));};
  result.crop=rect(value.crop||FULL);result.cropApplied=value.cropApplied===true;result.showFullImage=result.cropApplied&&value.showFullImage===true;
  if(result.cropApplied&&(!result.crop.width||!result.crop.height))throw new Error('裁剪范围不能为空');
  result.boxes=boxes.map(rect).filter(r=>r.width>0&&r.height>0);
  let points=0;result.brushStrokes=strokes.map(s=>{
    if(!s||!Array.isArray(s.points)||(points+=s.points.length)>4000||!['paint','erase'].includes(s.mode)||!['#fff','#000'].includes(s.color))throw new Error('图片编辑笔画无效或过多，请减少笔画');
    return {points:s.points.map(p=>{if(!p||typeof p!=='object')throw new Error('图片编辑笔画无效');return {x:number(p.x),y:number(p.y)};}),size:Math.max(.000001,number(s.size)),color:s.color,mode:s.mode};
  });
  for(const [key,,min,max]of COLOR_CONTROLS)result.colorAdjustments[key]=clamp(finite(value.colorAdjustments?.[key]),min,max);
  result.cropRatio=EDITOR_RATIOS.includes(value.cropRatio)?value.cropRatio:'自由';
  if(JSON.stringify(result).length>128*1024)throw new Error('图片编辑草稿过大，请减少笔画');
  return result;
}
export function boundRect(rect){
  const x=clamp(finite(rect.x),0,1),y=clamp(finite(rect.y),0,1);
  return {x,y,width:clamp(finite(rect.width),0,1-x),height:clamp(finite(rect.height),0,1-y)};
}
export function moveRect(rect,dx,dy){return {...rect,x:clamp(rect.x+dx,0,1-rect.width),y:clamp(rect.y+dy,0,1-rect.height)};}
export function ratioValue(label,width,height){if(label==='自由')return null;if(label==='原始')return width/height;const [a,b]=String(label).split(':').map(Number);return a>0&&b>0?a/b:null;}
export function centerCrop(width,height,ratio){
  if(!(width>0&&height>0&&ratio>0))return {...FULL};
  const w=Math.min(width,height*ratio),h=w/ratio;
  return {x:(width-w)/width/2,y:(height-h)/height/2,width:w/width,height:h/height};
}
export function resizeRect(rect,handle,dx,dy,{width,height,ratio=null,minSize=12}={}){
  const r={x:rect.x*width,y:rect.y*height,width:rect.width*width,height:rect.height*height};
  const west=handle.includes('w'),east=handle.includes('e'),north=handle.includes('n'),south=handle.includes('s');
  const deltaX=dx*width,deltaY=dy*height,min=Math.min(minSize,width,height);
  if(ratio>0){
    const targetW=r.width+(west?-deltaX:east?deltaX:0),targetH=r.height+(north?-deltaY:south?deltaY:0);
    let target=!(north||south)?targetW:!(west||east)?targetH*ratio:Math.abs(targetW-r.width)/r.width>=Math.abs(targetH-r.height)/r.height?targetW:targetH*ratio;
    const maxW=Math.min(west?r.x+r.width:width-r.x,(north?r.y+r.height:height-r.y)*ratio);
    target=clamp(target,Math.min(Math.max(min,min*ratio),maxW),maxW);
    const h=target/ratio;
    return boundRect({x:(west?r.x+r.width-target:r.x)/width,y:(north?r.y+r.height-h:r.y)/height,width:target/width,height:h/height});
  }
  let left=west?clamp(r.x+deltaX,0,r.x+r.width-min):r.x,top=north?clamp(r.y+deltaY,0,r.y+r.height-min):r.y;
  const right=east?clamp(r.x+r.width+deltaX,left+min,width):r.x+r.width,bottom=south?clamp(r.y+r.height+deltaY,top+min,height):r.y+r.height;
  return boundRect({x:left/width,y:top/height,width:(right-left)/width,height:(bottom-top)/height});
}
export function colorFilter(adjustments={}){
  const c=colorDefaults();for(const [key,,min,max]of COLOR_CONTROLS)c[key]=clamp(finite(adjustments[key]),min,max);
  const brightness=Math.max(0,1+c.brightness/100)*2**c.exposure,contrast=Math.max(0,1+c.contrast/100);
  const saturation=Math.max(0,1+(c.saturation+c.vibrance*.65)/100),balance=c.colorBalanceCyanRed*.12+c.colorBalanceMagentaGreen*.08-c.colorBalanceYellowBlue*.12;
  const tint=Math.max(Math.abs(c.colorBalanceCyanRed),Math.abs(c.colorBalanceMagentaGreen),Math.abs(c.colorBalanceYellowBlue));
  return [`brightness(${brightness})`,`contrast(${contrast})`,`saturate(${saturation})`,`hue-rotate(${c.hue+balance}deg)`,tint?`sepia(${tint/300})`:'',`grayscale(${c.blackWhite/100})`].filter(Boolean).join(' ');
}
export function exportGeometry(width,height,document){
  if(!(width>0&&height>0))throw new Error('图片尺寸无效');
  const crop=document.cropApplied?boundRect(document.crop):{...FULL};
  if(!(crop.width>0&&crop.height>0))throw new Error('裁剪范围不能为空');
  const sw=Math.max(1,Math.round(crop.width*width)),sh=Math.max(1,Math.round(crop.height*height));
  const full=!!(document.cropApplied&&document.showFullImage),aspect=sw/sh;
  const outWidth=full?Math.max(width,Math.round(height*aspect)):sw,outHeight=full?Math.max(height,Math.round(width/aspect)):sh;
  if(outWidth*outHeight>50000000)throw new Error('编辑结果超过5000万像素，请调整裁剪比例');
  const sourceX=Math.min(width-1,Math.round(crop.x*width)),sourceY=Math.min(height-1,Math.round(crop.y*height));
  return {width:outWidth,height:outHeight,source:full?{...FULL}:crop,sourcePixels:full?{x:0,y:0,width,height}:{x:sourceX,y:sourceY,width:Math.min(width-sourceX,sw),height:Math.min(height-sourceY,sh)},destination:full?{x:(outWidth-width)/2,y:(outHeight-height)/2,width,height}:{x:0,y:0,width:outWidth,height:outHeight},full};
}
function paintStrokes(context,strokes,geometry,{mask=false}={}){
  const {source,destination:d}=geometry;
  const point=p=>({x:d.x+(p.x-source.x)/source.width*d.width,y:d.y+(p.y-source.y)/source.height*d.height});
  for(const stroke of strokes){
    if(!stroke.points?.length)continue;
    context.globalCompositeOperation=stroke.mode==='erase'?'destination-out':'source-over';context.globalAlpha=mask||stroke.mode==='erase'?1:.9;
    context.strokeStyle=!mask&&stroke.color==='#000'?'#000':'#fff';context.fillStyle=context.strokeStyle;
    context.lineWidth=Math.max(1,stroke.size/source.width*d.width);context.lineCap='round';context.lineJoin='round';
    const first=point(stroke.points[0]);context.beginPath();
    if(stroke.points.length===1){context.arc(first.x,first.y,context.lineWidth/2,0,Math.PI*2);context.fill();}
    else{context.moveTo(first.x,first.y);for(const p of stroke.points.slice(1)){const xy=point(p);context.lineTo(xy.x,xy.y);}context.stroke();}
  }
  context.globalAlpha=1;context.globalCompositeOperation='source-over';
}
export function renderEditedCanvas(image,document,{createCanvas=()=>globalThis.document.createElement('canvas')}={}){
  const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height,geometry=exportGeometry(width,height,document);
  const canvas=createCanvas();canvas.width=geometry.width;canvas.height=geometry.height;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('图片编辑画布初始化失败，请重试');
  const s=geometry.sourcePixels,d=geometry.destination,source=geometry.source;
  if(geometry.full){ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);}
  ctx.filter=colorFilter(document.colorAdjustments);ctx.drawImage(image,s.x,s.y,s.width,s.height,d.x,d.y,d.width,d.height);ctx.filter='none';
  if(document.boxes?.length){
    ctx.strokeStyle='#ff3b3b';ctx.lineWidth=Math.max(2,d.width/400);ctx.setLineDash([12,8]);
    for(const box of document.boxes.slice(0,3))ctx.strokeRect(d.x+(box.x-source.x)/source.width*d.width,d.y+(box.y-source.y)/source.height*d.height,box.width/source.width*d.width,box.height/source.height*d.height);
    ctx.setLineDash([]);
  }
  if(document.brushStrokes?.length){
    const layer=createCanvas();layer.width=canvas.width;layer.height=canvas.height;const layerContext=layer.getContext('2d');if(!layerContext)throw new Error('图片涂抹画布初始化失败，请重试');
    paintStrokes(layerContext,document.brushStrokes,geometry);ctx.drawImage(layer,0,0);
  }
  return canvas;
}
function renderRegionMask(image,document,createCanvas){
  const scale=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight));
  const canvas=createCanvas();
  const width=canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
  const height=canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)throw new Error('无法创建区域遮罩');
  ctx.fillStyle='#fff';
  for(const {x,y,width:w,height:h} of document.boxes)ctx.fillRect(x*width,y*height,w*width,h*height);
  paintStrokes(ctx,document.brushStrokes,{source:FULL,destination:{x:0,y:0,width,height}},{mask:true});
  const pixels=ctx.getImageData(0,0,width,height).data;
  let selected=false;
  for(let i=3;i<pixels.length;i+=4){
    if(pixels[i]){selected=true;break;}
  }
  if(!selected)throw new Error('请先涂抹或框选需要修改的区域');
  ctx.globalCompositeOperation='destination-over';
  ctx.fillStyle='#000';
  ctx.fillRect(0,0,width,height);
  return canvas;
}
const svg=path=>`<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const icons={crop:svg('<path d="M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2"/>'),box:svg('<rect x="4" y="4" width="16" height="16" rx="1" stroke-dasharray="4 3"/>'),brush:svg('<path d="m9 15 9-11a2 2 0 0 1 3 3L10 17M10 17c0 4-5 4-7 3 3-1 0-5 5-5"/>'),close:svg('<path d="m6 6 12 12M6 18 18 6"/>'),minus:svg('<path d="M5 12h14"/>'),plus:svg('<path d="M5 12h14M12 5v14"/>'),undo:svg('<path d="m8 4-5 5 5 5M3 9h10a6 6 0 0 1 0 12"/>'),redo:svg('<path d="m16 4 5 5-5 5M21 9H11a6 6 0 0 0 0 12"/>'),pan:svg('<path d="M12 3v18M3 12h18m-5-9-4 4-4-4m8 18-4-4-4 4M3 8l4 4-4 4m18-8-4 4 4 4"/>'),trash:svg('<path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>')};
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const HANDLES=['nw','n','ne','e','se','s','sw','w'];

export function createImageEditor({dialog:providedDialog,onConfirm,onError,domDocument=globalThis.document}={}){
  const dialog=providedDialog||domDocument.createElement('dialog');dialog.classList.add('local-image-editor');
  if(!providedDialog)domDocument.body.append(dialog);
  dialog.innerHTML=`<div class="lie-shell"><header class="lie-header"><h2 id="lie-title">编辑图片</h2><button type="button" class="lie-icon" data-lie="cancel" aria-label="关闭图片编辑器">${icons.close}</button></header><nav class="lie-tabs" role="tablist" aria-label="图片编辑工具">${[['crop','裁剪'],['box','框选'],['brush','涂抹']].map(([key,label])=>`<button type="button" role="tab" data-tool="${key}" aria-selected="${key==='crop'}">${icons[key]}${label}</button>`).join('')}</nav><div class="lie-body"><div class="lie-main"><div class="lie-stage" tabindex="0" aria-label="图片编辑画布"><div class="lie-image-wrap"><img class="lie-image" alt="待编辑图片" draggable="false"><canvas class="lie-brush" aria-hidden="true"></canvas><div class="lie-overlay"></div></div><p class="lie-load" role="status">正在载入图片…</p></div><div class="lie-brush-tools" hidden><button type="button" data-brush-mode="paint">${icons.brush}<span>涂抹</span></button><button type="button" data-brush-mode="erase">${icons.trash}<span>擦除</span></button><button type="button" class="lie-swatch is-white" data-color="#fff" aria-label="白色画笔"></button><button type="button" class="lie-swatch is-black" data-color="#000" aria-label="黑色画笔"></button><label>笔刷<input type="range" min="4" max="80" value="32" data-brush-size aria-label="笔刷大小"><output data-brush-output>32</output></label><button type="button" class="lie-icon" data-lie="zoom-out" aria-label="缩小">${icons.minus}</button><button type="button" class="lie-icon" data-lie="zoom-in" aria-label="放大">${icons.plus}</button><button type="button" class="lie-icon" data-lie="pan" aria-label="移动画布">${icons.pan}</button><button type="button" class="lie-icon" data-lie="undo" aria-label="撤销涂抹">${icons.undo}</button><button type="button" class="lie-icon" data-lie="redo" aria-label="重做涂抹">${icons.redo}</button><button type="button" class="lie-icon" data-lie="clear-brush" aria-label="清空涂抹">${icons.trash}</button></div><p class="lie-hint"></p></div><aside class="lie-side"><section class="lie-crop-controls"><h3>裁剪</h3><div class="lie-ratios" role="group" aria-label="裁剪比例">${EDITOR_RATIOS.map(label=>`<button type="button" data-ratio="${label}" aria-pressed="false">${label}</button>`).join('')}</div><div class="lie-crop-actions"><label><input type="checkbox" data-full>展示完整图片</label><button type="button" data-lie="clear-crop">取消裁剪</button></div></section><section class="lie-box-controls" hidden><h3>框选</h3><p>拖动添加选区，最多3个。框线会保留在确认后的图片中。</p><button type="button" data-lie="clear-boxes">清空选区</button><output class="lie-box-count">0 / 3</output></section><section class="lie-color-controls"><h3>调色</h3>${COLOR_CONTROLS.map(([key,label,min,max,step],index)=>`${index===7?'<details class="lie-balance"><summary>色彩平衡</summary>':''}<details class="lie-color" ${index===0?'open':''}><summary><span>${label}</span><input type="number" min="${min}" max="${max}" step="${step}" value="0" data-adjust="${key}" aria-label="${label}数值"></summary><div><input type="range" min="${min}" max="${max}" step="${step}" value="0" data-adjust="${key}" aria-label="${label}"><button type="button" data-reset="${key}">重置</button></div></details>${index===COLOR_CONTROLS.length-1?'</details>':''}`).join('')}</section></aside></div><footer class="lie-footer"><p class="lie-error" role="alert"></p><button type="button" data-lie="cancel">取消</button><button type="button" class="lie-confirm" data-lie="confirm">确认</button></footer></div>`;
  const titleId=`lie-title-${domDocument.querySelectorAll('.local-image-editor').length}`;
  dialog.querySelector('h2').id=titleId;dialog.setAttribute('aria-labelledby',titleId);
  const $=selector=>dialog.querySelector(selector),stage=$('.lie-stage'),wrap=$('.lie-image-wrap'),image=$('.lie-image'),brush=$('.lie-brush'),overlay=$('.lie-overlay');
  let document=createEditDocument(),asset=null,resolve=null,session=0,ready=false,saving=false,destroyed=false,tool='crop',ratio='自由',drag=null,mode='edit';
  let brushMode='paint',brushColor='#fff',brushSize=32,zoom=1,pan={x:0,y:0},panMode=false,history=[[]],historyIndex=0,previousFocus=null,frame=0;
  const win=domDocument.defaultView||globalThis;
  const tools=()=>mode==='mask'?['box','brush']:mode==='color'?[]:['crop','box','brush'];
  const snapshot=()=>({...copy(document),cropRatio:ratio});
  function message(text=''){ $('.lie-error').textContent=text; }
  function change(){message();paint();}
  function fit(){if(!ready)return;const maxWidth=Math.max(1,stage.clientWidth-32),maxHeight=Math.max(1,stage.clientHeight-32),scale=Math.min(1,maxWidth/image.naturalWidth,maxHeight/image.naturalHeight);wrap.style.width=`${image.naturalWidth*scale}px`;wrap.style.height=`${image.naturalHeight*scale}px`;paint();}
  function setBusy(value){saving=value;dialog.setAttribute('aria-busy',String(value));for(const el of dialog.querySelectorAll('button,input,summary')){if('disabled'in el)el.disabled=value;}$('.lie-confirm').textContent=value?'正在保存…':'确认';if(!value)paint();}
  function rectHTML(rect,kind,index){const active=tool===(kind==='crop'?'crop':'box');return `<div class="lie-rect lie-${kind} ${active?'':'lie-preview'}" data-rect="${kind}" ${kind==='box'?`data-index="${index}"`:''} ${active?'tabindex="0"':''} aria-label="${kind==='crop'?'裁剪范围，可用方向键移动':'框选范围，可用方向键移动，Delete删除'}">${active?HANDLES.map(handle=>`<span class="lie-handle lie-${handle}" data-handle="${handle}"></span>`).join(''):''}${kind==='box'&&active?`<button type="button" class="lie-delete-box" data-box-delete="${index}" aria-label="删除选区 ${index+1}">${icons.close}</button>`:''}</div>`;}
  function paint(){
    if(!ready)return;
    image.style.filter=colorFilter(document.colorAdjustments);wrap.style.transform=tool==='brush'?`translate(${pan.x}px,${pan.y}px) scale(${zoom})`:'none';
    stage.dataset.tool=tool;stage.classList.toggle('lie-panning',panMode&&tool==='brush');
    const fullPreview=document.cropApplied&&document.showFullImage?`<div class="lie-full-preview"><img src="${escape(image.src)}" alt=""></div>`:'';
    overlay.innerHTML=fullPreview+document.boxes.map((r,i)=>rectHTML(r,'box',i)).join('')+(document.cropApplied&&(tool==='crop'||tool==='brush'||tool==='box')?rectHTML(document.crop,'crop'):'')+(drag?.kind==='new-box'&&drag.preview?rectHTML(drag.preview,'draft'):'');
    for(const el of overlay.querySelectorAll('[data-rect],.lie-full-preview')){
      const rect=el.classList.contains('lie-full-preview')||el.dataset.rect==='crop'?document.crop:el.dataset.rect==='draft'?drag?.preview:document.boxes[Number(el.dataset.index)];
      if(!rect)continue;el.style.left=`${rect.x*100}%`;el.style.top=`${rect.y*100}%`;el.style.width=`${rect.width*100}%`;el.style.height=`${rect.height*100}%`;
    }
    const previewImage=overlay.querySelector('.lie-full-preview img');if(previewImage)previewImage.style.filter=colorFilter(document.colorAdjustments);
    const width=Math.max(1,Math.round(wrap.clientWidth)),height=Math.max(1,Math.round(wrap.clientHeight));brush.width=width;brush.height=height;
    const ctx=brush.getContext('2d');if(ctx)paintStrokes(ctx,[...document.brushStrokes,...(drag?.kind==='stroke'?[drag.stroke]:[])],{source:FULL,destination:{x:0,y:0,width,height}});
    $('.lie-brush-tools').hidden=tool!=='brush';$('.lie-crop-controls').hidden=tool!=='crop';$('.lie-box-controls').hidden=tool!=='box';
    $('.lie-hint').textContent=mode==='color'?'调整整张图片的颜色，确认后将新图片加入创作。':mode==='mask'?'涂抹或框选要修改的区域，确认后作为区域遮罩。':tool==='crop'?'选择比例后可拖动边框调整范围；确认后保存为新图片。':tool==='box'?'拖动框选；框内可拖动，边角可缩放，Delete 删除选中框。':'白色或黑色涂抹会保留在图片中；擦除只移除涂抹。';
    $('.lie-box-count').textContent=`${document.boxes.length} / 3`;
    for(const button of dialog.querySelectorAll('.lie-tabs button')){button.setAttribute('aria-selected',String(button.dataset.tool===tool));button.tabIndex=button.dataset.tool===tool?0:-1;}
    for(const button of dialog.querySelectorAll('[data-ratio]'))button.setAttribute('aria-pressed',String(document.cropApplied&&button.dataset.ratio===ratio));
    const full=$('[data-full]');full.checked=document.showFullImage;full.disabled=saving||!document.cropApplied||ratio==='自由';
    $('[data-lie="clear-crop"]').disabled=saving||!document.cropApplied;$('[data-lie="clear-boxes"]').disabled=saving||!document.boxes.length;
    $('[data-lie="undo"]').disabled=saving||historyIndex===0;$('[data-lie="redo"]').disabled=saving||historyIndex===history.length-1;$('[data-lie="clear-brush"]').disabled=saving||!document.brushStrokes.length;
    $('[data-lie="pan"]').setAttribute('aria-pressed',String(panMode));for(const el of dialog.querySelectorAll('[data-brush-mode]'))el.setAttribute('aria-pressed',String(el.dataset.brushMode===brushMode));for(const el of dialog.querySelectorAll('[data-color]'))el.setAttribute('aria-pressed',String(el.dataset.color===brushColor));
    for(const input of dialog.querySelectorAll('[data-adjust]'))if(input!==domDocument.activeElement)input.value=document.colorAdjustments[input.dataset.adjust];
  }
  function queuePaint(){if(frame)return;frame=win.requestAnimationFrame(()=>{frame=0;paint();});}
  function selectTool(value){if(!ready||saving||!tools().includes(value))return;stopDrag(true);tool=value;panMode=false;change();}
  function pushStrokes(strokes){history=history.slice(0,historyIndex+1);history.push(copy(strokes));if(history.length>30)history.shift();historyIndex=history.length-1;document.brushStrokes=copy(history[historyIndex]);change();}
  function getPoint(event){const r=wrap.getBoundingClientRect();return {x:clamp((event.clientX-r.left)/r.width,0,1),y:clamp((event.clientY-r.top)/r.height,0,1)};}
  function stopDrag(cancel=false){
    if(!drag)return;const current=drag;drag=null;
    if(!cancel&&current.kind==='stroke')pushStrokes([...document.brushStrokes,current.stroke]);
    if(!cancel&&current.kind==='new-box'&&current.preview&&current.preview.width*wrap.clientWidth>6&&current.preview.height*wrap.clientHeight>6&&document.boxes.length<3)document.boxes.push(current.preview);
    if(cancel&&current.before){if(current.kind==='crop')document.crop=current.before;else if(current.kind==='box')document.boxes[current.index]=current.before;}
    if(cancel&&current.beforeCrop){document.crop=current.beforeCrop.crop;document.cropApplied=current.beforeCrop.applied;document.showFullImage=current.beforeCrop.full;ratio=current.beforeCrop.ratio;}
    if(stage.hasPointerCapture?.(current.id))stage.releasePointerCapture(current.id);change();
  }
  stage.addEventListener('pointerdown',event=>{
    if(!ready||saving||event.button!==0||event.target.closest('button'))return;
    const rectElement=event.target.closest('[data-rect]'),point=getPoint(event);let next;
    if(tool==='brush'&&panMode)next={kind:'pan',before:{...pan},startClient:{x:event.clientX,y:event.clientY}};
    else if(rectElement&&rectElement.dataset.rect==='crop'&&tool==='crop')next={kind:'crop',before:{...document.crop},handle:event.target.dataset.handle};
    else if(rectElement&&rectElement.dataset.rect==='box'&&tool==='box')next={kind:'box',index:Number(rectElement.dataset.index),before:{...document.boxes[Number(rectElement.dataset.index)]},handle:event.target.dataset.handle};
    else if(tool==='box'&&event.target.closest('.lie-image-wrap')&&document.boxes.length<3)next={kind:'new-box',preview:null};
    else if(tool==='brush'&&event.target.closest('.lie-image-wrap'))next={kind:'stroke',stroke:{mode:brushMode,color:brushColor,size:brushSize/Math.max(1,wrap.clientWidth),points:[point]}};
    else if(tool==='crop'&&event.target.closest('.lie-image-wrap')){next={kind:'new-crop',beforeCrop:{crop:{...document.crop},applied:document.cropApplied,full:document.showFullImage,ratio},preview:null};document.cropApplied=true;document.showFullImage=false;ratio='自由';}
    if(!next)return;event.preventDefault();drag={...next,id:event.pointerId,start:point};stage.setPointerCapture(event.pointerId);paint();
  });
  stage.addEventListener('pointermove',event=>{
    if(!drag||drag.id!==event.pointerId)return;const point=getPoint(event),dx=point.x-drag.start.x,dy=point.y-drag.start.y;
    if(drag.kind==='stroke'){const last=drag.stroke.points.at(-1);if(Math.hypot(point.x-last.x,point.y-last.y)>.0003)drag.stroke.points.push(point);}
    else if(drag.kind==='pan')pan={x:drag.before.x+event.clientX-drag.startClient.x,y:drag.before.y+event.clientY-drag.startClient.y};
    else if(drag.kind==='new-box'||drag.kind==='new-crop'){
      const rect=boundRect({x:Math.min(drag.start.x,point.x),y:Math.min(drag.start.y,point.y),width:Math.abs(dx),height:Math.abs(dy)});drag.preview=rect;
      if(drag.kind==='new-crop'&&rect.width>0&&rect.height>0)document.crop=rect;
    }else if(drag.kind==='crop'||drag.kind==='box'){
      const rect=drag.handle?resizeRect(drag.before,drag.handle,dx,dy,{width:wrap.clientWidth,height:wrap.clientHeight,ratio:drag.kind==='crop'?ratioValue(ratio,image.naturalWidth,image.naturalHeight):null}):moveRect(drag.before,dx,dy);
      if(drag.kind==='crop')document.crop=rect;else document.boxes[drag.index]=rect;
    }queuePaint();
  });
  stage.addEventListener('pointerup',()=>stopDrag());stage.addEventListener('pointercancel',()=>stopDrag(true));stage.addEventListener('lostpointercapture',()=>{if(drag)stopDrag(true);});
  overlay.addEventListener('keydown',event=>{
    if(saving)return;const el=event.target.closest('[data-rect]');if(!el)return;const kind=el.dataset.rect,index=Number(el.dataset.index);if(kind==='box'&&['Delete','Backspace'].includes(event.key)){event.preventDefault();document.boxes.splice(index,1);change();return;}
    const vector={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];if(!vector)return;event.preventDefault();const rect=kind==='crop'?document.crop:document.boxes[index],step=event.shiftKey?10:1,next=moveRect(rect,vector[0]*step/wrap.clientWidth,vector[1]*step/wrap.clientHeight);if(kind==='crop')document.crop=next;else document.boxes[index]=next;change();overlay.querySelector(kind==='crop'?'[data-rect="crop"]':`[data-index="${index}"]`)?.focus();
  });
  dialog.addEventListener('click',event=>{
    if(saving)return;const button=event.target.closest('button');if(!button)return;
    if(!ready&&button.dataset.lie!=='cancel')return;
    if(button.dataset.tool)return selectTool(button.dataset.tool);
    if(button.dataset.ratio){ratio=button.dataset.ratio;document.crop=centerCrop(image.naturalWidth,image.naturalHeight,ratioValue(ratio,image.naturalWidth,image.naturalHeight));document.cropApplied=true;if(ratio==='自由'||ratio==='原始')document.showFullImage=false;change();return;}
    if(button.dataset.reset){document.colorAdjustments[button.dataset.reset]=0;change();return;}
    if(button.dataset.boxDelete!==undefined){document.boxes.splice(Number(button.dataset.boxDelete),1);change();return;}
    if(button.dataset.brushMode){brushMode=button.dataset.brushMode;change();return;}
    if(button.dataset.color){brushColor=button.dataset.color;change();return;}
    const action=button.dataset.lie;
    if(action==='cancel')close();else if(action==='confirm')void confirm();else if(action==='clear-crop'){document.crop={...FULL};document.cropApplied=false;document.showFullImage=false;ratio='自由';change();}
    else if(action==='clear-boxes'){document.boxes=[];change();}else if(action==='clear-brush')pushStrokes([]);
    else if(action==='undo'||action==='redo'){historyIndex=clamp(historyIndex+(action==='undo'?-1:1),0,history.length-1);document.brushStrokes=copy(history[historyIndex]);change();}
    else if(action==='pan'){panMode=!panMode;change();}else if(action==='zoom-in'||action==='zoom-out'){zoom=clamp(zoom*(action==='zoom-in'?1.2:1/1.2),.3,4);change();}
  });
  dialog.addEventListener('input',event=>{
    if(saving)return;const input=event.target;if(input.dataset.adjust){const control=COLOR_CONTROLS.find(([key])=>key===input.dataset.adjust);if(input.value!==''&&Number.isFinite(input.valueAsNumber)){document.colorAdjustments[control[0]]=clamp(input.valueAsNumber,control[2],control[3]);queuePaint();}}
    if(input.hasAttribute('data-brush-size')){brushSize=Number(input.value);$('[data-brush-output]').textContent=brushSize;}
  });
  dialog.addEventListener('change',event=>{if(event.target.matches('[data-full]')){document.showFullImage=event.target.checked;change();}if(event.target.dataset.adjust){const key=event.target.dataset.adjust;for(const input of dialog.querySelectorAll(`[data-adjust="${key}"]`))input.value=document.colorAdjustments[key];}});
  dialog.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&saving){event.preventDefault();return;}
    const target=event.target.closest('.lie-tabs button');
    if(target&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
      event.preventDefault();
      const choices=tools(),i=choices.indexOf(tool);
      const next=event.key==='Home'?0:event.key==='End'?choices.length-1:(i+(event.key==='ArrowRight'?1:choices.length-1))%choices.length;
      selectTool(choices[next]);$(`.lie-tabs button[data-tool="${choices[next]}"]`).focus();
    }
    if(event.key==='Escape'&&drag){event.preventDefault();stopDrag(true);}
  });
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!saving)close();});
  function cleanup(){session++;ready=false;stopDrag(true);if(frame){win.cancelAnimationFrame(frame);frame=0;}image.onload=null;image.onerror=null;image.removeAttribute('src');wrap.hidden=true;asset=null;}
  dialog.addEventListener('close',()=>{if(dialog.open)return;if(resolve){const done=resolve;resolve=null;cleanup();done(null);}previousFocus?.focus?.({preventScroll:true});});
  const observer=typeof win.ResizeObserver==='function'?new win.ResizeObserver(()=>{if(dialog.open)fit();}):null;observer?.observe(stage);
  async function confirm(){
    if(!ready||saving)return;stopDrag();setBusy(true);message();const token=session;
    try{
      await new Promise(r=>win.requestAnimationFrame(r));
      const createCanvas=()=>domDocument.createElement('canvas'),edit=snapshot();
      const canvas=mode==='mask'?renderRegionMask(image,edit,createCanvas):renderEditedCanvas(image,edit,{createCanvas});
      const blob=await new Promise((done,reject)=>canvas.toBlob(b=>b?done(b):reject(new Error('图片导出失败，请重试')),'image/png'));
      if(token!==session)return;const result={blob,name:`${String(asset.name||'图片').replace(/\.[^.]+$/,'')}_${mode==='mask'?'区域遮罩':'编辑'}.png`,width:canvas.width,height:canvas.height,document:edit};
      if(onConfirm)result.value=await onConfirm(result,asset);
      if(token!==session)return;const done=resolve;resolve=null;setBusy(false);dialog.close();cleanup();done?.(result);
    }catch(error){if(token===session){setBusy(false);message(userErrorMessage(error,{fallback:'编辑结果保存失败，请重试'}));onError?.(error);}}
  }
  function close(){if(saving)return false;dialog.close();return true;}
  return {
    open(source,{document:initialDocument,mode:editorMode='edit'}={}){
      if(destroyed)return Promise.reject(new Error('图片编辑器已关闭'));if(dialog.open)return Promise.reject(new Error('请先完成当前图片编辑'));
      if(!source?.url)return Promise.reject(new Error('缺少待编辑图片'));
      const restored=initialDocument?normalizeEditDocument(initialDocument):createEditDocument();
      mode=editorMode;
      asset={...source};document=restored;ready=false;saving=false;tool=mode==='mask'?'brush':mode==='color'?'color':'crop';ratio=restored.cropRatio||'自由';brushMode='paint';brushColor='#fff';brushSize=32;zoom=1;pan={x:0,y:0};panMode=false;history=document.brushStrokes.length?[[],copy(document.brushStrokes)]:[[]];historyIndex=history.length-1;drag=null;session++;
      dialog.dataset.editorMode=mode;
      $('h2').textContent=mode==='mask'?'标记修改区域':mode==='color'?'整图调色':'编辑图片';
      $('.lie-tabs').hidden=mode==='color';
      $('.lie-color-controls').hidden=mode==='mask';
      $('.lie-box-controls p').textContent=mode==='mask'?'拖动添加选区，最多3个。选区会标记在遮罩中。':'拖动添加选区，最多3个。框线会保留在确认后的图片中。';
      for(const button of dialog.querySelectorAll('.lie-tabs button'))button.hidden=!tools().includes(button.dataset.tool);
      for(const button of dialog.querySelectorAll('[data-color]'))button.hidden=mode==='mask';
      previousFocus=domDocument.activeElement;wrap.hidden=true;$('.lie-load').hidden=false;$('.lie-load').textContent='正在载入图片…';message();setBusy(false);$('.lie-confirm').disabled=true;$('[data-brush-size]').value='32';$('[data-brush-output]').textContent='32';
      const token=session;image.onload=()=>{if(token!==session)return;if(image.naturalWidth*image.naturalHeight>50000000){$('.lie-load').textContent='图片超过5000万像素，请先缩小';return;}ready=true;wrap.hidden=false;$('.lie-load').hidden=true;$('.lie-confirm').disabled=false;fit();};
      image.onerror=()=>{if(token===session){$('.lie-load').textContent='图片载入失败，请取消后重新打开';$('.lie-confirm').disabled=true;}};
      const promise=new Promise(done=>{resolve=done;});dialog.showModal();image.src=source.url;return promise;
    },close,
    destroy(){if(saving)return false;close();destroyed=true;observer?.disconnect();if(!providedDialog)dialog.remove();return true;},
    getDocument:snapshot,
    get element(){return dialog;}
  };
}
