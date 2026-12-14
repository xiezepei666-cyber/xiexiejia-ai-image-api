import { createImageEditor } from './image-editor.mjs';
import { thumbnailUrl } from './image-viewer.mjs';
import { uploadImage } from './image-upload.mjs';
import { userErrorMessage } from './error-messages.mjs';

const operations={
  'garment-color':{title:'服装调色',scope:'optional',label:'要调色的服装部位',placeholder:'例如：只修改外套，保留内搭和裤子'},
  repair:{title:'细节修补',scope:'required',label:'修补说明',placeholder:'例如：补齐缺失的袖口，保留原有缝线'},
  scene:{title:'换头换背景',label:'画面要求',placeholder:'例如：改为自然光下的浅灰色摄影棚'},
  wrinkle:{title:'衣服去皱',scope:'optional',label:'需要整理的部位',placeholder:'例如：仅整理衣摆的明显折痕'},
  erase:{title:'消除笔',scope:'required',label:'补充说明',placeholder:'例如：移除路人，按周围纹理补齐背景'},
  repaint:{title:'局部重绘',scope:'required',label:'重绘要求',placeholder:'例如：把框选区域的扣子改成同色暗扣'}
};
const instructions={
  repair:'修补 @图1 中遮罩标记区域的破损或不自然细节，依据邻近区域还原纹理、光影和结构。',
  wrinkle:'淡化 @图1 中服装的多余皱褶，保留自然垂坠、款式、缝线、印花、原色和面料质感。',
  erase:'从 @图1 移除遮罩标记区域的对象或痕迹，根据周围内容自然补齐，不留涂抹、空洞、接缝或模糊边缘。',
  repaint:'按要求重绘 @图1 中遮罩标记区域，衔接原图中的光线、边缘和纹理。'
};
const keepFrame='保持原图取景、画幅和构图；未要求修改的内容和区域保持原样。';

export function createResultDesign({api,onApply,toast=()=>{}}){
  const editor=createImageEditor({
    onConfirm:(result)=>editor.element.dataset.editorMode==='color'?uploadImage(api,result.blob,result.name):undefined
  });
  const dialog=document.createElement('dialog');
  dialog.className='result-design-dialog';
  dialog.setAttribute('aria-labelledby','result-design-title');
  dialog.innerHTML=`<form>
    <header><h2 id="result-design-title"></h2><button type="button" class="icon-button" data-result-cancel aria-label="关闭编辑设置">✕</button></header>
    <div class="result-design-body">
      <img class="result-design-source" alt="待编辑原图">
      <div class="result-design-controls">
        <label data-result-color>目标色<input type="color" value="#7A5037"></label>
        <fieldset data-result-scene>
          <legend>更换内容</legend>
          <select aria-label="更换内容"><option value="background">仅换背景</option><option value="head">仅换头</option><option value="both">换头与背景</option></select>
          <label data-result-head>人物头部参考图<input type="file" accept="image/png,image/jpeg,image/webp"></label>
          <label data-result-background>背景参考图<input type="file" accept="image/png,image/jpeg,image/webp"></label>
        </fieldset>
        <div class="result-design-region" data-result-region>
          <button type="button" class="quiet-button" data-result-mark>标记修改区域</button>
          <button type="button" class="text-button gold" data-result-clear hidden>移除遮罩</button>
          <img alt="区域遮罩预览" hidden>
          <p>白色区域提交为修改参考，黑色区域保留。</p>
        </div>
        <label><span data-result-label></span><textarea rows="3" maxlength="3000"></textarea></label>
      </div>
    </div>
    <footer><p role="alert"></p><button type="button" class="quiet-button" data-result-cancel>取消</button><button type="submit" class="gold-button">载入创作</button></footer>
  </form>`;
  document.body.append(dialog);
  const $=selector=>dialog.querySelector(selector);
  const form=$('form'),source=$('.result-design-source'),description=$('textarea');
  const color=$('[data-result-color] input'),scene=$('[data-result-scene] select');
  const head=$('[data-result-head] input'),background=$('[data-result-background] input');
  const maskPreview=$('[data-result-region] img'),mark=$('[data-result-mark]'),clear=$('[data-result-clear]');
  const alert=$('[role="alert"]'),submit=$('[type="submit"]');
  let active=null;

  function showMask(session,value){
    if(session.maskUrl)URL.revokeObjectURL(session.maskUrl);
    session.mask=value;
    session.maskUrl=value?URL.createObjectURL(value.blob):'';
    if(value)maskPreview.src=session.maskUrl;
    else maskPreview.removeAttribute('src');
    maskPreview.hidden=clear.hidden=!value;
    mark.textContent=value?'重新标记区域':'标记修改区域';
  }
  function showSceneFields(){
    $('[data-result-head]').hidden=scene.value==='background';
    $('[data-result-background]').hidden=scene.value==='head';
  }
  function setBusy(session,value){
    session.busy=value;
    form.setAttribute('aria-busy',String(value));
    for(const el of form.querySelectorAll('button,input,select,textarea'))el.disabled=value;
    submit.textContent=value?'正在载入…':'载入创作';
  }
  function end(accepted){
    const session=active;
    if(!session)return;
    showMask(session,null);
    source.removeAttribute('src');
    active=null;
    dialog.close();
    session.resolve(accepted);
  }
  async function apply(task,payload,action){
    return await onApply(task,payload,action)!==false;
  }
  for(const button of dialog.querySelectorAll('[data-result-cancel]'))button.onclick=()=>{if(!active?.busy)end(false);};
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if(!active?.busy)end(false);
  });
  scene.onchange=showSceneFields;
  clear.onclick=()=>{if(active&&!active.busy)showMask(active,null);};
  mark.onclick=async()=>{
    const session=active;
    if(!session||session.busy)return;
    setBusy(session,true);
    alert.textContent='';
    try{
      const result=await editor.open(session.asset,{mode:'mask',document:session.mask?.document});
      if(result)showMask(session,result);
    }catch(error){alert.textContent=userErrorMessage(error);}
    finally{setBusy(session,false);mark.focus();}
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const session=active;
    if(!session||session.busy)return;
    const {task,asset,action,operation,mask}=session;
    const text=description.value.trim();
    const headFile=action==='scene'&&scene.value!=='background'&&head.files[0];
    const backgroundFile=action==='scene'&&scene.value!=='head'&&background.files[0];
    if(operation.scope==='required'&&!mask){alert.textContent='请先标记需要修改的区域';mark.focus();return;}
    if(action==='repaint'&&!text){alert.textContent='请填写重绘要求';description.focus();return;}
    if(action==='scene'&&!text&&((scene.value!=='background'&&!headFile)||(scene.value!=='head'&&!backgroundFile))){
      alert.textContent='请为每项要更换的内容选择参考图，或填写画面要求';description.focus();return;
    }
    setBusy(session,true);
    alert.textContent='';
    try{
      const assets=[asset];
      async function attach(file,name){
        const uploaded=await uploadImage(api,file,name);
        const existing=assets.findIndex(a=>a.id===uploaded.id);
        if(existing>=0)return `@图${existing+1}`;
        return `@图${assets.push(uploaded)}`;
      }
      let prompt=instructions[action];
      if(action==='garment-color')prompt=`只将 @图1 指定服装部位的颜色调为 ${color.value.toUpperCase()}，保持材质、纹理、缝线、光影、皮肤、配饰和背景。`;
      if(action==='scene'){
        const requirements=[];
        if(scene.value!=='background')requirements.push(headFile?`使用 ${await attach(headFile)} 的头部外观与发型`:'按画面要求更换人物头部');
        if(scene.value!=='head')requirements.push(backgroundFile?`参考 ${await attach(backgroundFile)} 更换背景`:'按画面要求更换背景');
        const retained=scene.value==='background'?'保留人物头部和发型。':scene.value==='head'?'保留背景和光照。':'使替换后的头部与环境光线自然融合。';
        prompt=`编辑 @图1，${requirements.join('，')}。保留服装、人物身体、姿势和比例。${retained}`;
      }
      if(mask){
        const guide=await attach(mask.blob,mask.name);
        prompt+=` ${guide} 是与 @图1 对齐的区域遮罩。只编辑其中白色区域，黑色区域保留；最终只输出编辑后的彩色照片。`;
      }
      if(text)prompt+=`\n补充要求：${text}`;
      prompt+=`\n${keepFrame}`;
      if(await apply(task,{assets,prompt},action))end(true);
      else alert.textContent='当前无法载入创作，请检查创作编辑区后重试。';
    }catch(error){alert.textContent=userErrorMessage(error);}
    finally{setBusy(session,false);}
  };
  return {
    async open(task,asset,action){
      if(!asset?.url||active||editor.element.open)return false;
      if(action==='continue')return apply(task,{assets:[asset]},action);
      if(action==='whole-color'){
        const result=await editor.open(asset,{mode:'color'});
        if(!result)return false;
        const accepted=await apply(task,{assets:[result.value]},action);
        if(accepted)toast('调色图片已保存到本机，并加入创作');
        return accepted;
      }
      const operation=operations[action];
      if(!operation)return false;
      form.reset();
      alert.textContent='';
      source.src=thumbnailUrl(asset);
      $('#result-design-title').textContent=operation.title;
      $('[data-result-label]').textContent=operation.label;
      description.placeholder=operation.placeholder;
      $('[data-result-color]').hidden=action!=='garment-color';
      $('[data-result-scene]').hidden=action!=='scene';
      $('[data-result-region]').hidden=!operation.scope;
      showSceneFields();
      const done=new Promise(resolve=>{active={task,asset,action,operation,resolve};});
      showMask(active,null);
      dialog.showModal();
      return done;
    }
  };
}
