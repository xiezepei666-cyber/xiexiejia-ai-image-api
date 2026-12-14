import { readFileSync } from 'node:fs';
import { fail } from './store.mjs';
import { freePlanningText, normalizeFreeShots, normalizeFreeContext } from '../public/free-plan.mjs';
import { planningProviderSettings } from './planning-provider.mjs';

const TASK_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function frozenPlanningRequest(input){
  // Reconstruct the exact validated planning shape/order used by the synchronous
  // path. This preserves successful and unknown legacy cache keys after an
  // upgrade, without resolving context or interface defaults again.
  return {
    mode:input.mode,garmentId:input.garmentId,detailIds:input.detailIds,referenceIds:[],count:input.count,prompt:input.prompt,
    imagePrompts:input.imagePrompt?{garment:input.imagePrompt}:{},creationPrompts:{garment:input.creationPrompt},
    quality:input.quality,ratio:input.ratio,resolution:input.resolution,size:input.size,attributes:input.attributes,
    inputIds:input.inputIds,...(input.conversationId!==undefined?{conversationId:input.conversationId}:{}),freeStrategy:input.freeStrategy,
    ...(input.freeContextTaskId!==undefined?{freeContextTaskId:input.freeContextTaskId,freeContext:input.freeContext}:{}),
    planningProfileId:input.planningProfileId,planningModel:input.planningModel,planningProvider:input.planningProvider,provider:input.provider
  };
}

// Called by Store after the existing input/count validation. No network or writes.
export function freeRequestFields(store,input,{planning=false,analysis=false,count}={}){
  if(input.freeStrategy===undefined){
    if(input.freeShots!==undefined||input.freeContext!==undefined||input.freeContextTaskId!=null)throw fail('创作规划及上轮衔接仅用于智能自由创作');
    return {};
  }
  if(input.mode!=='free'||input.freeStrategy!=='planned-v1')throw fail('自由创作解析方式无效');
  const result={freeStrategy:'planned-v1',inputIds:[...(input.inputIds??[])]};
  if(input.freeContextTaskId!==undefined&&input.freeContextTaskId!==null){
    if(typeof input.freeContextTaskId!=='string'||!TASK_ID.test(input.freeContextTaskId))throw fail('上一轮创作标识无效');
    const previous=store.task(input.freeContextTaskId);
    if(!input.conversationId||previous.mode!=='free'||previous.request.conversationId!==input.conversationId)throw fail('只能衔接当前对话中的上一轮创作');
    if(previous.status!=='succeeded'||!previous.outputs.length)throw fail('请等待上一轮创作完成后再衔接，或关闭衔接上轮');
    const imageId=previous.outputs.at(-1);store.asset(imageId);
    const primaryInputCount=input.freeContext?.primaryInputCount??result.inputIds.length;
    if(!result.inputIds.includes(imageId))result.inputIds.push(imageId);
    if(result.inputIds.length>10)throw fail('自由创作最多使用 10 张参考素材（包含衔接的上轮结果），请减少素材或关闭衔接上轮');
    let context;
    try{context=normalizeFreeContext({taskId:previous.id,prompt:previous.request.prompt,imageId,primaryInputCount},result.inputIds);}catch(error){throw fail(error.message);}
    if(input.freeContext!==undefined){
      let supplied;try{supplied=normalizeFreeContext(input.freeContext,result.inputIds);}catch(error){throw fail(error.message);}
      if(JSON.stringify(supplied)!==JSON.stringify(context))throw fail('上轮创作快照已变化，请重新载入后提交');
    }
    result.freeContextTaskId=previous.id;result.freeContext=context;
  }else if(input.freeContext!==undefined)throw fail('请明确选择需要衔接的上一轮创作');
  if(input.freeShots!==undefined){
    try{result.freeShots=normalizeFreeShots(input.freeShots,count);}catch(error){throw fail(error.message);}
  }else if(!planning&&!analysis)throw fail('请先完成自由创作需求解析',422);
  return result;
}

// Delegates to the same persistent, cancellable planning mechanism as series.
export async function planFree(input,{force=false,frozenRequest=false,waitForSlot=false,signal,submissionId,onStart}={}){
  if(this.stopping)throw fail('本地服务正在停止',503);
  // Only the server's persisted task path supplies frozenRequest. Its inputs,
  // context and provider were validated atomically when the task was created.
  const request=frozenRequest?frozenPlanningRequest(input):this.store.validateRequest({...input,freeShots:undefined},{planning:true});
  if(frozenRequest)this.store.providerSettings(request.provider);
  if(request.mode!=='free'||request.freeStrategy!=='planned-v1')throw fail('需求解析仅用于智能自由创作',422);
  const cfg=planningProviderSettings(this.store,request);
  if(frozenRequest&&input.freePlanningProfile)Object.assign(cfg,input.freePlanningProfile);
  const plan=await this.planStructured(request,cfg,{
    kind:'free-planning',version:2,force,waitForSlot,signal,submissionId,onStart,label:'自由创作解析',
    ...(frozenRequest?{backupProviders:input.planningBackupProviders??[]}:{}),
    content:()=>[{type:'text',text:freePlanningText(request)},...request.inputIds.map(id=>{
      const asset=this.store.asset(id);
      return {type:'image_url',image_url:{url:`data:${asset.mime};base64,${readFileSync(this.store.assetPath(asset)).toString('base64')}`,detail:'high'}};
    })],
    normalize:parsed=>({shots:normalizeFreeShots(parsed?.shots,request.count)})
  });
  return {...plan,inputIds:request.inputIds,...(request.freeContext?{context:request.freeContext}:{})};
}
