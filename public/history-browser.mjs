import { freePlanningStatus } from './free-plan.mjs';
import { taskBackupLabel } from './backup-settings.mjs';

const renderedCards=new WeakMap();
// Keep unchanged task DOM alive: polling another task must not reset focus or details.
export function syncTaskCards(container,entries,{preserve=[],onReplace}={}) {
  const retained=new Set(preserve),wanted=new Set(entries.map(entry=>entry.id)),existing=new Map();
  for(const node of [...container.childNodes]){
    if(retained.has(node))continue;
    const saved=renderedCards.get(node);
    if(saved&&wanted.has(saved.id)&&!existing.has(saved.id))existing.set(saved.id,node);
    else node.remove();
  }
  const nextCard=node=>{while(node&&retained.has(node))node=node.nextSibling;return node;};
  let cursor=nextCard(container.firstChild);
  for(const {id,html,signature=html} of entries){
    let node=existing.get(id);
    if(!node||renderedCards.get(node).signature!==signature){
      const template=container.ownerDocument.createElement('template');template.innerHTML=html;
      const replacement=template.content.firstElementChild;
      if(node)onReplace?.(replacement,node);
      renderedCards.set(replacement,{id,signature});
      if(node){if(cursor===node)cursor=replacement;node.replaceWith(replacement);}
      node=replacement;
    }
    if(node!==cursor)container.insertBefore(node,cursor);
    cursor=nextCard(node.nextSibling);
  }
}

// History is another view of the existing tasks. All task actions stay in app.js.
export function createHistoryBrowser({state,$,icon,escape,modes,states,loadTasks,invalidate,renderSelection}) {
  const filters={mode:'',search:'',profileId:'',layout:'',garmentId:'',garmentName:'',groupOffset:0};
  let searchTimer,profileSignature='',typeSignature='',historicalProfiles=[];
  const modeName=mode=>state.modeSpecs[mode]?.title||modes[mode]||mode;
  const date=value=>new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',hour12:false}).slice(0,16);
  const active=()=>state.view==='history';
  const grouped=()=>active()&&filters.layout==='garment'&&!filters.garmentId;
  const searchIcon='<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
  document.querySelector('.history-panel').insertAdjacentHTML('afterbegin','<nav class="history-types asset-only" id="history-types" aria-label="历史创作类型"></nav>');
  document.querySelector('.history-toolbar').insertAdjacentHTML('beforebegin',`<div class="history-browser-head asset-only"><div class="history-breadcrumb"><span>历史创作</span>${icon('chevron')}<strong id="history-scope">全部</strong><button type="button" class="text-button gold" id="history-back" hidden>返回服装列表</button></div><div class="history-layout" id="history-layout" role="group" aria-label="历史创作查看方式"><button type="button" data-history-group="" aria-pressed="true">按类型查看</button><button type="button" data-history-group="garment" aria-pressed="false">按服装查看</button></div></div>`);
  document.querySelector('.history-toolbar').insertAdjacentHTML('afterbegin',`<div class="history-search asset-only">${searchIcon}<input id="history-search" type="search" aria-label="搜索历史创作" placeholder="搜索创作内容、名称或编号…" maxlength="200"></div><select class="asset-only" id="history-profile" aria-label="按历史接口筛选"><option value="">全部接口</option></select><select class="asset-only" id="history-time" aria-label="按创作时间筛选"><option value="">全部时间</option><option value="today">今天</option><option value="last7">近7天</option><option value="last30">近30天</option><option value="custom">自定义日期</option></select>`);
  $('task-list').insertAdjacentHTML('beforebegin','<div class="history-filter-summary asset-only"><span id="history-summary" role="status"></span><button class="text-button gold" type="button" id="history-clear">清除筛选</button></div>');

  function resetPage() {
    invalidate();state.offset=0;state.selected.clear();
    $('task-list').querySelectorAll('[data-select]').forEach(input=>input.checked=false);
    $('task-list').querySelectorAll('.selected').forEach(card=>card.classList.remove('selected'));
    renderSelection();
  }
  function refresh() { clearTimeout(searchTimer);resetPage();syncControls();void loadTasks(true); }
  function syncControls() {
    const entries=[['','全部'],...Object.keys(state.modeSpecs).filter(key=>modes[key]||state.modeSpecs[key]?.title).map(key=>[key,modeName(key)])];
    const signature=JSON.stringify(entries);
    if(signature!==typeSignature){typeSignature=signature;$('history-types').innerHTML=entries.map(([value,label])=>`<button type="button" data-history-mode="${escape(value)}" aria-pressed="${filters.mode===value}">${icon(value?'image':'grid')}<span>${escape(label)}</span></button>`).join('');}
    $('history-types').querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.historyMode===filters.mode)));
    $('history-layout').querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.historyGroup===filters.layout)));
    $('history-scope').textContent=filters.garmentId?filters.garmentName:(filters.mode?modeName(filters.mode):'全部');
    $('history-scope').title=$('history-scope').textContent;
    $('history-back').hidden=!filters.garmentId;
    $('history-search').placeholder=grouped()?'搜索服装名称、编号或创作内容…':'搜索创作内容、名称或编号…';
    $('batch-toggle').disabled=grouped();$('batch-toggle').title=grouped()?'先进入服装，选择具体创作后批量操作':'';
    $('batch-bar').hidden=!state.batch||grouped();
    $('task-list').classList.toggle('garment-groups',grouped());
    $('history-clear').hidden=!(filters.search||filters.mode||filters.profileId||state.from||state.to||$('status-filter').value);
  }
  function updateProfiles(profiles) {
    if(Array.isArray(profiles))historicalProfiles=profiles;
    const options=new Map((state.settings?.profiles||[]).map(profile=>[profile.id,{id:profile.id,name:profile.name}]));
    for(const profile of historicalProfiles)if(!options.has(profile.id))options.set(profile.id,{...profile,name:`${profile.name}（历史接口）`});
    if(filters.profileId&&!options.has(filters.profileId))options.set(filters.profileId,{id:filters.profileId,name:'历史接口'});
    const signature=JSON.stringify([...options.values()]);
    if(signature===profileSignature)return;profileSignature=signature;
    $('history-profile').innerHTML='<option value="">全部接口</option>'+[...options.values()].map(profile=>`<option value="${escape(profile.id)}">${escape(profile.name)}</option>`).join('');
    $('history-profile').value=filters.profileId;
  }
  $('history-types').onclick=event=>{const button=event.target.closest('[data-history-mode]');if(!button)return;filters.mode=button.dataset.historyMode;filters.garmentId='';refresh();};
  $('history-layout').onclick=event=>{const button=event.target.closest('[data-history-group]');if(!button)return;filters.layout=button.dataset.historyGroup;filters.garmentId='';refresh();};
  $('history-search').oninput=()=>{filters.search=$('history-search').value.trim();clearTimeout(searchTimer);resetPage();syncControls();searchTimer=setTimeout(()=>{if(active())void loadTasks(true);},250);};
  $('history-search').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();refresh();}};
  $('history-profile').onchange=()=>{filters.profileId=$('history-profile').value;refresh();};
  const shanghaiDay=value=>value.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  $('history-time').onchange=()=>{
    const value=$('history-time').value;
    if(value==='custom'){$('date-picker').open=true;$('date-from').focus();return;}
    const today=shanghaiDay(new Date());
    state.to=value?today:'';state.from=value?shanghaiDay(new Date(Date.parse(today+'T12:00:00+08:00')-(value==='last7'?6:value==='last30'?29:0)*86400000)):'';
    $('date-from').value=state.from;$('date-to').value=state.to;$('date-label').textContent=value?`${state.from.slice(5)} → ${state.to.slice(5)}`:'日期筛选';$('date-picker').open=false;refresh();
  };
  $('history-clear').onclick=()=>{filters.mode='';filters.search='';filters.profileId='';$('history-search').value='';$('history-profile').value='';$('history-time').value='';state.from='';state.to='';$('date-from').value='';$('date-to').value='';$('date-label').textContent='日期筛选';$('status-filter').value='';refresh();};
  $('history-back').onclick=()=>{const offset=filters.groupOffset;filters.garmentId='';resetPage();state.offset=offset;syncControls();void loadTasks(true);};
  $('task-list').addEventListener('click',event=>{
    const button=event.target.closest('[data-history-garment]');if(!button||!active())return;
    filters.groupOffset=state.offset;filters.garmentId=button.dataset.historyGarment;filters.garmentName=button.dataset.garmentName;refresh();
  });
  // Existing date/status/page controls retain their own actions; clear stale selection first.
  for(const id of ['apply-dates','clear-dates','previous-page','next-page'])$(id).addEventListener('click',()=>{if(!active())return;invalidate();state.selected.clear();renderSelection();if(id==='apply-dates')$('history-time').value=$('date-from').value||$('date-to').value?'custom':'';},true);
  $('status-filter').addEventListener('change',()=>{if(active()){invalidate();state.selected.clear();renderSelection();}},true);

  function card(task) {
    const group=grouped()?task.historyGroup:null,cover=group?task.garment:task.images[0]||task.reference||task.garment;
    const count=group?group.imageCount:task.images.length;
    const open=group?`data-history-garment="${escape(group.garmentId)}" data-garment-name="${escape(task.garment?.name||'服装')}"`:`data-preview-result="${task.id}" data-index="0"${task.mode==='watermark'&&task.images.length?` data-download-task="${escape(task.id)}"`:''}`;
    const selected=state.selected.has(task.id),name=group?task.garment?.name:modeName(task.mode);
    const backup=group?'':taskBackupLabel(task);
    return `<article class="task-card asset-card ${group?'garment-card':''} ${selected?'selected':''}" id="task-${task.id}" data-task-id="${task.id}"><div class="asset-cover"><button type="button" class="asset-photo" ${open} aria-label="${group?'查看服装创作':'查看创作详情'} ${escape(name)}">${cover?`<img src="${cover.url}" alt="${escape(name)}" loading="lazy" decoding="async">`:`<span class="asset-no-image">${icon('image')}<span>${escape(freePlanningStatus(task)||states[task.status]||'暂无图片')}</span></span>`}<span class="asset-count">共 ${count} 张</span></button>${!group?`<span class="task-state ${task.status}">${escape(freePlanningStatus(task)||states[task.status]||task.status)}</span>`:''}${state.batch&&!group?`<label class="asset-select"><input type="checkbox" data-select="${task.id}" aria-label="选择任务 ${task.id.slice(0,8)}" ${selected?'checked':''}></label>`:''}</div><div class="asset-description">${group?`<p class="asset-name" title="${escape(name)}">${escape(name)}</p><p>创作：${group.taskCount} 个任务 · ${count} 张图片</p>`:`<p title="${escape(modeName(task.mode))}（${task.id}）">功能：${escape(modeName(task.mode))} <span>(${task.id.slice(0,8)})</span></p>`}<p>时间：<time datetime="${escape(task.created)}">${date(task.created)}</time></p><p class="asset-profile" title="${escape(task.request.provider?.profileName||'原有接口')}">接口：${escape(task.request.provider?.profileName||'原有接口')}</p>${backup?`<p class="task-backup-label">${escape(backup)}</p>`:''}</div><div class="asset-actions">${group?`<button type="button" class="text-button gold" ${open}>查看全部创作 ${icon('chevron')}</button>`:`<button type="button" class="mini-button ${task.favorite?'favorite':''}" data-action="favorite" data-id="${task.id}" aria-label="${task.favorite?'取消收藏':'收藏'}">${icon('star')}</button>${task.images.length?`<button type="button" class="mini-button" data-action="download" data-id="${task.id}" aria-label="下载此任务图片">${icon('download')}</button>`:''}<button type="button" class="text-button" ${open}>查看详情 ${icon('chevron')}</button>`}</div></article>`;
  }
  return {
    card,
    query:()=>active()?{mode:filters.mode,search:filters.search,profileId:filters.profileId,groupBy:filters.garmentId?'':filters.layout,garmentId:filters.garmentId}:{},
    signature:()=>active()?JSON.stringify(filters):'',
    filtered:()=>active()&&Boolean(filters.mode||filters.search||filters.profileId||filters.garmentId),
    sync(result){
      if(!active())return;
      updateProfiles(result.profiles);syncControls();
      const ids=new Set(result.tasks.map(task=>task.id));for(const id of state.selected)if(!ids.has(id))state.selected.delete(id);
      $('history-summary').textContent=grouped()?`共 ${result.total} 件服装 · ${result.taskTotal??0} 个任务。进入服装后可批量操作；无服装主图的创作请按类型查看。`:`共 ${result.total} 个任务${filters.garmentId?' · 当前服装':''}`;
      if(grouped())state.selected.clear();
    },
    setView(){invalidate();document.body.classList.toggle('history-browser',active());$('workspace').classList.toggle('asset-history',active());if(active())$('page-title').textContent='历史创作';clearTimeout(searchTimer);syncControls();},
  };
}
