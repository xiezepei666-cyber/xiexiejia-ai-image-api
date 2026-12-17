import {createRequire} from 'node:module';
import {DEFAULT_SHARP_MODULE} from './image-validation.mjs';

const require=createRequire(import.meta.url);
const MAX_INPUT_BYTES=40*1024*1024,MAX_PIXELS=50000000;
export const PLANNING_IMAGE_EDGE=1536;
const invalid=message=>Object.assign(new Error(message),{status:422});

async function compactDataImage(url,signal){
  signal?.throwIfAborted();
  if(typeof url!=='string')throw invalid('解析图片数据无效，请重新上传或核对原图。');
  if(url.length>Math.ceil(MAX_INPUT_BYTES/3)*4+23)throw invalid('解析图片过大，请使用 40MB 以内的图片。');
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(url);
  if(!match||match[2].length%4!==0)throw invalid('解析图片数据无效，请重新上传或核对原图。');
  const bytes=Buffer.from(match[2],'base64');
  if(!bytes.length||bytes.length>MAX_INPUT_BYTES)throw invalid('解析图片过大，请使用 40MB 以内的图片。');
  let sharp;
  try{sharp=require(process.env.STUDIO_SHARP_MODULE||DEFAULT_SHARP_MODULE);}
  catch{throw Object.assign(new Error('解析图片处理组件不可用，请检查本机运行环境后重试。'),{status:500});}
  try{
    const image=sharp(bytes,{failOn:'warning',limitInputPixels:MAX_PIXELS}).timeout({seconds:10});
    const metadata=await image.metadata();signal?.throwIfAborted();
    if(metadata.format!==match[1].toLowerCase()||!Number.isInteger(metadata.width)||!Number.isInteger(metadata.height)||metadata.width<1||metadata.height<1)throw invalid('解析图片内容损坏或格式不符，请重新上传或核对原图。');
    if(metadata.width*metadata.height>MAX_PIXELS)throw invalid('解析图片像素过大，请缩小到 5000 万像素以内。');
    if(Math.max(metadata.width,metadata.height)<=PLANNING_IMAGE_EDGE){
      // Decode small inputs too, but keep their original encoding and metadata.
      await image.stats();signal?.throwIfAborted();return url;
    }
    const encoded=await image.rotate().resize({width:PLANNING_IMAGE_EDGE,height:PLANNING_IMAGE_EDGE,fit:'inside',withoutEnlargement:true}).webp({quality:90,effort:3}).toBuffer();
    signal?.throwIfAborted();
    return `data:image/webp;base64,${encoded.toString('base64')}`;
  }catch(error){
    signal?.throwIfAborted();
    if(error.status)throw error;
    if(/pixel limit/i.test(error.message))throw invalid('解析图片像素过大，请缩小到 5000 万像素以内。');
    if(/timeout/i.test(error.message))throw invalid('解析图片处理超时，请缩小图片后重试。');
    throw invalid('解析图片内容损坏或无法读取，请重新上传或核对原图。');
  }
}

// Structured parsing gets disposable in-memory inputs. Store assets, image
// generation and downloads continue to own the untouched original bytes.
export async function compactPlanningImages(content,{signal}={}){
  signal?.throwIfAborted();
  if(!Array.isArray(content))throw invalid('解析输入格式无效，请重新提交。');
  const memo=new Map(),result=[];
  // Sequential processing bounds native work; cancellation never leaves a
  // background resize running while the next parser request starts.
  for(const part of content){
    signal?.throwIfAborted();
    if(part?.type!=='image_url'){result.push(part);continue;}
    const url=part.image_url?.url;
    if(!memo.has(url))memo.set(url,await compactDataImage(url,signal));
    const compact=memo.get(url);signal?.throwIfAborted();
    result.push(compact===url?part:{...part,image_url:{...part.image_url,url:compact}});
  }
  signal?.throwIfAborted();return result;
}
