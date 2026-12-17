import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEFAULT_SHARP_MODULE} from './image-validation.mjs';

const worker=fileURLToPath(new URL('./batch-color-recovery-worker.cjs',import.meta.url));
const MAX_BYTES=40*1024*1024,MAX_PENDING_BYTES=128*1024*1024,MAX_PENDING=8;
let active=0,pendingBytes=0;
const pending=[];
const failure=(message,code='color-recovery')=>Object.assign(new Error(message),{status:422,code});
const aborted=()=>Object.assign(new Error('本地保色处理已取消'),{name:'AbortError',code:'ABORT_ERR'});

// Pixel work belongs to one isolated process. The waiting list is bounded by
// both bytes and count; it cannot turn several 4K outputs into unbounded RAM.
export function recoverBatchColor(sourceBytes,candidateBytes,{signal}={}){
  if(!Buffer.isBuffer(sourceBytes)||!Buffer.isBuffer(candidateBytes)||!sourceBytes.length||!candidateBytes.length||sourceBytes.length>MAX_BYTES||candidateBytes.length>MAX_BYTES)return Promise.reject(failure('保色处理图片为空或超过 40MB'));
  if(signal?.aborted)return Promise.reject(aborted());
  const size=sourceBytes.length+candidateBytes.length;
  if(active&&(pending.length>=MAX_PENDING||pendingBytes+size>MAX_PENDING_BYTES))return Promise.reject(failure('本地保色处理繁忙，请稍后再试','busy'));
  const queuedAt=performance.now();
  return new Promise((resolve,reject)=>{
    let child,finished=false,started=false,timeout,stopReason;
    const job={size,run};
    function abort(){
      if(finished)return;
      if(!started){const index=pending.indexOf(job);if(index>=0){pending.splice(index,1);pendingBytes-=size;}finished=true;signal?.removeEventListener('abort',abort);reject(aborted());return;}
      stopReason=aborted();child?.kill();
    }
    function finish(error,value){
      if(finished)return;finished=true;clearTimeout(timeout);signal?.removeEventListener('abort',abort);
      if(started)active--;if(!active){const next=pending.shift();if(next){pendingBytes-=next.size;next.run();}}
      if(error)reject(error);else resolve({...value,metrics:{...value.metrics,totalMs:Math.round(performance.now()-queuedAt)}});
    }
    function run(){
      if(signal?.aborted){finish(aborted());return;}
      started=true;active++;
      let length=0;const chunks=[];
      try{
        child=spawn(process.execPath,['--max-old-space-size=256',worker,process.env.STUDIO_SHARP_MODULE||DEFAULT_SHARP_MODULE],{
          windowsHide:true,stdio:['pipe','pipe','ignore'],
          env:{...process.env,...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}
        });
      }catch(error){finish(failure('本地保色处理组件无法启动','runtime'));return;}
      timeout=setTimeout(()=>{stopReason=failure('本地保色处理超时，原候选保留','timeout');child.kill();},45000);
      child.on('error',()=>finish(failure('本地保色处理组件无法启动','runtime')));
      child.stdout.on('data',chunk=>{length+=chunk.length;if(length>MAX_BYTES+65536){stopReason=failure('本地保色结果超过大小限制');child.kill();return;}chunks.push(chunk);});
      child.on('close',code=>{
        if(stopReason)return finish(stopReason);
        try{
          const bytes=Buffer.concat(chunks);if(bytes.length<4)throw Error();
          const headerLength=bytes.readUInt32BE(0);if(headerLength>65532||bytes.length<4+headerLength)throw Error();
          const report=JSON.parse(bytes.subarray(4,4+headerLength).toString('utf8'));
          if(code!==0||report.status==='failed')return finish(failure(report.reason||'本地保色处理失败',report.code));
          if(!['corrected','skipped'].includes(report.status))throw Error();
          const output=bytes.subarray(4+headerLength);
          if(report.status==='corrected'&&(!output.length||output.length>MAX_BYTES||!output.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))))throw Error();
          finish(null,{...report,...(report.status==='corrected'?{bytes:output}:{})});
        }catch{finish(failure('本地保色处理未返回完整结果'));}
      });
      child.stdin.on('error',()=>{});
      const header=Buffer.alloc(8);header.writeUInt32BE(sourceBytes.length,0);header.writeUInt32BE(candidateBytes.length,4);
      child.stdin.write(header);child.stdin.write(sourceBytes);child.stdin.end(candidateBytes);
      if(signal?.aborted)abort();
    }
    signal?.addEventListener('abort',abort,{once:true});
    if(active){pending.push(job);pendingBytes+=size;}else run();
  });
}

export const batchColorRecoveryDiagnostics=()=>({active,waiting:pending.length,pendingBytes});
