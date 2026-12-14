export const DEFAULT_SERIES_PLAN=Object.freeze({front:5,side:0,back:0,background:'fixed'});
export const DEFAULT_SERIES_STRATEGY='planned-v3';
export const MAX_SERIES_IMAGES=15;
export const SERIES_ANGLES=Object.freeze([['front','正面'],['side','侧面'],['back','背面']].map(Object.freeze));
export const SERIES_BACKGROUNDS=Object.freeze([
  ['fixed','背景完全不变'],
  ['adjust','背景可以做轻微角度调整'],
  ['restyle','背景做同风格变化']
].map(Object.freeze));

export function isPlannedSeriesStrategy(value){return value==='planned-v1'||value==='planned-v2'||value==='planned-v3';}

export function seriesPlanCount(plan){return plan.front+plan.side+plan.back;}

function seriesPlanFields(plan){
  if(!plan||typeof plan!=='object'||Array.isArray(plan))throw new Error('套图计划格式无效');
  const normalized={};
  for(const [key,label]of SERIES_ANGLES){
    if(!Number.isInteger(plan[key])||plan[key]<0||plan[key]>MAX_SERIES_IMAGES)throw new Error(`套图${label}生成数量必须为 0 至 ${MAX_SERIES_IMAGES} 张的整数`);
    normalized[key]=plan[key];
  }
  if(!SERIES_BACKGROUNDS.some(([key])=>key===plan.background))throw new Error('不支持的套图背景处理方式');
  normalized.background=plan.background;
  return normalized;
}

export function normalizeSeriesPlan(plan){
  const normalized=seriesPlanFields(plan);
  if(seriesPlanCount(normalized)<1)throw new Error('套图计划请至少生成一张图片');
  if(seriesPlanCount(normalized)>MAX_SERIES_IMAGES)throw new Error(`套图计划合计不能超过 ${MAX_SERIES_IMAGES} 张`);
  return normalized;
}

// Redistribute selected angles; an empty selection restarts with the default front view.
export function resizeSeriesPlan(plan,count){
  const normalized=seriesPlanFields(plan);
  if(!Number.isInteger(count)||count<1||count>MAX_SERIES_IMAGES)throw new Error(`套图合计数量必须为 1 至 ${MAX_SERIES_IMAGES} 张的整数`);
  const total=seriesPlanCount(normalized);
  if(!total)return {...normalized,front:count};
  const shares=SERIES_ANGLES.map(([key],order)=>({key,order,whole:Math.floor(count*normalized[key]/total),remainder:count*normalized[key]%total}));
  const remaining=count-shares.reduce((sum,share)=>sum+share.whole,0);
  for(const share of [...shares].sort((a,b)=>b.remainder-a.remainder||a.order-b.order).slice(0,remaining))share.whole++;
  return {...normalized,...Object.fromEntries(shares.map(share=>[share.key,share.whole]))};
}

// Stable output indices let the existing queue resume the same angle after failure.
export function seriesAngleAt(plan,index){
  if(!Number.isInteger(index)||index<0||index>=seriesPlanCount(plan))throw new Error('套图镜头序号超出计划范围');
  let end=0;
  for(const [key]of SERIES_ANGLES){end+=plan[key];if(index<end)return key;}
}

export function normalizeSeriesShots(shots,plan){
  const normalized=normalizeSeriesPlan(plan),count=seriesPlanCount(normalized);
  if(!Array.isArray(shots)||shots.length!==count)throw new Error('套图解析的镜头数量须与角度计划一致');
  const seen=new Map();
  return shots.map((shot,index)=>{
    if(!shot||typeof shot!=='object'||Array.isArray(shot)||shot.angle!==seriesAngleAt(normalized,index))throw new Error(`套图第 ${index+1} 张解析角度与计划不一致`);
    if(typeof shot.direction!=='string'||!shot.direction.trim()||shot.direction.trim().length>1000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(shot.direction))throw new Error(`套图第 ${index+1} 张须包含 1 至 1000 字的动作与构图描述`);
    const direction=shot.direction.trim(),identity=direction.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
    if(!identity)throw new Error(`套图第 ${index+1} 张缺少有效动作描述`);
    const previous=seen.get(shot.angle)||new Set();
    if(previous.has(identity))throw new Error('套图同一角度的动作描述重复，请明确重新解析整套方案');
    previous.add(identity);seen.set(shot.angle,previous);return {angle:shot.angle,direction};
  });
}
