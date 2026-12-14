import {reviewImagePane} from './batch-processing.mjs';
import {createImageViewport,thumbnailUrl} from './image-viewer.mjs';

const labels={pending:'待审图',approved:'审核通过',deleted:'已删除',deleting:'待完成删除',queued:'排队中',running:'生成中',failed:'待补跑',interrupted:'已中断',canceled:'已停止',succeeded:'待补保存'};
const reviewState=task=>task.result?.review&&task.result.review!=='pending'?task.result.review:task.outputs.length&&task.result?.status==='saved'&&!['queued','running'].includes(task.status)?'pending':task.status;
const media=id=>id?{id,url:'/media/'+encodeURIComponent(id)}:null;

export function createWatermarkReview({root,escape,icon,openPreview,openComparison,onBatch,onAction,onFolder}){
  root.innerHTML=`<header class="bp-header"><h2>批量水印审图</h2><div data-watermark-tab-slot></div></header>
  <p class="bp-feedback bp-error" data-feedback role="status" hidden></p>
  <section class="bp-review" aria-label="水印审图">
    <div class="bp-review-toolbar"><div>
      <label>历史批次 <select data-batch></select></label>
      <label>审图状态 <select data-filter><option value="">全部图片</option><option value="pending" selected>待审图</option><option value="approved">审核通过</option><option value="deleted">已删除</option></select></label>
      <span data-position></span><label class="bp-check-all"><input type="checkbox" data-all>全选</label>
      <span class="bp-keyboard">方向键 切换图片 · Enter 审核通过 · 空格 重新生成 · Delete 删除成图 · Ctrl+Z 撤销通过</span>
    </div><div><button type="button" data-move="-1">上一张</button><button type="button" data-move="1">下一张</button><button type="button" class="bp-primary" data-approve-all>选中通过</button></div></div>
    <div class="bp-review-body"><div class="bp-sources" data-sources aria-label="按原图与比例排列的成图"></div><div class="bp-review-stage" data-stage></div></div>
  </section>`;
  const get=name=>root.querySelector('[data-'+name+']');
  const rows=get('sources'),stage=get('stage'),filter=get('filter'),batchSelect=get('batch'),checked=new Set();
  let batchId,all=[],list=[],current,selected,locked=false,views=[],rowMarkup,stageMarkup;
  function destroyViews(){for(const view of views)view.destroy();views=[];}
  function select(key){selected=key;paint();rows.querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});}
  function move(step){const next=list[list.indexOf(current)+step];if(next)select(next.key);}
  function buttonState(){
    const eligible=list.filter(row=>row.state==='pending'),count=eligible.filter(row=>checked.has(row.key)).length;
    get('all').checked=Boolean(count)&&count===eligible.length;get('all').indeterminate=count>0&&count<eligible.length;
    get('all').disabled=locked||!eligible.length;
    get('approve-all').disabled=locked||!count;get('approve-all').textContent=count?`选中通过（${count}）`:'选中通过';
    const index=list.indexOf(current);
    get('position').textContent=`${index+1} / ${list.length} 张成图`;
    get('move').disabled=index<=0;root.querySelector('[data-move="1"]').disabled=index<0||index>=list.length-1;
  }
  function paint(){
    if(root.hidden)return;
    list=all.filter(row=>!filter.value||row.state===filter.value);
    current=list.find(row=>row.key===selected)||list.find(row=>row.state==='pending')||list[0];
    selected=current?.key;
    const markup=list.map(row=>{
      const {key,source,original,result,state,title}=row,thumbnail=state==='approved'?result:original;
      return `<div class="bp-source-row"><input type="checkbox" data-check="${escape(key)}" aria-label="勾选 ${escape(title)}"><button type="button" data-row="${escape(key)}">${thumbnail?`<img src="${escape(thumbnailUrl(thumbnail))}" alt="" loading="lazy" decoding="async">`:''}<span><strong>${escape(source.relativePath)} · ${escape(row.task.request.ratio)}</strong><small class="${state==='approved'?'bp-reviewed':''}">${labels[state]}</small></span></button><button type="button" class="bp-source-preview" data-folder="${escape(key)}" aria-label="打开 ${escape(source.relativePath)} 所在文件夹">预览</button></div>`;
    }).join('');
    if(markup!==rowMarkup){
      const focus=document.activeElement,attribute=['row','check','folder'].find(name=>focus?.hasAttribute('data-'+name)),key=attribute&&focus.dataset[attribute];
      rows.innerHTML=markup;rowMarkup=markup;
      if(key)[...rows.querySelectorAll('[data-'+attribute+']')].find(node=>node.dataset[attribute]===key)?.focus({preventScroll:true});
    }
    for(const [index,node] of Array.from(rows.children).entries()){
      const row=list[index],active=row===current,mark=checked.has(row.key)&&row.state==='pending';
      node.classList.toggle('active',active);node.classList.toggle('checked',mark);
      node.children[0].checked=mark;node.children[0].disabled=locked||row.state!=='pending';
      node.children[1].setAttribute('aria-current',String(active));
    }
    buttonState();
    if(!current){destroyViews();stageMarkup='';stage.innerHTML='<div class="bp-empty"><h3>没有可查看的成图</h3><p>请选择其他审图状态，或返回批量生成记录。</p></div>';return;}
    const {task,original,result,state,title}=current,approved=state==='approved',deleted=state==='deleted';
    const figure=(kind,asset,label,emptyText)=>`<figure><figcaption><span>${label}</span><small>滚轮缩放 · 拖动查看 · 双击还原</small></figcaption>${reviewImagePane({kind,asset,label,emptyText,escape,icon})}</figure>`;
    const next=`<div class="bp-compare${approved||deleted?' bp-single':''}">${approved?'':figure('original',original,'原图','原图不可用')}${deleted?'':figure('candidate',result,approved?'审核通过的成图':'生成图',['queued','running'].includes(state)?'正在生成此比例…':'暂无成图，可返回生成记录补跑。')}</div>`;
    if(next!==stageMarkup){
      destroyViews();stage.innerHTML='<div class="bp-review-heading"><div class="bp-source-title"><h3></h3><span data-state></span></div><div class="bp-actions"><button type="button" data-action="undo">撤销通过</button><button type="button" data-action="delete">删除成图</button><button type="button" data-action="regenerate">重新生成</button><button type="button" class="bp-primary" data-action="approve">审核通过</button></div></div><p class="bp-error bp-review-error" data-result-error hidden></p>'+next;stageMarkup=next;
      for(const viewport of stage.querySelectorAll('[data-bp-viewport]:has(img)')){
        const img=viewport.querySelector('img'),view=createImageViewport({viewport,img,controls:viewport.querySelector('.bp-image-tools'),isVisible:()=>!root.hidden});
        const ready=()=>{view.setReady(Boolean(img.naturalWidth));viewport.querySelector('.bp-image-error').hidden=Boolean(img.naturalWidth);};
        img.onload=ready;img.onerror=ready;if(img.complete)ready();views.push(view);
      }
    }
    const titleNode=stage.querySelector('h3');titleNode.textContent=title;titleNode.title=title;
    get('state').textContent=labels[state];get('state').classList.toggle('bp-reviewed',approved);
    const message=task.result?.error||task.error;get('result-error').textContent=message||'';get('result-error').hidden=!message;
    for(const button of stage.querySelectorAll('[data-action]')){
      const undo=button.dataset.action==='undo';button.hidden=undo?!approved:approved||deleted;
      button.disabled=locked||(undo?!approved:state!=='pending');
    }
  }
  function act(action,targets=[current]){
    if(locked||!targets[0]||targets.some(row=>row.state!==(action==='undo'?'approved':'pending')))return;
    const origin=selected,index=list.indexOf(current),next=list.slice(index+1).find(row=>row.state==='pending'&&!targets.includes(row));
    void onAction(action,targets.map(row=>row.task),()=>{
      for(const row of targets)checked.delete(row.key);
      if(action!=='undo'&&next&&selected===origin)selected=next.key;
    });
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button)return;
    const {row,move:step,action,folder,bpPreview}=button.dataset;
    if(row)select(row);
    else if(step)move(Number(step));
    else if(action)act(action);
    else if(button.hasAttribute('data-approve-all'))act('approve',list.filter(row=>checked.has(row.key)&&row.state==='pending'));
    else if(folder){const item=list.find(row=>row.key===folder);if(item)onFolder(item.source.path);}
    else if(bpPreview&&current){
      const {original,result,title,state}=current,sourcePane=bpPreview==='original';
      if(original&&result&&state!=='approved')openComparison({sources:[original],results:[result],activePane:sourcePane?'source':'result',title});
      else{const image=sourcePane?original:result;if(image)openPreview([image],0);}
    }
  });
  root.addEventListener('change',event=>{
    const input=event.target;
    if(input===filter){paint();return;}
    if(input===batchSelect){onBatch(input.value);return;}
    if(input===get('all'))for(const row of list){if(row.state==='pending'){if(input.checked)checked.add(row.key);else checked.delete(row.key);}}
    else if(input.dataset.check){if(input.checked)checked.add(input.dataset.check);else checked.delete(input.dataset.check);}
    else return;
    paint();
  });
  document.addEventListener('keydown',event=>{
    if(root.hidden||event.defaultPrevented||event.isComposing||document.querySelector('dialog[open]')||event.target.closest('input,textarea,select,[contenteditable=true]'))return;
    const key=event.key,undo=(event.ctrlKey||event.metaKey)&&key.toLowerCase()==='z';
    if(event.altKey||event.shiftKey||!undo&&(event.ctrlKey||event.metaKey))return;
    if(key.startsWith('Arrow')){event.preventDefault();move(key==='ArrowLeft'||key==='ArrowUp'?-1:1);return;}
    if((key==='Enter'||event.code==='Space')&&event.target.closest('button:not([data-row]),a,[role=button]'))return;
    const action=undo?'undo':key==='Enter'?'approve':key==='Delete'?'delete':event.code==='Space'?'regenerate':null;
    if(action){event.preventDefault();if(!event.repeat)act(action);}
  });
  return {render(batch,options,busy,message){
    if(root.hidden)return;
    locked=busy;
    if(batchId!==batch?.id){batchId=batch?.id;selected=null;checked.clear();}
    if(batchSelect.innerHTML!==options)batchSelect.innerHTML=options;
    batchSelect.value=batchId||'';batchSelect.disabled=locked;
    get('feedback').textContent=message;get('feedback').hidden=!message;
    all=(batch?.sources||[]).flatMap(source=>source.tasks.map(task=>{
      const original=media(source.originalId||task.request.garmentId),result=media(task.outputs[0]);
      if(result)Object.assign(result,{downloadTaskId:task.id,name:`主图_${task.request.ratio.replace(':','比')}`});
      return {key:`${source.id}:${task.request.ratio}`,source,task,original,result,state:reviewState(task),title:`${source.relativePath} · ${task.request.ratio}`};
    }));
    paint();
  },hide(){destroyViews();stageMarkup='';}};
}
