// OpenAI GPT Image 2.5 image prompting guide, checked 2026-10-19.
// Tier names are local shortcuts. The API receives exact pixels, never "1K/2K/4K".
// Local per-task queue limit; each upstream request still uses n=1.
export const MAX_TASK_IMAGES=10;
export const QUALITY_OPTIONS=[['auto','自动'],['low','低'],['medium','标准'],['high','高'],['xhigh','超高'],['max','最高']];
export const RESOLUTION_OPTIONS=[['auto','自动'],['1K','1K'],['2K','2K'],['4K','4K档']];
export const SIZE_OPTIONS={
  '3:4':['768x1024','1536x2048','2448x3264'],
  '1:1':['1024x1024','2048x2048','2880x2880'],
  '4:3':['1024x768','2048x1536','3264x2448'],
  '2:3':['1024x1536','1344x2016','2336x3504'],
  '3:2':['1536x1024','2016x1344','3504x2336'],
  '4:5':['832x1040','1600x2000','2560x3200'],
  '5:4':['1040x832','2000x1600','3200x2560'],
  '21:9':['1344x576','2016x864','3808x1632'],
  '9:16':['720x1280','1152x2048','2160x3840'],
  '16:9':['1280x720','2048x1152','3840x2160'],
  '1:2':['768x1536','1024x2048','1920x3840'],
  '2:1':['1536x768','2048x1024','3840x1920'],
  '1:3':['480x1440','672x2016','1280x3840'],
  '3:1':['1440x480','2016x672','3840x1280']
};
export function validateSize(size){
  if(size==='auto')return size;
  if(!/^\d+x\d+$/.test(size))throw new Error('尺寸必须为宽×高像素');
  const [w,h]=size.split('x').map(Number),pixels=w*h;
  if(w%16||h%16||w<16||h<16||Math.max(w,h)>3840||Math.max(w/h,h/w)>3||pixels<655360||pixels>8294400)throw new Error('尺寸超出 GPT Image 2.5 官方限制');
  return size;
}
export function resolveSize(ratio,resolution){
  if(!(ratio in SIZE_OPTIONS)&&ratio!=='auto'||!RESOLUTION_OPTIONS.some(([key])=>key===resolution))throw new Error('不支持的画幅或分辨率');
  return ratio==='auto'||resolution==='auto'?'auto':validateSize(SIZE_OPTIONS[ratio][['1K','2K','4K'].indexOf(resolution)]);
}
