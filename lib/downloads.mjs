import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { assetFileFailure } from './asset-file-error.mjs';
import { watermarkDirectoryIdentity } from './watermark-directory.mjs';
import { WATERMARK_RATIOS } from '../public/creation-prompt.mjs';
import { outputIndexAt } from './store.mjs';

const MiB=1024*1024;
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const localPath=(value,platform=process.platform)=>typeof value==='string'&&Boolean(value.trim())&&!/[\x00-\x1f]/.test(value)&&(platform==='win32'?/^[a-z]:[\\/]/i.test(value)&&!/[<>"|?*:]/.test(value.slice(2)):isAbsolute(value)&&!value.startsWith('//'));
function sourceFailure(error,options){
  const {status,payload}=assetFileFailure(error,options);
  return Object.assign(fail(payload.error,status),{detail:payload});
}
function destinationFailure(directory,filename=null,label='图片'){
  const steps=['确认下载磁盘已连接，并且有足够的剩余空间。','在文件夹“属性 → 安全”中确认当前 Windows 账户具有写入权限。'];
  if(label!=='水印图片')steps.push('也可以在“存储位置”中更换下载目录后重新下载。');
  const payload={code:'download_directory_unavailable',title:'下载目录不可用',error:`${label}未能写入下载目录，请检查磁盘剩余空间和文件夹的写入权限。`,steps,location:{directory,filename}};
  return Object.assign(fail(payload.error,422),{detail:payload});
}

export function getDesktopDirectory({platform=process.platform,env=process.env,spawnSyncImpl=spawnSync}={}) {
  if(env.STUDIO_DESKTOP_DIR){
    const directory=env.STUDIO_DESKTOP_DIR.trim();
    if(!localPath(directory,platform))throw fail('桌面目录配置须为本机绝对路径',422);
    return directory;
  }
  if(platform!=='win32')return join(env.HOME||env.USERPROFILE||homedir(),'Desktop');
  const script="[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write([Environment]::GetFolderPath('DesktopDirectory'))";
  const result=spawnSyncImpl('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:32768,
    env:{...env,...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}
  });
  const directory=String(result.stdout||'').trim();
  if(result.error||result.status!==0||!localPath(directory,platform))throw fail('无法读取系统桌面，请在存储位置中设置下载目录',422);
  return directory;
}

function safeName(value,extension){
  let name=String(value||'图片').replace(/\.(?:png|jpe?g|webp)$/i,'').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g,'_').trim().replace(/[. ]+$/g,'');
  if(!name||/^\.+$/.test(name))name='图片';
  if(/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name))name='_'+name;
  return Array.from(name).slice(0,120).join('')+'.'+extension;
}
export function watermarkDownloadName(ratio,extension){
  return WATERMARK_RATIOS.includes(ratio)?safeName(`主图_${ratio.replace(':','比')}`,extension):null;
}
export function downloadNameWithSuffix(name,suffix){
  const extension=extname(name),stem=name.slice(0,-extension.length);
  return suffix===1?name:`${stem} (${suffix})${extension}`;
}
function uniqueIds(value,label){
  if(!Array.isArray(value)||!value.length||value.length>100||value.some(id=>typeof id!=='string'||!id||id.length>128))throw fail(`请选择 1 至 100 个${label}`);
  return [...new Set(value)];
}
function imageFormat(bytes){
  if(bytes.length>8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
  if(bytes.length>3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpg';
  if(bytes.length>12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'webp';
  throw fail('下载内容不是 PNG、JPEG 或 WebP 图片');
}
function inlineFiles(value){
  if(!Array.isArray(value)||!value.length||value.length>40)throw fail('请选择 1 至 40 张图片');
  let total=0;
  return value.map(file=>{
    if(!file||typeof file!=='object'||typeof file.name!=='string'||file.name.length>1000||typeof file.data!=='string'||!file.data.length||file.data.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(file.data))throw fail('下载图片编码无效');
    const length=file.data.length/4*3-(file.data.endsWith('==')?2:file.data.endsWith('=')?1:0);
    total+=length;if(length>128*MiB||total>128*MiB)throw fail('本次图片超过 128MB，请分批下载',413);
    const data=Buffer.from(file.data,'base64');
    if(data.toString('base64')!==file.data)throw fail('下载图片编码无效');
    const extension=imageFormat(data);
    return {name:safeName(file.name,extension),extension,data,bytes:data.length};
  });
}

export function createDownloads({store,desktopDir,saveAs,pickWatermarkDirectory,watermarkBatchDestination}={}) {
  if(!store)throw new TypeError('下载服务缺少存储实例');
  let desktop;
  const getDesktopDir=()=>desktop??=(typeof desktopDir==='function'?desktopDir():desktopDir)||getDesktopDirectory();
  const getDirectory=()=>store.settings().downloadDir||getDesktopDir();
  const assetFor=id=>{try{return store.asset(id);}catch(error){if(error.status===404)throw sourceFailure(error,{recordMissing:true});throw error;}};
  const prepareDirectory=(directory,label)=>{try{return store.prepareOutputDir(directory,{create:true});}catch{throw destinationFailure(directory,null,label);}};
  const checkWatermarkDirectory=({directory,identity})=>{
    try{if(watermarkDirectoryIdentity(directory)===identity)return directory;}catch{}
    throw fail('模特原图所在文件夹已移动或不可用，请核对原文件夹后重试',409);
  };

  async function entriesFor(input){
    const kinds=['taskIds','assetIds','files'].filter(key=>Object.hasOwn(input,key));
    if(kinds.length!==1)throw fail('请指定任务、原图或导出图片中的一种');
    const kind=kinds[0];
    if(input.saveAs!==undefined&&typeof input.saveAs!=='boolean')throw fail('另存为选项无效');
    if(input.saveAs&&(kind!=='assetIds'||!Array.isArray(input.assetIds)||input.assetIds.length!==1))throw fail('另存为只支持单张原图');
    if(input.taskId!==undefined&&(kind!=='assetIds'||input.saveAs||typeof input.taskId!=='string'||!input.taskId||input.taskId.length>128))throw fail('结果图片的任务标识无效');
    if(kind==='files')return inlineFiles(input.files);
    const entries=[];
    const add=(asset,name,task)=>{
      if(!['png','jpg','jpeg','webp'].includes(asset.ext))throw fail('原图格式不受支持');
      const watermark=task?.mode==='watermark'?task:null;
      const preferredName=watermark&&watermarkDownloadName(watermark.request?.ratio,asset.ext);
      entries.push({name:safeName(preferredName||name,asset.ext),extension:asset.ext,source:store.assetPath(asset),watermark});
    };
    if(kind==='assetIds'){
      const task=input.taskId===undefined?null:store.task(input.taskId);
      for(const id of uniqueIds(input.assetIds,'原图')){
        if(task&&(!task.outputs.includes(id)||task.mode!=='watermark'))throw fail('图片与水印任务不匹配',422);
        const asset=assetFor(id);add(asset,asset.name,task);
      }
    }
    else for(const id of uniqueIds(input.taskIds,'任务')){
      const task=store.task(id);
      for(let index=0;index<task.outputs.length;index++){
        const asset=assetFor(task.outputs[index]);
        add(asset,`${asset.name||'作品'}_${task.id.slice(0,8)}_${outputIndexAt(task,index)+1}`,task);
      }
    }
    if(!entries.length)throw fail('选择的任务还没有生成图片');
    let total=0;
    for(const entry of entries){
      let info;try{info=await fs.stat(entry.source);}catch(error){throw sourceFailure(error,{file:entry.source});}
      if(!info.isFile())throw sourceFailure({code:'EISDIR'},{file:entry.source});
      entry.bytes=info.size;total+=info.size;if(total>200*MiB)throw fail('本次下载超过 200MB，请分批下载',413);
    }
    return entries;
  }
  async function watermarkDestinations(entries){
    const destinations=new Map(),unbound=new Set();
    for(const {watermark:task} of entries){
      if(!task||destinations.has(task.id))continue;
      const sourceId=task.request?.watermarkSourceId;
      const destination=sourceId?store.watermarkSource(sourceId):watermarkBatchDestination?.(task);
      if(sourceId&&!destination)throw fail('原图文件夹记录不可用，请核对任务后重试',409);
      if(destination)checkWatermarkDirectory(destination);
      else unbound.add(task.batch_id||task.id);
      destinations.set(task.id,destination);
    }
    if(!unbound.size)return destinations;
    if(unbound.size>1)throw fail('所选旧水印任务的原图文件夹未记录，请逐批下载并选择原图文件夹',422);
    if(typeof pickWatermarkDirectory!=='function')throw fail('此水印任务没有原图文件夹记录，请选择原图文件夹后重试',422);
    const selected=await pickWatermarkDirectory();
    if(selected===null)return null;
    if(!localPath(selected))throw fail('请选择本机原图文件夹',422);
    let directory,identity;
    try{directory=await fs.realpath(selected);identity=watermarkDirectoryIdentity(directory);}
    catch{throw fail('所选原图文件夹不可用，请重新选择',422);}
    for(const [id,destination] of destinations)if(!destination)destinations.set(id,{directory,identity});
    return destinations;
  }
  async function writeOne(entry,path,label){
    if(entry.source){
      // copyFile owns cleanup after opening its destination. Never unlink here:
      // a missing source may fail before checking an already existing target.
      try{await fs.copyFile(entry.source,path,constants.COPYFILE_EXCL);}
      catch(error){
        if(error.code==='EEXIST')throw error;
        let handle;
        try{handle=await fs.open(entry.source,'r');if(!(await handle.stat()).isFile())throw {code:'EISDIR'};}
        catch(sourceError){throw sourceFailure(sourceError,{file:entry.source});}
        finally{await handle?.close().catch(()=>{});}
        throw destinationFailure(dirname(path),basename(path),label);
      }
    }else{
      let handle;
      try{handle=await fs.open(path,'wx');await handle.writeFile(entry.data);await handle.close();handle=null;}
      catch(error){if(handle){await handle.close().catch(()=>{});await fs.unlink(path).catch(()=>{});}if(error.code==='EEXIST')throw error;throw destinationFailure(dirname(path),basename(path),label);}
    }
    return {name:basename(path),path,bytes:entry.bytes};
  }
  async function writeAvailable(entry,directory,label){
    for(let suffix=1;suffix<=10000;suffix++){
      const name=downloadNameWithSuffix(entry.name,suffix);
      try{return await writeOne(entry,join(directory,name),label);}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
    throw fail('同名文件过多，请更换下载目录后重试',409);
  }
  async function saveDiagnosticReport({directory,name,data}){
    directory=prepareDirectory(directory,'诊断日志');
    const file=await writeAvailable({name,data,bytes:data.length},directory,'诊断日志');
    return {directory,files:[file]};
  }
  async function save(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('下载参数无效');
    let directory=null;const files=[],savedDirectories=new Set();
    const result=()=>({directory:files.length?savedDirectories.values().next().value:directory,files,...(savedDirectories.size>1?{directories:[...savedDirectories]}:{})});
    try{
      const entries=await entriesFor(input);
      if(input.saveAs){
        directory=getDirectory();
        if(typeof saveAs!=='function')throw fail('此系统不支持另存为，请设置下载目录后下载',501);
        const selected=await saveAs({initialPath:directory,fileName:entries[0].name,extension:entries[0].extension});
        if(selected===null)return {directory,files,cancelled:true};
        if(!localPath(selected))throw fail('另存为须选择本机绝对文件路径',422);
        let destination=resolve(selected),name=basename(destination),extension=extname(name).slice(1).toLowerCase();
        if(!extension){destination+='.'+entries[0].extension;name=basename(destination);extension=entries[0].extension;}
        const sameFormat=extension===entries[0].extension||['jpg','jpeg'].includes(extension)&&['jpg','jpeg'].includes(entries[0].extension);
        if(!sameFormat||safeName(name,extension).toLowerCase()!==name.toLowerCase())throw fail('另存为文件名无效，请使用与原图一致的图片扩展名',422);
        directory=prepareDirectory(dirname(destination));
        destination=join(directory,name);
        try{files.push(await writeOne(entries[0],destination));}
        catch(error){if(error.code==='EEXIST')throw fail('所选文件已存在，未覆盖原文件，请更换文件名',409);throw error;}
        savedDirectories.add(directory);
      }else{
        const destinations=await watermarkDestinations(entries);
        if(destinations===null)return {...result(),cancelled:true};
        if(entries.some(entry=>!entry.watermark))directory=prepareDirectory(getDirectory());
        const defaultDirectory=directory;
        for(const entry of entries){
          const destination=entry.watermark?destinations.get(entry.watermark.id):null;
          directory=destination?checkWatermarkDirectory(destination):defaultDirectory;
          files.push(await writeAvailable(entry,directory,destination?'水印图片':undefined));
          savedDirectories.add(directory);
        }
      }
      return result();
    }catch(error){
      if(!error.status)error=destinationFailure(directory);
      error.directory=directory;error.files=files;error.downloadResult=result();
      if(files.length)error.message=`${error.message}；已保存 ${files.length} 张，其余未完成`;
      throw error;
    }
  }
  return {save,saveDiagnosticReport,getDirectory,getDesktopDir};
}
