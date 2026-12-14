import { userErrorMessage } from './error-messages.mjs';
const ASSET_ID=/^[a-f0-9]{64}$/;

export function localImageAssetId(value,base=globalThis.location?.href){
  if(typeof value!=='string'||!base)return null;
  try{
    const source=new URL(value,base),origin=new URL(base);
    return /^https?:$/.test(source.protocol)&&source.origin===origin.origin?source.pathname.match(/^\/media\/([a-f0-9]{64})$/)?.[1]||null:null;
  }catch{return null;}
}

function selectedIds(values,label){
  if(!Array.isArray(values)||!values.length||values.some(value=>typeof value!=='string'||!value))throw new Error(`请选择需要下载的${label}`);
  return [...new Set(values)];
}

async function blobBase64(blob){
  const bytes=new Uint8Array(await blob.arrayBuffer());let text='';
  for(let start=0;start<bytes.length;start+=32768)text+=String.fromCharCode(...bytes.subarray(start,start+32768));
  return btoa(text);
}

export function createImageDownloads({api,toast=()=>{},onError,document=globalThis.document}){
  if(typeof api!=='function')throw new TypeError('下载服务尚未连接');
  const pending=new Map(),blobIds=new WeakMap();let blobSequence=0;
  function run(key,request,label='原图'){
    if(pending.has(key))return pending.get(key);
    const operation=Promise.resolve().then(request).then(result=>{
      if(result?.cancelled)return result;
      const directories=Array.isArray(result?.directories)&&result.directories.length?result.directories:result?.directory?[result.directory]:[];
      if(!directories.length||!Array.isArray(result.files)||!result.files.length)throw new Error('本地服务未返回图片保存结果');
      const destination=directories.length===1?result.directory||directories[0]:`${directories.slice(0,2).join('、')}${directories.length>2?` 等 ${directories.length} 个文件夹`:''}`;
      toast(`已保存 ${result.files.length} 张${label}到 ${destination}`);return result;
    }).finally(()=>pending.delete(key));
    pending.set(key,operation);return operation;
  }
  function saveTasks(taskIds,{mayPickFolder=false}={}){
    const ids=selectedIds(taskIds,'任务');
    return run(`tasks:${JSON.stringify([...ids].sort())}`,()=>api('/api/downloads',{method:'POST',body:{taskIds:ids},timeout:mayPickFolder?250000:60000}));
  }
  function saveAssets(assetIds,{saveAs=false,taskId}={}){
    const ids=selectedIds(assetIds,'图片');
    if(ids.some(id=>!ASSET_ID.test(id)))throw new Error('图片标识无效，请重新打开图片');
    if(saveAs&&ids.length!==1)throw new Error('另存为时请选择一张图片');
    if(!saveAs&&taskId&&(typeof taskId!=='string'||ids.length!==1))throw new Error('请选择一张任务结果图');
    const sourceTaskId=saveAs?undefined:taskId;
    const body={assetIds:ids,saveAs:Boolean(saveAs),...(sourceTaskId?{taskId:sourceTaskId}:{})};
    const key=`assets:${JSON.stringify([saveAs,sourceTaskId,[...ids].sort()])}`;
    return run(key,()=>api('/api/downloads',{method:'POST',body,timeout:saveAs?190000:sourceTaskId?250000:60000}));
  }
  function saveFiles(files){
    if(!Array.isArray(files)||!files.length||files.some(file=>!file||typeof file.name!=='string'||!file.name||!file.blob||typeof file.blob.arrayBuffer!=='function'))throw new Error('没有可以导出的图片');
    const snapshot=files.map(({name,blob})=>({name,blob}));
    const key=`files:${JSON.stringify(snapshot.map(({name,blob})=>{if(!blobIds.has(blob))blobIds.set(blob,++blobSequence);return [name,blobIds.get(blob)];}))}`;
    return run(key,async()=>{
      const encoded=[];for(const {name,blob}of snapshot)encoded.push({name,data:await blobBase64(blob)});
      return api('/api/downloads',{method:'POST',body:{files:encoded},timeout:60000});
    },'图片');
  }
  if(!document?.addEventListener)return {saveTasks,saveAssets,saveFiles};

  const window=document.defaultView,menu=document.createElement('div');
  menu.className='image-download-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label','图片下载菜单');menu.setAttribute('popover','manual');
  menu.style.position='fixed';menu.style.margin='0';
  const items=[['download','下载原图'],['save-as','另存为…']].map(([action,label])=>{
    const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.tabIndex=-1;button.dataset.imageDownloadAction=action;button.textContent=label;menu.append(button);return button;
  });
  const hasPopover=typeof menu.showPopover==='function';if(!hasPopover)menu.hidden=true;
  let context=null,menuOpen=false;
  const focusTarget=image=>image.closest('button,a,[tabindex]')||image;
  function closeMenu(restore=false){
    if(!menuOpen)return;const target=context?.focus;menuOpen=false;context=null;
    if(hasPopover)menu.hidePopover();else menu.hidden=true;
    if(restore&&target?.isConnected)target.focus({preventScroll:true});
  }
  function imageForEvent(event){
    const target=event.target;if(!target?.closest)return null;
    let image=target.closest('img');
    if(!image){
      const viewport=target.closest('.viewer-viewport');
      if(viewport){
        if(target.closest('.viewer-zoom,button,a'))return null;
        image=viewport.querySelector('img:not([hidden])');if(!image)return null;
        if(event.clientX||event.clientY){const bounds=image.getBoundingClientRect();if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)return null;}
      }else if(target.matches('button,a,[tabindex]'))image=target.querySelector('img');
    }
    return image;
  }
  function showMenu(event,image,id){
    closeMenu();const host=image.closest('dialog[open]')||document.body;host.append(menu);
    context={id,taskId:image.closest('[data-download-task]')?.dataset.downloadTask,focus:focusTarget(image)};menuOpen=true;
    if(hasPopover)menu.showPopover();else menu.hidden=false;
    const bounds=menu.getBoundingClientRect(),imageBounds=image.getBoundingClientRect(),width=window?.innerWidth||document.documentElement.clientWidth,height=window?.innerHeight||document.documentElement.clientHeight;
    const keyboard=!event.clientX&&!event.clientY,x=keyboard?imageBounds.left:event.clientX,y=keyboard?imageBounds.bottom:event.clientY;
    menu.style.left=`${Math.max(8,Math.min(x,width-bounds.width-8))}px`;menu.style.top=`${Math.max(8,Math.min(y,height-bounds.height-8))}px`;
    items[0].focus({preventScroll:true});
  }
  function report(error){if(onError)return onError(error);toast(userErrorMessage(error,{fallback:'图片保存失败，请重试'}));}
  function click(event){
    if(event.defaultPrevented||event.button>0)return;
    const trigger=event.target?.closest?.('a[download],button[data-download-asset]');if(!trigger||trigger.disabled)return;
    const value=trigger.dataset.downloadAsset,id=value?(ASSET_ID.test(value)?value:localImageAssetId(value,document.baseURI)):localImageAssetId(trigger.getAttribute('href'),document.baseURI);
    if(!id)return;event.preventDefault();event.stopPropagation();
    trigger.setAttribute('aria-busy','true');
    saveAssets([id],{taskId:trigger.dataset.downloadTask}).catch(report).finally(()=>trigger.removeAttribute('aria-busy'));
  }
  function contextmenu(event){
    const image=imageForEvent(event),id=image&&localImageAssetId(image.currentSrc||image.getAttribute('src'),document.baseURI);
    if(!id){closeMenu();return;}event.preventDefault();event.stopPropagation();showMenu(event,image,id);
  }
  function pointerdown(event){if(menuOpen&&!menu.contains(event.target))closeMenu();}
  function keydown(event){
    if(!menuOpen)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
    if(event.key==='Tab'){closeMenu(true);return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();const index=items.indexOf(document.activeElement);
    items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus({preventScroll:true});
  }
  function closeWithViewport(){closeMenu();}
  function closeWithDialog(event){if(event.target?.contains?.(menu))closeMenu();}
  menu.addEventListener('click',event=>{
    const item=event.target.closest('[data-image-download-action]');if(!item||!context)return;
    const {id,taskId}=context,saveAs=item.dataset.imageDownloadAction==='save-as';event.preventDefault();event.stopPropagation();closeMenu(true);saveAssets([id],{saveAs,taskId}).catch(report);
  });
  document.addEventListener('click',click,true);document.addEventListener('contextmenu',contextmenu,true);document.addEventListener('pointerdown',pointerdown,true);document.addEventListener('keydown',keydown,true);document.addEventListener('scroll',closeWithViewport,true);document.addEventListener('close',closeWithDialog,true);window?.addEventListener('resize',closeWithViewport);
  return {saveTasks,saveAssets,saveFiles,destroy(){closeMenu();menu.remove();document.removeEventListener('click',click,true);document.removeEventListener('contextmenu',contextmenu,true);document.removeEventListener('pointerdown',pointerdown,true);document.removeEventListener('keydown',keydown,true);document.removeEventListener('scroll',closeWithViewport,true);document.removeEventListener('close',closeWithDialog,true);window?.removeEventListener('resize',closeWithViewport);}};
}
