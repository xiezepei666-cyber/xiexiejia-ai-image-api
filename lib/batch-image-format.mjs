import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { DEFAULT_SHARP_MODULE } from './image-validation.mjs';
import { limitOutputImage } from './output-image-limit.mjs';

const require = createRequire(import.meta.url);
const MAX_BYTES = 40 * 1024 * 1024;
const error = message => Object.assign(new Error(message), {status:422});
const extension = value => String(value).toLowerCase().replace(/^\./,'');

// Large batch originals use the same decoder with server-owned temporary files.
function windowsBitmap(bytes, format, staged) {
  if(process.platform !== 'win32') throw error('BMP 图片需要 Windows 自带图片组件，请转换成 PNG 后再处理');
  const script = String.raw`
[Console]::InputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$inputStream=$null;$outputStream=$null;$image=$null
try {
  if($env:STUDIO_BITMAP_INPUT){
    $inputStream=[IO.File]::OpenRead($env:STUDIO_BITMAP_INPUT)
  }else{
    $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    $inputStream=New-Object IO.MemoryStream(,$bytes)
  }
  $image=[Drawing.Image]::FromStream($inputStream,$false,$true)
  if([long]$image.Width*$image.Height -gt 50000000){throw 'pixel limit'}
  $format=if($args[0] -eq 'bmp'){[Drawing.Imaging.ImageFormat]::Bmp}else{[Drawing.Imaging.ImageFormat]::Png}
  if($env:STUDIO_BITMAP_OUTPUT){
    $image.Save($env:STUDIO_BITMAP_OUTPUT,$format)
  }else{
    $outputStream=New-Object IO.MemoryStream
    $image.Save($outputStream,$format)
    if($outputStream.Length -gt 41943040){throw 'output limit'}
    $result=$outputStream.ToArray()
    [Console]::OpenStandardOutput().Write($result,0,$result.Length)
  }
} finally {
  if($image){$image.Dispose()};if($outputStream){$outputStream.Dispose()};if($inputStream){$inputStream.Dispose()}
}`;
  // A constant format is inserted as an argument to a script block, never as
  // shell text derived from a filename or image metadata.
  return new Promise((resolve,reject)=>{
    const child=execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',`& {${script}} '${format}'`],{
      encoding:'buffer',windowsHide:true,timeout:30000,maxBuffer:MAX_BYTES,
      env:{...process.env,STUDIO_BITMAP_INPUT:staged?.input||'',STUDIO_BITMAP_OUTPUT:staged?.output||'',...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}
    },(failure,stdout)=>{
      if(failure||(!staged&&!stdout?.length))reject(error(staged?'BMP 图片无法完整解码或转换，请检查图片内容或临时磁盘空间':'BMP 图片无法完整解码或编码，请检查文件是否损坏、是否超过 5000 万像素或 40MB'));
      else resolve(staged?.output??stdout);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes?.toString('base64'));
  });
}

function validateBitmapHeader(bytes) {
  if(bytes.length<26||bytes.toString('ascii',0,2)!=='BM')throw error('BMP 文件内容无效，请检查原图');
  const dib=bytes.readUInt32LE(14);
  let width,height;
  if(dib===12){width=bytes.readUInt16LE(18);height=bytes.readUInt16LE(20);}
  else if(dib>=40&&bytes.length>=54){width=bytes.readInt32LE(18);height=Math.abs(bytes.readInt32LE(22));}
  else throw error('BMP 文件头损坏或格式不受支持，请转换为 PNG 后再处理');
  if(width<1||height<1||width*height>50000000)throw error('图片像素过大或无效，请缩小到 5000 万像素以内');
}

export async function normalizeBatchImage(bytes, ext) {
  if(extension(ext)!=='bmp')return bytes;
  validateBitmapHeader(bytes);
  return windowsBitmap(bytes,'png');
}

export async function convertStagedBitmap(input,output) {
  const handle=await open(input,'r'),header=Buffer.alloc(54);
  try{
    const {bytesRead}=await handle.read(header);
    validateBitmapHeader(header.subarray(0,bytesRead));
  }finally{await handle.close();}
  return windowsBitmap(null,'png',{input,output});
}

export async function encodeBatchImage(bytes, ext, {maxBytes=0}={}) {
  let format=extension(ext);if(format==='jpg')format='jpeg';
  if(!['png','jpeg','webp','bmp'].includes(format))throw error('原图格式不受支持，确认覆盖已停止');
  const sharp=require(process.env.STUDIO_SHARP_MODULE||DEFAULT_SHARP_MODULE);
  const image=sharp(bytes,{failOn:'warning',limitInputPixels:50000000});
  // In lossless WebP, quality controls compression effort, not pixel loss.
  // Huffman optimisation likewise only shrinks JPEG bytes; keep quality and
  // chroma sampling unchanged while avoiding both expensive searches.
  const fastOptions=format==='png'?{compressionLevel:1}:format==='jpeg'?{quality:100,chromaSubsampling:'4:4:4',optimiseCoding:false}:{lossless:true,effort:0,quality:1};
  let result=format==='bmp'?await windowsBitmap(await image.png().toBuffer(),'bmp'):await image.clone().toFormat(format,fastOptions).toBuffer();
  // Faster encoders may produce larger files. Fall back to the exact previous
  // compression policy so previously valid images still fit the 40MiB limit.
  if(maxBytes&&result.length>maxBytes)return limitOutputImage(result,maxBytes,{format});
  if(format!=='bmp'&&result.length>MAX_BYTES)result=await image.toFormat(format,format==='jpeg'?{quality:100,chromaSubsampling:'4:4:4'}:format==='webp'?{lossless:true}:{}).toBuffer();
  if(result.length>MAX_BYTES)throw error('按原图格式保存后的图片超过 40MB，确认覆盖已停止');
  return result;
}
