// Shared by the editor and request validation. Tasks still use the existing free queue.
export const FASHION_PRESETS = [
  {id:'fabric-swap',group:'remix',title:'面料替换',roles:['服装原图','面料图'],hint:'保留款式，让面料焕新',instruction:'以 @图1 为原图，仅将服装面料替换为 @图2 的材质和纹理。保留原图的版型、剪裁、领袖下摆、人物、姿势、背景与构图；纹理随衣片透视与褶皱自然变化。不要把面料图里的物体或文字复制到成图。'},
  {id:'pattern-swap',group:'remix',title:'图案替换',roles:['服装原图','图案图'],hint:'把喜欢的图案穿在衣服上',instruction:'以 @图1 为原图，将服装上的印花图案替换为 @图2 中的图案。保留服装版型、底色、面料、人物和背景，只替换指定印花；保持图案的内容、方向和比例，随面料自然贴合。'},
  {id:'recolor',group:'remix',title:'服装换色',roles:['服装原图'],hint:'探索同一款式的更多配色',instruction:'仅改变 @图1 中服装的颜色。保留款式、面料纹理、图案、缝线、自然光影及人物、姿势、背景，不把肤色、配饰或背景一起染色。'},
  {id:'description-edit',group:'remix',title:'描述改款',roles:['服装原图'],briefRequired:true,hint:'用文字修改领型、袖型与细节',instruction:'以 @图1 的服装为基础，严格按用户描述修改指定设计部位。未提到的结构、配色、面料和图案保持不变，保留人物、姿势、背景与构图，使修改后的服装结构合理。'},
  {id:'reference-edit',group:'remix',title:'参考改款',roles:['服装原图','款式参考图'],hint:'融合参考款的设计语言',instruction:'以 @图1 为服装基础，参考 @图2 的服装设计元素进行改款；优先采用用户指定的参考部位。没有指定部位时融合参考款的领型、袖型与装饰语言，保留原款主体廓形。人物、姿势、背景与构图沿用 @图1，不引入 @图2 的人物与背景。'},
  {id:'remove-print',group:'remix',title:'印花去除',roles:['服装原图'],hint:'去除印花，还原纯净面料',instruction:'去除 @图1 服装表面的印花和印制文字，按周围面料补全自然底色、织纹、光影与褶皱。保留服装结构、缝线、纽扣等实体工艺，以及人物、配饰和背景。'},
  {id:'bestseller-variants',group:'create',title:'爆款裂变',roles:['爆款图'],hint:'从一款灵感，延伸全新设计',instruction:'分析 @图1 服装的核心风格、廓形与卖点，设计具有同一风格语言的新款。通过领型、袖型、分割线、口袋或装饰变化形成可辨识的新设计，避免只换姿势或背景。'},
  {id:'bestseller-proposal',group:'create',title:'爆款提案',roles:['爆款图'],hint:'把畅销款发展成设计提案',instruction:'以 @图1 的服装风格和核心卖点为依据，创作新款服装设计提案板。一张画面内清晰展示新款正面、背面与关键工艺细节，配合面料色卡，版面整洁。各视图必须为同一设计；不编造品牌标识、营销数据或无法确认的面料成分。'},
  {id:'detail-create',group:'create',title:'细节生款',roles:['细节参考图'],hint:'让一个细节，成为完整新款',instruction:'从 @图1 的局部服装细节提取设计元素，将其发展为结构完整的新款服装。保留参考细节的造型语言，合理设计其余衣片、廓形、领袖与下摆，不把局部照片简单放大当作完整衣服。'},
  {id:'fabric-create',group:'create',title:'面料生款',roles:['面料图'],hint:'从材质出发，设计适合的新款',instruction:'依据 @图1 面料的可见颜色、纹理、厚薄与垂坠感设计适合该材质的新款服装。服装应体现面料特性与合理工艺，不把面料照片上的背景、标尺或文字当作印花。'},
  {id:'description-create',group:'create',title:'描述生款',roles:[],briefRequired:true,hint:'写下灵感，创作你的下一款',instruction:'根据用户描述创作一款完整、可辨识、结构合理的原创服装设计，落实品类、季节、风格、配色、面料与工艺要求；没有参考图时不假设存在任何输入图片。'}
];
export const fashionPreset=id=>FASHION_PRESETS.find(p=>p.id===id);
export function normalizeFashionDesign(value){
  if(value===undefined||value===null)return null;
  if(value.version===2)return normalizeDesignV2(value);
  if(typeof value!=='object'||Array.isArray(value)||value.version!==1||!fashionPreset(value.preset))throw new Error('服装设计类型无效，请重新选择');
  const color=value.color??'#584638',brief=value.brief??'',strength=value.strength??'适度创新';
  if(typeof color!=='string'||!/^#[\da-f]{6}$/i.test(color))throw new Error('请选择有效的目标颜色');
  if(typeof brief!=='string'||brief.length>4000)throw new Error('设计要求最多 4000 字');
  if(!['保守变化','适度创新','大胆创新'].includes(strength))throw new Error('设计变化程度无效');
  return {version:1,preset:value.preset,color,brief,strength};
}
export function validateFashionInputs(design,inputIds){
  const d=normalizeFashionDesign(design),preset=fashionPreset(d?.preset);
  if(!preset)throw new Error('请选择设计功能');
  if(d.version===2){
    const roles=fashionRoles(d);
    if(!Array.isArray(inputIds)||inputIds.length>10)throw new Error('设计素材最多 10 张');
    if(roles.some((role,i)=>!d.slots[i]||d.slots[i]!==inputIds[i]))throw new Error(`请按槽位添加：${roles.join('、')}；补充图不能替代缺失的原图`);
    if(d.markedIds.some(id=>!inputIds.includes(id)))throw new Error('框选图片已移除，请重新确认素材');
    if(d.preset==='description-edit'&&!d.newStyle.trim()&&!d.brief.trim()&&!d.promptOverride.trim())throw new Error('请填写希望改成的款式');
    if(d.preset==='reference-edit'&&(!d.referenceElement.trim()||!d.targetLocation.trim())&&!d.promptOverride.trim())throw new Error('请填写参考图的设计元素及原图的应用位置');
    return d;
  }
  if(!Array.isArray(inputIds)||inputIds.length!==preset.roles.length)throw new Error(preset.roles.length?`${preset.title}需要按顺序上传：${preset.roles.join('、')}（共 ${preset.roles.length} 张）`:'描述生款仅使用文字，请先移除参考图片');
  if(preset.briefRequired&&!d.brief.trim())throw new Error(`请填写${preset.title}的设计要求`);
  return d;
}
export function fashionPrompt(design,inputIds){
  const d=validateFashionInputs(design,inputIds),p=fashionPreset(d.preset);
  if(d.version===2){
    const text=[d.promptOverride.trim()||fashionTemplate(d),d.brief.trim()?`补充设计要求：${d.brief.trim()}`:'',d.markedIds.length?`输入图片中的红色矩形仅用于定位修改区域，请在生成结果中完全去除框线。`:''].filter(Boolean).join('\n\n');
    validateMentions(text,inputIds);
    if(text.length>6000)throw new Error('完整设计提示词最多 6000 字');
    return text;
  }
  const text=[`服装设计 · ${p.title}`,p.roles.map((role,i)=>`@图${i+1}：${role}。`).join('\n'),p.instruction,
    p.id==='recolor'?`目标颜色：${d.color}，在真实光照下呈现该颜色。`:'',
    p.group==='create'?`设计变化程度：${d.strength}。每次生成独立的新设计方案。`:'',
    d.brief.trim()?`用户的具体设计要求：${d.brief.trim()}`:'',
    p.id==='bestseller-proposal'?'输出一张完整提案板。':'输出一张完整的服装展示图，主体清晰，不拼图，不添加说明文字、水印或界面。'
  ].filter(Boolean).join('\n\n');
  if(/@已移除图\d+/.test(text))throw new Error('设计要求引用的图片已移除，请重新引用');
  for(const match of text.matchAll(/@图(\d+)/g))if(Number(match[1])<1||Number(match[1])>inputIds.length)throw new Error('设计要求引用了不存在的图片，请核对图号');
  return text;
}

// Version 1 remains immutable for existing drafts, retries and re-editing.
// Version 2 models the verified client-side inputs, not a second generation pipeline.
export const FASHION_OUTPUTS=['真人模特上身图','服装平铺图','与原图的图片效果保持一致'];
export const FASHION_GARMENTS=['上装','下装','连体衣/连衣裙','套装'];
export const FASHION_VARIANT_GARMENTS=['原款服装类型','完整全套服装','上装','下装','连衣裙'];
export function fashionRoles(design){
  const p=fashionPreset(design?.preset);
  return design?.version===2&&p?.id==='recolor'?['服装原图','颜色参考图']:p?.roles||[];
}
function normalizeDesignV2(value){
  if(typeof value!=='object'||Array.isArray(value)||!fashionPreset(value.preset))throw new Error('服装设计类型无效，请重新选择');
  const read=(key,fallback='',max=400)=>{const v=value[key]??fallback;if(typeof v!=='string'||v.length>max)throw new Error(`${key==='brief'?'设计要求':'设计参数'}最多 ${max} 字`);return v;};
  const color=read('color','#584638');if(!/^#[\da-f]{6}$/i.test(color))throw new Error('请选择有效的目标颜色');
  const outputType=read('outputType',FASHION_OUTPUTS[0]);if(!FASHION_OUTPUTS.includes(outputType))throw new Error('展示形式无效');
  const looks=value.looks??(value.preset==='bestseller-variants'?4:value.preset==='bestseller-proposal'?3:6);
  if(!Number.isInteger(looks)||looks<1||looks>24)throw new Error('每张图款数应为 1 至 24');
  const roles=fashionRoles(value),slots=value.slots??roles.map(()=>''),markedIds=value.markedIds??[];
  if(!Array.isArray(slots)||slots.length!==roles.length||slots.some(id=>typeof id!=='string'||(id!==''&&!/^[a-f0-9]{64}$/.test(id))))throw new Error('设计素材槽位无效');
  if(!Array.isArray(markedIds)||markedIds.length>10||markedIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))throw new Error('框选素材无效');
  return {version:2,preset:value.preset,color,slots:[...slots],markedIds:[...new Set(markedIds)],looks,outputType,part:read('part','整件服装'),newStyle:read('newStyle'),referenceElement:read('referenceElement'),targetLocation:read('targetLocation'),style:read('style'),garmentType:read('garmentType',value.preset==='bestseller-variants'?'原款服装类型':''),brief:read('brief','',4000),promptOverride:read('promptOverride','',5500)};
}
export function newFashionDesign(preset,assets=[]){
  const design=normalizeFashionDesign({version:2,preset});
  design.slots=fashionRoles(design).map((_,i)=>assets[i]?.id||'');
  return design;
}
// Empty core slots stay in place; supplementary images always follow core slots.
export function fashionAssetSlots(design,assets){
  if(design?.version!==2)return [...assets];
  return [...design.slots.map(id=>assets.find(a=>a.id===id)||null),...assets.filter(a=>!design.slots.includes(a.id))];
}
export function fashionTemplate(value){
  const d=normalizeFashionDesign(value),p=fashionPreset(d.preset);
  if(d.version!==2)throw new Error('旧设计请沿用已保存的提示词');
  const part=d.part.trim()||'整件服装',type=d.garmentType.trim()||'服装',style=d.style.trim()||'协调统一',preserve='保留原图人物、姿势、背景、光照及其他服装元素，未指定的部分不变，衣料纹理、透视与褶皱自然。';
  const remix={
    'fabric-swap':`以 @图1 为服装原图，把${part}的面料替换为 @图2 的材质与纹理，保留原有服装结构。`,
    'pattern-swap':`以 @图1 为服装原图，把${part}的图案换成 @图2 中的图案，使图案随衣片和褶皱自然贴合。`,
    recolor:`以 @图1 为服装原图，将${part}改为 @图2 颜色参考图所示的颜色，保持材质质感与明暗层次。`,
    'description-edit':`修改 @图1 中${part}的款式，目标设计为：${d.newStyle.trim()||d.brief.trim()||'按补充要求调整'}。将修改自然融入完整服装。`,
    'reference-edit':`提取 @图2 的${d.referenceElement.trim()||'指定设计元素'}，应用到 @图1 的${d.targetLocation.trim()||'指定位置'}，使移植的细节与原服装结构自然结合。`,
    'remove-print':`去除 @图1 中${part}表面的印花、印制文字和标志，补全为干净面料。保留缝线、扣件等实体结构。`
  };
  if(p.group==='remix')return `${remix[p.id]}\n\n${preserve}\n\n输出一张修改后的完整图片。补充图仅按补充要求使用，不改变原图和主要参考图的角色。`;
  const concepts={
    'bestseller-variants':'从 @图1 的版型比例、风格、材质、配色与工艺中提取畅销设计特征，在相同消费人群与风格方向上发展新设计。',
    'bestseller-proposal':'分析 @图1 的服装卖点与风格，形成有共同设计语言、结构和细节各不相同的新款提案。',
    'detail-create':'提取 @图1 的局部服装设计细节，以此为核心发展结构完整的新款。',
    'fabric-create':'以 @图1 的面料颜色、纹理、厚薄与垂坠感为设计依据，开发适合这一材质的新款。',
    'description-create':'根据以下风格、品类及补充描述设计新款；如果提供参考图片，仅按描述采用其相关信息。'
  };
  const proposal=p.id==='bestseller-proposal',columns=d.looks<=3?d.looks:Math.ceil(Math.sqrt(d.looks)),rows=Math.ceil(d.looks/columns);
  const framing=proposal?'':d.outputType==='服装平铺图'?(type==='上装'?'每格仅平铺展示一件上装，完整保留袖口与下摆。不要添加下装、鞋、包、配饰或人物。':type==='下装'?'每格仅平铺展示一件下装，完整保留腰头与裤脚或裙摆，不添加上装、鞋或人物。':'按所选品类平铺展示服装，衣物完整，不出现人物、鞋包及无关道具。'):type==='上装'?'构图只展示模特上半身，以完整上装为主体。':type==='下装'?'构图集中于模特下半身，完整展示下装。':'完整展示服装造型。';
  return [concepts[p.id],`在一张图片中展示 ${d.looks} 款不同的${type}设计，采用 ${d.looks} 格系列排版：严格 ${rows} 行 × ${columns} 列，等大的独立格子，每格一个不同款式，格间留细窄间距。${rows*columns>d.looks?'多余格子留白，不增加款数。':''}不是同一款的多个角度，也不是生成 ${d.looks} 张独立图片。${d.style.trim()?`风格方向：${style}。`:''}`,
    `展示形式：${d.outputType}。${proposal?'每套正面全身展示，并标注简洁清晰的设计说明。':'根据品类构图：上装突出上半身，下装突出下半身，连衣裙及套装展示完整造型。不要添加说明文字、标题或水印；服装设计本身的图形、字母与织标可以保留。'}`,
    framing,'各款保持同系列感，在领袖、结构线、口袋、门襟、下摆或工艺细节上形成实际变化。比例合理、材质真实、背景简洁，不只是更换模特姿势，不直接复制参考款独特标志或完整结构。'].filter(Boolean).join('\n\n');
}
function validateMentions(text,inputIds){
  if(/@已移除图\d+/.test(text))throw new Error('设计要求引用的图片已移除，请重新引用');
  for(const match of text.matchAll(/@图(\d+)/g))if(Number(match[1])<1||Number(match[1])>inputIds.length)throw new Error('设计要求引用了不存在的图片，请核对图号');
}
