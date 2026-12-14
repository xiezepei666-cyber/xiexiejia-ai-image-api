// Shared, bounded document model. Coordinates are always original image pixels.
export const DETAIL_LIMITS={width:3000,height:32000,pixels:64000000,modules:40,elements:100};
export const DETAIL_SHAPES=[['rectangle','矩形'],['circle','圆形'],['ellipse','椭圆'],['triangle','三角形'],['star','五角星'],['heart','心形']];
export const DETAIL_SLOT_TYPES=[['general','通用图片'],['product','商品图'],['detail','细节图']];
const clone=value=>JSON.parse(JSON.stringify(value));
const number=(value,fallback,min,max)=>Number.isFinite(Number(value))?Math.max(min,Math.min(max,Number(value))):fallback;
const color=(value,fallback='#ffffff')=>/^#[0-9a-f]{6}$/i.test(value||'')?value:fallback;
export const detailId=()=>crypto.randomUUID();
export function detailModule(width=750){return {id:detailId(),name:'模块',height:1000,background:'#ffffff',elements:[]};}
export function newDetail(){return {version:1,width:750,background:'#ffffff',modules:[detailModule()],assets:[],generationJobs:[],template:false};}
export function normalizeDetail(value={}){
  if(!value||typeof value!=='object'||Array.isArray(value))value={};
  if(value.version!==undefined&&value.version!==1)throw new Error('此详情页项目来自更新版本，请使用对应版本的软件');
  if(Array.isArray(value.modules)&&(value.modules.length>DETAIL_LIMITS.modules||value.modules.some(m=>Array.isArray(m?.elements)&&m.elements.length>DETAIL_LIMITS.elements)))throw new Error('项目超出当前编辑器的模块或图层上限；原项目已保留，请使用对应版本打开');
  const width=Math.round(number(value.width,750,320,DETAIL_LIMITS.width));
  const assets=(Array.isArray(value.assets)?value.assets:[]).filter(a=>a&&typeof a.id==='string'&&/^\/media\/[a-f0-9]{64}$/.test(a.url||'')).slice(0,160).map(a=>({id:a.id,url:a.url,name:String(a.name||'素材').slice(0,160),width:number(a.width,0,0,50000),height:number(a.height,0,0,50000)}));
  let available=Math.min(DETAIL_LIMITS.height,Math.floor(DETAIL_LIMITS.pixels/width));
  const modules=(Array.isArray(value.modules)?value.modules:[]).slice(0,DETAIL_LIMITS.modules).map((m,index)=>{
    const height=Math.round(Math.min(available,number(m?.height,1000,100,6000)));available-=height;
    if(height<100)return null;
    return {id:String(m?.id||detailId()),name:String(m?.name||`模块 ${index+1}`).slice(0,80),height,background:color(m?.background),elements:(Array.isArray(m?.elements)?m.elements:[]).slice(0,DETAIL_LIMITS.elements).filter(e=>e&&['image','text'].includes(e.type)).map(e=>({id:String(e.id||detailId()),type:e.type,x:number(e.x,0,-width,width*2),y:number(e.y,0,-height,height*2),width:number(e.width,width,10,width*3),height:number(e.height,e.type==='text'?90:height,10,height*3),...(e.type==='image'?{asset:assets.find(a=>a.id===(e.asset?.id||e.assetId))||assets.find(a=>a.id===e.asset),fit:e.fit==='contain'?'contain':'cover',cropX:number(e.cropX,.5,0,1),cropY:number(e.cropY,.5,0,1),shape:DETAIL_SHAPES.some(([key])=>key===e.shape)?e.shape:'rectangle',required:Boolean(e.required),slotType:DETAIL_SLOT_TYPES.some(([key])=>key===e.slotType)?e.slotType:'general'}:{text:String(e.text||'').slice(0,10000),fontSize:number(e.fontSize,36,8,300),fontFamily:['sans','serif'].includes(e.fontFamily)?e.fontFamily:'sans',color:color(e.color,'#292b28'),align:['left','center','right'].includes(e.align)?e.align:'left',bold:Boolean(e.bold)})}))};
  }).filter(Boolean);
  return {version:1,width,background:color(value.background),modules:modules.length?modules:[detailModule(width)],assets,generationJobs:(Array.isArray(value.generationJobs)?value.generationJobs:[]).filter(j=>j&&typeof j.requestId==='string').slice(-60).map(j=>clone(j)),template:Boolean(value.template)};
}
export function detailDimensions(content){return {width:content.width,height:content.modules.reduce((n,m)=>n+m.height,0)};}
export function validateDetailSize(content){const {width,height}=detailDimensions(content);if(width>DETAIL_LIMITS.width||height>DETAIL_LIMITS.height||width*height>DETAIL_LIMITS.pixels||content.modules.length>DETAIL_LIMITS.modules)throw new Error('详情页过大，请减少模块或缩小画布；最多 40 个模块、6400 万像素');if(content.assets.length>160)throw new Error('每个详情页项目最多保留 160 张素材');for(const module of content.modules){if(module.height<100||module.height>6000)throw new Error('模块高度为 100–6000 像素');if(module.elements.length>DETAIL_LIMITS.elements)throw new Error('每个模块最多 100 个图层');for(const e of module.elements){if(!['x','y','width','height'].every(key=>Number.isFinite(e[key]))||e.width<10||e.height<10||e.width>width*3||e.height>module.height*3)throw new Error('图层尺寸超出范围，请缩小图层');}}return {width,height};}
export function imageRect(imageWidth,imageHeight,boxWidth,boxHeight,fit='cover',cropX=.5,cropY=.5){
  const scale=(fit==='contain'?Math.min:Math.max)(boxWidth/imageWidth,boxHeight/imageHeight),width=imageWidth*scale,height=imageHeight*scale;
  return {x:(boxWidth-width)*cropX||0,y:(boxHeight-height)*cropY||0,width,height};
}
export function addDetailAsset(content,asset,moduleId,preferredElementId){
  if(!content.assets.some(a=>a.id===asset.id))content.assets.push({...asset});
  const module=content.modules.find(m=>m.id===moduleId)||content.modules[0];
  const empty=module.elements.find(e=>e.id===preferredElementId&&e.type==='image'&&!e.asset)||module.elements.find(e=>e.type==='image'&&!e.asset);
  if(empty){empty.asset={...asset};return empty;}
  const textBottom=Math.max(0,...module.elements.filter(e=>e.type==='text').map(e=>e.y+e.height)),y=textBottom&&textBottom+130<module.height?textBottom+30:0;
  const element={id:detailId(),type:'image',asset:{...asset},x:0,y,width:content.width,height:module.height-y,fit:'contain',cropX:.5,cropY:.5,shape:'rectangle',required:false,slotType:'general'};module.elements.unshift(element);return element;
}
export function addDetailSlot(content,moduleId){const module=content.modules.find(m=>m.id===moduleId)||content.modules[0],size=Math.max(40,Math.min(content.width-80,module.height-80)),slot={id:detailId(),type:'image',x:40,y:40,width:content.width-80,height:size,fit:'cover',cropX:.5,cropY:.5,shape:'rectangle',required:false,slotType:'general'};module.elements.push(slot);return slot;}
export function moveDetailElement(content,elementId,fromId,toId){
  const source=content.modules.find(m=>m.id===fromId),target=content.modules.find(m=>m.id===toId);if(!source||!target||source===target)return false;const index=source.elements.findIndex(e=>e.id===elementId);if(index<0)return false;
  const element=source.elements[index];if(target.elements.length>=DETAIL_LIMITS.elements)throw new Error('目标模块已达 100 个图层上限');if(element.height>target.height*3)throw new Error('图层高于目标模块允许范围，请先缩小图层');source.elements.splice(index,1);target.elements.push(element);return true;
}
export function validateDetailExport(content,moduleIds){
  validateDetailSize(content);for(const module of content.modules){if(moduleIds&&!moduleIds.includes(module.id))continue;const slot=module.elements.find(e=>e.type==='image'&&e.required&&!e.asset);if(slot)throw Object.assign(new Error(`「${module.name}」有必填图片槽尚未填入素材`),{moduleId:module.id,elementId:slot.id});}return true;
}
// The same path clips the editor preview and exported original pixels.
export function detailImagePath(ctx,element){
  const {x,y,width:w,height:h}=element,cx=x+w/2,cy=y+h/2;ctx.beginPath();
  if(element.shape==='circle'){const radius=Math.min(w,h)/2;ctx.arc(cx,cy,radius,0,Math.PI*2);}
  else if(element.shape==='ellipse')ctx.ellipse(cx,cy,w/2,h/2,0,0,Math.PI*2);
  else if(element.shape==='triangle'){ctx.moveTo(cx,y);ctx.lineTo(x+w,y+h);ctx.lineTo(x,y+h);ctx.closePath();}
  else if(element.shape==='star'){for(let i=0;i<10;i++){const angle=-Math.PI/2+i*Math.PI/5,r=i%2?.42:1,px=cx+Math.cos(angle)*w/2*r,py=cy+Math.sin(angle)*h/2*r;i?ctx.lineTo(px,py):ctx.moveTo(px,py);}ctx.closePath();}
  else if(element.shape==='heart'){ctx.moveTo(cx,y+h*.25);ctx.bezierCurveTo(x+w*.25,y-h*.1,x-w*.15,y+h*.18,x+w*.12,y+h*.5);ctx.bezierCurveTo(x+w*.3,y+h*.74,cx,y+h,cx,y+h);ctx.bezierCurveTo(cx,y+h,x+w*.7,y+h*.74,x+w*.88,y+h*.5);ctx.bezierCurveTo(x+w*1.15,y+h*.18,x+w*.75,y-h*.1,cx,y+h*.25);ctx.closePath();}
  else ctx.rect(x,y,w,h);
}
// A finished job is marked before the next save; rerender/poll/reopen cannot insert it twice.
export function importDetailJob(content,requestId,images){
  const job=content.generationJobs.find(j=>j.requestId===requestId);if(!job||job.imported)return false;
  const next=clone(content);
  for(const image of images){const module=detailModule(next.width);module.name='智能生成';module.height=Math.max(100,Math.min(6000,Math.round(next.width*(image.height||4)/(image.width||3))));next.modules.push(module);addDetailAsset(next,image,module.id);}
  validateDetailSize(next);content.modules=next.modules;content.assets=next.assets;job.imported=true;return true;
}
export function duplicateDetailModule(module){const copy=clone(module);copy.id=detailId();copy.name=`${module.name} 副本`.slice(0,80);for(const e of copy.elements)e.id=detailId();return copy;}
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export function detailZip(files){
  const chunks=[],central=[];let offset=0,centralSize=0;
  const record=(size,values)=>{const bytes=new Uint8Array(size),view=new DataView(bytes.buffer);for(const [at,value,wide]of values)wide===2?view.setUint16(at,value,true):view.setUint32(at,value,true);return bytes;};
  for(const file of files){const name=new TextEncoder().encode(file.name),data=file.bytes;let crc=0xffffffff;for(const b of data)crc=crcTable[(crc^b)&255]^(crc>>>8);crc=(crc^0xffffffff)>>>0;
    const h=record(30,[[0,0x04034b50],[4,20,2],[6,0x800,2],[14,crc],[18,data.length],[22,data.length],[26,name.length,2]]),c=record(46,[[0,0x02014b50],[4,20,2],[6,20,2],[8,0x800,2],[16,crc],[20,data.length],[24,data.length],[28,name.length,2],[42,offset]]);
    chunks.push(h,name,data);central.push(c,name);offset+=h.length+name.length+data.length;centralSize+=c.length+name.length;
  }
  return new Blob([...chunks,...central,record(22,[[0,0x06054b50],[8,files.length,2],[10,files.length,2],[12,centralSize],[16,offset]])],{type:'application/zip'});
}
