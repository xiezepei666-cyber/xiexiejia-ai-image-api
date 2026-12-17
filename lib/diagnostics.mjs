import { open, opendir, realpath } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';

const MAX_RECORDS=500;
const MAX_LOG_FILES=8;
const MAX_LOG_TAIL=256*1024;
const RETENTION_MS=14*24*60*60*1000;
const LOG_PREFIX='[image-timing] ';
const LOG_NAME=/^creation-studio-\d{8}-\d{6}-\d{3}\.out\.log$/;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const REQUEST_ID=/^req[_-][a-f0-9]{16,64}$/i;
const RAY_ID=/^[a-f0-9]{16}(?:-[a-z]{3})?$/i;
const DOMAIN=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const RETRY_PHASES=['prepare','request','receive','parse','download','save','commit'];
const FAILURE_CATEGORIES=['upstream_http','timeout','network','invalid_response','download','local'];
const OUTCOMES=['saved','failed','interrupted'];
const ENCODINGS=['identity','gzip','br','deflate','other'];
const MODES=['prompt','watermark','flat','change','model','series','free','group','volume','detail','scene'];
const TASK_STATUS=['queued','running','failed','interrupted','canceled','succeeded'];
const TIME_FIELDS=['providerWaitMs','prepareMs','headersMs','firstBodyMs','lastBodyMs','bodyEndMs','completionCheckMs','parseDecodeMs','downloadStartMs','downloadHeadersMs','downloadFirstMs','downloadLastMs','downloadEndMs','compressMs','saveMs','commitMs','totalMs','retryDelayMs'];
const BYTE_FIELDS=['contentLength','responseBytes','downloadContentLength','downloadBytes'];

function safeRecord(record){
  if(!record||typeof record!=='object'||typeof record.taskId!=='string'||!UUID.test(record.taskId)||!Number.isSafeInteger(record.index)||record.index<0||record.index>100||!OUTCOMES.includes(record.outcome))return null;
  const startedAt=record.startedAt;
  if(typeof startedAt!=='string'||startedAt.length!==24||!Number.isFinite(Date.parse(startedAt))||new Date(startedAt).toISOString()!==startedAt)return null;
  const result={taskId:record.taskId.toLowerCase(),index:record.index,startedAt,outcome:record.outcome};
  for(const name of TIME_FIELDS){
    const value=record[name];
    if(Number.isFinite(value)&&value>=0&&value<=24*60*60*1000)result[name]=value;
  }
  for(const name of BYTE_FIELDS){
    const value=record[name];
    if(Number.isSafeInteger(value)&&value>=0&&value<=1024*1024*1024)result[name]=value;
  }
  for(const name of ['httpStatus','downloadStatus']){
    const value=record[name];
    if(Number.isSafeInteger(value)&&value>=100&&value<=599)result[name]=value;
  }
  for(const name of ['attempt','downloadAttempts','retryLimit','retryNumber']){
    const value=record[name];
    if(Number.isSafeInteger(value)&&value>=0&&value<=100000)result[name]=value;
  }
  for(const name of ['fastComplete','downloadOnly','backup'])if(typeof record[name]==='boolean')result[name]=record[name];
  if(['openai','gemini','grok'].includes(record.protocol))result.protocol=record.protocol;
  for(const name of ['contentEncoding','downloadEncoding'])if(ENCODINGS.includes(record[name]))result[name]=record[name];
  if(RETRY_PHASES.includes(record.failurePhase))result.failurePhase=record.failurePhase;
  if(FAILURE_CATEGORIES.includes(record.failureCategory))result.failureCategory=record.failureCategory;
  const host=record.host;
  if(typeof host==='string'&&DOMAIN.test(host)&&!isIP(host)&&!/(?:sk-|bearer|api[_-]?key)/i.test(host))result.host=host.toLowerCase();
  const requestId=record.providerRequestId,gatewayId=record.gatewayId;
  if(typeof requestId==='string'&&(UUID.test(requestId)||REQUEST_ID.test(requestId)))result.providerRequestId=requestId;
  if(typeof gatewayId==='string'&&RAY_ID.test(gatewayId))result.gatewayId=gatewayId;
  return result;
}

async function readRecentLogs(logDirectory){
  if(!logDirectory)return [];
  let directory;
  const recentFiles=[];
  try{
    directory=await realpath(logDirectory);
    for await(const entry of await opendir(directory)){
      if(!entry.isFile()||!LOG_NAME.test(entry.name))continue;
      recentFiles.push(entry.name);
      recentFiles.sort();
      if(recentFiles.length>MAX_LOG_FILES)recentFiles.shift();
    }
  }catch{return [];}
  const records=[];
  for(const name of recentFiles.reverse()){
    let handle;
    try{
      const file=join(directory,name);
      if(await realpath(file)!==file)continue;
      handle=await open(file,'r');
      const info=await handle.stat();
      if(!info.isFile()||!info.size)continue;
      const tail=Buffer.alloc(Math.min(info.size,MAX_LOG_TAIL)),offset=info.size-tail.length;
      const {bytesRead}=await handle.read(tail,0,tail.length,offset);
      let contents=tail.toString('utf8',0,bytesRead);
      if(offset){
        const endOfPartialLine=contents.indexOf('\n');
        if(endOfPartialLine<0)continue;
        contents=contents.slice(endOfPartialLine+1);
      }
      for(const line of contents.split('\n')){
        if(!line.startsWith(LOG_PREFIX)||line.length>4096)continue;
        try{
          const record=safeRecord(JSON.parse(line.slice(LOG_PREFIX.length)));
          if(record)records.push(record);
        }catch{/* Ignore incomplete or unreadable log records. */}
      }
    }catch{/* Files can be moved or removed while the app is running. */}
    finally{if(handle)await handle.close().catch(()=>{});}
  }
  return records;
}

function failureGroup(record){
  switch(record.failureCategory){
    case 'timeout': case 'network': return 'connection_or_wait';
    case 'upstream_http': case 'invalid_response': case 'download': case 'local': return record.failureCategory;
    default:
      if(record.downloadStatus>=400)return 'download';
      if(record.httpStatus>=400)return 'upstream_http';
      if(record.saveMs!==undefined||(record.parseDecodeMs!==undefined&&record.downloadStartMs===undefined))return 'local';
      if(record.attempt>0&&record.prepareMs!==undefined&&record.httpStatus===undefined&&!record.downloadOnly)return 'connection_or_wait';
      return 'unknown';
  }
}

export function createDiagnostics({logDirectory,version}){
  const recent=[];
  let pendingExport;
  return {
    record(record){
      const safe=safeRecord(record);
      if(!safe)return;
      recent.push(safe);
      if(recent.length>MAX_RECORDS)recent.shift();
      return safe;
    },
    exportReport(db){
      return pendingExport??=(async()=>{
        const fromDisk=await readRecentLogs(logDirectory),now=Date.now(),unique=new Map();
        for(const record of [...fromDisk,...recent]){
          const timestamp=Date.parse(record.startedAt);
          if(timestamp<now-RETENTION_MS||timestamp>now+60*1000)continue;
          const identity=[record.taskId,record.index,record.startedAt,record.attempt,record.downloadOnly,record.retryNumber].join(':');
          unique.set(identity,record);
        }
        const candidates=[...unique.values()].sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
        // The launcher can share a log directory between workspaces. Export
        // only records whose task ID exists in the current workspace.
        const findTask=db.prepare("SELECT mode,status,json_extract(request,'$.resolution') AS resolution,json_extract(request,'$.provider.imageProtocol') AS protocol FROM tasks WHERE id=?");
        const taskInfo=new Map(),records=[];
        const summary={records:0,generationAttempts:0,downloadOnly:0,saved:0,failed:0,interrupted:0,autoRetryAttempts:0,legacyFailuresWithoutPhase:0,failuresByCategory:{upstream_http:0,connection_or_wait:0,invalid_response:0,download:0,local:0,unknown:0}};
        for(const record of candidates){
          if(!taskInfo.has(record.taskId))taskInfo.set(record.taskId,findTask.get(record.taskId));
          const task=taskInfo.get(record.taskId);
          if(!task)continue;
          const item={...record};
          if(MODES.includes(task.mode))item.mode=task.mode;
          if(TASK_STATUS.includes(task.status))item.taskStatus=task.status;
          if(['auto','1K','2K','4K'].includes(task.resolution))item.resolution=task.resolution;
          if(!item.protocol&&['openai','gemini','grok'].includes(task.protocol))item.protocol=task.protocol;
          records.push(item);summary.records++;summary[item.outcome]++;
          if(item.downloadOnly)summary.downloadOnly++;
          else if(item.attempt>0)summary.generationAttempts++;
          if(item.retryNumber>0&&item.attempt>0)summary.autoRetryAttempts++;
          if(item.outcome==='failed'){
            if(!item.failurePhase)summary.legacyFailuresWithoutPhase++;
            summary.failuresByCategory[failureGroup(item)]++;
          }
          if(records.length===MAX_RECORDS)break;
        }
        return {schema:1,app:'xiaoxiejia-creation-studio',version,exportedAt:new Date(now).toISOString(),platform:process.platform,arch:process.arch,summary,records,notes:[
          '记录范围为当前工作区最近 14 天，最多 500 条。',
          '早期日志的部分失败记录缺少明确阶段。信息不足时归为未知，分类用于定位处理阶段。'
        ]};
      })().finally(()=>{pendingExport=undefined;});
    }
  };
}
