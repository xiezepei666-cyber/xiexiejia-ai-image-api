import {basename,dirname} from 'node:path';

export function assetFileFailure(error,{file=null,recordMissing=false}={}){
  const location=file?{directory:dirname(file),filename:basename(file)}:null;
  if(recordMissing)return {status:404,payload:{
    code:'image_record_missing',title:'找不到图片记录',
    error:'这张图片的记录已不存在，请返回创作记录重新打开。',
    steps:['返回创作记录，重新打开对应的任务。','如果当前大图仍能显示，可先在图片上右键，选择“图片另存为”。','如果迁移或恢复过数据，请确认打开的是原来的数据目录。'],location
  }};
  if(['ENOENT','ENOTDIR','EISDIR'].includes(error?.code))return {status:404,payload:{
    code:'image_file_missing',title:'找不到原图',
    error:'原图可能已被移动、改名或删除。请先按下方提示找回文件，再重新下载。',
    steps:['打开下方文件夹，查找这张原图。','如果移动或改名了，请恢复原位置和原文件名；如果删除了，请从回收站或备份恢复。','找回后再点击下载。当前预览还能显示时，请先不要刷新或关闭页面。'],location
  }};
  if(['EACCES','EPERM'].includes(error?.code))return {status:403,payload:{
    code:'image_file_forbidden',title:'没有权限读取原图',
    error:'软件无法读取这张原图，请先检查文件和文件夹的访问权限。',
    steps:['打开下方“原图位置”，确认当前 Windows 账户可以打开这张图片。','在文件或文件夹的“属性 → 安全”中检查读取权限；如果文件被其他程序占用，请先关闭相关程序。','权限恢复后，返回软件重新点击下载。'],location
  }};
  return {status:500,payload:{
    code:'image_file_read_failed',title:'暂时无法读取原图',
    error:'图片读取未完成，请检查保存磁盘和文件后重试。',
    steps:['确认保存图片的磁盘已连接，文件夹和图片可以正常打开。','如果文件正被其他程序占用，请先关闭相关程序，再重新下载。','如果当前大图仍能显示，可先在图片上右键，选择“图片另存为”。'],location
  }};
}

const escape=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
export function assetFileErrorHTML(payload){
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(payload.title)} · 小谢家图片创作</title><link rel="stylesheet" href="/style.css"></head><body class="file-error-page"><article class="file-error"><h1>${escape(payload.title)}</h1><p>${escape(payload.error)}</p><h2>可以这样处理</h2><ol>${payload.steps.map(step=>`<li>${escape(step)}</li>`).join('')}</ol>${payload.location?`<section class="file-error-location file-location"><h2>原图位置</h2><p>文件夹</p><code>${escape(payload.location.directory)}</code><p>文件名</p><code>${escape(payload.location.filename)}</code></section>`:''}<p><a href="/">返回软件</a></p></article></body></html>`;
}
