import { readFileSync } from 'node:fs';
import { fail } from './store.mjs';
import { inputImages } from '../public/creation-prompt.mjs';
import { imageApiRoot, imageCapabilities, resolveImageProtocol, openAiImageApiBase } from '../public/image-protocol.mjs';

function imageData(store, request) {
  return inputImages(request).map(image=>{
    const asset=store.asset(image.id);
    return {asset,data:readFileSync(store.assetPath(asset)).toString('base64')};
  });
}

function multipartImages(store, request, fields) {
  const body=new FormData();for(const [name,value]of Object.entries(fields))body.append(name,String(value));
  for(const image of inputImages(request)){
    const asset=store.asset(image.id);
    body.append('image[]',new Blob([readFileSync(store.assetPath(asset))],{type:asset.mime}),`${image.id.slice(0,10)}.${asset.ext}`);
  }
  return body;
}

export function buildImageApiRequest(store, request, prompt, key, idempotencyKey) {
  const provider=request.provider, protocol=resolveImageProtocol(provider,{legacy:true});
  const headers={'Idempotency-Key':idempotencyKey};
  const textOnly=request.mode==='free'&&inputImages(request).length===0;
  if(protocol==='gemini') {
    const model=provider.model.replace(/^models\//,'');
    const parts=[{text:prompt},...imageData(store,request).map(({asset,data})=>({inlineData:{mimeType:asset.mime,data}}))];
    const imageConfig={};
    if(request.ratio&&request.ratio!=='auto')imageConfig.aspectRatio=request.ratio;
    if(request.resolution&&request.resolution!=='auto'&&!/(?:^|\/)gemini-2\.5-flash-image(?:$|-)/i.test(provider.model))imageConfig.imageSize=request.resolution;
    const generationConfig={responseModalities:['TEXT','IMAGE'],...(Object.keys(imageConfig).length?{imageConfig}:{})};
    return {url:`${imageApiRoot(provider.baseUrl)}/v1beta/models/${encodeURIComponent(model)}:generateContent`,headers:{...headers,'x-goog-api-key':key,'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts}],generationConfig})};
  }
  if(protocol==='grok') {
    const count=inputImages(request).length,capabilities=imageCapabilities(provider),max=capabilities.maxInputImages;
    if(count>max)throw fail(`当前 Grok 模型最多接收 ${max} 张输入图，请减少细节图或参考图`,422);
    // APIKL's compatibility parser requires images[].image_url, including one
    // input. Other hosts retain the native xAI image/images URL objects.
    const compatible=!textOnly&&['api.apikl.ai','dc.apikl.ai'].includes(new URL(provider.baseUrl).hostname);
    const images=imageData(store,request).map(({asset,data})=>{
      const url=`data:${asset.mime};base64,${data}`;
      return compatible?{image_url:url}:{type:'image_url',url};
    });
    const fields={model:provider.model,prompt,n:1,response_format:'b64_json',...(textOnly?{}:compatible||images.length!==1?{images}:{image:images[0]})};
    if(request.ratio&&request.ratio!=='auto')fields.aspect_ratio=request.ratio;
    if(request.resolution&&request.resolution!=='auto')fields.resolution=request.resolution.toLowerCase();
    if(capabilities.qualities.length>1){
      const quality=request.quality||'auto';
      if(!capabilities.qualities.some(([value])=>value===quality))throw fail('当前 Grok 模型的画质仅支持自动、低或标准',422);
      fields.quality=quality;
    }
    return {url:`${imageApiRoot(provider.baseUrl)}/v1/images/${textOnly?'generations':'edits'}`,headers:{...headers,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(fields)};
  }
  const fields={model:provider.model,prompt,n:1,size:request.size,quality:request.quality,output_format:'png'};
  headers.Authorization=`Bearer ${key}`;
  const base=openAiImageApiBase(provider.baseUrl);
  if(textOnly)return {url:`${base}/images/generations`,headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(fields)};
  let body;
  if(provider.editFormat==='json') {
    body=JSON.stringify({...fields,images:imageData(store,request).map(({asset,data})=>({image_url:`data:${asset.mime};base64,${data}`}))});
    headers['Content-Type']='application/json';
  }else{
    body=multipartImages(store,request,fields);
  }
  return {url:`${base}/images/edits`,headers,body};
}

export function parseImageApiResult(data, provider) {
  const protocol=resolveImageProtocol(provider,{legacy:true});
  if(protocol!=='gemini'){
    const first=data.data?.[0];
    if(protocol==='grok'&&(data.respect_moderation===false||first?.respect_moderation===false))throw fail('Grok 未生成可保存的图片：服务商内容审核未通过',502);
    if(!first)throw fail('接口未返回图片，请检查模型是否支持当前生图接口',502);
    return first;
  }
  const feedback=data.promptFeedback||data.prompt_feedback;
  const candidate=data.candidates?.[0];
  const blockReason=feedback?.blockReason||feedback?.block_reason;
  if(blockReason&&blockReason!=='BLOCK_REASON_UNSPECIFIED')throw fail(`Gemini 未生成图片：请求被拦截（${blockReason}）${feedback.blockReasonMessage||feedback.block_reason_message?`：${feedback.blockReasonMessage||feedback.block_reason_message}`:''}`,502);
  const reason=candidate?.finishReason||candidate?.finish_reason;
  if(['SAFETY','IMAGE_SAFETY','BLOCKLIST','PROHIBITED_CONTENT','RECITATION'].includes(reason))throw fail(`Gemini 未生成可保存的图片：服务商已拦截本次结果（${reason}）`,502);
  const parts=candidate?.content?.parts||[];
  for(const part of parts){
    if(part.thought===true)continue;
    const inline=part.inlineData||part.inline_data;
    if(inline&&typeof inline.data==='string'&&inline.data&&/^image\//i.test(inline.mimeType||inline.mime_type||''))return {b64_json:inline.data};
  }
  const text=parts.filter(part=>part.thought!==true&&typeof part.text==='string').map(part=>part.text).join('\n').trim().slice(0,450);
  throw fail(`Gemini 未返回可保存的最终图片${reason?`（${reason}）`:''}${text?`：${text}`:'；请核对模型是否支持图片输出及服务商返回信息'}`,502);
}
