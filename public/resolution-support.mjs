import {resolveSize,SIZE_OPTIONS} from './image-options.mjs';

export const RESOLUTION_SUPPORT_STATES=['unknown','supported','unsupported'];

export function resolutionKind(request){
  return request.mode==='free'&&!request.inputIds?.length?'generation':'edit';
}

export function resolutionCheck(provider,{kind,ratio,resolution}){
  return provider.resolutionChecks?.find(check=>check.kind===kind&&check.ratio===ratio&&check.resolution===resolution);
}

export function resolutionStatus(provider,selection){
  if(provider.resolutionSupport?.[selection.resolution]==='unsupported')return '已设为不支持';
  const check=resolutionCheck(provider,selection);
  if(check?.status==='verified')return `已验证 ${check.width}×${check.height}`;
  if(check?.status==='mismatch')return `尺寸未达标，实际 ${check.width}×${check.height}`;
  if(check?.status==='failed')return `最近请求失败${check.httpStatus?`（HTTP ${check.httpStatus}）`:''}，能力待确认`;
  return provider.resolutionSupport?.[selection.resolution]==='supported'?'服务商声明支持，待实测':'待验证';
}

export function resolutionMatches(provider,request,{width,height}){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0)return false;
  if(request.ratio==='auto'||request.resolution==='auto')return false;
  if(provider.imageProtocol==='openai'){
    const expected=request.size&&request.size!=='auto'?request.size:resolveSize(request.ratio,request.resolution);
    const [w,h]=expected.split('x').map(Number);
    return width===w&&height===h;
  }
  const [ratioWidth,ratioHeight]=request.ratio.split(':').map(Number);
  const expectedRatio=ratioWidth/ratioHeight;
  // Native APIs also offer extreme ratios outside the GPT shortcut table.
  // Their named tier is checked by the longest edge for those ratios.
  const sufficientPixels=request.ratio in SIZE_OPTIONS
    ?width*height>=resolveSize(request.ratio,request.resolution).split('x').map(Number).reduce((a,b)=>a*b,1)*0.9
    :Math.max(width,height)>=Number.parseInt(request.resolution)*1024*0.9;
  return sufficientPixels&&Math.abs(width/height-expectedRatio)<=0.05*expectedRatio;
}

export function taskResolutionWarning(task){
  const mismatch=Object.values(task.request.outputDimensions||{}).find(value=>value.matches===false);
  return mismatch?`请求 ${task.request.resolution}，实际 ${mismatch.width}×${mismatch.height}，尺寸未达标`:'';
}
