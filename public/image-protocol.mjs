import {QUALITY_OPTIONS, RESOLUTION_OPTIONS, SIZE_OPTIONS, resolveSize} from './image-options.mjs';

export const IMAGE_PROTOCOL_OPTIONS=[['auto','自动识别模型'],['openai','OpenAI Images · GPT'],['gemini','Gemini · Banana'],['grok','xAI Images · Grok']];
export function resolveImageProtocol(provider={}, {legacy=false}={}) {
  const protocol=provider.imageProtocol??(legacy?'openai':'auto');
  if(!IMAGE_PROTOCOL_OPTIONS.some(([value])=>value===protocol))throw new Error('不支持的生图协议');
  if(protocol!=='auto')return protocol;
  const model=String(provider.model||'');
  if(/(?:^|\/)gemini-/i.test(model))return 'gemini';
  if(/(?:^|\/)grok-/i.test(model))return 'grok';
  return 'openai';
}
export function imageApiRoot(baseUrl) {return String(baseUrl).replace(/\/+$/,'').replace(/\/(?:v1|v1beta)$/,'');}
export function openAiImageApiBase(baseUrl) {
  const base=String(baseUrl).replace(/\/+$/,''),url=new URL(base);
  return ['api.apikl.ai','dc.apikl.ai'].includes(url.hostname)&&(!url.pathname||url.pathname==='/')?`${base}/v1`:base;
}
export function imageModelRequest(provider,key) {
  const protocol=resolveImageProtocol(provider);
  if(protocol==='gemini')return {url:`${imageApiRoot(provider.baseUrl)}/v1beta/models`,headers:{'x-goog-api-key':key}};
  const base=protocol==='grok'?`${imageApiRoot(provider.baseUrl)}/v1`:openAiImageApiBase(provider.baseUrl);
  return {url:`${base}/models`,headers:{Authorization:`Bearer ${key}`}};
}
// Exact pixel shortcuts belong to OpenAI only. Other APIs take named tiers and
// may choose their own output dimensions; the original result file is authoritative.
const commonRatios=['3:4','1:1','4:3','2:3','3:2','9:16','16:9'];
export function imageCapabilities(provider={}) {
  const capabilities=modelImageCapabilities(provider);
  return {...capabilities,resolutions:capabilities.resolutions.filter(([value])=>provider.resolutionSupport?.[value]!=='unsupported')};
}
function modelImageCapabilities(provider={}) {
  const protocol=resolveImageProtocol(provider);
  if(protocol==='openai')return {protocol,qualities:QUALITY_OPTIONS,ratios:[...Object.keys(SIZE_OPTIONS),'auto'],resolutions:RESOLUTION_OPTIONS,maxInputImages:Infinity};
  const model=provider.model||'',grok2=/(?:^|\/)grok-imagine-image-2\.0(?:$|-)/i.test(model);
  const resolutions=protocol==='grok'?['auto','1K','2K']:/gemini-(?:2\.5-flash-image|3\.1-flash-lite-image)/i.test(model)?['auto','1K']:['auto','1K','2K','4K'];
  const qualities=protocol==='grok'&&grok2?[['auto','自动'],['low','低'],['medium','标准']]:[['auto','模型默认']];
  const ratios=protocol==='grok'?[...commonRatios,'2:1','1:2','19.5:9','9:19.5','20:9','9:20',...(grok2?['21:9','5:2']:[])]:[...commonRatios,'4:5','5:4','21:9',...(/gemini-3\.1-flash-image/i.test(model)?['1:4','4:1','1:8','8:1']:[])];
  return {protocol,qualities,ratios:[...ratios,'auto'],resolutions:resolutions.map(value=>[value,value==='auto'?'自动':value]),maxInputImages:protocol==='grok'?(grok2?5:3):14};
}
export function resolveProtocolSize(provider,ratio,resolution) {
  const capabilities=imageCapabilities(provider);
  if(!capabilities.ratios.includes(ratio)||!capabilities.resolutions.some(([value])=>value===resolution))throw new Error('当前生图协议或模型不支持此比例或分辨率，请调整后重新生成');
  return capabilities.protocol==='openai'?resolveSize(ratio,resolution):'auto';
}
