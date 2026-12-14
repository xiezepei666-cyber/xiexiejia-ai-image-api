import {imageCapabilities} from './image-protocol.mjs';
import {inputImages,DEFAULT_AUTO_DESIGN_OPTIONS} from './creation-prompt.mjs';

const scopes=['main','free','detail','watermark'],protocols=['openai','gemini','grok'];
const fields=['quality','ratio','resolution'];
export const GENERATION_PREFERENCES_KEY='xiaoxiejia-generation-preferences-v1';
const clean=value=>Object.fromEntries(fields.filter(key=>typeof value?.[key]==='string'&&value[key].length<=32).map(key=>[key,value[key]]));

export function compatibleGenerationParameters(provider={},values={},defaults={}){
  const cap=imageCapabilities(provider),choices={quality:cap.qualities.map(([value])=>value),ratio:cap.ratios,resolution:cap.resolutions.map(([value])=>value)};
  const fallback={quality:'auto',ratio:'3:4',resolution:'2K',...clean(defaults)},result={};
  for(const key of fields)result[key]=choices[key].includes(values[key])?values[key]:choices[key].includes(fallback[key])?fallback[key]:key==='resolution'&&choices[key].includes('1K')?'1K':choices[key][0];
  // OpenAI's automatic size is a single parameter, unlike the named tiers of other APIs.
  if(cap.protocol==='openai'&&(result.ratio==='auto'||result.resolution==='auto'))result.ratio=result.resolution='auto';
  return result;
}

export function createGenerationPreferences(getStorage=()=>globalThis.localStorage){
  let memory={version:1,scopes:{}},lastRaw;
  function load(){
    try{
      const raw=getStorage()?.getItem(GENERATION_PREFERENCES_KEY);
      if(raw===lastRaw)return memory;lastRaw=raw;
      if(!raw)return memory;
      if(raw.length>16000)return memory;
      const value=JSON.parse(raw);
      if(value?.version!==1||!value.scopes||typeof value.scopes!=='object')return memory;
      const safe={version:1,scopes:{}};
      for(const scope of scopes){
        const entry=value.scopes[scope];if(!entry||typeof entry!=='object')continue;
        safe.scopes[scope]={last:clean(entry.last),protocols:{}};
        for(const protocol of protocols)if(entry.protocols?.[protocol])safe.scopes[scope].protocols[protocol]=clean(entry.protocols[protocol]);
      }
      return memory=safe;
    }catch{return memory;}
  }
  return {
    read(scope,provider={},defaults={}){
      const entry=load().scopes[scope],protocol=imageCapabilities(provider).protocol;
      return compatibleGenerationParameters(provider,entry?.protocols[protocol]||entry?.last,defaults);
    },
    save(scope,provider={},values={}){
      if(!scopes.includes(scope))return false;
      const data=load(),protocol=imageCapabilities(provider).protocol,parameters=compatibleGenerationParameters(provider,clean(values));
      const entry=data.scopes[scope]||{protocols:{}};
      data.scopes[scope]={last:parameters,protocols:{...entry.protocols,[protocol]:parameters}};memory=data;
      try{const raw=JSON.stringify(data);getStorage()?.setItem(GENERATION_PREFERENCES_KEY,raw);lastRaw=raw;return true;}catch{return false;}
    }
  };
}

export const generationPreferences=createGenerationPreferences();

export const CREATION_PROMPT_PREFERENCES_KEY='xiaoxiejia-creation-prompts-v1';
const promptModes=['change','model','group','series','flat','volume','detail','scene','watermark'];
const imageRoles=['garment','detail','model','person','reference','watermark'];
export function creationPromptPreferenceKey(request={}){
  if(!promptModes.includes(request.mode))return null;
  const auto=request.referenceMode==='auto-design';
  return JSON.stringify([request.mode,auto?['auto-design',...Object.keys(DEFAULT_AUTO_DESIGN_OPTIONS).map(key=>request.autoDesignOptions?.[key]??DEFAULT_AUTO_DESIGN_OPTIONS[key])]:'reference',request.mode==='scene'?[request.attributes?.sceneAction||'仅换背景',request.sceneSources===true]:null,request.mode==='series'?[request.seriesStrategy||'legacy',Boolean(request.seriesPlan),request.seriesPlan?.background||null]:null]);
}
function promptImageBindings(request){
  if(request.mode==='watermark')return [
    {role:'watermark',number:1,ordinal:0},
    {role:'garment',number:2,ordinal:0}
  ];
  const ordinals={};return inputImages(request).filter(image=>typeof image.id==='string'&&image.id&&imageRoles.includes(image.role)).map(image=>({role:image.role,number:image.number,ordinal:ordinals[image.role]=(ordinals[image.role]??-1)+1}));
}
function imageRoleLabel(binding,request){return binding.role==='detail'?`细节图${binding.ordinal+1}`:({garment:request.mode==='scene'?'原图':'服装主图',model:'模特图',person:'人物图',reference:'参考图'})[binding.role]||'图片';}
function validPromptEntry(value){
  return value&&typeof value.text==='string'&&value.text.length<=6000&&Array.isArray(value.images)&&value.images.length<=14&&value.images.every(image=>image&&imageRoles.includes(image.role)&&Number.isInteger(image.ordinal)&&image.ordinal>=0&&image.ordinal<14&&Number.isInteger(image.number)&&image.number>=1&&image.number<=14)&&new Set(value.images.map(image=>image.number)).size===value.images.length&&new Set(value.images.map(image=>`${image.role}:${image.ordinal}`)).size===value.images.length;
}
export function createCreationPromptPreferences(getStorage=()=>globalThis.localStorage){
  let memory={version:1,entries:{}},lastRaw;
  function load(){
    try{
      const raw=getStorage()?.getItem(CREATION_PROMPT_PREFERENCES_KEY);if(raw===lastRaw)return memory;lastRaw=raw;
      if(!raw||raw.length>2*1024*1024)return memory;
      const parsed=JSON.parse(raw);if(parsed?.version!==1||!parsed.entries||typeof parsed.entries!=='object'||Array.isArray(parsed.entries))return memory;
      return memory={version:1,entries:Object.fromEntries(Object.entries(parsed.entries).slice(0,200).filter(([key,value])=>key.length<=800&&validPromptEntry(value)))};
    }catch{return memory;}
  }
  function write(entries){
    try{const storage=getStorage();if(!storage?.setItem)return false;const value={version:1,entries},raw=JSON.stringify(value);storage.setItem(CREATION_PROMPT_PREFERENCES_KEY,raw);memory=value;lastRaw=raw;return true;}catch{return false;}
  }
  return {
    read(request){
      const key=creationPromptPreferenceKey(request),entry=key&&load().entries[key];if(!entry)return null;
      const current=promptImageBindings(request),missing=new Set();
      const text=entry.text.replace(/@图(\d+)/g,(token,number)=>{
        const source=entry.images.find(image=>image.number===Number(number)),target=source&&current.find(image=>image.role===source.role&&image.ordinal===source.ordinal);
        if(target)return `@图${target.number}`;
        const label=source?imageRoleLabel(source,request):`图片${number}`;missing.add(label);return `【缺少${label}】`;
      });
      return {text,missing:[...missing],saved:true};
    },
    save(request,text){
      const key=creationPromptPreferenceKey(request);if(!key)throw new Error('此模式不使用创作提示词模板');
      if(typeof text!=='string'||text.length>6000)throw new Error('创作提示词最多 6000 字');
      if(request.mode==='watermark'&&!text.trim())throw new Error('请填写水印提示词，或点击重填恢复默认');
      if(/【缺少[^】]+】/.test(text))throw new Error('提示词中还有缺少的图片，请先补图或修改引用后保存');
      const images=promptImageBindings(request);
      for(const match of text.matchAll(/@图(\d+)/g))if(!images.some(image=>image.number===Number(match[1])))throw new Error(`图${match[1]}尚未上传，请使用当前图片编号后保存`);
      return write({...load().entries,[key]:{text,images}});
    },
    reset(request){const key=creationPromptPreferenceKey(request);if(!key)return false;const entries={...load().entries};delete entries[key];return write(entries);}
  };
}
export const creationPromptPreferences=createCreationPromptPreferences();
