import {createHash} from 'node:crypto';
import {lstat,open,realpath} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {DEFAULT_SHARP_MODULE} from './image-validation.mjs';

const require=createRequire(import.meta.url);
export const THUMBNAIL_SIZE=Object.freeze({width:128,height:192});
const MAX_INPUT_BYTES=40*1024*1024,MAX_PIXELS=50000000,MAX_OUTPUT_BYTES=128*1024;
const failure=(message,status=422,code='image_thumbnail_invalid')=>Object.assign(new Error(message),{status,previewCode:code});
const same=(a,b)=>process.platform==='win32'?resolve(a).toLowerCase()===resolve(b).toLowerCase():resolve(a)===resolve(b);
const signature=info=>[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');

async function encodeThumbnail(bytes){
  let sharp;
  try{sharp=require(process.env.STUDIO_SHARP_MODULE||DEFAULT_SHARP_MODULE);}
  catch{throw failure('图片缩略图组件不可用，请检查本机运行环境',503,'image_thumbnail_unavailable');}
  try{
    const image=sharp(bytes,{failOn:'warning',limitInputPixels:MAX_PIXELS});
    if(!['png','jpeg','webp'].includes((await image.metadata()).format))throw new Error('unsupported image');
    return await image.rotate().resize({...THUMBNAIL_SIZE,fit:'inside',withoutEnlargement:true}).webp({quality:76,effort:3}).timeout({seconds:10}).toBuffer();
  }
  catch(error){throw /timeout/i.test(error.message)?failure('缩略图处理超时，请稍后重试',503,'image_thumbnail_busy'):failure('图片内容损坏或无法生成缩略图，请核对原图');}
}

// Preview bytes are process-local and disposable. Original assets, data roots,
// installed storage routing, and download bytes remain owned by Store/media.
export function createMediaPreviews(store,{encode=encodeThumbnail,maxCacheBytes=16*1024*1024,maxEntries=256,concurrency=2,maxPending=64}={}){
  for(const [name,value]of Object.entries({maxCacheBytes,maxEntries,concurrency,maxPending}))if(!Number.isSafeInteger(value)||value<1)throw new TypeError(`Invalid thumbnail ${name}`);
  const cache=new Map(),pending=new Map(),queue=[];let cacheBytes=0,active=0,closed=false;
  const unavailable=()=>failure('缩略图正在处理中，请稍后重试',503,'image_thumbnail_busy');
  function remove(id){const entry=cache.get(id);if(entry){cacheBytes-=entry.bytes.length;cache.delete(id);}}
  function remember(id,entry){
    if(closed||entry.bytes.length>maxCacheBytes)return;
    remove(id);cache.set(id,entry);cacheBytes+=entry.bytes.length;
    while(cache.size>maxEntries||cacheBytes>maxCacheBytes)remove(cache.keys().next().value);
  }
  async function inspect(asset){
    if(!/^[a-f0-9]{64}$/.test(asset.id)||!['uploads','outputs'].includes(asset.folder)||!['png','jpg','jpeg','webp'].includes(asset.ext))throw failure('图片记录无效，无法生成缩略图');
    const file=store.assetPath(asset);
    try{
      const info=await lstat(file,{bigint:true});
      if(info.isSymbolicLink())throw failure('缩略图来源不能使用文件链接');
      if(!info.isFile())throw Object.assign(new Error(),{code:'EISDIR'});
      if(info.size<1n||info.size>BigInt(MAX_INPUT_BYTES))throw failure('图片大小超出缩略图处理范围');
      if(!same(await realpath(dirname(file)),dirname(file)))throw failure('图片保存目录发生变化，请核对原图');
      return {file,signature:signature(info),size:Number(info.size)};
    }catch(error){error.file=file;throw error;}
  }
  async function readAsset(asset,info){
    let handle;
    try{
      handle=await open(info.file,'r');
      if(signature(await handle.stat({bigint:true}))!==info.signature)throw failure('图片内容已变化，请重新核对后再查看',409,'image_thumbnail_changed');
      const bytes=Buffer.allocUnsafe(info.size);let offset=0;
      while(offset<bytes.length){const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)throw failure('图片读取未完成，请重新核对原图');offset+=bytesRead;}
      const probe=Buffer.alloc(1),extra=await handle.read(probe,0,1,bytes.length);
      if(extra.bytesRead||signature(await handle.stat({bigint:true}))!==info.signature)throw failure('图片内容已变化，请重新核对后再查看',409,'image_thumbnail_changed');
      const domain=asset.storage_dir?`${asset.folder}\0${process.platform==='win32'?asset.storage_dir.toLowerCase():asset.storage_dir}\0`:asset.folder;
      if(createHash('sha256').update(domain).update(bytes).digest('hex')!==asset.id)throw failure('图片内容已变化，请重新核对后再查看',409,'image_thumbnail_changed');
      return bytes;
    }catch(error){error.file=info.file;throw error;}finally{await handle?.close();}
  }
  function pump(){
    while(!closed&&active<concurrency&&queue.length){
      const job=queue.shift();active++;
      const finish=(settle,value)=>{active--;pending.delete(job.id);settle(value);pump();};
      Promise.resolve().then(job.run).then(value=>finish(job.resolve,value),error=>finish(job.reject,error));
    }
  }
  async function get(id){
    if(closed)throw unavailable();
    if(!/^[a-f0-9]{64}$/.test(id))throw failure('图片标识无效',400);
    if(pending.has(id))return pending.get(id);
    let asset;
    try{asset=store.asset(id);}catch(error){error.recordMissing=error.status===404;throw error;}
    const info=await inspect(asset);if(closed)throw unavailable();
    const hit=cache.get(id);
    if(hit&&hit.signature===info.signature&&same(hit.file,info.file)){cache.delete(id);cache.set(id,hit);return hit.bytes;}
    remove(id);if(pending.has(id))return pending.get(id);
    if(pending.size>=maxPending)throw unavailable();
    let resolveJob,rejectJob;const promise=new Promise((resolve,reject)=>{resolveJob=resolve;rejectJob=reject;});
    pending.set(id,promise);queue.push({id,resolve:resolveJob,reject:rejectJob,run:async()=>{
      const bytes=await encode(await readAsset(asset,info));
      if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_OUTPUT_BYTES)throw failure('缩略图生成未完成，请稍后重试',503,'image_thumbnail_unavailable');
      remember(id,{bytes,file:info.file,signature:info.signature});return bytes;
    }});pump();return promise;
  }
  async function close(){
    closed=true;for(const job of queue.splice(0)){pending.delete(job.id);job.reject(unavailable());}
    await Promise.allSettled([...pending.values()]);cache.clear();cacheBytes=0;
  }
  return {get,close,get stats(){return {entries:cache.size,bytes:cacheBytes,active,pending:pending.size};}};
}
