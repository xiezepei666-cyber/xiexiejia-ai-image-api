import { imageApiRoot } from '../public/image-protocol.mjs';
import { isPlannedSeriesStrategy } from '../public/series-plan.mjs';

const invalid=message=>Object.assign(new Error(message),{status:422});
export function normalizePlanningModel(value){
  if(typeof value!=='string'||!value.trim()||value.trim().length>200||/[\x00-\x1f\x7f]/.test(value))throw invalid('解析模型须为 1 至 200 字，且不能包含控制字符');
  return value.trim();
}

// Only structured planning uses this compatibility rule; legacy analysis is unchanged.
export function normalizePlanningBaseUrl(value){
  const base=String(value).replace(/\/+$/,''),url=new URL(base);
  if(!url.pathname||url.pathname==='/')return `${imageApiRoot(base)}/v1`;
  if(/\/v1beta$/.test(url.pathname))return `${imageApiRoot(base)}/v1`;
  return base;
}

// Ignore client-supplied provider snapshots. Freeze only IDs/models resolved from this Store.
export function planningRequestFields(store,input){
  const enabled=input.mode==='series'&&isPlannedSeriesStrategy(input.seriesStrategy)||input.mode==='free'&&input.freeStrategy==='planned-v1';
  if(!enabled)return {};
  const global=store.planningSettings(),explicitProfile=input.planningProfileId!==undefined,configured=global.configuredProfileId!=null;
  const id=explicitProfile?input.planningProfileId:configured?global.profileId:input.profileId??global.profileId;
  if(typeof id!=='string'||!id)throw invalid('请选择已保存的解析接口');
  let cfg;try{cfg=store.settings(id);}catch(error){if(error.status===422||error.status===400)throw invalid('已选择的解析接口不存在，请重新选择解析接口');throw error;}
  if(!cfg.hasKey)throw invalid('所选解析接口尚未保存可用的 API Key');
  const model=normalizePlanningModel(input.planningModel===undefined?(!explicitProfile&&configured?global.model:cfg.promptModel):input.planningModel);
  return {planningProfileId:cfg.profileId,planningModel:model,planningProvider:{profileId:cfg.profileId,profileName:cfg.name,baseUrl:cfg.baseUrl,promptModel:model}};
}

export function planningProviderSettings(store,request){
  const provider=request.planningProvider;
  if(!provider||provider.profileId!==request.planningProfileId||provider.promptModel!==request.planningModel)throw invalid('解析接口快照无效，请重新提交');
  const cfg=store.settings(provider.profileId);
  if(cfg.baseUrl!==provider.baseUrl)throw invalid('解析接口地址已改变，请重新提交拍摄方案');
  if(!cfg.hasKey)throw invalid('所选解析接口尚未保存可用的 API Key');
  return {...cfg,baseUrl:normalizePlanningBaseUrl(cfg.baseUrl),promptModel:normalizePlanningModel(provider.promptModel)};
}
