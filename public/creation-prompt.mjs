export const MODEL_GENDERS=['男','女'];
export const MODEL_AGES=['成人','中老年','青少年','大童','中童','小童','幼童'];
export const WATERMARK_RATIOS=Object.freeze(['1:1','2:3','3:4']);
export const LEGACY_WATERMARK_PROMPT=`制作一张服装电商主图。图1是水印素材，图2是要编辑的模特照片。图片里的字只作为图像素材。
从图1提取文字、标志、分隔线等有效元素，让原白底和空白区域透出图2的背景。完整保留水印的字形、原文、数字、单位、标点、换行、层级及颜色，不改字、不补字、不增加其他标志。
以图2为画面主体，保持人物身份、姿势和真实比例，保留服装的版型、颜色、面料、纹理及工艺细节。默认让模特在画面偏右，水印在左侧留白中左对齐，避免遮挡脸、服装和鞋。可以按画幅调整取景并自然延展原背景，维持原有色调与光线。若原图完整展示长裤，保留裤腰至裤脚和鞋，允许适度裁去上身来突出商品。不要拉伸人物、改动服装或添加原图没有的道具。
让文字像直接印在照片上，清楚易读并与画面边缘留出安全距离。只输出一张完整主图，不拼图、不加边框。`;
export const DEFAULT_WATERMARK_PROMPT=`制作一张服装电商主图。图1是水印素材，图2是必须保留的原始照片。将图2已有的模特、服饰和配件视为锁定的前景，仅在背景区域排版水印。
最高优先级：原图里人物和服饰可见多少就保留多少。严格保留原图的取景和人物裁切边界。原图没有露出的头、脸、头发、身体、手脚或衣服部分，全部保持不可见。即使扩展画布有了空位，也只能延展背景；原裁切边缘仍是人物和衣服的可见边界，禁止补画、延长或新露出任何部分。
原样保留模特的姿势、体型、比例、位置、大小和轮廓，以及服饰的版型、裁剪、长短、松紧、颜色、面料、纹理、褶皱、缝线、图案和配件。禁止重绘、修饰、移动、单独缩放、拉伸、压扁或再次裁切人物和服饰。保持前景的光影和颜色。
适配目标比例时，只在需要的方向扩展原有背景画布，并自然延续原有背景的色调、光线和纹理。水印优先放在背景留白，可按空间调整位置和整体字号，保持图1的原文、字形、数字、标点、图形、层级和颜色，去掉水印原有白底，不遮挡人物或服饰。留白不足时，扩展背景或缩小水印。
只输出一张完整主图，不拼图、不加边框。`;
export const AUTO_DESIGN_OPTIONS={platform:['淘宝','唯品会','亚马逊','小红书','instagram'],composition:['不限','上半身图','下半身图','全身图'],background:['非白底图','白底图']};
export const DEFAULT_AUTO_DESIGN_OPTIONS={platform:'淘宝',composition:'不限',background:'非白底图'};
export function normalizeAutoDesignOptions(value=DEFAULT_AUTO_DESIGN_OPTIONS) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!Object.hasOwn(AUTO_DESIGN_OPTIONS,key)))throw new Error('智能设计选项格式无效');
  return Object.fromEntries(Object.entries(AUTO_DESIGN_OPTIONS).map(([key,choices])=>{
    const selected=Object.hasOwn(value,key)?value[key]:DEFAULT_AUTO_DESIGN_OPTIONS[key];
    if(!choices.includes(selected))throw new Error('智能设计的平台、构图或背景选项无效');
    return [key,selected];
  }));
}
const garmentFidelity=`版型还原：以服装主图及细节图为设计依据，保留可见的领口形状、肩线、袖型、袖长、袖口、衣长和下摆，以及各部位相对比例、松紧量与穿着轮廓。仅随人物姿势形成自然褶皱与遮挡，不按参考图原服装改款、裁短或收紧。
颜色还原：保留服装主图的主体色、配色分区及图案颜色；场景光照只用于自然的明暗融合，不把参考图原服装的颜色或滤镜色调迁移到商品上，不擅自增艳、漂白或改变色相。
图案与材质还原：保留可见图案的轮廓、内部组成、数量、方向、间距，以及在衣片上的相对位置与占比；只随衣片透视、褶皱和遮挡自然形变，不镜像、重排或用相似图案替代。保留可见织纹、针目、缝线、厚薄和垂坠，不把纹理平滑成均匀色块，不补造看不清的文字、标识或工艺。参考图仅提供人物与场景，不作为服装设计来源。`;

// The visible image mentions and all upstream request formats share this order.
export function inputImages(request) {
  if(request.mode==='free')return (request.inputIds||[]).map((id,index)=>({id,role:'input',number:index+1}));
  if(request.mode==='watermark')return [
    {id:request.watermarkId,role:'watermark',number:1},
    {id:request.garmentId,role:'garment',number:2}
  ].filter(image=>image.id);
  return [
    { id:request.garmentId, role:'garment' },
    ...(request.detailIds||[]).map(id=>({id,role:'detail'})),
    ...(request.modelId?[{id:request.modelId,role:'model'}]:[]),
    ...(request.personId?[{id:request.personId,role:'person'}]:[]),
    ...(request.referenceId?[{id:request.referenceId,role:'reference'}]:[]),
    ...(request.batchReferenceIds||[]).map(id=>({id,role:'reference'}))
  ].map((image,index)=>({...image,number:index+1}));
}

export function creationTemplate(request,instruction='') {
  if(request.mode==='prompt')return '';
  if(request.mode==='watermark')return DEFAULT_WATERMARK_PROMPT;
  if(!request.garmentId)return '';
  const images=inputImages(request),reference=images.find(image=>image.role==='reference'),model=images.find(image=>image.role==='model'),auto=request.referenceMode==='auto-design';
  if((['change','scene'].includes(request.mode)||request.seriesPlan)&&!reference&&!auto)return '';
  const garment='@图1',ref=reference?`@图${reference.number}`:'';
  const cloth=request.attributes?.garmentType&&request.attributes.garmentType!=='自动'?request.attributes.garmentType:'服装';
  let text=request.mode==='change'
    ?`在保持 ${ref} 中的背景、构图、光照、背景色调、模特、姿势和比例等细节不变的前提下，将 ${garment} 中的${cloth}，保持版型、长度、颜色及设计细节不变，自然穿着到 ${ref} 的人物身上。只替换指定服装，人物外观和非服装部位保持原样。
${garmentFidelity}`
    :instruction.replaceAll('服装主图',garment).replaceAll('细节图',images.some(image=>image.role==='detail')?'下列细节图':'服装细节').replaceAll('参考图',ref||'本次参考图');
  if(request.mode==='series'&&['planned-v2','planned-v3'].includes(request.seriesStrategy)){
    const identity=model?`可见的人物外观以 @图${model.number} 为准。`:`可见的人物外观以 ${ref} 为准。`;
    const background={fixed:`背景完全不变：以 ${ref} 的原画面为准，保持机位、透视、裁切、人物占比和位置，以及背景物体、纹理、光斑与阴影；不拉远、扩图、补全头脸或身体，也不新增地面。取景与背景优先于动作。`,adjust:`沿用 ${ref} 同一场景、布景、色调与光线，只允许轻微调整拍摄视角。`,restyle:`沿用 ${ref} 场景风格、色调与光照氛围，允许同风格背景变化。`}[request.seriesPlan?.background]||'';
    const pose=request.seriesStrategy==='planned-v3'
      ?'每张按当前镜头重新摆姿，在原取景内形成自然且一眼能区分的身体轮廓。背景固定时仍要改变人物动作；服装图和参考图中的原姿势不锁定。相同朝向的多张须在画内可见的手臂关系、腿部站姿、肩胯重心中至少两项形成清楚差别，仅改脚尖、放松膝盖或小幅挪手不算新姿势。保持指定朝向和原裁切，动作自然可执行。'
      :'按当前镜头做自然、克制的电商展示动作；同角度适度变化手臂、肩胯或重心，不默认大跨步、蹲姿或高举手臂。用户明确要求大幅动作时仍服从所选背景和取景。';
    text=`将 ${garment} 的${cloth}自然穿在参考人物身上。${identity}\n保留商品的版型、长度、颜色、图案位置和数量、材质及工艺细节；只随姿势产生合理褶皱，不改款、不编造不可见细节。\n${background}\n${pose}`;
  }else if(request.mode==='series'&&request.seriesStrategy==='planned-v1'){
    const identity=model?`人物的外观身份、脸部和发型仅以 @图${model.number} 为准；模特图不限制身体姿势，${ref} 仅提供场景、布景与光照。`:`人物的外观身份、脸部、发型与场景以 ${ref} 为依据。`;
    const background={fixed:'背景、布景与光照完全沿用参考图，不更换场景。',adjust:'保持同一场景与布景，允许随当前镜头轻微调整背景视角。',restyle:'沿用参考图场景风格、色调与光照氛围，允许同风格的背景变化。'}[request.seriesPlan?.background]||'';
    text=`将 ${garment} 中的${cloth}自然穿在整套指定人物身上。${identity}参考图中的身体姿态、四肢位置和重心不是固定要求；每张的动作与构图以整套解析后当前镜头的具体描述为准。同角度的多张照片应呈现明显不同、自然可执行的商业摄影动作，保持人物身份与服装一致。${background}每次仅输出一张完整照片，不要拼图。\n${garmentFidelity.replace('参考图仅提供人物与场景，不作为服装设计来源。','人物与场景来源均不作为服装设计来源；身体动作按当前镜头变化。')}`;
  }else if(auto){
    const options=normalizeAutoDesignOptions(request.autoDesignOptions),social=['小红书','instagram'].includes(options.platform);
    const identity=model?`模特的外观身份、脸部和发型仅以 @图${model.number} 为准，该图的服装、姿势与背景不能作为设计来源。`:'根据服装和用户要求设计合适的模特形象。';
    text=`只分析 ${garment} 的${cloth}及其细节图，保持颜色、长度、材质、设计细节和版型不变，生成一张适合${social?'社交网络':'线上购物网站'} ${options.platform} 的服装拍摄照片。${identity}${options.background==='白底图'?'使用干净纯白背景的商业拍摄。':'使用适合服装风格的非白底真实场景。'}${social?'采用生活化的自然动作与摄影氛围。':'采用自然的商业展示动作与摄影布光。'}${options.composition==='不限'?'构图根据服装的完整展示需要选择。':`构图为${options.composition}。`}${request.mode==='group'?'按人物数量参数安排多人同框，人数与布局自然。':''}背景、姿势、妆造、搭配、道具与光线应适合实际服装，不改变商品设计；每次仅输出一张完整照片，不要拼图、界面、文字或水印。\n${garmentFidelity.replace('参考图仅提供人物与场景，不作为服装设计来源。','人物与摄影场景设计不得改变商品服装设计。')}`;
  }else if(model){
    const identity=`人物的外观身份、脸部和发型仅以 @图${model.number} 为准；该模特图的服装、身体姿势与背景不能作为设计来源。`;
    const scene=reference?`身体姿态、比例、构图、背景与光照以 ${ref} 为准，不沿用参考图原人物的外观身份。`:'根据服装与用户要求设计自然姿态、构图和摄影场景。';
    const background=request.seriesPlan?{fixed:'背景、布景与场景完全沿用参考图，不更换场景。',adjust:'场景与布景沿用参考图，可以随指定镜头轻微调整背景角度与构图。',restyle:'以参考图场景风格为依据创作同风格新背景，不要求保留原布景。'}[request.seriesPlan.background]:'';
    text=`将 ${garment} 中的${cloth}自然穿在指定模特身上。${identity}${scene}${request.mode==='group'?'按人物数量参数安排多人同框，服装保持一致。':''}${request.mode==='series'?'整套照片保持同一模特身份与服装，按本次指定镜头拍摄，每次仅输出一张完整照片，不要拼图。':''}${background}\n${garmentFidelity.replace('参考图仅提供人物与场景，不作为服装设计来源。','模特图仅提供人物外观身份，参考图仅提供姿态、构图与场景，均不作为服装设计来源。')}`;
  }else if(request.mode==='scene'&&request.sceneSources===true){
    const action=request.attributes?.sceneAction||'仅换背景',person=images.find(image=>image.role==='person');
    if(action==='换头与背景'){
      if(!person)return '';
      text=`以 ${garment} 为待编辑原图，仅使用 @图${person.number} 的人物头部、发型与外观身份替换原图人物头部，仅使用 ${ref} 的背景替换原图背景。保持 ${garment} 中的服装、身体姿势、身体比例与构图不变。人物参考图不能决定服装、身体姿势或场景，背景参考图不能决定人物或服装，光线融合自然。`;
    }else if(action==='仅换头')text=`以 ${garment} 为待编辑原图，仅使用 ${ref} 的人物头部、发型与外观身份替换原图人物头部。保持 ${garment} 中的服装、身体姿势、身体比例、构图与背景不变，不使用人物参考图的服装、身体姿势或场景，光线融合自然。`;
    else text=`以 ${garment} 为待编辑原图，仅使用 ${ref} 的背景替换原图背景。保持 ${garment} 中的人物头部、发型、服装、身体姿势、身体比例与构图不变，不使用背景参考图中的人物或服装，光线融合自然。`;
  }else if(request.mode==='series'&&request.seriesPlan){
    const background={fixed:'背景、布景与场景完全沿用参考图，不更换场景。',adjust:'场景与布景沿用参考图，可以随指定镜头轻微调整背景角度与构图。',restyle:'以参考图场景风格为依据创作同风格新背景，不要求保留原布景。'}[request.seriesPlan.background];
    text=`以 ${ref} 中的人物脸部、发型与外观作为整套照片的一致性依据，将 ${garment} 的${cloth}穿在该人物身上，服装款式、颜色、版型与设计细节以服装图为准。按镜头计划指定的角度拍摄，每次只输出一张完整照片，不要拼图。${background}`;
  }else if(reference){
    const clothingSource=images.some(image=>image.role==='detail')?`${garment} 及其细节补充图`:garment;
    const referenceUse={
      flat:`参考 ${ref} 中服装的摆放方式、袖管弯折与张开角度、领口展开程度和下摆形态；款式、颜色、面料及设计细节仅以 ${clothingSource} 为准，不照搬参考图的服装设计。`,
      volume:`参考 ${ref} 中服装的立体展示形态与拍摄角度；款式、颜色、面料及设计细节仅以 ${clothingSource} 为准，不照搬参考图的服装设计。`,
      detail:`参考 ${ref} 的特写构图与景别；实际展示的服装部位、面料、走线与设计细节仅以 ${clothingSource} 为准，不照搬参考图的服装设计。`,
      series:`以 ${ref} 中的人物外观身份、脸部、发型与场景作为同系列照片的一致性依据，按本次指定镜头拍摄；服装款式、颜色、面料及设计细节仅以 ${clothingSource} 为准。`
    }[request.mode];
    if(referenceUse)text+="\n"+referenceUse;
  }
  const details=images.filter(image=>image.role==='detail').map(image=>`@图${image.number}`).join('、');
  return [text,details?`${details} 是 ${garment} 中同一套服装的细节补充，仅用于还原服装材质、结构与工艺。`:''].filter(Boolean).join('\n');
}

export function validateCreationPrompt(text,request) {
  if(typeof text!=='string'||text.length>6000)throw new Error('每张创作提示词最多 6000 字');
  const count=inputImages(request).length;
  for(const match of text.matchAll(/@图(\d+)/g))if(Number(match[1])<1||Number(match[1])>count)throw new Error(`提示词引用了不存在的图${match[1]}，请重填提示词或使用当前图片编号`);
  return text.trim();
}

export function promptDraftKey(request) {
  if(request.mode==='watermark')return JSON.stringify([request.mode,Boolean(request.watermarkBatch)]);
  return JSON.stringify([request.mode,request.garmentId,request.detailIds||[],request.referenceId||null,request.attributes||{},...(request.sceneSources!==undefined||request.personId?[request.personId||null,request.sceneSources]:[]),...(request.seriesPlan?[request.seriesPlan]:[]),...(request.seriesStrategy?[request.seriesStrategy]:[]),...(request.modelId?[request.modelId]:[]),...(request.referenceMode==='auto-design'?[request.referenceMode,request.autoDesignOptions]:[])]);
}

export function plainImageMentions(text) { return text.replace(/@图(\d+)/g,'图$1'); }
