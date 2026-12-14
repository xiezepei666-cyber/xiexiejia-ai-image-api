import { lstatSync, realpathSync } from 'node:fs';

const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;

export function watermarkDirectoryIdentity(directory) {
  const info=lstatSync(directory,{bigint:true});
  if(!info.isDirectory()||!samePath(realpathSync(directory),directory))throw Object.assign(new Error('原图所在文件夹位置已变化，请重新检查'),{status:409});
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}
