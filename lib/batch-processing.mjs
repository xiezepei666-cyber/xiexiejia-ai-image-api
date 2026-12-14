import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, lstatSync, statSync, fstatSync, realpathSync, existsSync, openSync, readSync, writeSync, closeSync, fsyncSync, unlinkSync } from 'node:fs';
import { join, resolve, relative, dirname, basename, extname, parse, isAbsolute, sep } from 'node:path';
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import { fail, hash, batchRetryLimit, isPendingOutputSave } from './store.mjs';
import { normalizeBatchImage, encodeBatchImage } from './batch-image-format.mjs';
import { validateImagePixelsAsync } from './image-validation.mjs';
import { BatchDashboard } from './batch-dashboard.mjs';
import { imageCapabilities } from '../public/image-protocol.mjs';
import { BatchResults, BATCH_OUTPUT_POLICY } from './batch-results.mjs';
import { BatchColorJobs, colorRecoverySummary, readColorRecords } from './batch-color-jobs.mjs';
import { userErrorMessage } from '../public/error-messages.mjs';

// User-approved default: faithful enlargement with color preservation first.
export const DEFAULT_BATCH_PROMPT = `对上传的同一张照片做等比例放大与轻度清晰化，只返回一张最终图片。

最高优先级：保持原图颜色与内容一致。原图当前的颜色和照明就是目标，不推测商品“应该是什么颜色”。优先顺序为：原色与光照 > 原始内容与几何 > 清晰度。

1. 逐区域保留服装、鞋包、皮肤和背景的色相、饱和度、明暗及冷暖。原有偏黄、偏青、低饱和、灰度、水洗与褪色全部保留，不校白、不去黄或去绿、不增蓝或增红、不统一色调。牛仔布保留原有灰青、灰绿和灰蓝差异，不重画成标准蓝。

2. 固定白平衡、曝光、对比度、光源色温、阴影颜色和背景渐变。不自动提亮、压暗、增艳、去雾、HDR、美化、磨皮或重新打光。

3. 只轻度增强原图已经存在且可辨认的轮廓、缝线、褶皱和面料细节。不创造新的织纹、水洗花纹、磨损或反光，不把柔软面料重塑成更硬、更光滑的材质；模糊或未知区域继续柔和。

4. 人物身份、肤色、姿态、手势、身体比例及手中物品保持不变；服装版型、图案、配饰，以及背景、机位、构图和裁切保持不变，不添加或删除物体。

5. 任何清晰度增强一旦改变颜色、照明或形状，放弃该增强。允许保留轻微噪点、柔和感与原有色偏，避免过度锐化、塑料质感和重拍效果。

补充说明：{custom_note}`;

const supported = new Set(['.png','.jpg','.jpeg','.webp','.bmp']);
const excludedDirectory = /^(?:图片预处理结果|待审核|备份|已预处理|batch_processing|outputs|backups|pending)$/i;
const completedFile = /(?:_已预处理|_已统一脸|_已单图裂变)$/;
const MAX_FILES = 1000, MAX_TASKS = 10000, MAX_UPLOAD = 15*1024*1024;
const MAX_REFERENCE_IMAGES = 13, MAX_PROMPT_TEMPLATES = 30;
const pathKey = value => process.platform==='win32'?resolve(value).toLowerCase():resolve(value);
const same = (a,b) => pathKey(a)===pathKey(b);
const inside = (root,value) => same(root,value)||pathKey(value).startsWith(pathKey(root)+sep);
const clean = error => String(error?.message||error||'操作失败').slice(0,650);

function referenceIds(value) {
  if(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))throw fail('参考图列表无效，请重新添加');
  if(value.length>MAX_REFERENCE_IMAGES)throw fail(`服饰预处理最多添加 ${MAX_REFERENCE_IMAGES} 张参考图`,422);
  if(new Set(value).size!==value.length)throw fail('参考图列表不能包含重复图片');
  return [...value];
}

function batchPrompt(value) {
  if(typeof value!=='string'||!value.trim()||value.length>6000)throw fail('服饰预处理提示词须为 1 至 6000 字');
  return value.trim();
}

function upsertPromptTemplate(templates,input) {
  if(!input||typeof input.name!=='string'||/[\x00-\x1f\x7f]/.test(input.name))throw fail('模板名称须为 1 至 80 字');
  const name=input.name.trim().normalize('NFC');
  if(!name||name.length>80)throw fail('模板名称须为 1 至 80 字');
  const entry={name,prompt:batchPrompt(input.prompt)},index=templates.findIndex(template=>template.name===name);
  if(index>=0)return templates.map((template,i)=>i===index?entry:template);
  if(templates.length>=MAX_PROMPT_TEMPLATES)throw fail(`最多保存 ${MAX_PROMPT_TEMPLATES} 个提示词模板`);
  return [...templates,entry];
}

export function imageNameFilter(value='') {
  if(Array.isArray(value)){
    const names=[],seen=new Set();let length=0;
    for(const item of value){
      if(typeof item!=='string')throw fail('指定图片名列表的每一项须为图片名称');
      if(!item.trim())continue;
      const name=imageNameFilter(item.trim()),key=nameKey(name);if(seen.has(key))continue;
      if(names.length>=100)throw fail('一次最多指定 100 个图片名');
      length+=name.length;if(length>6000)throw fail('指定图片名的总长度不能超过 6000 字');
      seen.add(key);names.push(name);
    }
    return names.length>1?names:names[0]||'';
  }
  if(typeof value!=='string'||value.length>180||/[\\/<>:"|?*\x00-\x1f]/.test(value))throw fail('指定图片名须为 180 字以内的名称，不能包含路径或通配符');
  value=value.trim().normalize('NFC');
  if(value==='.'||value==='..')throw fail('请输入图片名称，例如：主图');
  return value;
}
const nameKey=value=>value.normalize('NFC').toLowerCase();

// OpenAI's existing size presets require a ratio. Resolve only at submission,
// per source, so choosing a resolution never mutates the user's ratio setting.
export function batchSourceRatio(config,asset,provider){
  const capabilities=imageCapabilities(provider);
  if(config.ratio!=='auto'||config.resolution==='auto'||capabilities.protocol!=='openai')return config.ratio;
  if(!(asset.width>0&&asset.height>0))throw fail('原图缺少有效尺寸，无法匹配自动比例',422);
  const aspect=asset.width/asset.height;
  return capabilities.ratios.filter(ratio=>ratio!=='auto').reduce((best,ratio)=>{
    const distance=value=>{const [w,h]=value.split(':').map(Number);return Math.abs(Math.log(aspect/(w/h)));};
    return distance(ratio)<distance(best)?ratio:best;
  });
}

export function localDirectory(value) {
  if(typeof value!=='string'||!value.trim()||/[\x00-\x1f]/.test(value))throw fail('请选择待处理图片文件夹');
  value=value.trim();
  if(process.platform==='win32'?!/^[a-z]:[\\/]/i.test(value)||/[<>"|?*:]/.test(value.slice(2)):!isAbsolute(value)||value.startsWith('//'))throw fail('图片文件夹必须是本机绝对路径');
  const result=resolve(value);if(result===parse(result).root)throw fail('请选择具体图片文件夹，不能使用盘符根目录');
  return result;
}
function regularImageInfo(file,max,allowEmpty=false) {
  const info=lstatSync(file);
  if(info.isSymbolicLink()||!info.isFile())throw fail('跳过链接或非普通文件');
  if((!allowEmpty&&info.size<1)||info.size>max)throw fail(`图片超过 ${Math.floor(max/1024/1024)}MB 或为空`);
  return info;
}
export function readRegular(file,max=MAX_UPLOAD,allowEmpty=false) {
  regularImageInfo(file,max,allowEmpty);
  return readFileSync(file);
}
export function hashRegular(file,max) {
  const info=regularImageInfo(file,max),handle=openSync(file,'r');
  const changed=()=>fail('原图已变化，请重新扫描',409);
  try{
    const opened=fstatSync(handle);
    if(opened.dev!==info.dev||opened.ino!==info.ino||opened.size!==info.size)throw changed();
    const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(Math.min(info.size,1024*1024));
    let size=0;
    while(size<info.size){
      const count=readSync(handle,buffer,0,Math.min(buffer.length,info.size-size),null);
      if(!count)throw changed();
      digest.update(buffer.subarray(0,count));size+=count;
    }
    const after=fstatSync(handle);
    if(after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw changed();
    return {size,sourceHash:digest.digest('hex')};
  }finally{closeSync(handle);}
}
function taskView(store,task) {
  const checkpoints=store.pendingImageDownloads(task);
  return {...task,hasPendingDownload:checkpoints.length>0,hasPendingSave:checkpoints.some(isPendingOutputSave),error:userErrorMessage(task.error,{model:task.request.provider?.model}),garment:store.asset(task.request.garmentId),details:[],person:null,model:null,reference:null,images:task.outputs.map(id=>store.asset(id))};
}
function durableWrite(file,bytes,exclusive=false) {
  const descriptor=openSync(file,exclusive?'wx':'w');
  try{let offset=0;while(offset<bytes.length){const n=writeSync(descriptor,bytes,offset,bytes.length-offset);if(n<=0)throw fail('图片写入未完成',500);offset+=n;}fsyncSync(descriptor);}
  finally{closeSync(descriptor);}
}
function sourcePrompt(prompt,path,root) {
  if(!prompt.includes('{custom_note}'))return prompt;
  let folder=dirname(path),note='';
  while(inside(root,folder)){
    const name=basename(folder),at=name.indexOf('@');
    if(at>=0){note=name.slice(at+1).trim();break;}
    if(same(folder,root))break;folder=dirname(folder);
  }
  // String replacement via callback does not interpret $-substitutions or recurse.
  const rendered=prompt.replaceAll('{custom_note}',()=>note);
  if(!rendered.trim())throw fail('目录备注替换后的提示词为空，请填写提示词正文',422);
  return rendered;
}

export class BatchProcessing {
  constructor(store,queue,{recoverColor}={}) {
    this.store=store;this.queue=queue;this.locks=new Set();this.starts=new Map();this.listStart=null;this.busy=0;
    this.dashboard=new BatchDashboard(store,queue);
    this.root=join(store.root,'batch_processing');mkdirSync(this.root,{recursive:true});
    this.root=realpathSync(this.root);
    if(!inside(store.root,this.root))throw fail('批量处理目录的物理位置必须位于当前数据目录内',500);
    this.outputDir=store.prepareOutputDir(join(this.root,'outputs'),{create:true});
    this.backupDir=store.prepareOutputDir(join(this.root,'backups'),{create:true});
    this.pendingDir=store.prepareOutputDir(join(this.root,'pending'),{create:true});
    for(const directory of [this.outputDir,this.backupDir,this.pendingDir])if(!inside(this.root,directory))throw fail('批量处理目录不能通过链接指向其他位置',500);
    this.results=new BatchResults(this,{readRegular,durableWrite,inside,same});
    this.colorJobs=new BatchColorJobs(this,{recoverColor});
    queue.onOutput?.((taskId,index)=>{this.results.output(taskId,index);this.colorJobs.output(taskId,index);});
    queue.onSettled?.(taskId=>this.results.settled(taskId));
    this.recover();
    this.colorJobs.recover();
  }
  get active(){return this.busy>0||this.locks.size>0||this.colorJobs.active;}
  async idle(){while(this.active)await delay(10);}
  settings() {
    const stored=this.store.db.prepare('SELECT value FROM processing_settings WHERE id=1').get();
    const value={sourceDir:'',prompt:DEFAULT_BATCH_PROMPT,promptTemplates:[],preprocessMode:'prompt',referenceImageIds:[],variants:2,count:1,profileIds:[this.store.settings().activeProfileId],quality:'auto',ratio:'auto',resolution:'4K',fileNameFilter:'',colorRecovery:'source-v1',autoRetries:0,...(stored?JSON.parse(stored.value):{}),defaultPrompt:DEFAULT_BATCH_PROMPT};
    if(!Array.isArray(value.taskList)){
      value.taskList=[];
      if(value.sourceDir){
        try{
          const sourceDir=localDirectory(value.sourceDir);
          const previous=this.store.db.prepare("SELECT request_id FROM processing_batches WHERE json_extract(config,'$.sourceDir')=? COLLATE NOCASE AND json_extract(config,'$.kind') IS NOT 'watermark' ORDER BY created DESC,rowid DESC LIMIT 1").get(sourceDir);
          value.taskList=[{id:previous?.request_id||`legacy_${hash(pathKey(sourceDir)).slice(0,24)}`,sourceDir}];
        }catch{/* A malformed legacy path stays available in sourceDir for correction. */}
      }
    }
    value.taskListRevision=Number.isSafeInteger(value.taskListRevision)&&value.taskListRevision>=0?value.taskListRevision:0;
    return value;
  }
  settingsView(value=this.settings()) {
    const referenceImages=value.referenceImageIds.map(id=>{
      try{const {name,url}=this.store.asset(id);return {id,name,url};}
      catch(error){if(error.status!==404)throw error;return {id,name:'图片已缺失',url:null};}
    });
    return {...value,referenceImages,maxReferenceImages:MAX_REFERENCE_IMAGES};
  }
  assertReferenceImages(config) {
    if(!config.referenceImageIds.length)throw fail('参考图模式请至少添加一张参考图',422);
    for(const id of config.profileIds){
      const profile=this.store.settings(id),max=imageCapabilities(profile).maxInputImages;
      if(config.referenceImageIds.length+1>max)throw fail(`接口“${profile.name}”每次最多接收 ${max} 张输入图（含原图），请减少参考图`,422);
    }
    this.assertReferenceAssets(config.referenceImageIds);
  }
  assertReferenceAssets(ids) {
    for(const id of ids){
      try{
        const asset=this.store.asset(id),info=lstatSync(this.store.assetPath(asset));
        if(info.isFile()&&info.size===asset.bytes)continue;
      }catch(error){if(error.status!==404&&error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;}
      throw fail('参考图已缺失或发生变化，请重新添加',422);
    }
  }
  config(input={}) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('批量处理参数无效');
    const current=this.settings(),value={};
    for(const name of ['sourceDir','prompt','variants','count','profileIds','quality','ratio','resolution'])value[name]=input[name]===undefined?current[name]:input[name];
    if(value.sourceDir)value.sourceDir=localDirectory(value.sourceDir);
    if(typeof value.sourceDir!=='string')throw fail('图片文件夹无效');
    value.prompt=batchPrompt(value.prompt);
    for(const [name,min,max] of [['variants',1,99],['count',1,10]])if(!Number.isInteger(value[name])||value[name]<min||value[name]>max)throw fail(`${name==='variants'?'裂变数量':'生成张数'}须为 ${min} 至 ${max} 的整数`);
    if(!Array.isArray(value.profileIds)||!value.profileIds.length||value.profileIds.length>99||value.profileIds.some(id=>typeof id!=='string'))throw fail('请选择至少一套生图接口');
    value.profileIds=[...new Set(value.profileIds)];for(const id of value.profileIds)this.store.settings(id);
    for(const name of ['quality','ratio','resolution'])if(typeof value[name]!=='string'||value[name].length>30)throw fail('生图资源参数无效');
    const filter=imageNameFilter(input.fileNameFilter===undefined?current.fileNameFilter:input.fileNameFilter);
    // Preserve historical request hashes for the default, unfiltered config.
    if(filter)value.fileNameFilter=filter;
    const autoRetries=batchRetryLimit(input.autoRetries);
    if(autoRetries)value.autoRetries=autoRetries;
    // A missing field retains the historical request digest and old-client behavior.
    if(input.colorRecovery!==undefined){
      if(![true,false,'source-v1'].includes(input.colorRecovery))throw fail('保色校正选项无效');
      value.colorRecovery=input.colorRecovery===false?false:'source-v1';
    }
    // Old clients and explicit prompt mode keep the single-image submission hash.
    if(input.preprocessMode!==undefined&&!['prompt','reference'].includes(input.preprocessMode))throw fail('服饰预处理模式无效');
    if(input.preprocessMode==='reference'){
      value.preprocessMode='reference';
      value.referenceImageIds=referenceIds(input.referenceImageIds===undefined?current.referenceImageIds:input.referenceImageIds);
      if(!value.referenceImageIds.length)throw fail('参考图模式请至少添加一张参考图',422);
    }
    return value;
  }
  saveSettings(input) {
    const current=this.settings(),{taskList,taskListRevision}=current,value={...this.config(input),taskList,taskListRevision};
    if(input.colorRecovery===undefined)value.colorRecovery=current.colorRecovery;
    if(input.autoRetries===undefined&&current.autoRetries)value.autoRetries=current.autoRetries;
    value.preprocessMode=input.preprocessMode??current.preprocessMode;
    value.referenceImageIds=value.referenceImageIds??(input.referenceImageIds===undefined?current.referenceImageIds:referenceIds(input.referenceImageIds));
    if(value.preprocessMode==='reference'&&(input.preprocessMode!==undefined||input.referenceImageIds!==undefined))this.assertReferenceImages(value);
    value.promptTemplates=input.promptTemplate===undefined?current.promptTemplates:upsertPromptTemplate(current.promptTemplates,input.promptTemplate);
    this.store.db.prepare('INSERT INTO processing_settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(value));
    return this.settingsView();
  }
  assertTaskListRevision(expectedRevision,current=this.settings()) {
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision!==current.taskListRevision)throw fail('任务列表已变化，请刷新后重试',409);
    return current;
  }
  saveTaskList(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('任务列表格式无效');
    const current=this.assertTaskListRevision(input.expectedRevision);
    if(this.listStart)throw fail('任务列表正在准备运行，请稍后再编辑',409);
    if(!Array.isArray(input.items)||input.items.length>100)throw fail('任务列表最多添加 100 个文件夹');
    const ids=new Set(),items=[];
    for(const item of input.items){
      if(!item||typeof item!=='object'||Array.isArray(item)||!/^[a-zA-Z0-9_-]{8,100}$/.test(item.id||''))throw fail('任务列表缺少有效的任务标识');
      if(ids.has(item.id))throw fail('任务列表不能包含重复的任务标识');
      const sourceDir=localDirectory(item.sourceDir);
      if(items.some(previous=>inside(previous.sourceDir,sourceDir)||inside(sourceDir,previous.sourceDir)))throw fail('任务列表中的文件夹不能重复或互相包含');
      const submitted=this.store.db.prepare('SELECT config FROM processing_batches WHERE request_id=?').get(item.id);
      if(submitted){const config=JSON.parse(submitted.config);if(config.kind==='watermark'||!same(config.sourceDir,sourceDir))throw fail('此任务标识已用于其他批次，请重新添加任务',409);}
      ids.add(item.id);items.push({id:item.id,sourceDir});
    }
    const reviewLocks=JSON.stringify([...this.locks]);
    for(const previous of current.taskList){
      const next=items.find(item=>item.id===previous.id);
      if(next&&!same(next.sourceDir,previous.sourceDir))throw fail('修改文件夹时请删除原任务并重新添加',409);
      if(!next){
        if(this.starts.has(previous.id))throw fail('正在准备的任务不能移除',409);
        // An interrupted review keeps its journal for recovery even if its list entry is removed.
        const active=this.store.db.prepare(`SELECT 1 FROM processing_batches b JOIN processing_sources s ON s.batch_id=b.id WHERE b.request_id=? AND (s.id IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM json_each(s.task_ids) link JOIN tasks t ON t.id=link.value WHERE t.status IN ('queued','running')) OR EXISTS(SELECT 1 FROM json_each(s.color_recovery) record WHERE json_extract(record.value,'$.status') IN ('pending','running'))) LIMIT 1`).get(previous.id,reviewLocks);
        if(active)throw fail('正在运行的任务不能移除，请先停止任务',409);
      }
    }
    const {defaultPrompt,...value}=current;value.taskList=items;value.taskListRevision=current.taskListRevision+1;
    this.store.db.prepare('INSERT INTO processing_settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(value));
    return this.settingsView();
  }
  sourceDirectory(value) {
    let directory=localDirectory(value);
    try{if(lstatSync(directory).isSymbolicLink())throw fail('请选择原始文件夹，不支持链接文件夹');directory=realpathSync(directory);if(!statSync(directory).isDirectory())throw fail('待处理位置不是文件夹');}
    catch(error){if(error.status)throw error;throw fail('待处理图片文件夹不存在或不可读取',422);}
    if(inside(directory,this.store.root)||inside(this.store.root,directory))throw fail('不能扫描正在使用的任务数据、输出或备份目录',422);
    if(excludedDirectory.test(basename(directory)))throw fail('结果、待审核、备份和已预处理目录不能作为输入',422);
    return directory;
  }
  async scan({sourceDir,fileNameFilter=''}={}, {matchFile,maxInputBytes=MAX_UPLOAD}={}) {
    fileNameFilter=imageNameFilter(fileNameFilter);
    const names=Array.isArray(fileNameFilter)?fileNameFilter:fileNameFilter?[fileNameFilter]:[],filterKeys=new Set(names.map(nameKey));
    const directory=this.sourceDirectory(sourceDir),files=[],skipped=[],approvedHashes=new Map();
    if(!matchFile)for(const row of this.store.db.prepare("SELECT approved_path,apply_json FROM processing_sources WHERE status='approved' AND approved_path IS NOT NULL AND apply_json IS NOT NULL").all()){
      try{const journal=JSON.parse(row.apply_json);if(journal.version===2&&journal.targetHash)approvedHashes.set(pathKey(row.approved_path),journal.targetHash);}catch{/* Invalid recovery records remain visible on their source. */}
    }
    let visited=0,filteredCount=0;
    const visit=async folder=>{
      let entries;
      try{entries=readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));}
      catch(error){skipped.push({relativePath:relative(directory,folder)||'.',reason:'文件夹不可读取'});return;}
      for(const entry of entries){
        if(++visited>20000)throw fail('文件夹项目超过 20000 个，请分批选择子文件夹',422);
        const file=join(folder,entry.name),relativePath=relative(directory,file);
        let info;
        try{info=lstatSync(file);}catch{skipped.push({relativePath,reason:'文件不可读取'});continue;}
        if(info.isSymbolicLink()){skipped.push({relativePath,reason:'跳过链接，避免越出图片文件夹'});continue;}
        if(info.isDirectory()&&excludedDirectory.test(entry.name)||!matchFile&&info.isFile()&&completedFile.test(basename(entry.name,extname(entry.name)))){skipped.push({relativePath,reason:'已完成图片、结果、待审核或备份目录已排除'});continue;}
        if(info.isDirectory()){await visit(file);continue;}
        if(!info.isFile()||!supported.has(extname(entry.name).toLowerCase())){skipped.push({relativePath,reason:'仅支持 PNG、JPEG、WebP、BMP；当前不支持此文件类型'});continue;}
        if(matchFile?!matchFile(entry.name):filterKeys.size&&!filterKeys.has(nameKey(basename(entry.name,extname(entry.name))))){filteredCount++;if(visited%100===0)await yieldTurn();continue;}
        try{
          const physical=realpathSync(file);if(!inside(directory,physical)||!same(physical,file))throw fail('文件路径越界或包含链接');
          if(matchFile)files.push({relativePath,path:physical,...hashRegular(file,maxInputBytes)});
          else{
            const approvedHash=approvedHashes.get(pathKey(physical)),bytes=readRegular(file,approvedHash?40*1024*1024:MAX_UPLOAD);
            if(approvedHash&&hash(bytes)===approvedHash){skipped.push({relativePath,reason:'已确认覆盖的图片未发生变化，已跳过'});continue;}
            if(bytes.length>MAX_UPLOAD)throw fail('图片超过 15MB，请缩小后再处理');
            files.push({relativePath,path:physical,size:bytes.length});
          }
          if(files.length>MAX_FILES)throw fail(`单次最多处理 ${MAX_FILES} 张图片，请选择较小的子文件夹`,422);
        }catch(error){if(files.length>MAX_FILES)throw error;skipped.push({relativePath,reason:userErrorMessage(clean(error))});}
        await yieldTurn();
      }
    };
    this.busy++;try{await visit(directory);}finally{this.busy--;}
    return {sourceDir:directory,fileNameFilter,filteredCount,files,skipped,total:files.length,outputDirs:this.results.directories(files.map(file=>file.path)),outputPolicy:BATCH_OUTPUT_POLICY,validation:'扫描按文件类型、大小和可读取性清点；开始时会完整解码校验，失败不会提交生图。'};
  }
  row(id) {
    const row=this.store.db.prepare('SELECT * FROM processing_sources WHERE id=?').get(id);if(!row)throw fail('预处理审图记录不存在',404);return row;
  }
  source(row) {
    const tasks=JSON.parse(row.task_ids).map(id=>taskView(this.store,this.store.task(id)));
    const excludedAssetIds=JSON.parse(row.excluded_asset_ids||'[]');
    const candidates=tasks.flatMap(task=>task.images.map((asset,index)=>({asset,taskId:task.id,index,excluded:excludedAssetIds.includes(asset.id)})));
    for(const entry of JSON.parse(row.edited_candidates||'[]'))candidates.push({asset:this.store.asset(entry.assetId),taskId:entry.taskId,index:entry.index,edited:true,baseAssetId:entry.baseAssetId,...(entry.kind?{kind:entry.kind,colorRecovered:entry.kind==='color-recovery-v1',metrics:entry.metrics}:{}),excluded:excludedAssetIds.includes(entry.assetId)});
    const asset=this.store.asset(row.source_asset_id);
    let journal;try{journal=JSON.parse(row.apply_json||'null');}catch{}
    const consumed=new Set(row.status==='approved'&&row.archive_done===1&&journal?.version===2?(journal.cleanup||[]).map(entry=>entry.path):[]);
    for(const candidate of candidates){candidate.resultFile=this.results.file(row,candidate);candidate.resultConsumed=consumed.has(candidate.resultFile);}
    const needsAcknowledgement=tasks.some(task=>!task.superseded_by&&['failed','interrupted','canceled'].includes(task.status)&&task.attempts>0&&task.outputs.length<task.request.count)&&!row.uncertain_ack;
    const undoAvailable=this.undoableApproval(row,journal),undoPending=row.status==='applying'&&journal?.version===3&&journal.mode==='restore-original';
    return {id:row.id,name:basename(row.source_path),relativePath:row.relative_path,path:row.source_path,approvedPath:row.approved_path,outputDir:this.results.directory(row.source_path),cleanupPending:row.status==='approved'&&journal?.version===2&&!row.archive_done,undoAvailable,undoPending,undoUnavailableReason:row.status==='approved'&&!undoAvailable?'此历史覆盖缺少完整的同名恢复记录，请核对 E 盘原图备份':'',source:{asset},asset,status:row.status,selectedAssetId:row.selected_asset_id,excludedAssetIds,needsAcknowledgement,revision:row.revision,error:userErrorMessage(row.error),colorRecovery:colorRecoverySummary(row,{enabled:this.colorJobs.enabled(row)}),candidates,tasks};
  }
  stats(rows) {
    const stats={total:rows.length,pending:0,approved:0,rejected:0,applying:0,queued:0,running:0,failed:0,interrupted:0,canceled:0,completed:0,candidates:0,colorPending:0,colorRunning:0,reviewRunning:0};
    for(const row of rows)if(this.locks.has(row.id))stats.reviewRunning++;
    for(const row of rows){for(const record of Object.values(readColorRecords(row))){if(record.status==='pending')stats.colorPending++;if(record.status==='running')stats.colorRunning++;}stats[row.status]++;stats.candidates+=JSON.parse(row.edited_candidates||'[]').length;for(const id of JSON.parse(row.task_ids)){const task=this.store.task(id);stats.candidates+=task.outputs.length;if(task.superseded_by)continue;if(task.status==='succeeded')stats.completed++;else if(Object.hasOwn(stats,task.status))stats[task.status]++;}}
    return stats;
  }
  batch(id) {
    const batch=this.store.db.prepare("SELECT * FROM processing_batches WHERE id=? AND json_extract(config,'$.kind') IS NOT 'watermark'").get(id);if(!batch)throw fail('批量处理记录不存在',404);
    const rows=this.store.db.prepare('SELECT * FROM processing_sources WHERE batch_id=? ORDER BY rowid').all(id);
    const config=JSON.parse(batch.config),outputDirs=this.results.directories(rows);
    return {id:batch.id,created:batch.created,config,sourceCount:rows.length,sources:rows.map(row=>this.source(row)),stats:this.stats(rows),outputDir:outputDirs.length===1?outputDirs[0]:null,outputDirs,outputPolicy:BATCH_OUTPUT_POLICY,balance:this.store.balance(),dashboard:this.dashboard.read(config.profileIds,id)};
  }
  batchSummaries(rows) {
    const statsByBatch=new Map(rows.map(row=>[row.id,{total:0,pending:0,approved:0,rejected:0,applying:0,queued:0,running:0,failed:0,interrupted:0,canceled:0,completed:0,candidates:0,colorPending:0,colorRunning:0,reviewRunning:0}]));
    const savedByBatch=new Map(rows.map(row=>[row.id,0]));
    if(rows.length){
      const ids=rows.map(row=>row.id),slots=ids.map(()=>'?').join(',');
      if(this.locks.size){
        const locks=this.store.db.prepare(`SELECT batch_id,count(*) AS n FROM processing_sources WHERE id IN (SELECT value FROM json_each(?)) GROUP BY batch_id`).all(JSON.stringify([...this.locks]));
        for(const {batch_id,n} of locks)if(statsByBatch.has(batch_id))statsByBatch.get(batch_id).reviewRunning=n;
      }
      for(const row of this.store.db.prepare(`SELECT batch_id,status,count(*) AS n,sum(json_array_length(edited_candidates)) AS edited FROM processing_sources WHERE batch_id IN (${slots}) GROUP BY batch_id,status`).all(...ids)){
        const stats=statsByBatch.get(row.batch_id);stats.total+=row.n;stats[row.status]+=row.n;stats.candidates+=row.edited||0;
      }
      for(const row of this.store.db.prepare(`SELECT s.batch_id,t.status,count(*) FILTER (WHERE t.superseded_by IS NULL) AS n,sum(json_array_length(t.outputs)) AS candidates FROM processing_sources s JOIN json_each(s.task_ids) link JOIN tasks t ON t.id=link.value WHERE s.batch_id IN (${slots}) GROUP BY s.batch_id,t.status`).all(...ids)){
        const stats=statsByBatch.get(row.batch_id);stats.candidates+=row.candidates||0;stats[row.status==='succeeded'?'completed':row.status]+=row.n;
        savedByBatch.set(row.batch_id,savedByBatch.get(row.batch_id)+(row.candidates||0));
      }
      for(const row of this.store.db.prepare(`SELECT batch_id,color_recovery FROM processing_sources WHERE batch_id IN (${slots}) AND color_recovery!='{}'`).all(...ids)){
        const stats=statsByBatch.get(row.batch_id);for(const record of Object.values(readColorRecords(row))){if(record.status==='pending')stats.colorPending++;if(record.status==='running')stats.colorRunning++;}
      }
    }
    return rows.map(batch=>({id:batch.id,created:batch.created,config:JSON.parse(batch.config),sourceCount:statsByBatch.get(batch.id).total,stats:statsByBatch.get(batch.id),saved:savedByBatch.get(batch.id)}));
  }
  taskListRows(settings=this.settings(),summaries) {
    if(!settings.taskList.length)return [];
    if(!summaries){
      const ids=settings.taskList.map(item=>item.id),slots=ids.map(()=>'?').join(',');
      const rows=this.store.db.prepare(`SELECT * FROM processing_batches WHERE request_id IN (${slots}) AND json_extract(config,'$.kind') IS NOT 'watermark'`).all(...ids);
      const values=this.batchSummaries(rows);summaries=new Map(rows.map((row,index)=>[row.request_id,values[index]]));
    }
    return settings.taskList.map(item=>{
      const batch=summaries.get(item.id);
      const preparation=this.starts.get(item.id)?.preparation;
      return {...(batch?{...item,batchId:batch.id,stats:batch.stats,planned:batch.sourceCount*batch.config.variants*batch.config.count,saved:batch.saved}:item),...(preparation?{preparation:{...preparation}}:{})};
    });
  }
  taskList() {
    const settings=this.settings();return {items:this.taskListRows(settings),revision:settings.taskListRevision};
  }
  history() {
    const rows=this.store.db.prepare(`SELECT b.id,b.created,json_extract(b.config,'$.sourceDir') AS sourceDir,
      (SELECT count(*) FROM processing_sources s WHERE s.batch_id=b.id) AS sourceCount
      FROM processing_batches b WHERE json_extract(b.config,'$.kind') IS NOT 'watermark' ORDER BY b.created DESC,b.rowid DESC`).all();
    return {batches:rows.map(({id,created,sourceDir,sourceCount})=>({id,created,sourceCount,config:{sourceDir}}))};
  }
  overview() {
    const settings=this.settings(),recent=this.store.db.prepare("SELECT * FROM processing_batches WHERE json_extract(config,'$.kind') IS NOT 'watermark' ORDER BY created DESC,rowid DESC LIMIT 50").all();
    const rows=[...recent],known=new Set(rows.map(row=>row.request_id));
    const missing=settings.taskList.map(item=>item.id).filter(id=>!known.has(id));
    if(missing.length)rows.push(...this.store.db.prepare(`SELECT * FROM processing_batches WHERE request_id IN (${missing.map(()=>'?').join(',')}) AND json_extract(config,'$.kind') IS NOT 'watermark'`).all(...missing));
    const summaries=this.batchSummaries(rows),byRequest=new Map(rows.map((row,index)=>[row.request_id,summaries[index]]));
    return {settings:this.settingsView(settings),batches:summaries.slice(0,recent.length),taskList:this.taskListRows(settings,byRequest),outputDir:null,outputDirs:[],outputPolicy:BATCH_OUTPUT_POLICY,dashboard:this.dashboard.read(settings.profileIds),retryWithCurrentProfiles:true,autoRetrySupported:true};
  }
  async startList(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('任务列表运行参数无效');
    const settings=this.assertTaskListRevision(input.expectedRevision);
    if(this.listStart)return this.listStart;
    if(!settings.taskList.length)throw fail('请先添加待处理文件夹',422);
    const config=this.config({...input,sourceDir:''}),items=settings.taskList.map(item=>({...item}));
    // Explicitly preserve an empty filter when start() validates each frozen row.
    config.fileNameFilter=config.fileNameFilter||'';
    this.busy++;
    const run=async()=>{
      const results=[];
      for(const item of items){
        try{
          const submitted=this.store.db.prepare('SELECT id FROM processing_batches WHERE request_id=?').get(item.id);
          if(!submitted){
            const pending=this.starts.get(item.id);
            if(pending)await pending.promise;
            else await this.start({...config,sourceDir:item.sourceDir,requestId:item.id});
          }
          results.push({...this.taskListRows({taskList:[item]})[0]});
        }catch(error){results.push({...item,error:userErrorMessage(clean(error))});}
      }
      return {...this.overview(),items:results};
    };
    const promise=run().finally(()=>{this.busy--;this.listStart=null;});
    this.listStart=promise;return promise;
  }
  assertAvailable(path,sourceHash) {
    const matches=this.store.db.prepare("SELECT s.* FROM processing_sources s JOIN processing_batches b ON b.id=s.batch_id WHERE s.source_path=? AND json_extract(b.config,'$.kind') IS NOT 'watermark'").all(path);
    for(const row of matches){
      if(row.status==='applying')throw fail('此原图正在确认替换，请完成后再处理',409);
      const tasks=JSON.parse(row.task_ids).map(id=>this.store.task(id));
      if(!row.uncertain_ack&&tasks.some(task=>!task.superseded_by&&['failed','interrupted','canceled'].includes(task.status)&&task.attempts>0&&task.outputs.length<task.request.count))throw fail('此原图上次请求结果未知，请先核对上游计费与结果，再确认保留原图或补跑',409);
      if(tasks.some(task=>['queued','running'].includes(task.status))||row.status==='pending'&&tasks.some(task=>task.outputs.length||task.attempts>0))throw fail('此原图还有未完成或待确认的预处理记录，请先补跑、审图或明确弃用',409);
    }
  }
  async start(input) {
    const requestId=input?.requestId;if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId||''))throw fail('缺少有效的批次提交标识');
    const config=this.config(input),digest=hash(JSON.stringify(config)),pending=this.starts.get(requestId);
    if(pending){if(pending.digest!==digest)throw fail('同一批次提交标识不能用于不同参数',409);return pending.promise;}
    this.busy++;
    const preparation={phase:'scan',completed:0,total:0};
    const promise=this.startBatch({...config,fileNameFilter:config.fileNameFilter||'',requestId},preparation).finally(()=>{this.busy--;this.starts.delete(requestId);});
    this.starts.set(requestId,{digest,promise,preparation});return promise;
  }
  async startBatch(input,preparation={}) {
    const begin=performance.now();
    const requestId=input?.requestId;if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId||''))throw fail('缺少有效的批次提交标识');
    const config=this.config(input),digest=hash(JSON.stringify(config));
    const previous=this.store.db.prepare('SELECT * FROM processing_batches WHERE request_id=?').get(requestId);
    if(previous){if(previous.request_hash!==digest)throw fail('同一批次提交标识不能用于不同参数',409);return this.batch(previous.id);}
    const batchReferenceIds=config.referenceImageIds;
    if(batchReferenceIds)this.assertReferenceImages(config);
    const scan=await this.scan(config),scanned=performance.now();
    if(!scan.files.length)throw fail(Array.isArray(config.fileNameFilter)?'没有找到名称匹配任一指定图片名的可处理图片（不含扩展名），请检查指定图片名':config.fileNameFilter?`没有找到名称为“${config.fileNameFilter}”的可处理图片（不含扩展名），请检查指定图片名`:'文件夹中没有可处理的图片，请检查扫描结果',422);
    if(scan.files.length*config.variants>MAX_TASKS)throw fail(`本批任务超过 ${MAX_TASKS} 个，请减少图片或裂变数量`,422);
    for(const id of config.profileIds)if(!this.store.settings(id).hasKey)throw fail('所选接口尚未配置 API Key，请先打开接口设置',422);
    const planned=new Array(scan.files.length),failures=[];let next=0,completed=0;
    Object.assign(preparation,{phase:'validation',completed:0,total:scan.files.length});
    const prepare=async()=>{while(next<scan.files.length&&!failures.some(Boolean)){
      const index=next++,file=scan.files[index];
      try{
      const bytes=readRegular(file.path),sourceHash=hash(bytes);this.assertAvailable(file.path,sourceHash);
      let asset,dimensions;try{asset=await this.store.saveImageAsync(await normalizeBatchImage(bytes,extname(file.path)),basename(file.path),'uploads',{onMetadata:metadata=>{dimensions=metadata;}});}catch(error){throw fail(`${file.relativePath}：${clean(error)}；本批尚未发送生图请求`,error.status||422);}
      const prompt=sourcePrompt(config.prompt,file.path,scan.sourceDir);
      const requests=Array.from({length:config.variants},(_,variant)=>{const profileId=config.profileIds[(index*config.variants+variant)%config.profileIds.length];return {mode:'prompt',garmentId:asset.id,prompt,count:config.count,profileId,quality:config.quality,ratio:batchSourceRatio(config,dimensions,this.store.settings(profileId)),resolution:config.resolution};});
      for(const request of requests)this.store.validateRequest(request,{batchReferenceIds});
      planned[index]={file,sourceHash,asset,requests};preparation.completed=++completed;
      }catch(error){failures[index]=error;}
      await yieldTurn();
    }};
    // Settle both workers before releasing the start lock, including on failure.
    await Promise.all(Array.from({length:Math.min(2,scan.files.length)},prepare));
    const failure=failures.find(Boolean);if(failure)throw failure;
    preparation.phase='commit';
    // No await between conflict checks and the atomic batch/task commit.
    const duplicate=this.store.db.prepare('SELECT * FROM processing_batches WHERE request_id=?').get(requestId);
    if(duplicate){if(duplicate.request_hash!==digest)throw fail('同一批次提交标识不能用于不同参数',409);return this.batch(duplicate.id);}
    for(const item of planned)this.results.prepare(item.file.path,scan.sourceDir);
    const id=randomUUID(),created=new Date().toISOString(),validated=performance.now();
    this.store.transaction(()=>{
      if(batchReferenceIds)this.assertReferenceAssets(batchReferenceIds);
      for(const item of planned){this.assertAvailable(item.file.path,item.sourceHash);if(hash(readRegular(item.file.path))!==item.sourceHash)throw fail('扫描后原图发生变化，请重新扫描',409);}
      this.store.db.prepare('INSERT INTO processing_batches(id,request_id,request_hash,config,created) VALUES(?,?,?,?,?)').run(id,requestId,digest,JSON.stringify({...config,sourceDir:scan.sourceDir,skipped:scan.skipped,timings:{scanMs:Math.round(scanned-begin),validationMs:Math.round(validated-scanned)}}),created);
      for(const item of planned){
        const sourceId=randomUUID(),taskIds=item.requests.flatMap((request,index)=>this.store.createTasks(request,`batch_${sourceId}_${index}`,{outputDir:this.outputDir,withinTransaction:true,batchAutoRetries:config.autoRetries,batchReferenceIds}).map(task=>task.id));
        this.store.db.prepare('INSERT INTO processing_sources(id,batch_id,source_path,relative_path,source_hash,source_asset_id,task_ids) VALUES(?,?,?,?,?,?,?)').run(sourceId,id,item.file.path,item.file.relativePath,item.sourceHash,item.asset.id,JSON.stringify(taskIds));
      }
    },{taskOutputDir:this.outputDir});
    this.results.registerBatch(id);this.dashboard.begin(id);this.queue.pump();return this.batch(id);
  }
  retryItems(id) {
    if(!this.store.db.prepare("SELECT 1 FROM processing_batches WHERE id=? AND json_extract(config,'$.kind') IS NOT 'watermark'").get(id))throw fail('批量处理记录不存在',404);
    const rows=this.store.db.prepare(`SELECT s.id AS sourceId,t.id AS taskId FROM processing_sources s
      JOIN json_each(s.task_ids) link JOIN tasks t ON t.id=link.value
      WHERE s.batch_id=? AND s.status='pending' AND t.superseded_by IS NULL
        AND t.status IN ('failed','interrupted','canceled') AND json_array_length(t.outputs)<json_extract(t.request,'$.count')
      ORDER BY s.rowid,link.key`).all(id);
    return rows.map(({sourceId,taskId})=>{
      const task=this.store.task(taskId);
      return {sourceId,task,hasPendingDownload:this.store.pendingImageDownloads(task).length>0};
    });
  }
  retry(id,{acknowledge=false,profileIds,taskIds,downloadTaskIds=[],autoRetries}={}) {
    if(profileIds!==undefined||taskIds!==undefined)return this.retryCurrent(id,{acknowledge,profileIds,taskIds,downloadTaskIds,autoRetries});
    const eligible=this.retryItems(id);
    if(!eligible.length)throw fail('本批没有需要补跑的任务',409);
    if(eligible.some(({task,hasPendingDownload})=>task.attempts>0&&!hasPendingDownload)&&acknowledge!==true)throw fail('补跑前请确认已核对服务商计费与结果',422);
    const referenceIds=new Set();
    for(const {task,hasPendingDownload} of eligible){
      if(hasPendingDownload)continue;
      const cfg=this.store.providerSettings(task.request.provider);if(!cfg.hasKey)throw fail('原有接口缺少 API Key',422);
      for(const id of task.request.batchReferenceIds||[])referenceIds.add(id);
    }
    this.assertReferenceAssets(referenceIds);
    this.dashboard.begin(id);for(const {task} of eligible)this.queue.retry(task.id,acknowledge===true);
    return this.batch(id);
  }
  async retryCurrent(id,{acknowledge,profileIds,taskIds,downloadTaskIds,autoRetries}) {
    const batchAutoRetries=batchRetryLimit(autoRetries);
    const validIds=(ids,max)=>Array.isArray(ids)&&ids.length<=max&&ids.every(value=>typeof value==='string');
    if(!validIds(taskIds,MAX_TASKS)||!taskIds.length||!validIds(downloadTaskIds,taskIds.length)||!validIds(profileIds,99))throw fail('补跑参数已失效，请刷新批次后重试',422);
    if(acknowledge!==true)throw fail('补跑前请确认已核对服务商计费与结果',422);
    const confirmed=new Set(taskIds),confirmedDownloads=new Set(downloadTaskIds);
    if(confirmed.size!==taskIds.length||confirmedDownloads.size!==downloadTaskIds.length||downloadTaskIds.some(taskId=>!confirmed.has(taskId)))throw fail('补跑参数已失效，请刷新批次后重试',422);
    const assertItems=()=>{
      const items=this.retryItems(id);
      if(items.length!==confirmed.size||items.some(({task,hasPendingDownload})=>!confirmed.has(task.id)||confirmedDownloads.has(task.id)!==hasPendingDownload))throw fail('待补跑任务已变化，请刷新后重新确认',409);
      return items;
    };
    const items=assertItems();
    const profiles=[...new Set(profileIds)].map(profileId=>this.store.settings(profileId));
    const downloads=items.filter(item=>item.hasPendingDownload),missing=items.filter(item=>!item.hasPendingDownload);
    if(missing.length&&(!profiles.length||profiles.some(profile=>!profile.hasKey)))throw fail('请在批量页选择已配置密钥的接口，再补跑缺失图片',422);
    this.busy++;
    try{
      const plans=[],dimensionsByAsset=new Map(),referenceIds=new Set();
      for(const [index,{sourceId,task}] of missing.entries()){
        const {garmentId,prompt,quality,ratio,resolution,count,batchReferenceIds}=task.request;
        for(const id of batchReferenceIds||[])referenceIds.add(id);
        const profile=profiles[index%profiles.length];
        let targetRatio=ratio;
        if(ratio==='auto'&&resolution!=='auto'&&imageCapabilities(profile).protocol==='openai'){
          if(!dimensionsByAsset.has(garmentId)){
            const asset=this.store.asset(garmentId);
            dimensionsByAsset.set(garmentId,await validateImagePixelsAsync(this.assetBytes(asset),asset.mime.slice(6)));
          }
          targetRatio=batchSourceRatio({ratio,resolution},dimensionsByAsset.get(garmentId),profile);
        }
        plans.push({sourceId,task,input:{mode:'prompt',garmentId,prompt,quality,ratio:targetRatio,resolution,count:count-task.outputs.length,profileId:profile.profileId}});
      }
      this.store.transaction(()=>{
        const latest=assertItems();
        for(const [index,{task,hasPendingDownload}] of latest.entries()){
          const previous=items[index];
          if(task.id!==previous.task.id||task.updated!==previous.task.updated||task.attempts!==previous.task.attempts||task.outputs.length!==previous.task.outputs.length||hasPendingDownload!==previous.hasPendingDownload)throw fail('待补跑任务已变化，请刷新后重新确认',409);
        }
        for(const profile of profiles){
          const current=this.store.settings(profile.profileId);
          if(['name','baseUrl','model','imageProtocol','editFormat','timeout','priceCents','hasKey'].some(key=>profile[key]!==current[key]))throw fail('接口设置已更新，请重新确认补跑',409);
        }
        this.assertReferenceAssets(referenceIds);
        const taskIdsBySource=new Map();
        for(const {sourceId,task,input} of plans){
          const [successor]=this.store.createTasks(input,`batch_retry_${task.id}`,{outputDir:this.outputDir,withinTransaction:true,batchAutoRetries,batchReferenceIds:task.request.batchReferenceIds});
          this.store.supersedeTask(task.id,successor.id);
          if(!taskIdsBySource.has(sourceId))taskIdsBySource.set(sourceId,JSON.parse(this.row(sourceId).task_ids));
          taskIdsBySource.get(sourceId).push(successor.id);
        }
        for(const [sourceId,ids] of taskIdsBySource)this.store.db.prepare('UPDATE processing_sources SET task_ids=?,uncertain_ack=0,revision=revision+1 WHERE id=?').run(JSON.stringify(ids),sourceId);
        for(const {task} of downloads)this.store.retryImageDownload(task.id,{withinTransaction:true});
      },{taskOutputDir:this.outputDir});
      this.results.registerBatch(id);this.dashboard.begin(id);this.queue.pump();return this.batch(id);
    }finally{this.busy--;}
  }
  cancel(id,{afterCurrent=false}={}) {
    const batch=this.batch(id);for(const source of batch.sources)for(const task of source.tasks)if(task.status==='queued'||task.status==='running'&&!afterCurrent)this.queue.cancel(task.id);
    this.colorJobs.cancelBatch(id,{afterCurrent});
    this.dashboard.settle(id);
    return this.batch(id);
  }
  assertSource(row) {
    const batch=this.store.db.prepare('SELECT config FROM processing_batches WHERE id=?').get(row.batch_id),config=JSON.parse(batch.config);
    const directory=this.sourceDirectory(config.sourceDir),path=join(directory,row.relative_path);
    if(!same(path,row.source_path)||!same(realpathSync(path),row.source_path))throw fail('原图路径发生变化，请重新核对',409);
    const bytes=readRegular(path);if(hash(bytes)!==row.source_hash)throw fail('原图内容已变化，为避免覆盖新文件，本次确认已停止',409);
    return bytes;
  }
  sourceInUse(row) {
    return Boolean(this.store.db.prepare(`SELECT 1 FROM tasks t WHERE t.status IN ('queued','running') AND (
      json_extract(t.request,'$.garmentId')=? OR json_extract(t.request,'$.referenceId')=? OR json_extract(t.request,'$.personId')=? OR json_extract(t.request,'$.modelId')=? OR json_extract(t.request,'$.watermarkId')=? OR
      EXISTS(SELECT 1 FROM json_each(t.request,'$.inputIds') WHERE value=?) OR EXISTS(SELECT 1 FROM json_each(t.request,'$.detailIds') WHERE value=?) OR
      EXISTS(SELECT 1 FROM json_each(t.request,'$.batchReferenceIds') WHERE value=?)) LIMIT 1`).get(...Array(8).fill(row.source_asset_id)));
  }
  appendEditedCandidate(row,base,edited,{kind,metrics,automatic=false,colorRecords}={}){
    const entries=JSON.parse(row.edited_candidates||'[]');
    if(!this.results.candidates(row).some(candidate=>candidate.asset.id===edited.id))entries.push({assetId:edited.id,baseAssetId:base.asset.id,taskId:base.taskId,index:base.index,...(kind?{kind,metrics}:{})});
    const selected=automatic&&row.selected_asset_id&&row.selected_asset_id!==base.asset.id?row.selected_asset_id:edited.id;
    const updated=this.store.db.prepare('UPDATE processing_sources SET edited_candidates=?,selected_asset_id=?,color_recovery=?,revision=revision+1,error=? WHERE id=? AND revision=? AND status=?').run(JSON.stringify(entries),selected,colorRecords?JSON.stringify(colorRecords):row.color_recovery||'{}','',row.id,row.revision,row.status);
    if(updated.changes!==1)throw fail('审图记录已变化，已保留原候选',409);
  }
  async regenerateCandidate(row,source,{assetId,profileId,acknowledge}){
    if(row.status!=='pending'||this.sourceInUse(row))throw fail('只有待审且已结束生成的图片可以重新生成',409);
    if(source.needsAcknowledgement&&acknowledge!==true)throw fail('重新生成前请先核对上次请求的计费与结果',422);
    if(typeof profileId!=='string'||!profileId)throw fail('请选择重新生成使用的模型',422);
    const candidate=source.candidates.find(item=>item.asset.id===assetId&&!item.excluded);
    if(assetId&&!candidate)throw fail('请选择属于此原图且未移出的候选',422);
    const task=candidate?source.tasks.find(item=>item.id===candidate.taskId):source.tasks.findLast(item=>!item.superseded_by);
    if(!task)throw fail('没有可沿用的预处理参数',422);
    const {garmentId,prompt,quality,ratio,resolution,batchReferenceIds=[],batchAutoRetries}=task.request;
    this.busy++;
    try{
      const profile=this.store.settings(profileId);
      if(!profile.hasKey)throw fail('请为重新生成使用的接口配置 API Key',422);
      let targetRatio=ratio;
      if(ratio==='auto'&&resolution!=='auto'&&imageCapabilities(profile).protocol==='openai'){
        const asset=this.store.asset(garmentId);
        targetRatio=batchSourceRatio({ratio,resolution},await validateImagePixelsAsync(this.assetBytes(asset),asset.mime.slice(6)),profile);
      }
      this.store.transaction(()=>{
        const latest=this.row(row.id),currentProfile=this.store.settings(profileId);
        if(latest.revision!==row.revision||this.locks.has(row.id)||this.sourceInUse(latest)||this.colorJobs.sourceBusy(latest))throw fail('图片状态已变化，请刷新后再重新生成',409);
        if(['baseUrl','model','imageProtocol'].some(key=>currentProfile[key]!==profile[key]))throw fail('模型设置已变化，请核对后再重新生成',409);
        this.assertReferenceAssets([garmentId,...batchReferenceIds]);
        this.assertSource(latest);
        this.results.prepare(latest.source_path,this.results.root(latest));
        const [next]=this.store.createTasks({mode:'prompt',garmentId,prompt,quality,ratio:targetRatio,resolution,count:1,profileId},`batch_regen_${row.id}_${row.revision}`,{outputDir:this.outputDir,withinTransaction:true,batchAutoRetries,batchReferenceIds});
        const taskIds=[...JSON.parse(latest.task_ids),next.id];
        this.store.db.prepare('UPDATE processing_sources SET task_ids=?,revision=revision+1 WHERE id=?').run(JSON.stringify(taskIds),row.id);
      },{taskOutputDir:this.outputDir});
      this.dashboard.begin(row.batch_id);
      this.queue.pump();
      return this.batch(row.batch_id);
    }finally{this.busy--;}
  }
  async review(sourceId,input={}) {
    if(!['select','approve','reject','pending','exclude','restore','edit','undo-approve','color-correct','regenerate'].includes(input.action))throw fail('审图操作无效');
    let row=this.row(sourceId);
    if(this.store.db.prepare("SELECT 1 FROM processing_batches WHERE id=? AND json_extract(config,'$.kind')='watermark'").get(row.batch_id))throw fail('批量水印任务请在主图加水印中查看',404);
    if(input.action==='color-correct')return this.colorJobs.request(sourceId,input);
    if(this.colorJobs.sourceBusy(row))throw fail('此原图正在保色校正，请稍后再审图',409);
    if(input.action==='undo-approve')return this.undoApproval(row,input);
    if(row.status==='approved'&&input.action==='approve'&&(!input.assetId||input.assetId===row.selected_asset_id)){if(!row.archive_done)this.completeArchive(row);return this.batch(row.batch_id);}
    if(this.locks.has(sourceId)||row.status==='applying')throw fail('该原图正在确认替换，请稍后刷新',409);
    if(!Number.isInteger(input.expectedRevision)||input.expectedRevision!==row.revision)throw fail('审图记录已更新，请刷新后再操作',409);
    if(row.status==='approved'&&!['exclude','restore'].includes(input.action))throw fail('此原图已经确认，不可重新覆盖；原图备份已保留',409);
    const assetId=input.assetId||row.selected_asset_id;
    const source=this.source(row);
    if(input.action==='regenerate')return this.regenerateCandidate(row,source,input);
    if(input.action==='reject'&&source.needsAcknowledgement&&input.acknowledge!==true)throw fail('上次请求结果未知；保留原图前请确认已核对上游计费与结果，避免新批次重复计费',422);
    if(input.action==='approve'&&this.sourceInUse(row))throw fail('此原图还有排队或运行中的任务，请完成或停止后再确认覆盖',409);
    if(input.action==='edit'){
      const base=source.candidates.find(candidate=>candidate.asset.id===input.baseAssetId&&!candidate.excluded);
      if(!base)throw fail('请选择属于此原图且未移出的编辑来源',422);
      const edited=this.store.asset(input.assetId);if(edited.folder!=='uploads')throw fail('请先保存编辑后的图片',422);this.assetBytes(edited);this.assetBytes(base.asset);
      this.appendEditedCandidate(row,base,edited);
      const updated=this.row(sourceId);try{this.results.publishSource(updated);}catch(error){this.results.report(updated,error);}
      return this.batch(row.batch_id);
    }
    if(['select','approve','exclude','restore'].includes(input.action)&&!source.candidates.some(candidate=>candidate.asset.id===assetId))throw fail('请选择属于此原图的预处理结果',422);
    if(['select','approve'].includes(input.action)&&source.excludedAssetIds.includes(assetId))throw fail('此候选已移出，请先撤销移出后再选择',422);
    if(['exclude','restore'].includes(input.action)){
      if(row.status==='approved'&&assetId===row.selected_asset_id)throw fail('已批准使用的主候选不可移出或撤销，其他余图可继续管理',409);
      const excluded=input.action==='exclude'?[...new Set([...source.excludedAssetIds,assetId])]:source.excludedAssetIds.filter(id=>id!==assetId);
      this.store.db.prepare('UPDATE processing_sources SET excluded_asset_ids=?,selected_asset_id=?,revision=revision+1 WHERE id=?').run(JSON.stringify(excluded),excluded.includes(row.selected_asset_id)?null:row.selected_asset_id,sourceId);
      return this.batch(row.batch_id);
    }
    if(input.action!=='approve'){
      const status=input.action==='reject'?'rejected':'pending';
      this.store.db.prepare('UPDATE processing_sources SET status=?,selected_asset_id=?,uncertain_ack=?,revision=revision+1,error=? WHERE id=? AND revision=?').run(status,input.action==='select'?assetId:row.selected_asset_id,input.action==='reject'&&source.needsAcknowledgement&&input.acknowledge===true?1:0,'',sourceId,row.revision);
      return this.batch(row.batch_id);
    }
    this.locks.add(sourceId);
    try{
      const original=this.assertSource(row),asset=this.store.asset(assetId),candidate=this.assetBytes(asset);
      const fileExt=extname(row.source_path),target=row.source_path;
      const converted=await encodeBatchImage(candidate,fileExt,{maxBytes:this.store.settings().outputMaxBytes});
      // Recheck after asynchronous conversion and before committing the journal.
      row=this.row(sourceId);if(row.revision!==input.expectedRevision||row.status==='approved')throw fail('审图记录已变化，请刷新后重试',409);
      if(this.sourceInUse(row))throw fail('此原图有任务重新开始，请结束后再确认覆盖',409);
      this.assertSource(row);const area=join(this.backupDir,sourceId);mkdirSync(area,{recursive:true});
      if(!inside(this.backupDir,realpathSync(area)))throw fail('备份目录位置异常',500);
      const backup=join(area,'original'+fileExt),staged=join(area,'approved'+fileExt);
      if(existsSync(backup)){if(hash(readRegular(backup))!==row.source_hash)throw fail('原图备份内容不匹配，确认已停止',409);}else durableWrite(backup,original,true);
      durableWrite(staged,converted,false);
      const journal={version:2,mode:'replace-original',backup,staged,target,originalPath:row.source_path,originalHash:row.source_hash,targetHash:hash(converted),selectedAssetId:assetId,cleanup:this.results.cleanupPlan(row,assetId),phase:'prepared'};
      this.store.db.prepare("UPDATE processing_sources SET status='applying',selected_asset_id=?,apply_json=?,error='',revision=revision+1 WHERE id=?").run(assetId,JSON.stringify(journal),sourceId);
      this.apply(this.row(sourceId),journal);
      this.completeArchive(this.row(sourceId));
      return this.batch(row.batch_id);
    }catch(error){
      const current=this.row(sourceId);
      if(current.status!=='applying')this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run(clean(error),sourceId);
      throw error;
    }finally{this.locks.delete(sourceId);}
  }
  undoableApproval(row,journal){
    if(row.status!=='approved'||journal?.version!==2||journal.mode!=='replace-original')return false;
    if(!['backup','staged','target','originalPath','originalHash','targetHash','selectedAssetId'].every(key=>typeof journal[key]==='string'))return false;
    const area=join(this.backupDir,row.id),extension=extname(row.source_path);
    return same(journal.target,row.source_path)&&same(journal.originalPath,row.source_path)&&typeof row.approved_path==='string'&&same(row.approved_path,row.source_path)&&same(journal.backup,join(area,'original'+extension))&&same(journal.staged,join(area,'approved'+extension))&&journal.originalHash===row.source_hash&&/^[a-f0-9]{64}$/.test(journal.targetHash)&&journal.selectedAssetId===row.selected_asset_id;
  }
  undoFiles(row,journal){
    if(journal?.version!==3||journal.mode!=='restore-original'||!Number.isSafeInteger(journal.approvedRevision)||journal.approvedRevision<0||!['backup','staged','target','originalPath','originalHash','targetHash','selectedAssetId'].every(key=>typeof journal[key]==='string'))throw fail('覆盖撤回恢复记录无效，请核对 E 盘备份',409);
    const area=join(this.backupDir,row.id),extension=extname(row.source_path);
    if(!same(journal.target,row.source_path)||!same(journal.originalPath,row.source_path)||!same(journal.backup,join(area,'original'+extension))||!same(journal.staged,join(area,'approved'+extension))||journal.originalHash!==row.source_hash||!/^[a-f0-9]{64}$/.test(journal.targetHash)||journal.selectedAssetId!==row.selected_asset_id)throw fail('覆盖撤回路径或内容记录不匹配，请核对备份',409);
    const root=this.sourceDirectory(this.results.root(row));
    if(!same(join(root,row.relative_path),row.source_path)||!inside(root,row.source_path)||!same(realpathSync(dirname(row.source_path)),dirname(row.source_path)))throw fail('原图路径或所在文件夹发生变化，撤回已停止',409);
    if(this.sourceInUse(row))throw fail('此原图还有排队或运行中的任务，请完成或停止后再撤回覆盖',409);
    let backup,staged;
    try{backup=readRegular(journal.backup);if(!same(realpathSync(journal.backup),journal.backup)||!inside(this.backupDir,journal.backup))throw new Error('backup path changed');}catch{throw fail('原图备份缺失、链接或不可读取，撤回已停止',409);}
    if(hash(backup)!==journal.originalHash)throw fail('原图备份内容校验失败，撤回已停止',409);
    try{staged=readRegular(journal.staged,40*1024*1024);if(!same(realpathSync(journal.staged),journal.staged)||!inside(this.backupDir,journal.staged))throw new Error('stage path changed');}catch{throw fail('已覆盖结果暂存缺失、链接或不可读取，撤回已停止',409);}
    if(hash(staged)!==journal.targetHash)throw fail('已覆盖结果暂存内容校验失败，撤回已停止',409);
    if(!existsSync(journal.target))throw fail('当前覆盖文件缺失，撤回已停止，请核对原图位置',409);
    if(!same(realpathSync(journal.target),journal.target))throw fail('当前覆盖文件路径发生变化或使用链接，撤回已停止',409);
    if(lstatSync(journal.target).nlink>1)throw fail('当前覆盖文件使用硬链接，撤回已停止，请核对原图',409);
    return {backup,current:readRegular(journal.target,40*1024*1024,true)};
  }
  publishRestored(row){try{this.results.publishSource(row);}catch(error){this.results.report(row,error);}}
  undoApproval(row,input){
    let previous;try{previous=JSON.parse(row.apply_json||'null');}catch{}
    const continuing=row.status==='applying'&&previous?.version===3&&previous.mode==='restore-original';
    if(row.status==='pending'&&previous?.version===3&&previous.mode==='restore-original'&&previous.phase==='restored'&&Number.isSafeInteger(input.expectedRevision)&&[previous.approvedRevision,previous.completedRevision-1].includes(input.expectedRevision)&&row.revision===previous.completedRevision)return this.batch(row.batch_id);
    if(this.locks.has(row.id))throw fail('该原图正在处理，请稍后再撤回',409);
    if(continuing){if(!Number.isSafeInteger(input.expectedRevision)||![row.revision,previous.approvedRevision].includes(input.expectedRevision))throw fail('审图记录已更新，请刷新后再操作',409);}
    else{
      if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==row.revision)throw fail('审图记录已更新，请刷新后再操作',409);
      if(row.status!=='approved')throw fail('当前图片没有可撤回的覆盖记录',409);
      if(!this.undoableApproval(row,previous))throw fail('此历史覆盖缺少完整的同名恢复记录，无法自动撤回，请核对 E 盘备份',409);
    }
    this.locks.add(row.id);
    try{
      const journal=continuing?previous:{...previous,version:3,mode:'restore-original',phase:'prepared',approvedRevision:row.revision};
      if(!continuing){
        const {current}=this.undoFiles(row,journal);if(hash(current)!==journal.targetHash)throw fail('当前覆盖文件内容已变化，为避免覆盖外部修改，本次撤回已停止',409);
        const updated=this.store.db.prepare("UPDATE processing_sources SET status='applying',apply_json=?,archive_done=0,error='',revision=revision+1 WHERE id=? AND revision=? AND status='approved'").run(JSON.stringify(journal),row.id,row.revision);
        if(updated.changes!==1)throw fail('审图记录已更新，请刷新后再操作',409);
      }
      this.applyUndo(this.row(row.id),journal);this.publishRestored(this.row(row.id));return this.batch(row.batch_id);
    }catch(error){
      if(this.row(row.id).status==='applying')this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run('覆盖撤回恢复未完成：'+clean(error),row.id);
      throw error;
    }finally{this.locks.delete(row.id);}
  }
  applyUndo(row,journal){
    if(row.status!=='applying')throw fail('覆盖撤回意图已变化，请刷新后核对',409);
    const {backup,current}=this.undoFiles(row,journal),currentHash=hash(current);
    if(currentHash!==journal.originalHash){
      if(currentHash===journal.targetHash||current.length<backup.length&&backup.subarray(0,current.length).equals(current))durableWrite(journal.target,backup);
      else throw fail('撤回目标内容发生变化或冲突，请核对当前文件与备份',409);
    }
    if(hash(readRegular(journal.target))!==journal.originalHash)throw fail('撤回后的原图内容校验失败，原图备份已保留',500);
    const completed={...journal,phase:'restored',completedRevision:row.revision+1};
    const updated=this.store.db.prepare("UPDATE processing_sources SET status='pending',approved_path=NULL,archive_done=0,uncertain_ack=0,error='',revision=revision+1,apply_json=? WHERE id=? AND revision=? AND status='applying'").run(JSON.stringify(completed),row.id,row.revision);
    if(updated.changes!==1)throw fail('覆盖撤回记录已变化，原图备份仍保留，请刷新后核对',409);
  }
  apply(row,journal) {
    let backup;try{backup=readRegular(journal.backup);}catch{throw fail('原图备份缺失或不可读取，确认已停止',409);}
    if(!inside(this.backupDir,realpathSync(journal.backup))||hash(backup)!==row.source_hash||journal.originalHash!==row.source_hash)throw fail('原图备份缺失或内容校验失败，确认已停止',409);
    if(!same(realpathSync(dirname(journal.target)),dirname(journal.target)))throw fail('替换目标文件夹发生变化，请检查来源',409);
    if(!inside(this.backupDir,realpathSync(journal.staged)))throw fail('已确认结果暂存路径发生变化',409);
    const staged=readRegular(journal.staged,40*1024*1024);if(hash(staged)!==journal.targetHash)throw fail('已确认结果暂存文件发生变化，请检查 E 盘备份',409);
    const sameTarget=same(journal.target,journal.originalPath);
    if(existsSync(journal.target)){
      const target=readRegular(journal.target,40*1024*1024,true);
      if(hash(target)!==journal.targetHash){
        if(sameTarget&&hash(target)===journal.originalHash)durableWrite(journal.target,staged);
        else if(target.length<staged.length&&staged.subarray(0,target.length).equals(target)){
          // Only a known prefix of our durable E-drive stage may be resumed.
          if(!sameTarget)this.assertSource(row);durableWrite(journal.target,staged);
        }
        else throw fail('替换目标已存在或内容发生变化，请先核对备份与来源',409);
      }
    }else{
      if(!sameTarget)this.assertSource(row);durableWrite(journal.target,staged,true);
    }
    if(hash(readRegular(journal.target,40*1024*1024))!==journal.targetHash)throw fail('替换后的文件校验失败，原图备份已保留',500);
    if(!sameTarget&&existsSync(journal.originalPath)){this.assertSource(row);unlinkSync(journal.originalPath);}
    this.store.db.prepare("UPDATE processing_sources SET status='approved',approved_path=?,error='',revision=revision+1,apply_json=? WHERE id=?").run(journal.target,journal.version===2?JSON.stringify(journal):null,row.id);
  }
  recover() {
    const rows=this.store.db.prepare("SELECT * FROM processing_sources WHERE status='applying'").all();
    for(const row of rows){
      let restoring=false;
      try{
        const journal=JSON.parse(row.apply_json);
        restoring=journal?.version===3&&journal.mode==='restore-original';
        if(restoring){this.applyUndo(row,journal);this.publishRestored(this.row(row.id));continue;}
        if(!journal||!inside(this.backupDir,journal.backup)||!inside(this.backupDir,journal.staged)||!same(journal.originalPath,row.source_path)||!same(dirname(journal.target),dirname(row.source_path)))throw fail('替换恢复记录无效，请检查备份',409);
        if(journal.version===2&&(!same(journal.target,row.source_path)||journal.mode!=='replace-original'))throw fail('同名替换恢复记录无效',409);
        this.apply(row,journal);
      }catch(error){this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run((restoring?'覆盖撤回恢复未完成：':'确认替换恢复未完成：')+clean(error),row.id);}
    }
    for(const row of this.store.db.prepare("SELECT * FROM processing_sources WHERE status='approved' AND archive_done=0").all()){
      try{this.archiveSource(row);}catch(error){this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run('余图归档未完成：'+clean(error),row.id);}
    }
  }
  assetBytes(asset) {
    const bytes=readRegular(this.store.assetPath(asset),40*1024*1024);
    const domain=asset.storage_dir?`${asset.folder}\0${process.platform==='win32'?asset.storage_dir.toLowerCase():asset.storage_dir}\0`:asset.folder;
    if(hash(Buffer.concat([Buffer.from(domain),bytes]))!==asset.id)throw fail('候选图片内容已变化，请重新核对后再确认',409);
    return bytes;
  }
  async reviewAll(id,{acknowledge=false}={}) {
    if(acknowledge!==true)throw fail('批量覆盖前请确认已核对候选图、原图库和备份位置',422);
    const summary={approved:0,skipped:0,errors:[],skippedSources:[]};this.busy++;
    try{
      for(const source of this.batch(id).sources){
        if(source.status==='approved'){
          try{this.archiveSource(this.row(source.id));}catch(error){summary.errors.push({sourceId:source.id,relativePath:source.relativePath,error:userErrorMessage(clean(error))});}
          summary.skipped++;continue;
        }
        if(source.status!=='pending'){summary.skipped++;continue;}
        if(this.sourceInUse(this.row(source.id))){summary.skipped++;summary.skippedSources.push({sourceId:source.id,relativePath:source.relativePath,reason:'原图相关任务仍在排队或运行，本次未覆盖'});continue;}
        const candidates=source.candidates.filter(candidate=>!candidate.excluded);
        if(!candidates.length){summary.skipped++;continue;}
        const selected=candidates.find(candidate=>candidate.asset.id===source.selectedAssetId)||candidates[Math.floor(Math.random()*candidates.length)];
        try{
          await this.review(source.id,{action:'approve',assetId:selected.asset.id,expectedRevision:source.revision});summary.approved++;
        }catch(error){summary.errors.push({sourceId:source.id,relativePath:source.relativePath,error:userErrorMessage(clean(error))});}
        await yieldTurn();
      }
      return {...this.batch(id),reviewSummary:summary};
    }finally{this.busy--;}
  }
  archiveSource(row) {
    const journal=row.apply_json?JSON.parse(row.apply_json):null;
    if(journal?.version===2){this.results.cleanup(row,journal);this.store.db.prepare("UPDATE processing_sources SET archive_done=1,error='' WHERE id=? AND status='approved'").run(row.id);return;}
    const source=this.source(row),remaining=source.candidates.filter(candidate=>candidate.asset.id!==source.selectedAssetId);
    if(remaining.length){
      const directory=join(this.pendingDir,source.id);mkdirSync(directory,{recursive:true});
      if(!inside(this.pendingDir,realpathSync(directory)))throw fail('待审核目录位置异常',500);
      for(const candidate of remaining){
        const bytes=this.assetBytes(candidate.asset),file=join(directory,`${candidate.asset.id}.${candidate.asset.ext}`);
        if(existsSync(file)){
          const current=readRegular(file,40*1024*1024,true);
          if(!current.equals(bytes)){
            if(current.length<bytes.length&&bytes.subarray(0,current.length).equals(current))durableWrite(file,bytes);
            else throw fail('待审核余图内容已变化，归档已停止，请核对结果',409);
          }
        }else durableWrite(file,bytes,true);
      }
    }
    this.store.db.prepare("UPDATE processing_sources SET archive_done=1,error='' WHERE id=? AND status='approved'").run(row.id);
  }
  completeArchive(row){
    try{this.archiveSource(row);return true;}catch(error){this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run('原图已覆盖，结果清理待完成：'+clean(error),row.id);return false;}
  }
  async syncResults(id){
    this.batch(id);const rows=this.store.db.prepare('SELECT * FROM processing_sources WHERE batch_id=? ORDER BY rowid').all(id),errors=[];this.busy++;
    try{for(const row of rows){try{if(row.status==='pending')this.results.publishSource(row);else if(row.status==='approved'&&!row.archive_done&&!this.completeArchive(row))throw fail(this.row(row.id).error,409);}catch(error){if(row.status==='pending')this.results.report(row,error);errors.push({sourceId:row.id,error:userErrorMessage(clean(error))});}await yieldTurn();}return {...this.batch(id),syncSummary:{errors}};}finally{this.busy--;}
  }
  async resultDirectories({batchId,sourceDir,fileNameFilter=''}={}){
    if(batchId){this.batch(batchId);return this.store.db.prepare('SELECT * FROM processing_sources WHERE batch_id=? ORDER BY rowid').all(batchId).reduce((list,row)=>{const directory=this.results.prepare(row.source_path,this.results.root(row));if(!list.includes(directory))list.push(directory);return list;},[]);}
    const scan=await this.scan({sourceDir,fileNameFilter});for(const file of scan.files)this.results.prepare(file.path,scan.sourceDir);return scan.outputDirs;
  }
}
