import { userErrorMessage } from './error-messages.mjs';

export const MAX_UPLOAD_BYTES=15*1024*1024;
const uploadPath='/api/uploads';
const imageTypes=['image/png','image/jpeg','image/webp'];

function fileBase64(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.onerror=()=>reject(new Error('无法读取所选文件'));
    reader.readAsDataURL(file);
  });
}

export async function uploadImage(api,file,name=file.name){
  if(!imageTypes.includes(file.type)&&!/\.(?:png|jpe?g|webp)$/i.test(name))throw new Error(`${name}：请使用 PNG、JPG 或 WebP`);
  if(!file.size)throw new Error(`${name}：图片文件为空`);
  if(file.size<=MAX_UPLOAD_BYTES){
    return api(uploadPath,{method:'POST',body:{name,data:await fileBase64(file)}});
  }

  const response=await fetch(uploadPath,{method:'POST',body:file,signal:AbortSignal.timeout(180000),headers:{
    'Content-Type':'application/octet-stream','X-Local-Studio':'1','X-Studio-Image-Name':encodeURIComponent(name)
  }});
  if(!response.ok){
    let detail;
    try{detail=await response.json();}catch{}
    const message=userErrorMessage(detail?.error||'大图上传失败，请核对文件后重试。',{httpStatus:response.status});
    throw Object.assign(new Error(`${name}：${message}`),{status:response.status,detail});
  }
  return response.json();
}
