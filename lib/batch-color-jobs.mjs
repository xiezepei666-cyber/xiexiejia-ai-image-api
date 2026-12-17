import { fail, outputAssetAt, outputIndexAt } from './store.mjs';
import { recoverBatchColor } from './batch-color-recovery.mjs';
import { limitOutputImage } from './output-image-limit.mjs';
import { userErrorMessage } from '../public/error-messages.mjs';

const VERSION=1,ACTIVE=new Set(['pending','running']),TERMINAL=new Set(['succeeded','skipped','failed','canceled']);
const clean=value=>String(value?.message||value||'本地保色校正失败').slice(0,650);
const time=()=>new Date().toISOString();
const keyOf=candidate=>`${candidate.taskId}:${candidate.index}:${candidate.asset.id}`;

export function readColorRecords(row){
  const value=JSON.parse(row.color_recovery||'{}');
  if(!value||typeof value!=='object'||Array.isArray(value))throw fail('保色校正记录无效，请检查任务数据',422);
  return value;
}
export function colorRecoverySummary(row,{enabled=false}={}){
  const records=Object.entries(readColorRecords(row)).filter(([,value])=>!value.internal).map(([key,value])=>({key,...value,reason:userErrorMessage(value.reason)}));
  const priority=['running','pending','failed','canceled','succeeded','skipped'];
  const status=priority.find(value=>records.some(record=>record.status===value))||'none';
  return {enabled:enabled||records.length>0,status,reason:[...records].reverse().find(record=>record.status===status)?.reason||'',records};
}

// This is bounded local image work after an output is committed. It never
// creates, retries, reprices, or changes a generation task.
export class BatchColorJobs {
  constructor(processing,{recoverColor=recoverBatchColor}={}){
    this.processing=processing;this.store=processing.store;this.recoverColor=recoverColor;
    this.pending=new Map();this.deferred=new Map();this.enabledBatches=new Map();this.running=null;this.draining=null;
  }
  get active(){return Boolean(this.draining||this.running||this.pending.size);}
  sourceBusy(row){return Object.values(readColorRecords(row)).some(record=>ACTIVE.has(record.status));}
  enabled(row){if(!this.enabledBatches.has(row.batch_id))this.enabledBatches.set(row.batch_id,JSON.parse(this.store.db.prepare('SELECT config FROM processing_batches WHERE id=?').get(row.batch_id).config).colorRecovery==='source-v1');return this.enabledBatches.get(row.batch_id);}
  saveRecord(sourceId,key,record){
    const row=this.processing.row(sourceId),records=readColorRecords(row);records[key]=record;
    this.store.db.prepare('UPDATE processing_sources SET color_recovery=? WHERE id=?').run(JSON.stringify(records),sourceId);
  }
  defer(token){
    if(!this.deferred.has(token)){let resolve;const promise=new Promise(done=>resolve=done);this.deferred.set(token,{promise,resolve});}
    return this.deferred.get(token).promise;
  }
  settle(token,record){const deferred=this.deferred.get(token);this.deferred.delete(token);deferred?.resolve(record);}
  enqueue(row,candidate,{retry=false}={}){
    const key=keyOf(candidate),token=`${row.id}:${key}`,records=readColorRecords(row),previous=records[key];
    if(previous&&TERMINAL.has(previous.status)&&!(retry&&['failed','canceled'].includes(previous.status)))return {key,promise:Promise.resolve(previous)};
    if(row.status!=='pending')throw fail('只有待审原图可以进行保色校正',409);
    if(!previous||!ACTIVE.has(previous.status))this.saveRecord(row.id,key,{version:VERSION,taskId:candidate.taskId,index:candidate.index,baseAssetId:candidate.asset.id,status:'pending',created:previous?.created||time(),updated:time(),reason:''});
    const promise=this.defer(token);
    if(this.running?.token!==token&&!this.pending.has(token))this.pending.set(token,{token,key,sourceId:row.id});
    this.kick();return {key,promise};
  }
  output(taskId,index){
    const row=this.processing.results.sourceForTask(taskId);if(!row||row.status!=='pending'||!this.enabled(row)||readColorRecords(row).__autoCanceled)return;
    const task=this.store.task(taskId),assetId=outputAssetAt(task,index);if(!assetId)return;
    this.enqueue(row,{asset:this.store.asset(assetId),taskId,index});
  }
  kick(){
    if(this.draining)return;
    this.draining=Promise.resolve().then(async()=>{
      while(this.pending.size){const [token,job]=this.pending.entries().next().value;this.pending.delete(token);await this.run(job);}
    }).finally(()=>{this.draining=null;if(this.pending.size)this.kick();});
    // run() records individual failures, so lifecycle observation never rejects.
    this.draining.catch(()=>{});
  }
  canonicalBase(row,assetId){
    const source=this.processing.source(row),seen=new Set();
    let base=source.candidates.find(candidate=>candidate.asset.id===assetId&&!candidate.excluded);
    if(!base)throw fail('请选择属于此原图且未移出的候选图',422);
    while(base.edited){
      if(seen.has(base.asset.id))throw fail('候选来源记录无效',422);seen.add(base.asset.id);
      base=source.candidates.find(candidate=>candidate.asset.id===base.baseAssetId&&!candidate.excluded);
      if(!base)throw fail('原始 AI 候选已移出，不能继续叠加校色',422);
    }
    return base;
  }
  async request(sourceId,{baseAssetId,expectedRevision}={}){
    const row=this.processing.row(sourceId);if(row.status!=='pending')throw fail('只有待审原图可以进行保色校正',409);
    const base=this.canonicalBase(row,baseAssetId||row.selected_asset_id),key=keyOf(base),previous=readColorRecords(row)[key];
    // A lost successful response may be replayed with its former revision.
    if(previous&&['succeeded','skipped'].includes(previous.status))return this.processing.batch(row.batch_id);
    if(!Number.isInteger(expectedRevision)||expectedRevision!==row.revision)throw fail('审图记录已更新，请刷新后再操作',409);
    if(this.processing.locks.has(sourceId)&&!ACTIVE.has(previous?.status)||this.sourceBusy(row)&&!ACTIVE.has(previous?.status))throw fail('此原图正在保色校正，请稍后再操作',409);
    await this.enqueue(row,base,{retry:true}).promise;return this.processing.batch(row.batch_id);
  }
  validateJob(job,{revision}={}){
    const row=this.processing.row(job.sourceId),record=readColorRecords(row)[job.key];
    if(row.status!=='pending'||record?.status!=='running'||record.cancelRequested)throw fail('保色校正已停止，原候选保留',409);
    if(revision!==undefined&&row.revision!==revision)throw fail('审图记录已变化，已保留原候选',409);
    const task=this.store.task(record.taskId);
    if(outputAssetAt(task,record.index)!==record.baseAssetId||JSON.parse(row.excluded_asset_ids||'[]').includes(record.baseAssetId))throw fail('校色来源已变化，已保留原候选',409);
    this.processing.assertSource(row);
    return {row,record,base:{asset:this.store.asset(record.baseAssetId),taskId:record.taskId,index:record.index}};
  }
  async run(job){
    let row,record,locked=false;const controller=new AbortController(),begin=performance.now();
    this.running={...job,controller};
    try{
      row=this.processing.row(job.sourceId);record=readColorRecords(row)[job.key];
      if(!record||record.status!=='pending')return;
      if(row.status!=='pending'||this.processing.locks.has(row.id))throw fail('此原图正在审图处理，原候选保留',409);
      this.processing.locks.add(row.id);locked=true;
      record={...record,status:'running',updated:time(),reason:''};this.saveRecord(row.id,job.key,record);
      const initial=this.validateJob(job),revision=initial.row.revision;
      const source=this.processing.assetBytes(this.store.asset(row.source_asset_id)),candidate=this.processing.assetBytes(initial.base.asset);
      const result=await this.recoverColor(source,candidate,{signal:controller.signal});
      if(controller.signal.aborted)throw controller.signal.reason;
      const fresh=this.validateJob(job,{revision});
      const metrics={...result?.metrics,totalMs:Math.round(performance.now()-begin)};
      if(result?.status==='skipped'){
        this.saveRecord(row.id,job.key,{...fresh.record,status:'skipped',reason:clean(result.reason||'颜色或构图条件不适合自动校正，原候选保留'),metrics,updated:time()});return;
      }
      if(result?.status!=='corrected'||!Buffer.isBuffer(result.bytes)||!result.bytes.length)throw fail('本地校色未返回有效图片',422);
      const maxBytes=this.store.task(initial.base.taskId).request.outputMaxBytes;
      const bytes=maxBytes&&result.bytes.length>maxBytes?await limitOutputImage(result.bytes,maxBytes,{signal:controller.signal}):result.bytes;
      const asset=await this.store.saveImageAsync(bytes,`${initial.base.asset.name}-保色校正`,'outputs',{outputDir:this.processing.outputDir});
      if(controller.signal.aborted)throw controller.signal.reason;
      this.validateJob(job,{revision});
      this.store.transaction(()=>{
        const current=this.validateJob(job,{revision}),records=readColorRecords(current.row);
        records[job.key]={...current.record,status:'succeeded',assetId:asset.id,reason:'',metrics,updated:time()};
        this.processing.appendEditedCandidate(current.row,current.base,asset,{kind:'color-recovery-v1',metrics,automatic:true,colorRecords:records});
      });
      try{this.processing.results.publishSource(this.processing.row(row.id));}catch(error){this.processing.results.report(this.processing.row(row.id),error);}
    }catch(error){
      try{
        const current=this.processing.row(job.sourceId),previous=readColorRecords(current)[job.key];
        if(previous&&ACTIVE.has(previous.status))this.saveRecord(job.sourceId,job.key,{...previous,status:controller.signal.aborted||previous.cancelRequested?'canceled':'failed',reason:controller.signal.aborted?'本地校色已取消，原候选保留':clean(error),metrics:{...previous.metrics,totalMs:Math.round(performance.now()-begin)},updated:time()});
      }catch{/* The owning process is already handling the database failure. */}
    }finally{
      if(locked)this.processing.locks.delete(job.sourceId);this.running=null;
      let result;try{result=readColorRecords(this.processing.row(job.sourceId))[job.key];}catch{}
      this.settle(job.token,result);
    }
  }
  cancelBatch(batchId,{afterCurrent=false}={}){
    for(const row of this.store.db.prepare('SELECT * FROM processing_sources WHERE batch_id=?').all(batchId)){
      const records=readColorRecords(row);if(!this.enabled(row)&&!Object.keys(records).length)continue;let changed=true;
      records.__autoCanceled={version:VERSION,status:'canceled',internal:true,reason:'此批本地校色已停止自动排队',updated:time()};
      for(const [key,record]of Object.entries(records)){
        if(!ACTIVE.has(record.status))continue;
        const token=`${row.id}:${key}`;
        if(this.running?.token===token){if(afterCurrent)continue;records[key]={...record,cancelRequested:true,reason:'正在停止本地校色',updated:time()};this.running.controller.abort(new Error('用户取消本地校色'));}
        else {records[key]={...record,status:'canceled',reason:'本地校色已取消，原候选保留',updated:time()};this.pending.delete(token);this.settle(token,records[key]);}
        changed=true;
      }
      if(changed)this.store.db.prepare('UPDATE processing_sources SET color_recovery=? WHERE id=?').run(JSON.stringify(records),row.id);
    }
  }
  recover(){
    const rows=this.store.db.prepare("SELECT s.* FROM processing_sources s JOIN processing_batches b ON b.id=s.batch_id WHERE s.color_recovery!='{}' OR json_extract(b.config,'$.colorRecovery')='source-v1'").all();
    for(const original of rows){
      const records=readColorRecords(original);let changed=false;
      for(const [key,record]of Object.entries(records)){
        if(!ACTIVE.has(record.status))continue;
        records[key]={...record,status:original.status!=='pending'||record.cancelRequested?'canceled':'pending',reason:original.status!=='pending'||record.cancelRequested?'本地校色已取消，原候选保留':'',updated:time()};changed=true;
      }
      if(changed)this.store.db.prepare('UPDATE processing_sources SET color_recovery=? WHERE id=?').run(JSON.stringify(records),original.id);
      const row=this.processing.row(original.id);if(row.status!=='pending')continue;
      const enabled=this.enabled(row),existing=readColorRecords(row);
      for(const taskId of JSON.parse(row.task_ids)){
        const task=this.store.task(taskId);
        for(const [position,id]of task.outputs.entries()){
          const index=outputIndexAt(task,position);
          const candidate={asset:this.store.asset(id),taskId,index},record=existing[keyOf(candidate)];
          if(record?.status==='pending'||enabled&&!existing.__autoCanceled&&!record&&task.status!=='canceled')this.enqueue(this.processing.row(row.id),candidate);
        }
      }
    }
  }
}
