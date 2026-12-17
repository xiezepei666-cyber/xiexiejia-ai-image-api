import {randomUUID} from 'node:crypto';
import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import {stat,unlink} from 'node:fs/promises';
import {basename,dirname,extname} from 'node:path';
import {setImmediate as yieldTurn,setTimeout as delay} from 'node:timers/promises';
import {hashRegular,imageNameFilter,localDirectory,readRegular} from './batch-processing.mjs';
import {convertStagedBitmap} from './batch-image-format.mjs';
import {readUploadFile,withStagedUpload} from './image-upload.mjs';
import {batchRetryLimit,fail,hash,isPendingOutputSave} from './store.mjs';
import {WatermarkResults,watermarkDirectoryIdentity} from './watermark-results.mjs';
import {DEFAULT_WATERMARK_PROMPT,LEGACY_WATERMARK_PROMPT,WATERMARK_RATIOS} from '../public/creation-prompt.mjs';
import {userErrorMessage} from '../public/error-messages.mjs';
import {MAX_UPLOAD_BYTES} from '../public/image-upload.mjs';

const MAX_WATERMARK_SOURCE_BYTES=100*1024*1024;
const kind="json_extract(b.config,'$.kind')='watermark'";
const terminalFailure=new Set(['failed','interrupted','canceled']);
const imageExtension=/^\.(?:png|jpe?g|webp|bmp)$/i;
const assetIdPattern=/^[a-f0-9]{64}$/;
const maxRules=99,maxKeywords=10,maxKeywordLength=64;
const nameKey=value=>value.normalize('NFC').toLowerCase();
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const errorText=error=>userErrorMessage(String(error?.message||error).slice(0,650));

function fileName(value) {
  if(typeof value!=='string')throw fail('请输入要处理的图片名称');
  const name=imageNameFilter(value);
  if(!name)throw fail('请输入要处理的图片名称');
  return name;
}

function normalizeRules(value) {
  if(value===undefined)return undefined;
  if(!Array.isArray(value)||!value.length||value.length>maxRules)throw fail(`请选择 1 至 ${maxRules} 张批量水印`,422);
  const ids=new Set();
  return value.map(rule=>{
    const {watermarkId,keywords}=rule||{};
    if(typeof watermarkId!=='string'||!assetIdPattern.test(watermarkId)||ids.has(watermarkId))throw fail('批量水印有无效或重复的图片',422);
    ids.add(watermarkId);
    if(!Array.isArray(keywords)||keywords.length>maxKeywords)throw fail(`每张水印最多设置 ${maxKeywords} 个关键词`,422);
    const seen=new Set(),cleaned=[];
    for(const item of keywords){
      const keyword=typeof item==='string'?item.trim().normalize('NFC'):'';
      if(!keyword||keyword.length>maxKeywordLength||/[\x00-\x1f\x7f\\/:*?"<>|]/.test(keyword))throw fail(`文件夹关键词须为 1 至 ${maxKeywordLength} 字，不能包含路径字符`,422);
      const key=nameKey(keyword);
      if(!seen.has(key)){seen.add(key);cleaned.push(keyword);}
    }
    if(value.length>1&&!cleaned.length)throw fail('使用多张批量水印时，每张都需要配置文件夹关键词',422);
    return {watermarkId,keywords:cleaned};
  });
}

function assignWatermarks(files,rules) {
  const normalized=rules.map(({watermarkId,keywords})=>({watermarkId,keywords:keywords.map(nameKey)}));
  const byFolder=new Map([['.',[]]]),global=normalized[0].keywords.length?null:[normalized[0].watermarkId];
  function matches(folder) {
    if(global)return global;
    if(byFolder.has(folder))return byFolder.get(folder);
    const name=nameKey(basename(folder));
    const current=normalized.filter(({keywords})=>keywords.some(keyword=>name.includes(keyword))).map(rule=>rule.watermarkId);
    const result=current.length?current:matches(dirname(folder));
    byFolder.set(folder,result);return result;
  }
  const matched=[],unmatched=[],conflicts=[],counts=new Map();
  for(const file of files){
    const {relativePath}=file,watermarkIds=matches(dirname(relativePath));
    if(!watermarkIds.length)unmatched.push({relativePath});
    else if(watermarkIds.length>1)conflicts.push({relativePath,watermarkIds});
    else{
      const [watermarkId]=watermarkIds;
      matched.push({...file,watermarkId});counts.set(watermarkId,(counts.get(watermarkId)||0)+1);
    }
  }
  const assignments=rules.filter(rule=>counts.has(rule.watermarkId)).map(({watermarkId})=>({watermarkId,count:counts.get(watermarkId)}));
  return {files:matched,total:matched.length,assignments,unmatched,conflicts};
}

function watermarkFileStamp(file) {
  const info=lstatSync(file,{bigint:true});
  if(!info.isFile())throw fail('水印文件不可用',422);
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.birthtimeNs}`;
}

async function saveSourceAsset(store,file) {
  const bitmap=extname(file.path).toLowerCase()==='.bmp',name=basename(file.path);
  if(file.size<=MAX_UPLOAD_BYTES&&!bitmap){
    const bytes=readRegular(file.path,MAX_UPLOAD_BYTES);
    if(hash(bytes)!==file.sourceHash)throw fail('原图已变化，请重新扫描',409);
    return store.saveImageAsync(bytes,name);
  }
  return withStagedUpload(file.path,file.size,async staged=>{
    if(hashRegular(staged,MAX_WATERMARK_SOURCE_BYTES).sourceHash!==file.sourceHash)throw fail('原图已变化，请重新扫描',409);
    if(!bitmap)return store.saveImageAsync(await readUploadFile(staged,file.size),name);
    const converted=staged+'.png';
    try{
      await convertStagedBitmap(staged,converted);
      return await store.saveImageAsync(await readUploadFile(converted,(await stat(converted)).size),name);
    }finally{await unlink(converted).catch(()=>{});}
  });
}

function retryItem(task,checkpoint) {
  if(!terminalFailure.has(task.status)||task.outputs.length||task.superseded_by||isPendingOutputSave(checkpoint))return null;
  return {task,checkpoint};
}

function retryToken(items) {
  if(!items.length)return null;
  return hash(JSON.stringify(items.map(({task,checkpoint})=>[
    task.id,task.status,task.attempts,task.updated,task.started,task.elapsed_ms,
    checkpoint?[checkpoint.created,checkpoint.resume_only,checkpoint.url]:null,
  ])));
}

export class WatermarkBatches {
  constructor(store,queue,processing) {
    this.store=store;this.queue=queue;this.processing=processing;this.busy=0;this.starts=new Map();
    this.results=new WatermarkResults(store,{sourceDirectory:value=>processing.sourceDirectory(value)});
    queue.onOutput?.((id,index)=>{if(index===0)this.output(id);});
  }
  get active(){return this.busy>0;}
  async idle(){while(this.active)await delay(10);}
  async scanInputs({sourceDir,fileName:name,watermarkRules}) {
    const withExtension=imageExtension.test(extname(name)),key=nameKey(name);
    const matchFile=value=>nameKey(withExtension?value:basename(value,extname(value)))===key;
    const scanned=await this.processing.scan({sourceDir},{matchFile,maxInputBytes:MAX_WATERMARK_SOURCE_BYTES});
    const scan=watermarkRules?{...scanned,...assignWatermarks(scanned.files,watermarkRules)}:scanned;
    const directories=new Map();
    for(const file of scan.files){
      const folder=dirname(file.path);
      if(!directories.has(folder))directories.set(folder,watermarkDirectoryIdentity(folder));
      file.directoryIdentity=directories.get(folder);
    }
    const signatures=scan.files.map(file=>[file.relativePath,file.sourceHash,file.directoryIdentity,...(watermarkRules?[file.watermarkId]:[])]);
    const scanToken=hash(JSON.stringify([scan.sourceDir,key,signatures,...(watermarkRules?[watermarkRules,scan.unmatched,scan.conflicts]:[])]));
    return {...scan,fileName:name,scanToken};
  }
  async scan(input) {
    const watermarkRules=normalizeRules(input?.watermarkRules);
    const {sourceDir,files,skipped,total,scanToken,fileName:name,assignments,unmatched,conflicts}=await this.scanInputs({sourceDir:localDirectory(input?.sourceDir),fileName:fileName(input?.fileName),watermarkRules});
    return {sourceDir,fileName:name,files:files.map(({relativePath,size,watermarkId})=>({relativePath,size,...(watermarkId?{watermarkId}:{})})),skipped,total,scanToken,
      ...(watermarkRules?{assignments,unmatched,conflicts}:{})};
  }
  config(input) {
    const {watermarkId,profileId,quality='auto',resolution='1K',prompt='',scanToken,creationPrompt}=input||{};
    const watermarkRules=normalizeRules(input?.watermarkRules);
    if(watermarkRules&&watermarkId!==undefined)throw fail('请提交本批水印规则或单张水印',422);
    if(!watermarkRules&&(typeof watermarkId!=='string'||!assetIdPattern.test(watermarkId)))throw fail('请先选择水印图');
    if(typeof profileId!=='string'||!profileId)throw fail('请选择生图接口');
    if(typeof prompt!=='string'||prompt.length>6000)throw fail('补充描述须在 6000 字以内');
    if(typeof quality!=='string'||typeof resolution!=='string'||quality.length>30||resolution.length>30)throw fail('生图参数无效');
    if(typeof scanToken!=='string'||!/^[a-f0-9]{64}$/.test(scanToken))throw fail('请先扫描并核对匹配图片',422);
    const ratios=input.ratios??WATERMARK_RATIOS;
    if(!Array.isArray(ratios)||!ratios.length||new Set(ratios).size!==ratios.length||ratios.some(ratio=>!WATERMARK_RATIOS.includes(ratio)))throw fail('请至少选择一个有效的出图比例',422);
    const autoRetries=batchRetryLimit(input.autoRetries);
    // Preserve the submission digest of batches created before this option existed.
    return {kind:'watermark',sourceDir:localDirectory(input.sourceDir),fileName:fileName(input.fileName),...(watermarkRules?{watermarkRules}:{watermarkId}),profileId,quality,resolution,prompt:prompt.trim(),ratios:WATERMARK_RATIOS.filter(ratio=>ratios.includes(ratio)),scanToken,...(creationPrompt===undefined?{}:{creationPrompt}),...(autoRetries?{autoRetries}:{})};
  }
  validateWatermark(id) {
    try{
      const asset=this.store.asset(id),file=this.store.assetPath(asset),stamp=watermarkFileStamp(file);
      this.processing.assetBytes(asset);
      if(stamp!==watermarkFileStamp(file))throw fail('水印图发生变化',422);
      return {file,stamp};
    }
    catch{throw fail('水印图已缺失或发生变化，请重新选择可用的水印图',422);}
  }
  assertAvailable(path) {
    const unavailable=this.store.db.prepare(`SELECT 1 FROM processing_sources s JOIN processing_batches b ON b.id=s.batch_id WHERE s.source_path=? AND (
      s.status='applying' OR (${kind} AND EXISTS(SELECT 1 FROM json_each(s.task_ids) link JOIN tasks t ON t.id=link.value WHERE
        t.status IN ('queued','running') OR (t.status IN ('failed','interrupted','canceled') AND t.attempts>0 AND json_array_length(t.outputs)=0)
        OR json_extract(s.apply_json,'$.files."'||t.id||'".review')='deleting'
        OR (json_array_length(t.outputs)>0 AND json_extract(s.apply_json,'$.files."'||t.id||'".status') IS NOT 'saved')))) LIMIT 1`).get(path);
    if(unavailable)throw fail('此原图有正在运行、待核对或待补保存的任务，请先处理已有批次',409);
  }
  async start(input) {
    const requestId=input?.requestId;
    if(typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId))throw fail('缺少有效的批次提交标识');
    const config=this.config(input),digest=hash(JSON.stringify(config)),pending=this.starts.get(requestId);
    if(pending){if(pending.digest!==digest)throw fail('同一批次提交标识不能用于不同参数',409);return pending.promise;}
    const previous=this.store.db.prepare('SELECT id,request_hash FROM processing_batches WHERE request_id=?').get(requestId);
    if(previous){if(previous.request_hash!==digest)throw fail('同一批次提交标识不能用于不同参数',409);return this.batch(previous.id);}
    if(this.processing.settings().taskList.some(item=>item.id===requestId))throw fail('同一批次提交标识不能用于不同任务',409);
    this.busy++;
    const promise=this.create(config,requestId,digest).finally(()=>{this.starts.delete(requestId);this.busy--;});
    this.starts.set(requestId,{digest,promise});return promise;
  }
  async create(config,requestId,digest) {
    const {watermarkId,watermarkRules,profileId,quality,resolution,prompt,ratios,creationPrompt}=config;
    const input={mode:'watermark',profileId,quality,resolution,prompt,ratios,creationPrompt};
    if(!this.store.settings(profileId).hasKey)throw fail('请先给所选接口配置 API Key',422);
    const scan=await this.scanInputs(config);
    if(scan.scanToken!==config.scanToken)throw fail('匹配图片已变化，请重新扫描并核对',409);
    if(scan.conflicts?.length)throw fail('有文件夹同时命中多张水印，请调整规则并重新扫描',422);
    if(!scan.total)throw fail(watermarkRules?'没有找到同时符合图片名称和水印规则的原图':'没有找到匹配名称的可处理图片',422);
    const used=watermarkRules?scan.assignments.map(assignment=>assignment.watermarkId):[watermarkId],watermarkSnapshots=[];
    for(const id of used){watermarkSnapshots.push(this.validateWatermark(id));await yieldTurn();}
    this.store.validateRequest({...input,watermarkId:used[0],garmentId:used[0]});
    const planned=new Array(scan.total),folders=new Set();let cursor=0,failure;
    const prepare=async()=>{while(!failure&&cursor<scan.files.length){
      const index=cursor++,file=scan.files[index];
      try{
        this.assertAvailable(file.path);
        const folder=dirname(file.path);
        if(!folders.has(folder)){accessSync(folder,constants.W_OK);folders.add(folder);}
        const asset=await saveSourceAsset(this.store,file);
        planned[index]={file,asset};
      }catch(error){failure??=fail(`${file.relativePath}：${errorText(error)}`,error.status||422);}
      await yieldTurn();
    }};
    await Promise.all(Array.from({length:Math.min(2,scan.total)},prepare));
    if(failure)throw failure;
    const id=randomUUID(),created=new Date().toISOString(),outputDir=this.processing.outputDir;
    const {scanToken,...snapshot}=config;snapshot.sourceDir=scan.sourceDir;
    this.store.transaction(()=>{
      for(const {file,stamp} of watermarkSnapshots){
        try{if(watermarkFileStamp(file)!==stamp)throw fail('水印图发生变化',422);}
        catch{throw fail('水印图已缺失或发生变化，请重新选择可用的水印图',422);}
      }
      for(const {file} of planned){
        this.assertAvailable(file.path);
        if(!samePath(realpathSync(file.path),file.path)||watermarkDirectoryIdentity(dirname(file.path))!==file.directoryIdentity||hashRegular(file.path,MAX_WATERMARK_SOURCE_BYTES).sourceHash!==file.sourceHash)throw fail('扫描后原图已变化，请重新扫描',409);
      }
      this.store.db.prepare('INSERT INTO processing_batches(id,request_id,request_hash,config,created) VALUES(?,?,?,?,?)').run(id,requestId,digest,JSON.stringify(snapshot),created);
      for(const {file,asset} of planned){
        const sourceId=randomUUID(),tasks=this.store.createTasks({...input,watermarkId:file.watermarkId??watermarkId,garmentId:asset.id},`watermark_${sourceId}`,{outputDir,withinTransaction:true,batchAutoRetries:config.autoRetries});
        const journal={mode:'watermark-results',directoryIdentity:file.directoryIdentity,files:{}};
        this.store.db.prepare('INSERT INTO processing_sources(id,batch_id,source_path,relative_path,source_hash,source_asset_id,task_ids,apply_json) VALUES(?,?,?,?,?,?,?,?)').run(sourceId,id,file.path,file.relativePath,file.sourceHash,asset.id,JSON.stringify(tasks.map(task=>task.id)),JSON.stringify(journal));
      }
    },{taskOutputDir:outputDir});
    this.processing.dashboard.begin(id);this.queue.pump();return this.batch(id);
  }
  list() {
    const batches=this.store.db.prepare(`SELECT b.id,b.request_id AS requestId,b.created,json_extract(b.config,'$.sourceDir') AS sourceDir,json_extract(b.config,'$.fileName') AS fileName,
      (SELECT count(*) FROM processing_sources s WHERE s.batch_id=b.id) AS sourceCount FROM processing_batches b WHERE ${kind} ORDER BY b.created DESC,b.rowid DESC`).all();
    return {batches:batches.map(({id,requestId,created,sourceDir,fileName,sourceCount})=>({id,requestId,created,config:{sourceDir,fileName},sourceCount}))};
  }
  record(id) {
    const row=this.store.db.prepare(`SELECT * FROM processing_batches b WHERE id=? AND ${kind}`).get(id);
    if(!row)throw fail('批量水印记录不存在',404);
    return {id:row.id,requestId:row.request_id,created:row.created,config:JSON.parse(row.config)};
  }
  sourceRows(id) {return this.store.db.prepare('SELECT * FROM processing_sources WHERE batch_id=? ORDER BY rowid').all(id);}
  batch(id,{includeDashboard=false}={}) {
    const batch=this.record(id),stats={queued:0,running:0,succeeded:0,failed:0,interrupted:0,canceled:0,saved:0,saveFailed:0,planned:0,approved:0,deleted:0};
    const retryItems=[],watermarkNames=new Map(),requests=[];
    const sources=this.sourceRows(id).map(row=>{
      const history=JSON.parse(row.task_ids).map(id=>this.store.task(id));
      if(includeDashboard)for(const task of history){
        const {provider,ratio,resolution,batchAutoRetries=0}=task.request;
        requests.push({id:task.id,relativePath:row.relative_path,ratio,resolution,autoRetries:batchAutoRetries,
          provider:provider?.profileName||'原有接口',model:provider?.model||'',status:task.status,attempts:task.attempts,
          elapsedMs:task.elapsed_ms,superseded:Boolean(task.superseded_by),error:errorText(task.error)});
      }
      const tasks=history.filter(task=>!task.superseded_by).map(task=>{
        const result=this.results.status(row,task),checkpoint=this.store.imageDownload(task.id,task.outputs.length);
        const item=retryItem(task,checkpoint);if(item)retryItems.push(item);
        if(Object.hasOwn(stats,task.status))stats[task.status]++;
        if(result.status==='saved')stats.saved++;
        if(result.status==='failed')stats.saveFailed++;
        if(result.review==='approved')stats.approved++;
        if(result.review==='deleted')stats.deleted++;
        stats.planned++;
        return {...task,...(result.review==='deleted'?{outputs:[]}:{}),error:errorText(task.error),hasPendingDownload:Boolean(checkpoint),hasPendingSave:isPendingOutputSave(checkpoint),result};
      }).sort((a,b)=>WATERMARK_RATIOS.indexOf(a.request.ratio)-WATERMARK_RATIOS.indexOf(b.request.ratio));
      const watermarkId=tasks[0]?.request.watermarkId;
      if(watermarkId&&!watermarkNames.has(watermarkId)){
        try{watermarkNames.set(watermarkId,this.store.asset(watermarkId).name);}
        catch(error){if(error.status!==404)throw error;watermarkNames.set(watermarkId,null);}
      }
      const watermarkName=watermarkNames.get(watermarkId);
      return {id:row.id,relativePath:row.relative_path,path:row.source_path,originalId:row.source_asset_id,tasks,...(watermarkId?{watermarkId}:{}),...(watermarkName?{watermarkName}:{})};
    });
    const dashboard=includeDashboard?{...this.processing.dashboard.read([batch.config.profileId],id),requests}:null;
    return {...batch,sourceCount:sources.length,sources,stats,retryToken:retryToken(retryItems),balance:this.store.balance(),...(dashboard?{dashboard}:{})};
  }
  sourceForTask(id) {
    return this.store.db.prepare(`SELECT s.*,json_extract(b.config,'$.sourceDir') AS sourceDir FROM processing_sources s
      JOIN processing_batches b ON b.id=s.batch_id JOIN json_each(s.task_ids) link WHERE link.value=? AND ${kind} LIMIT 1`).get(id);
  }
  downloadDestination(task) {
    const row=this.sourceForTask(task.id);
    if(row&&(task.superseded_by||['deleted','deleting'].includes(this.results.status(row,task).review)))throw fail('此水印结果已被替换或删除',409);
    return row?this.results.destination(row,row.sourceDir):null;
  }
  review(id,{taskId,assetId,action}={}) {
    const {config:{sourceDir}}=this.record(id);
    if(typeof taskId!=='string'||!['approve','undo','regenerate','delete'].includes(action))throw fail('水印审图操作无效',422);
    const row=this.sourceForTask(taskId);
    if(row?.batch_id!==id)throw fail('此图片不属于当前批次',404);
    const task=this.store.task(taskId);
    if(task.superseded_by||['queued','running'].includes(task.status)||task.outputs.length!==1||task.outputs[0]!==assetId)throw fail('此图片状态已变化，请刷新后再审图',409);
    if(action==='regenerate'){
      if(!this.store.providerSettings(task.request.provider).hasKey)throw fail('请为任务原有接口配置 API Key 后再重新生成',422);
      this.validateWatermark(task.request.watermarkId);
      const {outputProviders,activeBackup,backupAttempts,imageBackupRoutes,retryImageBackupRoutes,...request}=task.request;
      const backups=this.store.imageBackupRoutes(request);
      if(backups.length)request.imageBackupRoutes=backups;
      if(!request.creationPrompt||request.creationPrompt===LEGACY_WATERMARK_PROMPT)request.creationPrompt=DEFAULT_WATERMARK_PROMPT;
      this.store.transaction(()=>{
        const successorId=randomUUID(),now=new Date().toISOString();
        this.results.prepareReplacement(row,sourceDir,task,successorId);
        this.store.db.prepare('INSERT INTO tasks(id,batch_id,mode,status,request,created,updated) VALUES(?,?,?,?,?,?,?)')
          .run(successorId,task.batch_id,task.mode,'queued',JSON.stringify(request),now,now);
        this.store.db.prepare('UPDATE tasks SET superseded_by=? WHERE id=?').run(successorId,taskId);
        this.store.db.prepare('UPDATE processing_sources SET task_ids=? WHERE id=?').run(JSON.stringify([...JSON.parse(row.task_ids),successorId]),row.id);
      });
      this.processing.dashboard.begin(id);this.queue.pump();
    }else this.results.changeReview(row,sourceDir,task,action);
    return this.batch(id);
  }
  output(id) {
    const task=this.store.task(id);
    if(task.mode!=='watermark')return;
    const row=this.sourceForTask(id);
    if(row)this.results.publish(row,row.sourceDir,task);
  }
  async publishStored(rows,{onlyUnfinished=false}={}) {
    this.busy++;
    try{
      await yieldTurn();
      for(const {id,task_ids,sourceDir} of rows){
        for(const taskId of JSON.parse(task_ids)){
          const task=this.store.task(taskId);
          if(!task.outputs.length||task.superseded_by)continue;
          const row=this.processing.row(id);
          if(!onlyUnfinished||this.results.status(row,task).status!=='saved')this.results.publish(row,sourceDir,task);
        }
        await yieldTurn();
      }
    }finally{this.busy--;}
  }
  recover() {
    const rows=this.store.db.prepare(`SELECT s.id,s.task_ids,json_extract(b.config,'$.sourceDir') AS sourceDir FROM processing_sources s
      JOIN processing_batches b ON b.id=s.batch_id WHERE ${kind} AND EXISTS(SELECT 1 FROM json_each(s.task_ids) link JOIN tasks t ON t.id=link.value
        WHERE t.superseded_by IS NULL AND json_array_length(t.outputs)>0 AND (json_extract(s.apply_json,'$.files."'||t.id||'".status') IS NOT 'saved'
          OR json_extract(s.apply_json,'$.files."'||t.id||'".review')='deleting'))`).all();
    if(rows.length)void this.publishStored(rows,{onlyUnfinished:true}).catch(()=>{});
  }
  async sync(id) {
    const {config:{sourceDir}}=this.record(id);
    const rows=this.sourceRows(id);
    await this.publishStored(rows.map(row=>({id:row.id,task_ids:row.task_ids,sourceDir})));
    for(const row of rows)for(const taskId of JSON.parse(row.task_ids)){
      const task=this.store.task(taskId);
      if(terminalFailure.has(task.status)&&this.store.pendingOutputSave(taskId,task.outputs.length))this.queue.retry(taskId,true,{downloadOnly:true});
    }
    return this.batch(id);
  }
  retry(id,input) {
    this.record(id);
    if(input?.acknowledge!==true)throw fail('补跑前请确认已核对上游计费与结果',422);
    const items=this.sourceRows(id).flatMap(row=>JSON.parse(row.task_ids).map(id=>{
      const task=this.store.task(id);
      return retryItem(task,this.store.imageDownload(id,task.outputs.length));
    })).filter(Boolean);
    if(!items.length)throw fail('本批没有需要补跑的图片',409);
    if(input.retryToken!==retryToken(items))throw fail('待补跑任务已变化，请刷新后重新确认',409);
    const missing=items.filter(item=>!item.checkpoint);
    const watermarkIds=new Set(missing.map(({task})=>task.request.watermarkId));
    for(const watermarkId of watermarkIds)this.validateWatermark(watermarkId);
    for(const {task} of missing)if(!this.store.providerSettings(task.request.provider).hasKey)throw fail('请为原有接口配置 API Key 后再补跑',422);
    this.processing.dashboard.begin(id);
    try{for(const {task} of items)this.queue.retry(task.id,true);}
    finally{this.processing.dashboard.settle(id);}
    return this.batch(id);
  }
}
