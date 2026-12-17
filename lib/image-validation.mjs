import { spawnSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SHARP_MODULE = 'E:/SoftwareCaches/CreationStudioReview/runtime/node/node_modules/sharp';
const decoder = fileURLToPath(new URL('./image-decoder.cjs', import.meta.url));
const decoderArgs = format => ['--max-old-space-size=192', decoder, process.env.STUDIO_SHARP_MODULE || DEFAULT_SHARP_MODULE, format];
const decoderEnv = () => ({...process.env, ...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))});
let activeDecoders=0;
const waitingDecoders=[];

function decodeReport(result) {
  let report;
  try { report = JSON.parse(result.stdout?.toString() || ''); } catch {}
  if (result.status === 0 && report?.ok === true) return report;
  if (report?.code === 'invalid') throw Object.assign(new Error('图片内容损坏或不完整，无法解码，请重新上传或核对服务商结果'), {status:400});
  if (report?.code === 'pixels') throw Object.assign(new Error('图片像素过大，请缩小到 5000 万像素以内'), {status:400});
  if (result.error?.code === 'ETIMEDOUT') throw Object.assign(new Error('图片解码超时，请缩小图片后重试'), {status:400});
  throw Object.assign(new Error('图片解码组件不可用，请检查本机运行环境后重试'), {status:500});
}

// Keep Store.saveImage synchronous: the decoder receives bytes over stdin and
// never writes a converted image or a second asset/cache. Its process lifetime
// also bounds native decoder memory and prevents a bad input hanging the app.
export function validateImagePixels(bytes, format) {
  return decodeReport(spawnSync(process.execPath, decoderArgs(format), {
    input: bytes, windowsHide: true, timeout: 15000, maxBuffer: 8192,
    env: decoderEnv()
  }));
}

// Each job still gets a fresh isolated decoder. Only preparation callers opt in;
// the shared limit also bounds native memory when several batches are submitted.
export function validateImagePixelsAsync(bytes, format) {
  return validateAsync(decoderArgs(format),bytes);
}

// The input path is owned by the server. Decode without reading the full source
// into the server process when a large browser upload has been spooled to disk.
export function validateImageFileAsync(file) {
  return validateAsync([...decoderArgs('upload'),file]);
}

function validateAsync(args,bytes) {
  if(activeDecoders>=2&&waitingDecoders.length>=64)return Promise.reject(Object.assign(new Error('图片校验队列繁忙，请稍后重试'),{status:503}));
  const env=decoderEnv();
  return new Promise((resolve,reject)=>{
    const run=()=>{
      activeDecoders++;let timer,settled=false,timedOut=false;
      const finish=(error,stdout)=>{
        if(settled)return;settled=true;clearTimeout(timer);activeDecoders--;
        try{resolve(decodeReport({status:error?null:0,stdout,error:timedOut?{code:'ETIMEDOUT'}:error}));}catch(failure){reject(failure);}
        waitingDecoders.shift()?.();
      };
      try{
        const child=execFile(process.execPath,args,{windowsHide:true,maxBuffer:8192,encoding:'buffer',env},finish);
        timer=setTimeout(()=>{timedOut=true;child.kill();},15000);
        child.stdin.on('error',()=>{});child.stdin.end(bytes);
      }catch(error){finish(error);}
    };
    if(activeDecoders<2)run();else waitingDecoders.push(run);
  });
}
