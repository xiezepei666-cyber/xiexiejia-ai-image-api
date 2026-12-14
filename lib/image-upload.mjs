import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, realpath, rmdir, statfs, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { MAX_UPLOAD_BYTES } from '../public/image-upload.mjs';
import { validateImageFileAsync, validateImagePixelsAsync } from './image-validation.mjs';
import { limitOutputImage, limitUploadedImageFile } from './output-image-limit.mjs';
import { fail } from './store.mjs';
import { watermarkDirectoryIdentity } from './watermark-directory.mjs';

const DISK_RESERVE=64*1024*1024, DISK_CHECK_INTERVAL=8*1024*1024;
let activeUploads=0;

function uploadName(header){
  if(typeof header!=='string'||!header||header.length>4096)throw fail('图片文件名无效，请重新选择文件');
  try{return decodeURIComponent(header);}catch{throw fail('图片文件名无效，请重新选择文件');}
}

async function checkDisk(directory,additionalBytes=0){
  const {bsize,bavail}=await statfs(directory);
  if(bsize*bavail<DISK_RESERVE+additionalBytes)throw fail('本机临时磁盘空间不足，请释放空间后重新上传',507);
}

async function receiveImage(req,file,directory,signal){
  await checkDisk(directory,Number(req.headers['content-length'])||0);
  const handle=await open(file,'wx');
  let size=0,nextCheck=DISK_CHECK_INTERVAL;
  try{
    for await(const chunk of req.iterator({destroyOnReturn:false})){
      signal.throwIfAborted();
      if(size+chunk.length>=nextCheck){await checkDisk(directory,chunk.length);nextCheck=size+DISK_CHECK_INTERVAL;}
      await handle.writeFile(chunk);
      size+=chunk.length;
    }
    if(!size)throw fail('图片为空，请重新选择文件');
    return size;
  }finally{await handle.close();}
}

async function compressUpload(run){
  try{return await run();}
  catch(error){
    if(error.code==='OUTPUT_SIZE_LIMIT')throw fail('无法在保留原像素尺寸的情况下将这张图压到 15 MB，请缩小图片后重新上传',422);
    throw error;
  }
}

export async function saveUploadedImage(store,bytes,name){
  let dimensions;
  const onMetadata=({width,height})=>{dimensions={width,height};};
  if(bytes.length<=MAX_UPLOAD_BYTES)return {...store.saveImage(bytes,name,'uploads',{onMetadata}),...dimensions};
  await validateImagePixelsAsync(bytes,'upload');
  const compressed=await compressUpload(()=>limitOutputImage(bytes,MAX_UPLOAD_BYTES,{preserveOpaqueAlpha:false}));
  return {...await store.saveImageAsync(compressed,name,'uploads',{onMetadata}),...dimensions};
}

async function withUploadTemp(action){
  const tempRoot=process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview';
  await mkdir(tempRoot,{recursive:true});
  const directory=await mkdtemp(join(await realpath(tempRoot),'creation-image-upload-'));
  const file=join(directory,'source.image');
  try{return await action(directory,file);}
  finally{
    try{await unlink(file);}catch{/* Temporary files are never published as assets. */}
    try{await rmdir(directory);}catch{/* No other temporary upload is touched. */}
  }
}

export async function withStagedUpload(file,size,action,{changedMessage='原图已变化，请重新扫描'}={}){
  try{
    return await withUploadTemp(async (temporary,staged)=>{
      const source=await lstat(file);
      if(!source.isFile()||source.size!==size)throw fail(changedMessage,409);
      await checkDisk(temporary,size);
      await copyFile(file,staged,constants.COPYFILE_EXCL);
      if((await lstat(staged)).size!==size)throw fail(changedMessage,409);
      return action(staged);
    });
  }catch(error){
    if(error.code==='ENOSPC')throw fail('本机临时磁盘空间不足，请释放空间后重试',507);
    throw error;
  }
}

export async function readUploadFile(file,size,signal){
  signal?.throwIfAborted();
  if(size<=MAX_UPLOAD_BYTES)return readFile(file);
  await validateImageFileAsync(file);
  signal?.throwIfAborted();
  return compressUpload(()=>limitUploadedImageFile(file,MAX_UPLOAD_BYTES,{signal}));
}

async function saveAsyncUpload(store,bytes,name,signal){
  signal?.throwIfAborted();
  let dimensions;
  const asset=await store.saveImageAsync(bytes,name,'uploads',{onMetadata:({width,height})=>{
    signal?.throwIfAborted();dimensions={width,height};
  }});
  return {...asset,...dimensions};
}

const imageStamp=info=>`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.birthtimeNs}`;

export async function importWatermarkSource(store,selected){
  if(typeof selected!=='string'||/[\x00-\x1f]/.test(selected)||!isAbsolute(selected)||
    (process.platform==='win32'?(!/^[a-z]:[\\/]/i.test(selected)||/[<>"|?*:]/.test(selected.slice(2))):selected.startsWith('//'))){
    throw fail('请选择本机的模特原图',422);
  }
  if(activeUploads>=2)throw fail('正在处理其他大图，请稍后重新选择',503);
  activeUploads++;
  try{
    const info=await lstat(selected,{bigint:true});
    if(!info.isFile())throw fail('请选择普通图片文件',422);
    if(!info.size)throw fail('图片为空，请重新选择图片',422);
    const file=await realpath(selected),directory=dirname(file),position=relative(store.root,directory);
    if(!isAbsolute(position)&&position!=='..'&&!position.startsWith('..'+sep))throw fail('请选择软件数据目录之外的模特原图',422);
    const identity=watermarkDirectoryIdentity(directory),stamp=imageStamp(info),size=Number(info.size);
    const bytes=size<=MAX_UPLOAD_BYTES?await readUploadFile(file,size)
      :await withStagedUpload(file,size,staged=>readUploadFile(staged,size),{changedMessage:'模特原图已变化，请重新选择'});
    if(imageStamp(await lstat(file,{bigint:true}))!==stamp||watermarkDirectoryIdentity(directory)!==identity)throw fail('模特原图已变化，请重新选择',409);
    const asset=await saveAsyncUpload(store,bytes,basename(file));
    if(watermarkDirectoryIdentity(directory)!==identity)throw fail('模特原图文件夹已变化，请重新选择',409);
    return {asset,directory,identity};
  }catch(error){
    if(error.status)throw error;
    if(error.code==='ENOSPC')throw fail('本机临时磁盘空间不足，请释放空间后重新选择',507);
    throw fail('无法读取模特原图，请检查文件和文件夹后重新选择',422);
  }finally{activeUploads--;}
}

export async function receiveUploadedImage(store,req,res){
  const name=uploadName(req.headers['x-studio-image-name']);
  if(activeUploads>=2)throw fail('正在处理其他大图，请稍后重新上传',503);
  activeUploads++;
  const controller=new AbortController(),signal=controller.signal;
  const disconnect=()=>controller.abort(fail('上传连接已关闭，请重新选择图片',400));
  res.once('close',disconnect);
  try{
    return await withUploadTemp(async (directory,file)=>{
      const size=await receiveImage(req,file,directory,signal);
      return saveAsyncUpload(store,await readUploadFile(file,size,signal),name,signal);
    });
  }catch(error){
    if(!req.complete&&!req.destroyed)req.resume();
    if(error.code==='ENOSPC')throw fail('本机临时磁盘空间不足，请释放空间后重新上传',507);
    throw error;
  }finally{
    res.off('close',disconnect);
    activeUploads--;
  }
}
