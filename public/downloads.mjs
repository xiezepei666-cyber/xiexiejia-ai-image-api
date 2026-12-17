import { userErrorMessage } from './error-messages.mjs';
const chinese=value=>typeof value==='string'&&/[\u3400-\u9fff]/.test(value)&&!/(?:ENOENT|ENOTDIR|EACCES|EPERM|no such file|\bat (?:file:|[A-Z]:\\))/i.test(value);
const steps={
  missing:['到下方文件夹查找这张原图。','如果移动或改名了，请恢复到原位置和原文件名；如果删除了，请从回收站或备份恢复。','找回后再点击下载。当前预览还能显示时，请先不要刷新或关闭页面。'],
  permission:['检查原图所在文件夹是否允许当前账户读取。','如果图片在移动硬盘或受保护的文件夹，请连接磁盘或恢复读取权限后再次下载。'],
  unavailable:['确认软件没有退出，并等待左下角显示“本地服务已连接”。','如果原图在移动硬盘，请确认磁盘已连接，再次下载。'],
  read:['确认原图所在磁盘已连接、文件夹可以打开。','稍后再次下载；如果仍失败，请检查原图文件是否可以正常打开。']
};

export function normalizeDownloadError(error){
  const detail=error?.detail||error||{},raw=detail.error||detail.message||error?.message||'',status=error?.status||detail.status;
  const code=typeof detail.code==='string'?detail.code:/ENOENT|ENOTDIR|no such file/i.test(raw)||status===404?'image_file_missing':/EACCES|EPERM/i.test(raw)||status===403?'image_file_forbidden':/Failed to fetch|NetworkError|fetch failed|Load failed/i.test(raw)?'local_service_unavailable':error?.name==='TimeoutError'?'download_timeout':'';
  let title='图片下载未完成',message='暂时无法读取这张图片，请检查原图所在文件夹后再次下载。',actions=steps.read;
  if(code==='image_file_missing'){title='找不到原图';message='这张图片的原文件可能已被移动、改名或删除。';actions=steps.missing;}
  else if(code==='image_file_forbidden'){title='没有读取图片的权限';message='软件暂时无法读取原图所在的文件夹。';actions=steps.permission;}
  else if(code==='local_service_unavailable'){title='暂时连不上本地服务';message='下载没有开始，请确认软件正在运行。';actions=steps.unavailable;}
  else if(code==='download_timeout'){title='下载等待时间过长';message='原图读取超时，请稍后再次下载。';}
  else if(code==='download_directory_unavailable'){title='下载目录暂时不可用';message='图片未能保存到下载文件夹，请检查磁盘和文件夹的写入权限。';}
  else if(status>=400&&status<500)actions=['按上方提示调整本次下载，然后再试一次。'];
  else if(chinese(raw))message=raw.slice(0,600);
  if(chinese(detail.title))title=detail.title.slice(0,80);
  if(chinese(detail.error))message=detail.error.slice(0,600);
  const provided=Array.isArray(detail.steps)?detail.steps.filter(chinese).slice(0,5).map(value=>value.slice(0,300)):[];
  const directory=detail.location?.directory,filename=detail.location?.filename;
  const finalSteps=provided.length?provided:[...actions],saved=Array.isArray(detail.files)?detail.files.length:0;
  if(saved){if(!/已保存\s*\d+\s*张/.test(message))message+=` 已保存 ${saved} 张，其余图片未完成。`;if(typeof detail.directory==='string')finalSteps.unshift(`已经保存的图片位于：${detail.directory.slice(0,1000)}。请先查看这些图片。`);}
  return {title:userErrorMessage(title),message:userErrorMessage(message),steps:finalSteps,locationLabel:code==='download_directory_unavailable'?'下载保存文件夹':'原图所在文件夹',...(typeof directory==='string'&&directory?{location:{directory:directory.slice(0,1000),filename:typeof filename==='string'?filename.slice(0,200):''}}:{})};
}

