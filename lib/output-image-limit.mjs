import { createRequire } from 'node:module';
import { DEFAULT_SHARP_MODULE } from './image-validation.mjs';

const require=createRequire(import.meta.url);
const MAX_INPUT=64*1024*1024,MAX_WAITING_BYTES=128*1024*1024,MAX_WAITING=12,MAX_STAGED_WAITING=1000,CONCURRENCY=2;
const SUPPORTED=['png','jpeg','webp'];
let active=0,waitingBytes=0,waitingStaged=0;
const waiting=[];

const failure=(message,code,status=422)=>Object.assign(new Error(message),{code,status});
const impossible=maxBytes=>failure(`在保留原尺寸的情况下，图片无法压到 ${maxBytes/1_000_000} MB 以内，请调大文件大小上限。`,'OUTPUT_SIZE_LIMIT');
const displaySize=metadata=>[5,6,7,8].includes(metadata.orientation)?[metadata.height,metadata.width]:[metadata.width,metadata.height];

function pump(){
  while(active<CONCURRENCY&&waiting.length){
    const job=waiting.shift();removeWaiting(job);active++;
    job.signal?.removeEventListener('abort',job.cancel);
    Promise.resolve().then(job.run).then(job.resolve,job.reject).finally(()=>{active--;pump();});
  }
}

function removeWaiting(job){
  if(job.size===0)waitingStaged--;else waitingBytes-=job.size;
}

function encodeQueued(size,signal,run){
  const full=size===0?waitingStaged>=MAX_STAGED_WAITING:waiting.length-waitingStaged>=MAX_WAITING||waitingBytes+size>MAX_WAITING_BYTES;
  if(active>=CONCURRENCY&&full)throw failure('本机图片压缩繁忙，请稍后补保存。','OUTPUT_SIZE_BUSY',503);
  return new Promise((resolve,reject)=>{
    const job={size,signal,run,resolve,reject,cancel(){
      const index=waiting.indexOf(job);
      if(index<0)return;
      waiting.splice(index,1);removeWaiting(job);reject(signal.reason);
    }};
    waiting.push(job);
    if(size===0)waitingStaged++;else waitingBytes+=size;
    signal?.addEventListener('abort',job.cancel,{once:true});
    pump();
  });
}

function validateInput(bytes,maxBytes){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_INPUT||!Number.isSafeInteger(maxBytes)||maxBytes<1)throw failure('图片或文件大小上限无效。','OUTPUT_SIZE_INVALID');
}

async function compress(input,maxBytes,{format,signal,preserveOpaqueAlpha=true}={}){
  signal?.throwIfAborted();
  let sharp;
  try{sharp=require(process.env.STUDIO_SHARP_MODULE||DEFAULT_SHARP_MODULE);}
  catch{throw failure('本机图片压缩组件不可用。','OUTPUT_SIZE_RUNTIME',503);}
  const create=buffer=>sharp(buffer,{failOn:'warning',limitInputPixels:50000000});
  const metadata=await create(input).metadata();
  if(!SUPPORTED.includes(metadata.format))throw failure('图片格式不支持压缩。','OUTPUT_SIZE_FORMAT');
  if(Buffer.isBuffer(input)&&format===metadata.format&&input.length<=maxBytes)return input;
  if(metadata.pages>1)throw impossible(maxBytes);
  if(format==='jpeg'&&metadata.hasAlpha)throw impossible(maxBytes);
  const [width,height]=displaySize(metadata);
  const isGrey=metadata.space==='b-w'||metadata.space==='grey16';
  const isCmyk=metadata.space==='cmyk',deep=metadata.depth==='ushort';
  const canWebp=width<=16383&&height<=16383;
  const canJpeg=width<=65500&&height<=65500&&!metadata.hasAlpha;

  async function attempt(target,options,{preserveDepth=false}={}){
    signal?.throwIfAborted();
    const image=create(input).autoOrient().timeout({seconds:15});
    if(target==='jpeg'&&isCmyk)image.pipelineColourspace('cmyk').toColourspace('cmyk');
    else if(target==='png'&&preserveDepth&&deep)image.pipelineColourspace(isGrey?'grey16':'rgb16').toColourspace(isGrey?'grey16':'rgb16');
    else if(isGrey&&target!=='webp')image.toColourspace('b-w');
    if(metadata.icc&&(!isCmyk||target==='jpeg')&&(!isGrey||target!=='webp'))image.keepIccProfile();
    const encoded=await image.toFormat(target,options).toBuffer();
    signal?.throwIfAborted();
    if(encoded.length>maxBytes)return {size:encoded.length};
    const result=await create(encoded).metadata();
    signal?.throwIfAborted();
    if(result.format!==target||result.width!==width||result.height!==height)throw failure('压缩后的图片格式或尺寸校验失败。','OUTPUT_SIZE_INVALID');
    if(metadata.hasAlpha&&!result.hasAlpha&&(target!=='webp'||preserveOpaqueAlpha))return {size:encoded.length,omittedAlpha:true};
    return {bytes:encoded,size:encoded.length};
  }

  const fastLossless=canWebp&&!deep&&!isGrey&&!isCmyk;
  if((!format||format==='webp')&&fastLossless){
    for(const effort of [0,1]){
      const {bytes:encoded,omittedAlpha}=await attempt('webp',{lossless:true,effort,quality:30,exact:true});
      if(encoded)return encoded;
      // WebP signals alpha from actual transparency, independently of effort.
      // PNG can keep the fully opaque alpha channel when the format is flexible.
      if(omittedAlpha&&!format)break;
    }
  }
  if((format==='png'||!format&&(!fastLossless||metadata.hasAlpha))&&!isCmyk){
    const {bytes:encoded}=await attempt('png',{compressionLevel:6,adaptiveFiltering:true},{preserveDepth:true});
    if(encoded)return encoded;
  }

  const target=format||(canJpeg?'jpeg':canWebp?'webp':'png');
  if(target==='png'){
    for(const colours of [256,64,16,2]){
      const {bytes:encoded}=await attempt('png',{palette:true,colours,effort:2,dither:0,compressionLevel:6});
      if(encoded)return encoded;
    }
    throw impossible(maxBytes);
  }
  if(target==='webp'&&!canWebp||target==='jpeg'&&!canJpeg)throw impossible(maxBytes);

  const lossy=quality=>attempt(target,target==='jpeg'?{quality,chromaSubsampling:'4:4:4',optimiseCoding:true}:{quality,alphaQuality:100,effort:2,smartSubsample:true,exact:true});
  const highest=await lossy(100);
  if(highest.bytes)return highest.bytes;
  // Estimate a first lower quality from the overshoot, then improve the best
  // fitting result with a bounded search. No codec gets an unbounded loop.
  const guess=Math.min(98,Math.max(5,Math.floor(100-45*Math.log2(Math.max(1,highest.size/maxBytes)))));
  let low=guess,high=100,best=await lossy(guess);
  if(!best.bytes){
    high=guess;low=1;best=await lossy(low);
    if(!best.bytes)throw impossible(maxBytes);
  }
  for(let pass=0;pass<3&&high-low>1;pass++){
    const quality=Math.floor((low+high)/2),candidate=await lossy(quality);
    if(candidate.bytes){low=quality;best=candidate;}else high=quality;
  }
  return best.bytes;
}

// Returns the original buffer unchanged when the caller does not require a
// format conversion and the bytes already fit. Only over-limit files enter
// the bounded CPU work. Every conversion keeps the displayed pixel dimensions.
export async function limitOutputImage(bytes,maxBytes,{format,signal,preserveOpaqueAlpha=true}={}){
  signal?.throwIfAborted();
  validateInput(bytes,maxBytes);
  if(format===undefined&&bytes.length<=maxBytes)return bytes;
  const extension=format?.toLowerCase().replace(/^\./,'');
  const target=extension==='jpg'?'jpeg':extension;
  if(target==='bmp'){
    if(bytes[0]===66&&bytes[1]===77&&bytes.length<=maxBytes)return bytes;
    throw impossible(maxBytes);
  }
  if(target!==undefined&&!SUPPORTED.includes(target))throw failure('输出格式不支持压缩。','OUTPUT_SIZE_FORMAT');
  return encodeQueued(bytes.length,signal,()=>compress(bytes,maxBytes,{format:target,signal,preserveOpaqueAlpha}));
}

// Only called for a server-owned temporary file after isolated pixel validation.
export function limitUploadedImageFile(file,maxBytes,{signal}={}){
  signal?.throwIfAborted();
  return encodeQueued(0,signal,()=>compress(file,maxBytes,{signal,preserveOpaqueAlpha:false}));
}

// Durable, oversized provider results are already staged on disk. Queue the
// reader without holding the image bytes while waiting for an encoder slot.
export async function limitStagedOutputImage(load,maxBytes,{signal}={}){
  signal?.throwIfAborted();
  if(typeof load!=='function')throw failure('图片读取方式无效。','OUTPUT_SIZE_INVALID');
  return encodeQueued(0,signal,async()=>{
    signal?.throwIfAborted();
    const bytes=await load();
    signal?.throwIfAborted();validateInput(bytes,maxBytes);
    return bytes.length<=maxBytes?bytes:compress(bytes,maxBytes,{signal});
  });
}
