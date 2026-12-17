import { WATERMARK_RATIOS } from './creation-prompt.mjs';
import { userErrorMessage } from './error-messages.mjs';
import { createWatermarkReview } from './watermark-review.mjs';
import { batchAutoRetryHelp, batchAutoRetryOptions, batchMetricPanels, renderBatchMetricPanels } from './batch-processing.mjs';
import { syncTaskCards } from './history-browser.mjs';
import { thumbnailUrl } from './image-viewer.mjs';

const path='/api/watermark-batches';
const storageKey='xiaoxiejia:watermark-batch-submission:v1';
const draftKey='xiaoxiejia:watermark-batch-rules:v1';
const retryKey='xiaoxiejia:watermark-batch-auto-retries:v1';
const maxWatermarks=99,maxKeywords=10,maxKeywordLength=64;
const taskStates={queued:'排队中',running:'生成中',succeeded:'已生成',failed:'生成失败',interrupted:'已中断',canceled:'已停止'};
const retryStates=new Set(['failed','interrupted','canceled']);
const dateLabel=value=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const previewUnavailable=task=>['deleted','deleting'].includes(task.result?.review);
const mediaAsset=(id,name)=>({id,name,url:`/media/${encodeURIComponent(id)}`});

export function createWatermarkBatch({$,api,escape,icon,confirmAction,openPreview,openComparison,getConfig,getCreationPrompt,getBusy,onBusy,onBalance}){
  const element=id=>$('watermark-batch-'+id);
  const sourceDir=()=>element('dir').value.trim();
  const fileName=()=>element('name').value.trim();
  let visible=false,busy=false,revision=0,pollTimer,scanResult=null,batches=[],current=null,page=0;
  let pending=null,selectedOptions='',tab='records',requestPage=0;
  let watermarks=[],hasDraft=false,editingWatermarkId=null;
  const reviewRoot=element('review-page'),detailsRoot=element('details-page'),tabs=element('tabs');
  const recordsSlot=tabs.parentElement,tabButtons=[...tabs.querySelectorAll('[data-watermark-tab]')];
  const autoRetries=element('auto-retries'),requestsPanel=element('requests-panel');
  autoRetries.innerHTML=batchAutoRetryOptions;
  autoRetries.title=batchAutoRetryHelp;
  element('auto-retries-help').textContent='仅在限流或临时错误时重试，可能计费。';
  try{const saved=localStorage.getItem(retryKey);if(/^[0-5]$/.test(saved??''))autoRetries.value=saved;}catch{}
  autoRetries.onchange=()=>{try{localStorage.setItem(retryKey,autoRetries.value);}catch{}};
  element('metric-panels').innerHTML=batchMetricPanels('watermark-batch',{
    taskNote:'仅显示当前批次。生成结果保存到原图文件夹后计为完成。',
    timingNote:'仅统计本次打开软件后启动的生成轮次；补跑另计一轮。'
  });
  const review=createWatermarkReview({root:reviewRoot,escape,icon,openPreview,openComparison,
    onBatch:id=>run(()=>refreshDetail(id)),onAction:reviewAction,onFolder:openReviewFolder});
  const ratios=()=>getConfig().ratios??WATERMARK_RATIOS;
  function setTab(next,{focus=true,focusStage=false}={}){
    if(next===tab)return;
    tab=next;
    reviewRoot.hidden=next!=='review';
    detailsRoot.hidden=next!=='details';
    const slot=next==='records'?recordsSlot:(next==='review'?reviewRoot:detailsRoot).querySelector('[data-watermark-tab-slot]');
    slot.append(tabs);
    $('workspace').classList.toggle('watermark-review-mode',next==='review');
    $('workspace').classList.toggle('watermark-details-mode',next==='details');
    for(const button of tabButtons){
      const selected=button.dataset.watermarkTab===next;
      button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
    }
    if(next==='review')renderReview();
    else review.hide();
    if(focus){
      const target=focusStage&&next==='review'?reviewRoot.querySelector('[data-stage]'):tabs.querySelector('[aria-selected="true"]');
      if(focusStage&&next==='review')target.tabIndex=-1;
      target.focus({preventScroll:true});
    }
    if(next==='details'){renderDetails();if(current)void run(()=>refreshDetail(current.id));}
  }
  tabs.onclick=event=>{
    const button=event.target.closest('[data-watermark-tab]');
    if(button&&!button.disabled&&visible&&!busyNow())setTab(button.dataset.watermarkTab,{focusStage:true});
  };
  tabs.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    if(busyNow())return;
    const enabled=tabButtons.filter(button=>!button.disabled),index=enabled.findIndex(button=>button.dataset.watermarkTab===tab);
    const next=event.key==='Home'?0:event.key==='End'?enabled.length-1:(index+enabled.length+(event.key==='ArrowLeft'?-1:1))%enabled.length;
    setTab(enabled[next].dataset.watermarkTab);
  };
  function renderReview(){
    const notice=element('feedback');
    review.render(current,selectedOptions,Boolean(busyNow()),notice.classList.contains('watermark-folder-error')?notice.textContent:'');
  }
  function reviewAction(action,tasks,advance){
    return run(async()=>{
      const id=current.id;let detail;
      try{
        for(const task of tasks)detail=await api(`${path}/${id}/review`,{method:'POST',body:{taskId:task.id,assetId:task.outputs[0],action}});
      }catch(error){try{await refreshDetail(id);}catch{}throw error;}
      const deleting=action==='delete'&&detail.sources.flatMap(source=>source.tasks).find(task=>task.id===tasks[0].id&&task.result?.review==='deleting');
      if(!deleting)advance();
      accept(detail);
      if(deleting)throw new Error(deleting.result.error||'无法删除成图，请返回生成记录重试本地操作');
      reviewRoot.querySelector('.bp-source-row.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function openReviewFolder(file){
    return run(async()=>{
      const folder=file.slice(0,Math.max(file.lastIndexOf('/'),file.lastIndexOf('\\'))+1);
      const result=await api('/api/batch-processing/open-folder',{method:'POST',body:{kind:'source',sourceDir:folder}});
      if(!result.opened)throw new Error('无法打开原图所在文件夹');
    });
  }
  try{
    const saved=JSON.parse(localStorage.getItem(draftKey));
    if(Array.isArray(saved)){
      hasDraft=true;
      const unique=new Map();
      for(const item of saved.slice(0,maxWatermarks)){
        if(!/^[a-f0-9]{64}$/.test(item?.id)||!Array.isArray(item.keywords))continue;
        const name=String(item.name||'水印图').slice(0,180);
        const keywords=item.keywords.filter(word=>typeof word==='string'&&word.length&&word.length<=maxKeywordLength).slice(0,maxKeywords);
        unique.set(item.id,{id:item.id,name,keywords});
      }
      watermarks=[...unique.values()];
    }
  }catch{}
  try{
    const saved=JSON.parse(sessionStorage.getItem(storageKey));
    if(saved?.requestId&&saved?.sourceDir&&saved?.fileName)pending=saved;
  }catch{}
  function setPending(value){
    pending=value;
    try{
      if(value)sessionStorage.setItem(storageKey,JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    }catch{}
  }
  const selected=id=>watermarks.some(item=>item.id===id);
  const remaining=()=>maxWatermarks-watermarks.length;
  const watermarkRules=()=>watermarks.map(({id,keywords})=>({watermarkId:id,keywords:[...keywords]}));
  function rulesIssue(){
    if(!watermarks.length)return '请先添加水印图';
    if(watermarks.length>1&&watermarks.some(item=>!item.keywords.length))return '请为每张水印设置匹配规则';
    return '';
  }
  function saveDraft(){
    hasDraft=true;
    try{localStorage.setItem(draftKey,JSON.stringify(watermarks));}catch{}
    renderWatermarks();invalidateScan();
  }
  function addWatermarks(assets){
    if(busy||pending)return 0;
    let count=0;
    for(const asset of assets){
      if(!remaining())break;
      if(selected(asset.id))continue;
      watermarks.push({id:asset.id,name:asset.name,keywords:[]});count++;
    }
    if(count)saveDraft();
    return count;
  }
  function removeWatermark(id){
    if(busy||pending||!selected(id))return;
    watermarks=watermarks.filter(item=>item.id!==id);saveDraft();
  }
  function renderWatermarks(){
    element('watermarks').innerHTML=watermarks.map(({id,name,keywords})=>`<article class="watermark-selection-card">
      <div class="watermark-selection-thumb"><button class="watermark-selection-preview" type="button" data-watermark-rule-preview="${escape(id)}" aria-label="预览水印 ${escape(name)}"><img src="/media/${encodeURIComponent(id)}/thumbnail" alt="" loading="lazy"></button>
      <button type="button" class="watermark-selection-rule" data-watermark-rule="${escape(id)}" aria-label="设置水印规则 ${escape(name)}" title="设置水印规则">规则</button></div>
      <strong title="${escape(name)}">${escape(name)}</strong>
      ${keywords.length?`<span title="${escape(keywords.join('、'))}">${escape(keywords.join('、'))}</span>`:''}
      <button type="button" class="text-button" data-watermark-remove="${escape(id)}" aria-label="移除水印 ${escape(name)}">移除</button>
    </article>`).join('');
  }
  const scanCurrent=()=>Boolean(scanResult&&scanResult.sourceDir===sourceDir()&&scanResult.fileName===fileName());
  const busyNow=()=>busy||getBusy();
  const taskRows=()=>current?.sources?.flatMap(source=>source.tasks)||[];
  const needsRetry=task=>!task.superseded_by&&retryStates.has(task.status)&&task.outputs.length<task.request.count&&!task.hasPendingSave;
  const needsSave=task=>task.result?.status==='failed'||retryStates.has(task.status)&&task.hasPendingSave;
  const active=()=>Boolean(current?.stats?.queued||current?.stats?.running||taskRows().some(task=>task.status==='succeeded'&&task.result?.status==='pending')||
    tab==='details'&&(current?.dashboard?.total?.active||current?.dashboard?.total?.queued));
  const canSubmit=()=>visible&&!busyNow()&&Boolean(pending||!rulesIssue()&&scanCurrent()&&scanResult.total>0&&!scanResult.conflicts?.length&&getConfig().hasKey&&ratios().length);

  function feedback(message='',error=false){
    const node=element('feedback');
    node.textContent=message;node.hidden=!message;node.classList.toggle('watermark-folder-error',error);
    const detailsFeedback=element('details-feedback');
    detailsFeedback.textContent=message;detailsFeedback.hidden=!message;detailsFeedback.classList.toggle('bp-error',error);
  }
  function summary(){
    if(pending)return '正在核对上次提交。继续核对会沿用同一提交记录。';
    const issue=rulesIssue();if(issue)return issue;
    if(!getConfig().hasKey)return '请先配置 API 密钥';
    if(!ratios().length)return '请至少选择一个出图比例';
    if(!scanCurrent())return '请先扫描文件夹';
    if(scanResult.conflicts?.length)return '请先处理水印匹配冲突，再重新扫描';
    return scanResult.total?`${scanResult.total} 张原图 · ${scanResult.total*ratios().length} 次生图请求`:'没有找到匹配的图片';
  }
  function updateControls(){
    const locked=busyNow(),tasks=taskRows();
    for(const id of ['dir','name','pick'])element(id).disabled=locked||Boolean(pending);
    autoRetries.disabled=locked||Boolean(pending);
    element('scan').disabled=locked||Boolean(pending)||!sourceDir()||!fileName()||Boolean(rulesIssue());
    element('add').disabled=locked||Boolean(pending)||!remaining();
    for(const button of element('watermarks').querySelectorAll('button'))button.disabled=locked||Boolean(pending);
    element('refresh').disabled=locked;
    for(const button of tabButtons){
      const target=button.dataset.watermarkTab;
      button.disabled=target!==tab&&(locked||target==='review'&&!current);
    }
    element('select').disabled=locked||!batches.length;
    element('details-select').disabled=locked||!batches.length;
    element('details-refresh').disabled=locked;
    element('sync').disabled=locked||!tasks.some(needsSave);
    element('retry').disabled=locked||!tasks.some(needsRetry);
    element('previous').disabled=locked||page===0;
    element('next').disabled=locked||page>=Math.ceil((current?.sources?.length||0)/20)-1;
    element('history').setAttribute('aria-busy',String(locked));
    detailsRoot.setAttribute('aria-busy',String(locked));
    for(const button of element('records').querySelectorAll('[data-watermark-preview],[data-watermark-record-input]'))button.disabled=locked;
  }
  function recordInputs(source){
    return [
      {id:source.watermarkId,role:'watermark',label:'水印图',name:source.watermarkName||'水印图'},
      {id:source.originalId,role:'original',label:'原图',name:source.relativePath}
    ].filter(asset=>asset.id).map(asset=>({...asset,...mediaAsset(asset.id,asset.name)}));
  }
  function formatTask(task){
    const ratio=escape(task.request.ratio),result=task.result||{},saved=result.status==='saved',unavailable=previewUnavailable(task);
    const state=result.review==='approved'?'审核通过':result.review==='deleted'?'已删除':result.review==='deleting'?'待完成删除':saved?'已保存':needsSave(task)?'待补保存':taskStates[task.status]||task.status;
    const badge=unavailable?'canceled':saved||result.review==='approved'?'succeeded':needsSave(task)?'interrupted':task.status;
    const ratioClass={'1:1':'ratio-square','2:3':'ratio-2-3'}[task.request.ratio]||'';
    const outputId=unavailable?null:task.outputs[0];
    const preview=outputId
      ?`<button type="button" class="result-image ${ratioClass}" data-watermark-preview="${escape(task.id)}" aria-label="预览 ${ratio} 成图"><img src="${escape(thumbnailUrl(mediaAsset(outputId)))}" alt="" loading="lazy" decoding="async"></button>`
      :`<div class="result-placeholder ${ratioClass} ${escape(badge)}">${icon(['queued','running'].includes(badge)?'refresh':'image')}<span>${escape(badge==='succeeded'?'暂无成图':state)}</span></div>`;
    const error=userErrorMessage(result.error||task.error);
    return `<article class="task-card watermark-folder-result" data-watermark-ratio="${ratio}">
      <div class="task-inputs"><strong class="watermark-column-ratio">${ratio}</strong><span class="task-state ${escape(badge)}">${escape(state)}</span></div>
      <div class="result-grid">${preview}</div>
      ${saved&&!unavailable&&result.path?`<p class="watermark-folder-note" title="${escape(result.path)}">${escape(result.path.split(/[\\/]/).at(-1))}</p>`:''}
      ${error?`<p class="watermark-folder-note watermark-folder-error">${escape(error)}</p>`:''}</article>`;
  }
  function renderRecords(sources){
    const records=element('records');
    const entries=sources.map(source=>{
      const tasks=source.tasks.filter(task=>!task.superseded_by);
      const inputs=recordInputs(source).map(asset=>`<button type="button" class="input-mini" data-watermark-record-input="${asset.role}" aria-label="预览${asset.label}" title="${escape(asset.name)}"><img src="${escape(thumbnailUrl(asset))}" alt="" loading="lazy" decoding="async"><span>${asset.label}</span></button>`).join('');
      const html=`<section class="watermark-batch watermark-folder-record" data-source-id="${escape(source.id)}" aria-label="${escape(source.relativePath)}">
        <div class="task-inputs watermark-batch-heading">${inputs}<div class="task-info"><span class="task-id">${escape(source.relativePath)}</span>${source.watermarkName?`<span class="task-date">水印 ${escape(source.watermarkName)}</span>`:''}</div></div>
        <div class="watermark-batch-columns" data-columns="${tasks.length}"></div>
      </section>`;
      return {id:source.id,html,tiles:tasks.map(task=>({id:task.id,html:formatTask(task)}))};
    });
    syncTaskCards(records,entries.length?entries:[{id:'empty',html:'<p class="watermark-folder-empty">扫描文件夹并开始生成后，可在这里查看结果。</p>'}]);
    for(const [index,{tiles}] of entries.entries())syncTaskCards(records.children[index].querySelector('.watermark-batch-columns'),tiles);
  }
  function renderRequests(requests){
    const pageSize=50,pages=Math.max(1,Math.ceil(requests.length/pageSize));
    requestPage=Math.min(requestPage,pages-1);
    const markup=requests.slice(requestPage*pageSize,(requestPage+1)*pageSize).map(task=>
      `<tr title="任务 ID ${escape(task.id)}"><td>${escape(task.relativePath)}</td><td>${escape(task.ratio)}<span class="bp-note">${escape(task.resolution)}</span></td><td>${escape(task.provider)}<span class="bp-note">${escape(task.model)}</span></td>
      <td>${task.attempts} 次</td><td>${task.autoRetries} 次</td><td>${task.elapsedMs?(task.elapsedMs/1000).toFixed(1)+' 秒':'—'}</td><td>${escape(taskStates[task.status]||task.status)}${task.superseded?'（已重新生成）':''}${task.error?`<span class="bp-note bp-error">${escape(task.error)}</span>`:''}</td></tr>`).join('');
    element('request-rows').innerHTML=markup||'<tr><td colspan="7">暂无请求记录</td></tr>';
    element('request-page').textContent=`${requests.length} 项 · 第 ${requestPage+1} / ${pages} 页`;
    element('request-previous').disabled=requestPage===0;
    element('request-next').disabled=requestPage>=pages-1;
  }
  function renderDetails(){
    if(tab!=='details')return;
    const dashboard=current?.dashboard,stats=current?.stats,ready=Boolean(dashboard&&stats);
    const empty=element('metrics-empty'),progress=element('progress-bar');
    empty.hidden=ready;
    empty.textContent=current?(busy?'正在读取当前批次的生成统计。':'暂无统计数据，可刷新后查看。'):'批量生成开始后，选中批次即可查看进度和 API 请求。';
    progress.hidden=!ready;element('metric-panels').hidden=!ready;
    element('progress-label').textContent=ready?`${stats.saved} / ${stats.planned} 张`:'';
    if(!ready){requestsPanel.hidden=true;return;}
    progress.max=stats.planned||1;progress.value=stats.saved;
    const tasks=taskRows(),retryable=tasks.filter(needsRetry),uncertain=retryable.filter(task=>task.attempts>0&&!task.hasPendingDownload).length;
    const taskSummary=`完成 ${stats.saved}/${stats.planned} · 待领取 ${stats.queued} · 生成 ${stats.running} · 结果待核对 ${uncertain}`;
    const taskMetrics=[['总进度',`${stats.saved} / ${stats.planned}`],['待领取',stats.queued],['正在生成',stats.running],
      ['待补跑',retryable.length],['待补保存',tasks.filter(needsSave).length],['结果待核对',uncertain]];
    const submitted=dashboard.requests.reduce((total,task)=>total+task.attempts,0);
    renderBatchMetricPanels(element,escape,{dashboard,taskSummary,taskMetrics,planned:stats.planned,saved:stats.saved,submitted,uncertain});
    const showRequests=!requestsPanel.hidden,button=element('requests');
    button.textContent=showRequests?'收起 API 请求':'查看 API 请求';
    button.setAttribute('aria-expanded',String(showRequests));
    if(showRequests)renderRequests(dashboard.requests);
  }
  function render(){
    const options=batches.map(batch=>`<option value="${escape(batch.id)}">${escape(dateLabel(batch.created))} · ${escape(batch.sourceCount)} 张 · ${escape(batch.config.sourceDir)}</option>`).join('')||'<option value="">暂无批次</option>';
    for(const select of [element('select'),element('details-select')]){
      if(options!==selectedOptions)select.innerHTML=options;
      select.value=current?.id||'';
    }
    selectedOptions=options;
    const sources=current?.sources||[],pages=Math.max(1,Math.ceil(sources.length/20));
    page=Math.min(page,pages-1);
    renderRecords(sources.slice(page*20,(page+1)*20));
    const stats=current?.stats,tasks=taskRows();
    const status=stats?`已保存 ${stats.saved}/${stats.planned} 张 · 排队 ${stats.queued} · 生成中 ${stats.running} · 待补跑 ${tasks.filter(needsRetry).length} · 待补保存 ${tasks.filter(needsSave).length}${stats.approved?` · 已通过 ${stats.approved}`:''}${stats.deleted?` · 已删除 ${stats.deleted}`:''}`:'';
    if(element('stats').textContent!==status)element('stats').textContent=status;
    element('pagination').hidden=pages<=1;
    element('page').textContent=`第 ${page+1} / ${pages} 页`;
    updateControls();renderReview();renderDetails();
  }
  function accept(batch){
    const changedBatch=current?.id!==batch.id;
    if(changedBatch){page=0;requestPage=0;}
    current=batch;
    if(!batches.some(item=>item.id===batch.id))batches=[batch,...batches];
    if(pending?.requestId===batch.requestId)setPending(null);
    if(batch.balance)onBalance(batch.balance);
    render();
    if(changedBatch)element('records').scrollTop=0;
    onBusy();
  }
  const detailUrl=id=>`${path}/${encodeURIComponent(id)}${tab==='details'?'?dashboard=1':''}`;
  async function refreshList(token=revision){
    const result=await api(path);
    if(!visible||token!==revision)return;
    batches=result.batches;
    const recovered=pending&&batches.find(batch=>batch.requestId===pending.requestId);
    const id=recovered?.id||batches.find(batch=>batch.id===current?.id)?.id||batches[0]?.id;
    if(pending&&!recovered&&id===current?.id&&(tab!=='details'||current?.dashboard)){render();return;}
    if(id){
      const detail=await api(detailUrl(id));
      if(!visible||token!==revision)return;
      accept(detail);
      if(recovered)feedback('已找到上次提交的批次。');
    }else {current=null;render();}
  }
  async function refreshDetail(id,token=revision){
    const batch=await api(detailUrl(id));
    if(visible&&token===revision)accept(batch);
  }
  function schedule(){
    clearTimeout(pollTimer);
    if(visible&&(pending||active()))pollTimer=setTimeout(poll,2500);
  }
  async function poll(){
    if(!visible||busyNow()||document.hidden){schedule();return;}
    try{
      if(pending)await refreshList();
      else if(active())await refreshDetail(current.id);
    }catch(error){feedback(userErrorMessage(error),true);}
    finally{schedule();}
  }
  async function run(action){
    if(!visible||busyNow())return;
    busy=true;revision++;clearTimeout(pollTimer);feedback();updateControls();renderReview();
    if(tab==='details'&&!current?.dashboard)renderDetails();
    onBusy();
    try{await action();}
    catch(error){feedback(userErrorMessage(error),true);}
    finally{busy=false;render();onBusy();schedule();}
  }
  function invalidateScan(){
    scanResult=null;
    element('scan-result').textContent='';
    element('scan-result').classList.remove('watermark-folder-error');
    element('scan-details').hidden=true;element('scan-details').open=false;
    element('scan-list').replaceChildren();
    updateControls();onBusy();
  }
  const watermarkName=id=>watermarks.find(item=>item.id===id)?.name||'水印图';
  function showScan(){
    const {total,assignments=[],unmatched=[],conflicts=[],skipped=[]}=scanResult;
    const notes=[`匹配 ${total} 张原图`,`计划请求 API ${total*ratios().length} 次`];
    if(unmatched.length)notes.push(`未匹配 ${unmatched.length} 张（跳过）`);
    if(conflicts.length)notes.push(`冲突 ${conflicts.length} 张（请修改规则）`);
    if(skipped.length)notes.push(`另跳过 ${skipped.length} 项`);
    element('scan-result').textContent=notes.join(' · ');
    element('scan-result').classList.toggle('watermark-folder-error',Boolean(conflicts.length));
    const conflictsText=conflicts.map(({relativePath,watermarkIds})=>`${relativePath} · ${watermarkIds.map(watermarkName).join('、')}`);
    const list=(title,items,limit=30)=>items.length?`<h4>${title}</h4><ul>${items.slice(0,limit).map(item=>`<li>${escape(item)}</li>`).join('')}${items.length>limit?`<li>另有 ${items.length-limit} 项</li>`:''}</ul>`:'';
    element('scan-list').innerHTML=list('水印分配',assignments.map(({watermarkId,count})=>`${watermarkName(watermarkId)} · ${count} 张`),maxWatermarks)+
      list('规则冲突',conflictsText)+list('未匹配的原图',unmatched.map(({relativePath})=>relativePath));
    element('scan-details').hidden=!assignments.length&&!unmatched.length&&!conflicts.length;
    element('scan-details').open=Boolean(conflicts.length);
  }
  element('watermarks').onclick=event=>{
    const button=event.target.closest('button');if(!button||button.disabled)return;
    const id=button.dataset.watermarkRule||button.dataset.watermarkRemove||button.dataset.watermarkRulePreview;
    const item=watermarks.find(mark=>mark.id===id);if(!item)return;
    if(button.hasAttribute('data-watermark-remove')){removeWatermark(id);element('add').focus({preventScroll:true});return;}
    if(button.hasAttribute('data-watermark-rule-preview')){openPreview([{...item,url:`/media/${encodeURIComponent(id)}`}]);return;}
    editingWatermarkId=id;
    element('rule-image').textContent=item.name;
    element('rule-keywords').value=item.keywords.join('\n');
    element('rule-error').hidden=true;
    element('rule-dialog').showModal();
    element('rule-keywords').focus();
  };
  element('rule-form').onsubmit=event=>{
    event.preventDefault();
    const item=watermarks.find(mark=>mark.id===editingWatermarkId);if(!item||busyNow()||pending)return;
    const words=element('rule-keywords').value.split(/[\r\n,，]+/).map(word=>word.trim().normalize('NFC')).filter(Boolean);
    const keywords=[...new Map(words.map(word=>[word.toLowerCase(),word])).values()];
    let error='';
    if(keywords.length>maxKeywords)error=`最多填写 ${maxKeywords} 个关键词。`;
    else if(keywords.some(word=>word.length>maxKeywordLength))error=`每个关键词最多 ${maxKeywordLength} 个字。`;
    else if(keywords.some(word=>/[\x00-\x1f\x7f\\/:*?"<>|]/.test(word)))error='关键词不能包含路径或通配符字符。';
    element('rule-error').textContent=error;element('rule-error').hidden=!error;if(error)return;
    element('rule-dialog').close();
    if(JSON.stringify(item.keywords)!==JSON.stringify(keywords)){item.keywords=keywords;saveDraft();}
    element('watermarks').querySelector(`[data-watermark-rule="${CSS.escape(item.id)}"]`)?.focus({preventScroll:true});
  };
  element('dir').oninput=invalidateScan;
  element('name').oninput=invalidateScan;
  element('pick').onclick=()=>run(async()=>{
    const result=await api('/api/storage/pick',{method:'POST',body:{initialPath:sourceDir()},timeout:190000});
    if(!result.cancelled){element('dir').value=result.path;invalidateScan();}
  });
  element('scan').onclick=()=>run(async()=>{
    invalidateScan();
    try{
      const result=await api(`${path}/scan`,{method:'POST',body:{sourceDir:sourceDir(),fileName:fileName(),watermarkRules:watermarkRules()},timeout:190000});
      if(!Array.isArray(result.assignments)||!Array.isArray(result.unmatched)||!Array.isArray(result.conflicts))throw new Error('请重新打开软件后再扫描。');
      scanResult=result;
    }
    catch(error){
      element('scan-result').textContent=userErrorMessage(error);
      element('scan-result').classList.add('watermark-folder-error');
      throw error;
    }
    element('dir').value=scanResult.sourceDir;element('name').value=scanResult.fileName;
    showScan();
  });
  element('refresh').onclick=()=>run(refreshList);
  element('details-refresh').onclick=()=>run(refreshList);
  element('select').onchange=()=>run(()=>refreshDetail(element('select').value));
  element('details-select').onchange=()=>run(()=>refreshDetail(element('details-select').value));
  const requestsButton=element('requests');
  requestsButton.setAttribute('aria-controls',requestsPanel.id);
  requestsButton.onclick=()=>{
    requestsPanel.hidden=!requestsPanel.hidden;
    renderDetails();
    if(!requestsPanel.hidden)element('requests-title').focus();
  };
  element('request-previous').onclick=()=>{requestPage--;renderDetails();};
  element('request-next').onclick=()=>{requestPage++;renderDetails();};
  function moveRecordPage(step){
    page+=step;render();
    element('records').scrollTop=0;
  }
  element('previous').onclick=()=>moveRecordPage(-1);
  element('next').onclick=()=>moveRecordPage(1);
  element('sync').onclick=()=>run(async()=>{
    accept(await api(`${path}/${current.id}/sync-results`,{method:'POST',body:{},timeout:190000}));
    feedback('已重新检查待保存的结果。');
  });
  element('retry').onclick=()=>run(async()=>{
    const {id,retryToken,config}=current;
    const retries=config.autoRetries?`遇到限流或临时错误时，每张图最多自动重试 ${config.autoRetries} 次。`:'';
    const approved=await confirmAction('补跑未完成的图片','上次请求可能已经生成图片或计费，请先核对接口记录。补跑只处理尚未生成结果的图片。'+retries,'已核对，补跑');
    if(!approved)return;
    try{accept(await api(`${path}/${id}/retry`,{method:'POST',body:{acknowledge:true,retryToken},timeout:190000}));}
    catch(error){
      if(error.status===409)try{await refreshDetail(id);}catch{}
      throw error;
    }
  });
  element('records').onclick=event=>{
    if(busyNow())return;
    const input=event.target.closest('[data-watermark-record-input]');
    if(input){
      const source=current?.sources.find(item=>item.id===input.closest('[data-source-id]').dataset.sourceId);
      if(source){
        const assets=recordInputs(source);
        const index=assets.findIndex(asset=>asset.role===input.dataset.watermarkRecordInput);
        if(index>=0)openPreview(assets,index);
      }
      return;
    }
    const button=event.target.closest('[data-watermark-preview]');
    if(!button)return;
    const task=taskRows().find(item=>item.id===button.dataset.watermarkPreview);
    if(!task?.outputs.length||previewUnavailable(task))return;
    const name=`主图_${task.request.ratio.replace(':','比')}`;
    const assets=task.images?.length?task.images:task.outputs.map(id=>mediaAsset(id,name));
    openPreview(assets.map(asset=>({...asset,downloadTaskId:task.id})),0);
  };
  async function submit(){
    if(!canSubmit())return;
    return run(async()=>{
      if(pending){
        await refreshList();
        if(!pending)return;
      }else{
        const {profileId,quality,resolution,prompt}=getConfig();
        setPending({requestId:crypto.randomUUID(),sourceDir:sourceDir(),fileName:fileName(),scanToken:scanResult.scanToken,watermarkRules:watermarkRules(),profileId,quality,resolution,prompt,ratios:ratios(),creationPrompt:getCreationPrompt(),autoRetries:Number(autoRetries.value)});
      }
      try{
        const batch=await api(path,{method:'POST',body:pending,timeout:190000});
        accept(batch);setPending(null);
        feedback(`已提交 ${batch.sourceCount} 张原图，结果将自动保存到原图旁。`);
      }catch(error){
        if(error.status>=400&&error.status<500){
          setPending(null);
          if(error.status===409)invalidateScan();
          throw error;
        }
        feedback('暂时未收到完整的提交结果，正在核对。继续操作会沿用同一提交记录。',true);
      }
    });
  }
  renderWatermarks();
  return {
    get busy(){return busy;},get pending(){return Boolean(pending);},canSubmit,summary,updateControls,submit,ratiosChanged(){if(scanCurrent())showScan();},
    selected,remaining,addWatermarks,removeWatermark,
    seed(asset){if(!hasDraft&&asset)addWatermarks([asset]);},
    clearSelection(){if(!busy&&!pending){watermarks=[];saveDraft();}},
    setVisible(next){
      if(visible===next)return;
      visible=next;revision++;
      element('retry-option').hidden=!next;
      if(next)void run(refreshList);
      else{
        clearTimeout(pollTimer);setTab('records',{focus:false});
      }
    }
  };
}
