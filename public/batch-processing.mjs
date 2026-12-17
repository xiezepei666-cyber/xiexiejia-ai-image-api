import { userErrorMessage } from './error-messages.mjs';
import { taskBackupLabel } from './backup-settings.mjs';
import { uploadImage } from './image-upload.mjs';
import { imageCapabilities } from './image-protocol.mjs';
import { createImageEditor } from './image-editor.mjs';
import { createImageViewport } from './image-viewer.mjs';
import { createReviewImageCache } from './review-image-cache.mjs';

const sourceStates={pending:'待审图',approved:'已覆盖',rejected:'保留原图',applying:'处理中'};
const taskStates={queued:'排队中',running:'生成中',succeeded:'已完成',failed:'生成失败',interrupted:'已中断',canceled:'已停止'};
const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'';
const original=source=>source?.asset||source?.source?.asset||source?.source;
const sourceFolder=source=>typeof source?.path==='string'?source.path.replace(/[^\\/]+$/,''):'';
const candidatesOf=source=>(source?.candidates||[]).filter(candidate=>!candidate.excluded&&!source.excludedAssetIds?.includes(candidate.asset.id));
const colorRecoveryBusy=source=>['pending','running'].includes(source?.colorRecovery?.status);
const hasActiveTasks=source=>colorRecoveryBusy(source)||source?.tasks?.some(task=>['queued','running'].includes(task.status));
const canRetryTask=task=>!task.superseded_by&&['failed','interrupted','canceled'].includes(task.status)&&task.outputs.length<task.request.count;
const retryableTasks=sources=>sources.flatMap(source=>source.status==='pending'?(source.tasks||[]).filter(canRetryTask):[]);
const isColorRecovered=candidate=>candidate?.colorRecovered||candidate?.kind==='color-recovery-v1';
const candidateLabel=candidate=>isColorRecovered(candidate)?'保色校正':candidate?.edited?'编辑候选':'AI 原始候选';
function colorRecoveryNote(source){
  const state=source?.colorRecovery;if(!state||state.status==='none')return '';
  const notes={pending:'等待本地保色校正，原 AI 候选已保留。',running:'正在参照原图校正颜色，完成后会追加一个候选。',succeeded:'已追加保色校正候选；可切换 AI 原始候选比较，确认后再覆盖。',skipped:'本次未校色，原 AI 候选保持可用。',failed:'本地校色未完成，原 AI 候选保持可用；可选中原始候选后重试。',canceled:'本地校色已停止，原 AI 候选保持可用。'};
  return `${notes[state.status]||''}${state.reason?` ${userErrorMessage(state.reason)}`:''}`;
}
const reviewCandidate=source=>{const candidates=candidatesOf(source);return candidates.find(candidate=>candidate.asset.id===source?.selectedAssetId)||candidates[0];};
const canApprove=source=>source?.status==='pending'&&!hasActiveTasks(source)&&Boolean(reviewCandidate(source));
const canRegenerate=source=>source?.status==='pending'&&!hasActiveTasks(source)&&source.tasks?.some(task=>!task.superseded_by);
const isReviewed=source=>['approved','rejected'].includes(source?.status);
const finalReviewAsset=source=>source?.status==='approved'?(source.candidates||[]).find(candidate=>candidate.asset.id===source.selectedAssetId)?.asset:source?.status==='rejected'?original(source):null;
const reviewStatus=source=>isReviewed(source)?`已审图 · ${sourceStates[source.status]}`:sourceStates[source?.status]||source?.status||'';
const fileNameFilterText=value=>Array.isArray(value)?value.join('\n'):value||'';
const sameFileNameFilter=(a,b)=>JSON.stringify(a||'')===JSON.stringify(b||'');
function fileNameFilterValue(text){const names=text.split(/\r?\n/).map(name=>name.trim()).filter(Boolean);return names.length>1?names:names[0]||'';}

export function createReviewUndoHistory({storage,key='xiaoxiejia:batch-review-undo:v1'}={}){
  const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const valid=entry=>entry&&uuid(entry.batchId)&&uuid(entry.sourceId)&&Number.isSafeInteger(entry.revision)&&entry.revision>0;
  const same=(a,b)=>a.batchId===b.batchId&&a.sourceId===b.sourceId&&a.revision===b.revision;
  let entries=[];
  if(storage===undefined)try{storage=globalThis.localStorage;}catch{}
  try{
    const raw=storage?.getItem(key);
    if(typeof raw==='string'&&raw.length<=65536){
      const saved=JSON.parse(raw);
      if(saved?.version===1&&Array.isArray(saved.entries))entries=saved.entries.filter(valid).slice(-100).map(({batchId,sourceId,revision})=>({batchId,sourceId,revision}));
    }
  }catch{}
  const save=()=>{try{storage?.setItem(key,JSON.stringify({version:1,entries}));}catch{}};
  return {
    record(batchId,source){
      const entry={batchId,sourceId:source?.id,revision:source?.revision};
      if(source?.status!=='rejected'||!valid(entry))return null;
      entries=entries.filter(item=>item.batchId!==entry.batchId||item.sourceId!==entry.sourceId);
      entries.push(entry);entries=entries.slice(-100);save();return {...entry};
    },
    latest(batch,sourceId){
      if(!uuid(batch?.id)||!Array.isArray(batch.sources))return null;
      const sources=new Map(batch.sources.map(source=>[source.id,source]));
      for(let i=entries.length-1;i>=0;i--){const entry=entries[i],source=sources.get(entry.sourceId);if((sourceId===undefined||entry.sourceId===sourceId)&&entry.batchId===batch.id&&source?.status==='rejected'&&source.revision===entry.revision)return {...entry};}
      return null;
    },
    remove(entry){
      if(!valid(entry))return false;
      const count=entries.length;entries=entries.filter(item=>!same(item,entry));
      if(count===entries.length)return false;save();return true;
    },
    clear(batchId){entries=batchId===undefined?[]:entries.filter(entry=>entry.batchId!==batchId);save();}
  };
}

export function reviewImagePane({kind,asset,label,emptyText,escape,icon}){
    return `<div class="bp-image-viewport" data-bp-viewport="${kind}" tabindex="0" role="group" aria-label="${label}，滚轮缩放，拖动查看，双击适应窗口">${asset?`<img src="${escape(asset.url)}" data-asset-id="${escape(asset.id)}" alt="${label}" draggable="false"><p class="bp-image-error" hidden>图片载入失败，请刷新后重试。</p><div class="bp-image-tools"><button type="button" data-zoom="fit" aria-label="适应${label}窗口" title="适应窗口">${icon('fit')}</button><button type="button" data-zoom="out" aria-label="缩小${label}" title="缩小">${icon('minus')}</button><button type="button" data-zoom="actual" class="bp-zoom-percent" aria-label="${label}原始像素100%" title="原始像素 100%">100%</button><button type="button" data-zoom="in" aria-label="放大${label}" title="放大">${icon('plus')}</button><button type="button" data-bp-preview="${kind}" aria-label="打开${label}大图" title="打开大图">${icon('image')}</button></div>`:`<span class="bp-image-empty">${escape(emptyText)}</span>`}</div>`;
  }

export const batchAutoRetryOptions=Array.from({length:6},(_,count)=>`<option value="${count}">${count?count+' 次':'0 次（关闭）'}</option>`).join('');
export const batchAutoRetryHelp='选 3 次时，每张图首次请求失败后最多再试 3 次。仅在服务商返回限流或临时错误时重试，重试可能计费。';

export function batchMetricPanels(prefix,{taskNote,timingNote}){
  return `<details class="bp-metric-panel" open><summary>任务概览<span id="${prefix}-task-summary"></span></summary><div class="bp-panel-body"><div class="bp-panel-caption"><p class="bp-note">${taskNote}</p><button type="button" id="${prefix}-requests">查看 API 请求</button></div><div id="${prefix}-task-metrics" class="bp-metrics"></div></div></details>
    <details class="bp-metric-panel" open><summary>运行效率<span id="${prefix}-timing-summary"></span></summary><div class="bp-panel-body"><p class="bp-note">${timingNote}</p><div id="${prefix}-timing-metrics" class="bp-metrics bp-metrics-four"></div></div></details>
    <details class="bp-metric-panel" open><summary>API 接口产能<span id="${prefix}-capacity-summary"></span></summary><div class="bp-panel-body"><div class="bp-table-scroll"><table class="bp-table bp-capacity"><thead><tr><th>API 接口</th><th>调用模型</th><th>单价（元/张）</th><th>历史累计保存张数</th><th>历史累计花销（元）</th><th>当前并发</th><th>并发上限</th><th>历史累计提交次数</th><th>结果待核对</th><th>API 状态</th></tr></thead><tbody id="${prefix}-capacity-rows"></tbody></table></div><p id="${prefix}-capacity-total" class="bp-note"></p><p class="bp-note">表格“历史累计”包含本批、以往批次和其他生图模块。提交次数包含失败与补跑，成功保存张数另计；费用按每次任务保存的单价累计。当前并发与 API 状态为实时值。</p><p class="bp-note">接口共用全局并发上限，可在 API 设置中调整。</p></div></details>`;
}

export function renderBatchMetricPanels(get,escape,{dashboard,taskSummary,taskMetrics,planned,saved,submitted,uncertain}){
  const metric=([label,value])=>`<div><span>${escape(label)}</span><strong>${escape(value)}</strong></div>`;
  const duration=ms=>ms===null||ms===undefined?'未开始':ms<1000?`${ms} 毫秒`:ms<60000?`${(ms/1000).toFixed(1)} 秒`:`${Math.floor(ms/60000)} 分 ${Math.floor(ms/1000)%60} 秒`;
  const average=(ms,n)=>n?duration(Math.round(ms/n)):'暂无';
  const money=cents=>(Number(cents||0)/100).toFixed(2),timing=dashboard?.timing,rows=dashboard?.endpoints||[],total=dashboard?.total||{};
  get('task-summary').textContent=taskSummary;
  get('task-metrics').innerHTML=taskMetrics.map(metric).join('');
  get('timing-summary').textContent=timing?`${timing.active?'本轮运行':'本轮结束'} ${duration(timing.roundMs)} · 平均 ${average(timing.roundMs,timing.roundSaved)}`:'本轮未开始 · 平均暂无';
  get('timing-metrics').innerHTML=[['累计运行',duration(timing?.totalMs)],['累计平均/张',average(timing?.totalMs,timing?.totalSaved)],['本轮运行',duration(timing?.roundMs)],['本轮平均/张',average(timing?.roundMs,timing?.roundSaved)]].map(metric).join('');
  get('capacity-summary').textContent=`本批：计划 ${planned} 张 · 已保存 ${saved} 张 · 已提交 ${submitted} 次 · 待核对 ${uncertain}`;
  get('capacity-rows').innerHTML=rows.map(row=>`<tr><td>${escape(row.name)}${row.historical?'（历史待处理）':''}</td><td>${escape(row.model)}</td><td>${row.priceCents===null?'—':money(row.priceCents)}</td><td>${row.saved}</td><td>${money(row.costCents)}</td><td>${row.active}</td><td title="各接口共同使用全局图片并发上限">共享 ${row.limit}</td><td>${row.submitted}</td><td>${row.unconfirmed}</td><td>${row.active?'生成中':row.queued?'排队中':row.unconfirmed?'待核对':row.saved?'已完成':'空闲'}</td></tr>`).join('')||'<tr><td colspan="10">选择 API 接口后显示产能。</td></tr>';
  get('capacity-total').textContent=`显示 ${rows.length} 个接口（所选 ${rows.filter(r=>!r.historical).length} 个，历史待处理 ${rows.filter(r=>r.historical).length} 个） · 全部接口历史累计：已保存 ${total.saved||0} 张 · 提交 ${total.submitted||0} 次 · 花销 ${money(total.costCents)} 元 · 当前并发 ${total.active||0} · 结果待核对 ${total.unconfirmed||0}`;
}

export function createBatchProcessing({root,api,toast,icon,escape,getSettings, getSettingsBusy=()=>false,openPreview,openComparison,confirmAction,openSettings,onTasks}){
  const $=id=>root.querySelector(`#bp-${id}`);
  let visible=false,busy=false,busyScope='all',loaded=false,tab='process',batches=[],current=null,currentId=null,selectedSourceId=null,defaultPrompt='',scanned=null,pollTimer,viewSequence=0,readSequence=0,editingTarget=null,lastAcceptedKey='',savedFocus=null;
  let profileIds=[],dashboard=null,requestBatch=null,requestPage=0,dashboardSequence=0,backendReady=false,sourceOutputReady=false,retryWithCurrentProfiles=false,autoRetrySupported=false,outputPolicy=null,pendingFolderRequest=null;
  let requestBatches=[];
  let taskList=[],taskListRevision=0,selectedFolderId=null;
  let promptOptionsReady=false,promptTemplates=[],preprocessMode='prompt',referenceImages=[],referenceDraft=[],promptDialogMode='prompt',promptDialogFocus=null,maxReferenceImages=13;
  const maxPromptTemplates=30;
  const referenceAssets=new Map();
  const folderErrors=new Map(),folderScans=new Map();
  const checkedSourceIds=new Set();
  const reviewUndo=createReviewUndoHistory();
  const regenerateProfileKey='xiaoxiejia:batch-review-regenerate-profile';
  let regenerateProfileId='';
  try{regenerateProfileId=localStorage.getItem(regenerateProfileKey)||'';}catch{}
  let reviewViewports=[],reviewViews=new Map();
  const sourceRows=new Map(),reviewMarkup=new WeakMap(),reviewImages=createReviewImageCache();
  let filteredReview=null,renderedRows=null,processingDirty=false,reviewDirection=1;
  const thumbnailUrl=asset=>`/media/${encodeURIComponent(asset.id)}/thumbnail`;
  root.classList.add('batch-processing');
  root.innerHTML=`<header class="bp-header"><div><h2>图片批量处理</h2><p>服饰预处理结果先审图，确认后再覆盖原图。</p></div><div class="bp-tabs" role="tablist" aria-label="批量处理"><button type="button" id="bp-tab-process" role="tab" aria-controls="bp-process" aria-selected="true">服饰预处理</button><button type="button" id="bp-tab-review" role="tab" aria-controls="bp-review" aria-selected="false">预处理审图 <span id="bp-review-count"></span></button><button type="button" id="bp-tab-details" role="tab" aria-controls="bp-details" aria-selected="false">生成详情</button></div></header>
  <p id="bp-feedback" class="bp-feedback" role="status" hidden></p>
  <div id="bp-process" class="bp-process" role="tabpanel" aria-labelledby="bp-tab-process">
    <form id="bp-form" class="bp-setup">
      <div class="bp-setup-heading"><div><h3>图片预处理</h3><p class="bp-note">服饰预处理 · API 模式 · 结果先进入快速审图，人工确认后覆盖原图。</p></div><div class="bp-actions"><button type="button" data-bp-stop-after>完成后终止</button><button type="button" data-bp-cancel>立即停止本批</button><button type="button" data-bp-retry>补跑未完成</button><button type="button" data-bp-settings>API 设置</button><button class="bp-primary" id="bp-start" type="submit">${icon('spark')}开始预处理</button><button type="button" id="bp-collapse" aria-expanded="true" aria-controls="bp-config-body">收起</button></div></div>
      <div id="bp-config-body">
        <section class="bp-section bp-preparation-section">
          <div class="bp-section-heading"><div class="bp-inline-title"><h3>运行准备 · 任务列表</h3><strong class="bp-mode">当前模式：API 预处理</strong></div><span id="bp-folder-summary" class="bp-note" role="status"></span></div>
          <div class="bp-folder-entry"><label class="sr-only" for="bp-source-dir">要添加的文件夹路径</label><input id="bp-source-dir" type="text" placeholder="粘贴文件夹路径后添加，或直接选择文件夹" autocomplete="off"><button type="button" id="bp-add-folder">添加路径</button><button type="button" id="bp-choose">${icon('folder')}添加文件夹</button></div>
          <div class="bp-table-scroll bp-folder-scroll"><table class="bp-table bp-folder-table"><caption class="sr-only">待运行文件夹任务列表，选择一行查看该文件夹的进度与审图</caption><thead><tr><th scope="col">顺序</th><th scope="col">任务 ID</th><th scope="col">文件夹目录</th><th scope="col">独立进度</th><th scope="col">状态</th></tr></thead><tbody id="bp-folder-rows"></tbody></table></div>
          <div class="bp-folder-toolbar"><div class="bp-actions"><button type="button" id="bp-remove-folder">删除</button><button type="button" id="bp-folder-up">上移</button><button type="button" id="bp-folder-down">下移</button><button type="button" data-bp-folder="source">打开图库</button><button type="button" data-bp-review>快速审图</button></div><div class="bp-actions"><button type="button" id="bp-scan">运行自检</button><button type="button" id="bp-document-check">检查文档</button><button type="button" id="bp-edit-file-name">指定图片名</button></div></div>
          <input id="bp-file-name-filter" type="hidden"><p id="bp-file-name-summary" class="bp-note"></p><p class="bp-note">按列表顺序提交，共用下方参数与 API 并发；选择一行查看该文件夹的进度、审图和补跑。</p>
          <div class="bp-scan-row"><span id="bp-scan-summary">选中文件夹后可运行自检</span><strong id="bp-total">尚未扫描图库</strong></div><div id="bp-scan-files" class="bp-scan-files" hidden></div>
        </section>
        <section class="bp-section bp-resources-section"><div class="bp-section-heading"><h3>API 生图资源</h3></div><div class="bp-resources"><div class="bp-parameters"><label>质量<select id="bp-quality" aria-label="批处理质量"></select></label><label>裂变数量<input id="bp-variants" type="number" min="1" max="99" step="1" value="2" required></label><label>生成张数<input id="bp-count" type="number" min="1" max="10" step="1" value="1" required></label><label>API 接口数<input id="bp-endpoint-count" type="number" min="1" max="99" step="1" value="1" required></label><label>比例<select id="bp-ratio" aria-label="批处理比例"></select></label><label>清晰度<select id="bp-resolution" aria-label="批处理清晰度"></select></label></div><div class="bp-actions"><button type="button" id="bp-adjust-profiles">调整 API 接口</button><button type="button" id="bp-api-settings" data-bp-settings>API 设置</button></div></div><p id="bp-profile-summary" class="bp-note"></p><p class="bp-note">每张原图的生成量＝裂变数量 × 生成张数；按所选比例与清晰度匹配输出尺寸。</p>
          <label class="bp-retry-option">自动重试次数<select id="bp-auto-retries" aria-describedby="bp-auto-retries-help" disabled>${batchAutoRetryOptions}</select></label>
          <p id="bp-auto-retries-help" class="bp-note">${batchAutoRetryHelp}</p>
          <label class="bp-color-option"><input id="bp-color-recovery" type="checkbox" checked>生成后自动保色校正</label><p class="bp-note">本地参照原图温和校色，追加新候选；原 AI 候选保留。画面不够对齐时跳过。</p></section>
        <section class="bp-section bp-prompt-section"><div class="bp-section-heading"><div class="bp-inline-title"><h3>服饰预处理提示词</h3><span class="bp-note">保存后从下一次预处理任务开始生效</span></div><div class="bp-actions"><button type="button" id="bp-edit-prompt" class="bp-primary">编辑提示词</button><button type="button" id="bp-reset-prompt">恢复默认</button></div></div><div class="bp-tabs bp-preprocess-switch" id="bp-preprocess-mode" role="group" aria-label="预处理模式" hidden><button type="button" id="bp-preprocess-prompt" data-bp-preprocess-mode="prompt" aria-pressed="true">提示词模式</button><button type="button" id="bp-preprocess-reference" data-bp-preprocess-mode="reference" aria-pressed="false">参考图模式</button></div><input id="bp-prompt" type="hidden"><p id="bp-prompt-summary" class="bp-note"></p><div class="bp-output"><label for="bp-output-dir">自动结果子目录</label><input id="bp-output-dir" readonly><button type="button" data-bp-folder="output">打开结果目录</button></div></section>
        <div class="bp-save-row"><span class="bp-note">补跑使用当前选中的接口，沿用本批原图和生成参数。</span><button type="button" id="bp-save">保存参数</button></div>
      </div>
    </form>
    <section class="bp-progress"><div class="bp-section-heading"><h3>预处理进度 <span id="bp-progress-label">0 / 0 项</span></h3><div class="bp-actions"><span class="bp-note" id="bp-input-status">等待选择图库</span><button type="button" id="bp-refresh">${icon('refresh')}刷新</button></div></div><progress id="bp-progress-bar" max="1" value="0" aria-label="预处理输入准备进度"></progress>
      ${batchMetricPanels('bp',{taskNote:'仅显示当前参考图库预处理批次的持久任务状态。',timingNote:'仅统计本次打开软件后启动的预处理轮次；补跑另计一轮。'})}
      
    </section>
  </div>
  <section id="bp-review" class="bp-review" hidden><div class="bp-review-toolbar"><div><label for="bp-filter">审图状态</label><select id="bp-filter"><option value="">全部图片</option><option value="pending">待审图</option><option value="approved">已覆盖</option><option value="rejected">保留原图</option></select><span id="bp-review-position"></span><button type="button" id="bp-undo-review" aria-keyshortcuts="Control+Z Meta+Z" disabled>撤销当前审图 · Ctrl+Z</button><label class="bp-check-all"><input id="bp-check-all" type="checkbox">全选</label></div><p id="bp-shortcuts" class="bp-shortcuts"><span>快捷键：</span><span><kbd>← / →</kbd> 切换图片</span><span><kbd>↑ / ↓</kbd> 逐张切换</span><span><kbd>1–9</kbd> 选择候选</span><span><kbd>Delete</kbd> 移出候选</span><span><kbd>Enter</kbd> 覆盖原图</span><span><kbd>空格</kbd> 保留原图</span><span><kbd>小键盘 +</kbd> 重新生成</span><span><kbd>Ctrl+Z</kbd> 撤销当前审图</span></p><div><label class="bp-regenerate-model">模型<select id="bp-regenerate-profile" aria-label="重新生成使用的模型"></select></label><button type="button" id="bp-regenerate" title="为当前图片生成一张新候选（小键盘 +）" disabled>重新生成</button><button type="button" id="bp-previous">上一张</button><button type="button" id="bp-next">下一张</button><button type="button" id="bp-approve-selected" class="bp-primary">选中覆盖原图</button></div></div><div class="bp-review-body"><nav id="bp-sources" class="bp-sources" aria-label="待审图原图列表"></nav><div class="bp-review-stage" id="bp-review-stage"></div></div></section>`;

  root.insertAdjacentHTML('beforeend',`
    <dialog id="bp-output-dialog" class="bp-dialog" aria-labelledby="bp-output-title"><header><h3 id="bp-output-title">打开结果目录</h3><button type="button" data-bp-close aria-label="关闭">${icon('close')}</button></header><p class="bp-note">图片分别保存到各自原图文件夹下的“图片预处理结果”。请选择要打开的目录。</p><div id="bp-output-folders" class="bp-profiles"></div><footer><button type="button" data-bp-close>取消</button></footer></dialog>
    <dialog id="bp-file-name-dialog" class="bp-dialog" aria-labelledby="bp-file-name-title"><header><h3 id="bp-file-name-title">指定图片名</h3><button type="button" data-bp-close aria-label="关闭">${icon('close')}</button></header><label for="bp-file-name-draft">要处理的图片名（每行一个）</label><textarea id="bp-file-name-draft" rows="6" maxlength="6000" placeholder="2&#10;3&#10;4" aria-describedby="bp-file-name-help"></textarea><p id="bp-file-name-help" class="bp-note">可填写多个不含扩展名的完整图片名，每行一个。例如分三行填写“2”“3”“4”，会同时处理各款式文件夹中的同名图片，不会匹配“12”或“24”。最多 100 个名称；留空则处理全部图片。</p><p id="bp-file-name-error" class="bp-error" role="alert" hidden></p><p class="bp-note">保存后用于下一批任务，已有批次和补跑范围保持不变。</p><footer><button type="button" id="bp-clear-file-name">清空</button><button type="button" data-bp-close>取消</button><button type="button" id="bp-apply-file-name" class="bp-primary">保存</button></footer></dialog>
    <dialog id="bp-profiles-dialog" class="bp-dialog" aria-labelledby="bp-profiles-title"><header><h3 id="bp-profiles-title">调整 API 接口</h3><button type="button" data-bp-close aria-label="关闭">${icon('close')}</button></header><p class="bp-note">勾选本批使用的接口，按列表顺序轮转。</p><fieldset id="bp-profiles" class="bp-profiles"><legend class="sr-only">选择批量处理使用的 API 接口</legend></fieldset><footer><button type="button" data-bp-settings>管理接口配置</button><button type="button" data-bp-close>取消</button><button type="button" id="bp-apply-profiles" class="bp-primary">确定</button></footer></dialog>
    <dialog id="bp-prompt-dialog" class="bp-dialog" aria-labelledby="bp-prompt-title">
      <header><h3 id="bp-prompt-title">编辑服饰预处理提示词</h3><button type="button" data-bp-close aria-label="关闭">${icon('close')}</button></header>
      <div id="bp-prompt-options" hidden>
        <div class="bp-prompt-options">
          <label for="bp-prompt-template">提示词模板<select id="bp-prompt-template"></select></label>
        </div>
        <p id="bp-preprocess-mode-help" class="bp-note">提示词模式只发送原图和提示词。</p>
        <section id="bp-reference-options" aria-label="参考图" hidden>
          <div class="bp-reference-toolbar"><button type="button" id="bp-add-references">${icon('plus')}添加参考图</button><span class="bp-note" id="bp-reference-status" role="status"></span></div>
          <input id="bp-reference-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
          <ol id="bp-reference-list" class="bp-reference-list" aria-label="参考图发送顺序"></ol>
        </section>
      </div>
      <div class="bp-note-toolbar"><button type="button" id="bp-insert-note">插入自定义备注 <code>{custom_note}</code></button><span id="bp-note-status" class="bp-note" role="status"></span></div>
      <p id="bp-note-help" class="bp-note">目录名如“款号@面料是毛呢”，该目录及下级图片发送 API 时，<code>{custom_note}</code> 会替换为“面料是毛呢”；没有备注则留空。多层目录取最近一级的 @ 备注。</p>
      <label class="sr-only" for="bp-prompt-draft">提示词内容</label><textarea id="bp-prompt-draft" rows="14" maxlength="6000" aria-describedby="bp-note-help"></textarea>
      <p class="bp-note">保存后用于下一批任务，已创建任务和补跑沿用原设置。</p>
      <div id="bp-template-save-panel" class="bp-template-save-panel" hidden>
        <label for="bp-template-name">模板名称</label>
        <div><input id="bp-template-name" maxlength="80" autocomplete="off" placeholder="输入模板名称" aria-describedby="bp-template-status"><button type="button" id="bp-save-template">保存模板</button></div>
        <p id="bp-template-status" class="bp-note" role="status"></p>
      </div>
      <p id="bp-prompt-error" class="bp-note bp-error" role="alert" hidden></p>
      <footer><button type="button" id="bp-save-as-template" aria-expanded="false" aria-controls="bp-template-save-panel" hidden>另存为模板</button><button type="button" data-bp-close>取消</button><button type="button" id="bp-apply-prompt" class="bp-primary">保存提示词</button></footer>
    </dialog>
    <dialog id="bp-check-dialog" class="bp-dialog" aria-labelledby="bp-check-title"><header><h3 id="bp-check-title">运行自检</h3><button type="button" data-bp-close aria-label="关闭">${icon('close')}</button></header><div id="bp-check-report"></div><footer><button type="button" data-bp-close>关闭</button></footer></dialog>
    <section id="bp-details" class="bp-details" role="tabpanel" aria-labelledby="bp-tab-details" hidden>
      <div class="bp-section-heading bp-details-header">
        <div><h3>生成详情</h3><p class="bp-note">查看预处理的原图、生成结果和 API 请求记录。</p></div>
        <div class="bp-details-controls">
          <label>批次记录<select id="bp-batch" aria-label="历史批次"><option value="">暂无批次记录</option></select></label>
          <button type="button" id="bp-load-history" class="bp-primary" disabled>载入此任务</button>
        </div>
      </div>
      <div id="bp-request-records"></div>
      <footer class="bp-details-pagination"><span id="bp-request-page" class="bp-note" role="status"></span><button type="button" id="bp-request-previous" disabled>上一页</button><button type="button" id="bp-request-next" disabled>下一页</button></footer>
    </section>`);
  $('review').setAttribute('role','tabpanel');
  $('review').setAttribute('aria-labelledby','bp-tab-review');
  function feedback(message,error=false){$('feedback').textContent=message;$('feedback').hidden=!message;$('feedback').classList.toggle('bp-error',error);}
  function readFocus(){const node=document.activeElement;if(!root.contains(node))return null;if(node.id)return `#${CSS.escape(node.id)}`;for(const key of ['bpSelectFolder','bpCheckSource','bpCandidate','bpExclude','bpRestore','bpSource','bpPreviewSource'])if(node.dataset[key])return `${node.tagName.toLowerCase()}[data-${key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())}="${CSS.escape(node.dataset[key])}"]`;return null;}
  function restoreFocus(target){if(!target)return;const node=root.querySelector(target)||$('review-stage').querySelector('[data-bp-candidate][aria-pressed=true]')||$('sources').querySelector('.active');if(node&&!node.disabled)node.focus({preventScroll:true});}
  const reviewBrowseControl=node=>node.matches('#bp-filter,#bp-previous,#bp-next,[data-bp-source],[data-zoom],[data-bp-preview]');
  const isPreparationScope=scope=>scope==='prepare'||scope==='prepare-watch';
  const browseScope=scope=>scope==='review'||isPreparationScope(scope);
  const prepareBrowseControl=node=>reviewBrowseControl(node)||node.matches('#bp-tab-process,#bp-tab-review,#bp-collapse');
  const navigationBusy=()=>busy&&!browseScope(busyScope);
  let reviewBrowseChanged=false,retryReviewImages=false;
  function markReviewBrowse(){if(busy&&browseScope(busyScope))reviewBrowseChanged=true;}
  function setBusy(value,scope='all'){
    const previousScope=busyScope,focus=!value&&browseScope(previousScope)?readFocus():null;
    if(value&&!(isPreparationScope(previousScope)&&isPreparationScope(scope))){savedFocus=readFocus();reviewBrowseChanged=false;}busy=value;busyScope=value?scope:'all';root.setAttribute('aria-busy',String(value));
    for(const node of root.querySelectorAll('button,input,select,textarea')){if(value&&(scope==='review'&&reviewBrowseControl(node)||isPreparationScope(scope)&&prepareBrowseControl(node)))continue;node.disabled=value;}
    if(value&&isPreparationScope(scope))updateSummary();
    if(!value){renderedRows=null;renderProfiles();updateSummary();renderBatch();renderReview();if(tab==='details'){renderRequestBatches();renderRequests();}restoreFocus(browseScope(previousScope)?focus:savedFocus);savedFocus=null;}
  }
  const selectedFolder=()=>taskList.find(item=>item.id===selectedFolderId);
  const selectedDirectory=()=>selectedFolder()?.sourceDir||current?.config?.sourceDir||'';
  function settings(){return {sourceDir:selectedDirectory(),fileNameFilter:fileNameFilterValue($('file-name-filter').value),prompt:$('prompt').value,...(promptOptionsReady?{preprocessMode,referenceImageIds:referenceImages.map(asset=>asset.id)}:{}),colorRecovery:$('color-recovery').checked?'source-v1':false,variants:Number($('variants').value),count:Number($('count').value),autoRetries:autoRetrySupported?Number($('auto-retries').value):0,profileIds:[...profileIds],quality:$('quality').value,ratio:$('ratio').value,resolution:$('resolution').value};}
  function folderStatus(item){
    if(item.preparation?.phase==='scan')return '扫描中';
    if(item.preparation?.phase==='validation')return '校验中';
    if(item.preparation?.phase==='commit')return '提交中';
    if(!item.batchId)return folderErrors.has(item.id)?'准备失败':'待运行';
    const stats=item.stats||{};
    if(stats.running)return '生成中';if(stats.queued)return '排队中';if(stats.colorPending||stats.colorRunning)return '保色校正中';
    if(stats.reviewRunning??stats.applying)return '审图处理中';
    if(stats.applying)return '审图未完成';
    if(stats.pending&&(stats.failed||stats.interrupted||stats.canceled))return '需补跑';
    return stats.pending?'待审图':'已完成';
  }
  function renderFolders(){
    const focus=readFocus();
    updateMarkup($('folder-rows'),taskList.length?taskList.map((item,index)=>{
      const stats=item.stats||{},scan=folderScans.get(item.id),planned=item.planned??stats.total*(item.config?.variants||1)*(item.config?.count||1),saved=item.saved??stats.candidates??0;
      const preparation=item.preparation,progress=preparation?.phase==='scan'?'正在扫描图片…':preparation?.phase==='validation'?`校验完成 ${preparation.completed||0} / ${preparation.total||0} 张`:preparation?.phase==='commit'?'正在创建任务…':item.batchId?`${saved} / ${planned||0} 张`:scan&&sameFileNameFilter(scan.fileNameFilter,settings().fileNameFilter)?`${scan.total} 张原图`:'待扫描';
      return `<tr class="${item.id===selectedFolderId?'bp-folder-selected':''}" data-bp-folder-row="${escape(item.id)}"><td><input type="radio" name="bp-folder" data-bp-select-folder="${escape(item.id)}" aria-label="选择第 ${index+1} 个文件夹" ${item.id===selectedFolderId?'checked':''} ${busy?'disabled':''}><span>${index+1}</span></td><td title="${escape(item.id)}">T-${escape(item.id.slice(0,8).toUpperCase())}</td><td><button type="button" data-bp-select-folder="${escape(item.id)}" title="${escape(item.sourceDir)}" ${busy?'disabled':''}>${escape(item.sourceDir)}</button>${folderErrors.has(item.id)?`<p class="bp-error">${escape(userErrorMessage(folderErrors.get(item.id)))}</p>`:''}</td><td>${escape(progress)}</td><td>${folderStatus(item)}</td></tr>`;
    }).join(''):'<tr><td colspan="5" class="bp-folder-empty">先添加文件夹，再点击“开始全部任务”。可连续添加多个文件夹。</td></tr>');
    const selected=selectedFolder(),index=taskList.indexOf(selected),stats=selected?.stats;
    const active=stats&&(stats.queued||stats.running||stats.colorPending||stats.colorRunning||(stats.reviewRunning??stats.applying));
    $('folder-summary').textContent=`${taskList.length} 个文件夹 · ${taskList.filter(item=>!item.batchId).length} 个待运行`;
    $('remove-folder').disabled=busy||!selected||Boolean(active);$('folder-up').disabled=busy||index<=0;$('folder-down').disabled=busy||index<0||index>=taskList.length-1;
    for(const node of root.querySelectorAll('[data-bp-folder="source"],#bp-scan,#bp-document-check'))node.disabled=busy||!selected;
    for(const node of root.querySelectorAll('[data-bp-review]'))node.disabled=busy||!current;
    $('add-folder').disabled=busy||!$('source-dir').value.trim();
    restoreFocus(focus);
  }
  function acceptTaskList(items,revision=taskListRevision){
    const hadSelection=Boolean(selectedFolderId);
    taskList=items||[];taskListRevision=revision;
    if(!taskList.some(item=>item.id===selectedFolderId))selectedFolderId=taskList.find(item=>item.batchId===currentId)?.id||((hadSelection||!loaded)?taskList[0]?.id:null)||null;
    renderFolders();
  }
  async function refreshFolders({force=false,summaryOnly=false}={}){
    const token=readSequence;let result;
    try{result=await api('/api/batch-processing/task-list');}catch(error){if(error.status===404){sourceOutputReady=false;backendReady=false;updateSummary();throw new Error('批处理源码服务尚未更新，统一重启后点击“刷新”即可使用任务列表。');}throw error;}
    if(token!==readSequence||summaryOnly&&(!busy||!isPreparationScope(busyScope))||busy&&!force&&!summaryOnly)return;
    const previousSelection=selectedFolderId;acceptTaskList(result.items,result.revision);const folder=selectedFolder();
    const preparing=taskList.some(item=>item.preparation);
    if(preparing&&!isPreparationScope(busyScope)){watchPreparation();return result;}
    if(summaryOnly){updateSummary();if(busyScope==='prepare-watch'&&!preparing)await finishPreparationWatch();else if(preparing){if(busyScope==='prepare-watch'&&currentId&&!current){await loadBatch(currentId);renderReview();}feedback('正在准备任务，图片校验进度会继续更新，请勿重复提交。');}return result;}
    if(previousSelection!==selectedFolderId||folder&&(folder.batchId||null)!==(current?.id||null))await selectFolder(selectedFolderId);
    else if(folder?.batchId&&JSON.stringify(folder.stats)!==JSON.stringify(current?.stats))await loadBatch(folder.batchId);
    updateSummary();return result;
  }
  function watchPreparation(){
    if(!isPreparationScope(busyScope))setConfigExpanded(false);
    setBusy(true,'prepare-watch');
    // Initial loading had disabled every control; restore only canonical read controls.
    for(const node of root.querySelectorAll('#bp-tab-process,#bp-tab-review,#bp-collapse'))node.disabled=false;
    renderReview();feedback('正在核对任务状态，请勿重复提交；准备进度会继续更新。');
  }
  async function finishPreparationWatch(){
    ++readSequence;
    const folder=selectedFolder();
    if(!reviewBrowseChanged&&folder?.batchId&&(currentId!==folder.batchId||!current))await selectFolder(folder.id);
    else if(folder?.batchId&&currentId===folder.batchId)await loadBatch(folder.batchId);
    const created=taskList.filter(item=>item.batchId).length,remaining=taskList.length-created;
    setBusy(false);
    feedback(`准备已结束：任务列表中 ${created} 个文件夹已创建任务。${remaining?`${remaining} 个尚未创建任务，请检查后再运行；没有自动重试。`:'生成结果进入人工审图。'}`,Boolean(remaining));
  }
  async function saveFolders(items){
    try{
      const value=await api('/api/batch-processing/task-list',{method:'POST',body:{items:items.map(({id,sourceDir})=>({id,sourceDir})),expectedRevision:taskListRevision}});
      const summaries=new Map(taskList.map(item=>[item.id,item]));
      acceptTaskList(value.taskList.map(item=>({...summaries.get(item.id),...item})),value.taskListRevision);
    }catch(error){if(error.status===409)await refreshFolders({force:true});throw error;}
  }
  async function selectFolder(id){
    const item=taskList.find(row=>row.id===id);
    selectedFolderId=item?.id||null;selectedSourceId=null;scanned=folderScans.get(item?.id)||null;checkedSourceIds.clear();clearReviewViews();reviewViews.clear();reviewImages.clear();
    currentId=item?.batchId||null;current=null;dashboard=null;renderBatch();renderReview();renderFolders();renderScan();updateSummary();
    if(item?.batchId)await loadBatch(item.batchId);
    renderFolders();renderScan();updateSummary();
  }
  async function addFolder(sourceDir){
    sourceDir=sourceDir.trim();if(!sourceDir)throw new Error('请先填写文件夹路径，或点击“添加文件夹”');
    const id=crypto.randomUUID();await saveFolders([...taskList,{id,sourceDir}]);$('source-dir').value='';await selectFolder(id);feedback(`已添加文件夹，列表共 ${taskList.length} 项。`);
  }
  function selectedProfiles(){const ids=new Set(profileIds);return (getSettings()?.profiles||[]).filter(profile=>ids.has(profile.id));}
  function referenceLimit(profiles=selectedProfiles()){
    return Math.min(maxReferenceImages,...profiles.map(profile=>imageCapabilities(profile).maxInputImages-1));
  }
  function referenceError(mode,assets,limit=referenceLimit()){
    if(mode!=='reference')return '';
    if(!assets.length)return '请至少添加 1 张参考图。';
    if(assets.length>limit)return `所选接口最多支持 ${limit} 张参考图，请移除多余图片或调整接口。`;
    return assets.some(asset=>!asset.url)?'有参考图已缺失，请移除后重新添加。':'';
  }
  function rememberReferenceAssets(values){
    for(const asset of values.referenceImages||[])referenceAssets.set(asset.id,asset);
  }
  function syncPromptSettings(values){
    rememberReferenceAssets(values);
    if(Array.isArray(values.promptTemplates))promptTemplates=values.promptTemplates;
    preprocessMode=values.preprocessMode==='reference'?'reference':'prompt';
    referenceImages=(values.referenceImageIds||[]).map(id=>referenceAssets.get(id)||{id,name:'参考图',url:`/media/${encodeURIComponent(id)}`});
  }
  function renderProfiles(ids){
    const cfg=getSettings()||{},selected=new Set(ids||profileIds);
    if(!selected.size&&!loaded&&cfg.activeProfileId)selected.add(cfg.activeProfileId);
    const profiles=cfg.profiles||[];
    updateMarkup($('profiles'),profiles.map(profile=>`<label title="${escape(profile.model)}"><input type="checkbox" value="${escape(profile.id)}" ${selected.has(profile.id)&&profile.hasKey?'checked':''} ${busy||!profile.hasKey?'disabled':''}><span>${escape(profile.name)}<small>${escape(profile.model)}${profile.hasKey?'':' · 未配置密钥'}</small></span></label>`).join('')||'<p class="bp-note">请先在接口设置中保存生图接口。</p>');
    const available=new Set(profiles.filter(profile=>profile.hasKey).map(profile=>profile.id));
    for(const input of $('profiles').querySelectorAll('input')){input.checked=selected.has(input.value)&&available.has(input.value);input.disabled=busy||!available.has(input.value);}
  }
  function syncParameters(values={}){
    const profiles=selectedProfiles(),caps=(profiles.length?profiles:[getSettings()||{}]).map(imageCapabilities);
    const choices={quality:caps[0].qualities.filter(([value])=>caps.every(cap=>cap.qualities.some(([v])=>v===value))),ratio:caps[0].ratios.filter(value=>caps.every(cap=>cap.ratios.includes(value))).map(value=>[value,value==='auto'?'自动':value]),resolution:caps[0].resolutions.filter(([value])=>caps.every(cap=>cap.resolutions.some(([v])=>v===value)))};
    for(const [id,options]of Object.entries(choices)){const previous=values[id]??$(id).value;$(id).innerHTML=options.map(([value,label])=>`<option value="${escape(value)}">${escape(label)}</option>`).join('');$(id).value=options.some(([value])=>value===previous)?previous:options.some(([value])=>value===({quality:'auto',ratio:'auto',resolution:'4K'})[id])?({quality:'auto',ratio:'auto',resolution:'4K'})[id]:options[0]?.[0]||'';}
    updateSummary();
  }
  function updateSummary(){
    const values=settings(),profiles=selectedProfiles(),sourceCount=scanned?.sourceDir===values.sourceDir&&sameFileNameFilter(scanned.fileNameFilter,values.fileNameFilter)?scanned.total:null,perSource=values.variants*values.count,total=sourceCount===null?null:sourceCount*perSource;
    $('auto-retries').disabled=busy||!autoRetrySupported;
    $('preprocess-mode').hidden=!promptOptionsReady;
    for(const button of $('preprocess-mode').querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(button.dataset.bpPreprocessMode===preprocessMode));
      button.disabled=busy||!promptOptionsReady;
    }
    $('profile-summary').textContent=`已选 ${profiles.length} 个接口 · 全局并发 ${getSettings()?.concurrency||2}${profiles.length>1?' · 参数只显示所选接口共同支持的选项':''}${profiles.some(p=>imageCapabilities(p).protocol==='openai')&&values.ratio==='auto'&&values.resolution!=='auto'?' · 自动比例按每张原图匹配最接近的支持比例':''}`;
    $('file-name-summary').textContent=Array.isArray(values.fileNameFilter)?`仅处理 ${values.fileNameFilter.length} 个图片名：${values.fileNameFilter.join('、')}（不含扩展名）`:values.fileNameFilter?`仅处理图片名：${values.fileNameFilter}（不含扩展名）`:'处理范围：全部图片';
    $('endpoint-count').value=profiles.length;$('endpoint-count').max=(getSettings()?.profiles||[]).filter(p=>p.hasKey).length||1;
    const referenceIssue=referenceError(values.preprocessMode,referenceImages,referenceLimit(profiles));
    const modeSummary=values.preprocessMode==='reference'?`参考图模式 · ${referenceImages.length} 张参考图`:'提示词模式';
    $('prompt-summary').textContent=`${promptOptionsReady?`${modeSummary} · `:''}已保存提示词（${Array.from(values.prompt).length} 字）${referenceIssue?`。 ${referenceIssue}`:''}`;
    $('prompt-summary').classList.toggle('bp-error',Boolean(referenceIssue));
    $('total').textContent=total===null?'尚未扫描图库':`${sourceCount} 张原图 × ${values.variants||0} 次裂变 × ${values.count||0} 张＝${total||0} 张`;
    $('start').textContent=busy&&isPreparationScope(busyScope)?'正在准备…':'开始全部任务';
    $('start').disabled=busy||!backendReady||getSettingsBusy()||!profiles.length||!values.prompt.trim()||Boolean(referenceIssue)||!taskList.some(item=>!item.batchId)||!values.quality||!values.ratio||!values.resolution;
    if($('prompt-dialog').open)renderPromptDialog();
    renderFolders();
    renderOutputDirectory();
  }
  function sameDirectory(a,b){return Boolean(a&&b)&&String(a).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase()===String(b).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();}
  function approvedNote(source){if(source.cleanupPending)return '原图已覆盖，AI 生成副本尚未清理完成；可点击刷新重试。历史预览保留。';return source.approvedPath&&!sameDirectory(source.approvedPath,source.path)?'此历史批次已确认覆盖，原图快照和历史预览保留。':'本图已按原文件名覆盖，所采用的 AI 生成副本已移除；原图快照和历史预览保留。';}
  function matchingBatch(){return current&&sameDirectory(selectedDirectory(),current.config?.sourceDir)?current:null;}
  function renderOutputDirectory(){
    const scanMatches=scanned&&sameDirectory(scanned.sourceDir,selectedDirectory()),batch=matchingBatch(),directories=(scanMatches?scanned.outputDirs:batch?.outputDirs)||[],description=outputPolicy?.description||'每张原图所在文件夹下的「图片预处理结果」';
    $('output-dir').value=directories.length===1?directories[0]:`${description}${directories.length?`（${directories.length} 个目录）`:''}`;$('output-dir').title=directories.length?directories.join('\n'):description;
  }
  function populate(values={}){
    const retries=Number.isInteger(values.autoRetries)&&values.autoRetries>=0&&values.autoRetries<=5?values.autoRetries:0;
    $('auto-retries').value=String(retries);
    syncPromptSettings(values);
    profileIds=(values.profileIds||[getSettings()?.activeProfileId]).filter(id=>(getSettings()?.profiles||[]).some(p=>p.id===id&&p.hasKey));$('file-name-filter').value=fileNameFilterText(values.fileNameFilter);$('prompt').value=values.prompt??defaultPrompt;$('variants').value=values.variants??2;$('count').value=values.count??1;$('color-recovery').checked=values.colorRecovery!==false;renderProfiles();syncParameters(values);
  }
  function renderScan(){
    if(!scanned){$('scan-summary').textContent=selectedDirectory()?`当前选中：${selectedDirectory()}`:'添加文件夹后可运行自检';$('scan-files').hidden=true;return;}
    $('scan-summary').textContent=`可处理 ${scanned.total} 张${scanned.filteredCount?` · 名称不匹配 ${scanned.filteredCount} 张`:''}${scanned.skipped?.length?` · 跳过 ${scanned.skipped.length} 项`:''}`;
    const files=scanned.files||[],skipped=scanned.skipped||[];
    $('scan-files').innerHTML=`${files.slice(0,16).map(file=>`<p>${escape(file.relativePath)}</p>`).join('')}${files.length>16?`<p>另有 ${files.length-16} 张图片</p>`:''}${skipped.map(file=>`<p class="bp-error">${escape(file.relativePath)}：${escape(userErrorMessage(file.reason))}</p>`).join('')}`;$('scan-files').hidden=!files.length&&!skipped.length;
  }
  function batchLabel(batch){return `${date(batch.created)} · ${batch.sourceCount??batch.stats?.total??0} 张原图${batch.config?.sourceDir?` · ${batch.config.sourceDir}`:''}`;}
  function renderRequestBatches(){
    const options=requestBatches.map(batch=>`<option value="${escape(batch.id)}">${escape(batchLabel(batch))}</option>`).join('');
    updateMarkup($('batch'),options||'<option value="">暂无批次记录</option>');
    $('batch').value=requestBatch?.id||'';
    $('batch').disabled=busy||!requestBatches.length;
  }
  function acceptBatch(batch){
    if(!isPreparationScope(busyScope)&&(batch.stats?.queued||batch.stats?.running)&&(current?.id!==batch.id||!(current.stats?.queued||current.stats?.running)))setConfigExpanded(false);
    if(current?.id!==batch.id)reviewDirection=1;
    if(currentId!==batch.id){checkedSourceIds.clear();clearReviewViews();reviewViews.clear();reviewImages.clear();}
    current=batch;currentId=batch.id;
    const folder=taskList.find(item=>item.batchId===batch.id);if(folder){folder.stats=batch.stats;folder.config=batch.config;folder.planned=(batch.stats?.total||0)*batch.config.variants*batch.config.count;folder.saved=(batch.sources||[]).reduce((sum,source)=>sum+(source.tasks||[]).reduce((n,task)=>n+task.outputs.length,0),0);renderFolders();}
    if(checkedSourceIds.size){const eligible=new Set((batch.sources||[]).filter(canApprove).map(source=>source.id));for(const id of checkedSourceIds)if(!eligible.has(id))checkedSourceIds.delete(id);}
    if(batch.outputPolicy)outputPolicy=batch.outputPolicy;renderOutputDirectory();
    const key=JSON.stringify([batch.id,batch.stats,batch.sources?.map(source=>[source.id,source.status,source.revision,source.undoAvailable,source.undoPending,source.undoUnavailableReason,source.cleanupPending,source.colorRecovery,source.outputDir,source.selectedAssetId,source.error,source.candidates?.map(candidate=>[candidate.asset.id,candidate.excluded,candidate.resultFile,candidate.resultConsumed]),source.excludedAssetIds,source.tasks?.map(task=>[task.id,task.status,task.superseded_by,task.hasPendingDownload,task.hasPendingSave,task.attempts,task.images?.length,task.error])])]);
    if(requestBatch?.id===batch.id){requestBatch=batch;if(tab==='details')renderRequests();}
    dashboard=batch.dashboard;if(key===lastAcceptedKey){renderMetrics();return;}lastAcceptedKey=key;
    const index=batches.findIndex(item=>item.id===batch.id);if(index<0)batches.unshift(batch);else batches[index]={...batches[index],...batch,sources:undefined};
    const focus=readFocus();renderBatch();if(!busy)renderReview();restoreFocus(focus);onTasks?.({tasks:(batch.sources||[]).flatMap(source=>source.tasks||[]),balance:batch.balance});
  }
  function renderBatchIndicators(sources,retryable){
    const active=sources.some(hasActiveTasks);
    for(const button of root.querySelectorAll('[data-bp-stop-after],[data-bp-cancel]'))button.disabled=busy||!active;
    for(const button of root.querySelectorAll('[data-bp-retry]'))button.disabled=busy||!retryable;
    $('review-count').textContent=current?.stats?.pending?String(current.stats.pending):'';
  }
  function renderMetrics(){
    const sources=current?.sources||[],retryable=retryableTasks(sources).length;
    renderBatchIndicators(sources,retryable);if(tab!=='process'){processingDirty=true;return;}processingDirty=false;
    const tasks=sources.flatMap(source=>source.tasks||[]),currentTasks=tasks.filter(task=>!task.superseded_by);
    const count=status=>currentTasks.filter(task=>task.status===status).length;
    const skipped=sources.filter(isReviewed).reduce((total,source)=>total+source.tasks.filter(task=>!task.superseded_by&&!['queued','running','succeeded'].includes(task.status)).length,0);
    const completed=count('succeeded')+skipped,saved=tasks.reduce((total,task)=>total+task.outputs.length,0);
    const uncertain=sources.reduce((total,source)=>total+(source.needsAcknowledgement?source.tasks.filter(task=>task.attempts>0&&canRetryTask(task)).length:0),0);
    $('progress-label').textContent=`${currentTasks.length} / ${currentTasks.length} 项`;$('progress-bar').max=currentTasks.length||1;$('progress-bar').value=currentTasks.length;
    $('input-status').textContent=currentTasks.length?current?.stats?.colorPending||current?.stats?.colorRunning?'正在本地保色校正，原 AI 结果已保留。':'当前文件夹：API 输入已准备；生成结果进入快速审图。':'选中列表中的文件夹后查看进度';
    const taskSummary=`完成 ${completed}/${currentTasks.length}${skipped?`（含跳过 ${skipped}）`:''} · 待领取 ${count('queued')} · 生成 ${count('running')} · 结果待核对 ${uncertain}`;
    const taskMetrics=[['总进度',`${completed} / ${currentTasks.length}`],['待领取',count('queued')],['正在生成',count('running')],['后台等待',0],['等待重试',retryable],['待回收',0],['受限',0]];
    $('task-metrics').title='等待重试须人工补跑；当前队列没有独立的后台等待、回收和受限阶段。';
    const batchSubmitted=tasks.reduce((total,task)=>total+(task.attempts||0),0);
    const batchPlanned=tasks.reduce((total,task)=>total+(task.superseded_by?task.outputs.length:task.request.count),0);
    renderBatchMetricPanels($,escape,{dashboard,taskSummary,taskMetrics,planned:batchPlanned,saved,submitted:batchSubmitted,uncertain});
  }
  function renderBatch(){renderMetrics();}
  async function refreshDashboard(){const token=++dashboardSequence;let value;try{value=await api(`/api/batch-processing/dashboard?profiles=${encodeURIComponent(profileIds.join(','))}${currentId?`&batchId=${currentId}`:''}`);}catch(error){if(error.status===404){backendReady=false;updateSummary();throw new Error('批处理源码服务尚未更新，统一重启后点击“刷新”即可使用新功能。');}throw error;}if(token===dashboardSequence){backendReady=sourceOutputReady;dashboard=value;renderMetrics();updateSummary();}}
  function openDialog(id){$(id).showModal();}
  function requestInputOrder(request){
    if(!request.batchReferenceIds?.length)return '';
    const references=request.batchReferenceIds.map((_,index)=>`图${index+2} 参考图`);
    return `<dt>发送图片顺序</dt><dd>${['图1 原图',...references].join(' · ')}</dd>`;
  }
  function requestThumbnail(asset,kind,label){
    if(!asset)return `<span class="bp-request-thumbnail bp-request-no-image"><span>暂无</span>${label}</span>`;
    return `<button type="button" class="bp-request-thumbnail" data-bp-request-preview="${kind}" aria-label="预览${label}" ${busy?'disabled':''}>
      <img src="${escape(thumbnailUrl(asset))}" alt="" loading="lazy"><span>${label}</span>
    </button>`;
  }
  function requestRecord(source,task,expanded){
    const request=task.request,elapsed=`${(task.elapsed_ms/1000).toFixed(1)} 秒`;
    const resultLabel=task.images.length>1?`生成结果 · ${task.images.length} 张`:'生成结果';
    const excerpt=request.prompt.length>240?`${request.prompt.slice(0,240)}…`:request.prompt;
    const resultFiles=task.images.map((asset,index)=>{
      const candidate=source.candidates?.find(item=>item.asset.id===asset.id);
      const saved=candidate?.resultConsumed?'已用于覆盖，正式副本已移除；历史预览保留':escape(candidate?.resultFile||asset.name||asset.id);
      return `第 ${index+1} 张：${saved}`;
    });
    const outputId=task.superseded_by?'缺图已转交新任务':task.outputs.length<request.count?escape(`${task.id}-${task.outputs.length}`)+'（任务 ID + 从 0 开始的输出序号）':'全部完成';
    const error=userErrorMessage(task.error,{model:request.provider?.model});
    const backup=taskBackupLabel(task);
    return `<article class="bp-request-record" data-bp-request-task="${escape(task.id)}">
      <div class="bp-request-overview">
        <div class="bp-request-media">${requestThumbnail(original(source),'original','原图')}${requestThumbnail(task.images.at(-1),'result',resultLabel)}</div>
        <div class="bp-request-description">
          <h4>${escape(source.relativePath)}</h4>
          <p><strong>${escape(taskStates[task.status]||task.status)}${task.superseded_by?'（已转交补跑）':''}</strong> · 提交 ${task.attempts} 次 · 已保存 ${task.outputs.length}/${request.count} 张</p>
          <p>${date(task.created)} · 请求用时 ${elapsed}</p>
          <p class="bp-request-excerpt">${escape(excerpt)}</p>
        </div>
      </div>
      <details ${expanded?'open':''}><summary>请求参数与保存信息</summary><dl>
        <dt>任务 ID</dt><dd>${escape(task.id)}</dd>
        <dt>输出请求标识</dt><dd>${outputId}</dd>
        <dt>主接口 / 模型</dt><dd>${escape(request.provider.profileName)} / ${escape(request.provider.model)}</dd>
        ${backup?`<dt>出图与备用</dt><dd class="task-backup-label">${escape(backup)}</dd>`:''}
        <dt>参数</dt><dd>${escape(request.quality)} · ${escape(request.ratio)} · ${escape(request.resolution)} · 自动重试上限 ${escape(request.batchAutoRetries??0)} 次</dd>
        <dt>创建 / 最近更新</dt><dd>${date(task.created)} / ${date(task.updated)}</dd>
        <dt>累计请求用时</dt><dd>${elapsed}</dd>
        <dt>结果目录</dt><dd>${escape(source.outputDir||outputPolicy?.description||'每张原图所在文件夹下的「图片预处理结果」')}</dd>
        <dt>保存状态</dt><dd>${resultFiles.join('<br>')||'尚无保存结果'}</dd>
        <dt>错误信息</dt><dd${error?' class="bp-error"':''}>${escape(error||'无')}</dd>
        ${requestInputOrder(request)}<dt>${request.batchReferenceIds?.length?'提示词正文':'提交提示词'}</dt><dd class="bp-request-prompt">${escape(request.prompt)}</dd>
      </dl></details>
    </article>`;
  }
  function renderRequests(){
    const list=$('request-records'),expanded=new Set([...list.querySelectorAll('details[open]')].map(node=>node.closest('[data-bp-request-task]').dataset.bpRequestTask));
    const focus=document.activeElement,focusRow=list.contains(focus)?focus.closest('[data-bp-request-task]'):null;
    const focusTarget=focus?.dataset.bpRequestPreview?`[data-bp-request-preview="${focus.dataset.bpRequestPreview}"]`:'summary';
    const records=(requestBatch?.sources||[]).flatMap(source=>source.tasks.map(task=>({source,task})));
    const pageSize=50,pages=Math.max(1,Math.ceil(records.length/pageSize));
    requestPage=Math.min(requestPage,pages-1);
    const rows=records.slice(requestPage*pageSize,(requestPage+1)*pageSize);
    const empty=requestBatches.length?'选择批次后查看生成详情。':'运行服饰预处理后，生成记录会显示在这里。';
    const emptyTitle=busy?'正在读取生成记录…':'暂无生成记录';
    const markup=rows.map(({source,task})=>requestRecord(source,task,expanded.has(task.id))).join('');
    const changed=updateMarkup(list,markup||`<div class="bp-empty"><h3>${emptyTitle}</h3><p>${busy?'':empty}</p></div>`);
    if(changed&&focusRow)list.querySelector(`[data-bp-request-task="${CSS.escape(focusRow.dataset.bpRequestTask)}"] ${focusTarget}`)?.focus({preventScroll:true});
    const pageText=records.length?`${records.length} 项 · 第 ${requestPage+1} / ${pages} 页`:'0 项';
    if($('request-page').textContent!==pageText)$('request-page').textContent=pageText;
    $('request-previous').disabled=busy||requestPage===0;
    $('request-next').disabled=busy||requestPage>=pages-1;
    $('load-history').disabled=busy||!requestBatch;
  }
  async function loadRequestBatch(id){
    const next=id===current?.id?current:id?await api(`/api/batch-processing/${id}`):null;
    if(requestBatch?.id!==next?.id)requestPage=0;
    requestBatch=next;
  }
  async function loadRequestHistory(preferredId=requestBatch?.id||currentId){
    const result=await api('/api/batch-processing/history');
    requestBatches=result.batches;
    const id=requestBatches.some(batch=>batch.id===preferredId)?preferredId:requestBatches[0]?.id;
    await loadRequestBatch(id);
  }
  function filteredSources(){
    const filter=$('filter').value;if(filteredReview?.batch!==current||filteredReview?.filter!==filter){const list=(current?.sources||[]).filter(source=>!filter||source.status===filter);filteredReview={batch:current,filter,list,byId:new Map(list.map(source=>[source.id,source])),first:list.find(source=>source.status==='pending')||list[0]||null};}return filteredReview.list;
  }
  function selectedSource(){filteredSources();return filteredReview.byId.get(selectedSourceId)||filteredReview.first;}
  function selectedUndo(){
    const source=selectedSource();if(!source)return null;
    if((source.status==='approved'&&source.undoAvailable||source.status==='applying'&&source.undoPending)&&!hasActiveTasks(source))return {batchId:currentId,sourceId:source.id,revision:source.revision,action:'undo-approve'};
    const entry=source.status==='rejected'?reviewUndo.latest(current,source.id):null;return entry?{...entry,action:'pending'}:null;
  }
  function clearReviewViews(){for(const {key,view,img}of reviewViewports){const state=view.snapshot();if(state)reviewViews.set(key,state);img.onload=null;img.onerror=null;view.destroy();}reviewViewports=[];}
  function mountReviewViews(source){
    const keys=new Set(),previous=reviewViewports,next=[];
    for(const viewport of $('review-stage').querySelectorAll('[data-bp-viewport]')){
      const img=viewport.querySelector('img');if(!img)continue;
      const key=`${source.id}:${viewport.dataset.bpViewport}:${img.dataset.assetId}`;keys.add(key);
      const existing=previous.find(entry=>entry.viewport===viewport&&entry.img===img),view=existing?.view||createImageViewport({viewport,img,controls:viewport.querySelector('.bp-image-tools'),isVisible:()=>visible&&tab==='review',initialState:reviewViews.get(key)});
      if(!existing||existing.key!==key){view.setReady(false);img.hidden=true;viewport.querySelector('.bp-image-error').hidden=true;}
      const loaded=()=>{if(!viewport.isConnected||img.dataset.assetId!==key.split(':').at(-1))return;img.hidden=false;viewport.querySelector('.bp-image-error').hidden=true;view.setReady(Boolean(img.naturalWidth));};
      img.onload=loaded;img.onerror=()=>{img.hidden=true;view.setReady(false);viewport.querySelector('.bp-image-error').hidden=false;};
      if(img.complete){if(img.naturalWidth)loaded();else img.onerror();}else view.setReady(false);next.push({key,view,viewport,img});
    }
    for(const entry of previous)if(!next.some(item=>item.view===entry.view)){entry.img.onload=null;entry.img.onerror=null;entry.view.destroy();}
    reviewViewports=next;
    for(const key of reviewViews.keys())if(!keys.has(key))reviewViews.delete(key);
  }
  function updateMarkup(node,markup){if(reviewMarkup.get(node)===markup)return false;node.innerHTML=markup;reviewMarkup.set(node,markup);return true;}
  // Keep the image elements, their decoded pixels and viewport listeners during navigation.
  // Only the small captions and changed image source are updated; empty/loaded pane changes
  // still replace that pane and are cleaned up by mountReviewViews.
  function updateReviewStage(markup,retryImages=false){
    const template=document.createElement('template');template.innerHTML=markup;
    const stage=$('review-stage'),desired=[...template.content.children],used=new Set();
    let cursor=stage.firstElementChild;
    for(const incoming of desired){
      const name=incoming.classList[0];let node=[...stage.children].find(child=>child.classList.contains(name)&&!used.has(child));
      if(node&&name==='bp-compare'){
        node.className=incoming.className;const figures=new Set();let position=node.firstElementChild;
        for(const figure of [...incoming.children]){
          const fresh=figure.querySelector('[data-bp-viewport]'),kind=fresh.dataset.bpViewport;
          let currentFigure=[...node.children].find(child=>child.querySelector('[data-bp-viewport]')?.dataset.bpViewport===kind&&!figures.has(child));
          const viewport=currentFigure?.querySelector('[data-bp-viewport]'),img=viewport?.querySelector('img'),freshImg=fresh.querySelector('img');
          if(currentFigure&&Boolean(img)===Boolean(freshImg)){
            updateMarkup(currentFigure.querySelector('figcaption'),figure.querySelector('figcaption').innerHTML);
            viewport.setAttribute('aria-label',fresh.getAttribute('aria-label'));
            if(img){
              img.alt=freshImg.alt;
              if(img.getAttribute('src')!==freshImg.getAttribute('src')||retryImages&&img.complete&&!img.naturalWidth)img.setAttribute('src',freshImg.getAttribute('src'));
              img.dataset.assetId=freshImg.dataset.assetId;
              updateMarkup(viewport.querySelector('.bp-image-tools'),fresh.querySelector('.bp-image-tools').innerHTML);
            }else updateMarkup(viewport,fresh.innerHTML);
          }else currentFigure=figure;
          if(currentFigure!==position)node.insertBefore(currentFigure,position);
          figures.add(currentFigure);position=currentFigure.nextElementSibling;
        }
        for(const child of [...node.children])if(!figures.has(child))child.remove();
      }else if(node)updateMarkup(node,incoming.innerHTML);
      else node=incoming;
      if(node!==cursor)stage.insertBefore(node,cursor);
      used.add(node);cursor=node.nextElementSibling;
    }
    for(const child of [...stage.children])if(!used.has(child))child.remove();
  }
  function renderSourceRows(sources,source,retryImages=false){
    if(!retryImages&&renderedRows?.sources===sources&&renderedRows.busy===busy&&renderedRows.scope===busyScope){
      if(renderedRows.activeId!==source?.id){for(const [id,active]of [[renderedRows.activeId,false],[source?.id,true]]){const row=sourceRows.get(id);if(row){row.node.classList.toggle('active',active);row.button.classList.toggle('active',active);}}renderedRows.activeId=source?.id;}return false;
    }
    renderedRows={sources,busy,scope:busyScope,activeId:source?.id};
    const container=$('sources'),ids=new Set(sources.map(item=>item.id));
    for(const [id,entry]of sourceRows)if(!ids.has(id)){entry.node.remove();sourceRows.delete(id);}
    if(!sources.length){if(!container.querySelector('.bp-note'))container.innerHTML='<p class="bp-note">此状态下没有图片。</p>';return true;}
    container.querySelector('.bp-note')?.remove();let cursor=container.firstElementChild;
    for(const item of sources){
      const thumbnail=isReviewed(item)?finalReviewAsset(item):original(item),label=item.relativePath||item.name,eligible=canApprove(item);
      const markup=`<input type="checkbox" data-bp-check-source="${item.id}" aria-label="勾选 ${escape(label)}" title="${eligible?'勾选后可批量覆盖':'仅可勾选已生成候选且任务已结束的待审图片'}"><button type="button" data-bp-source="${item.id}">${thumbnail?`<img src="${thumbnailUrl(thumbnail)}" alt="" loading="lazy" decoding="async">`:''}<span><strong>${escape(label)}</strong><small class="${isReviewed(item)?'bp-reviewed':''}">${escape(reviewStatus(item))}${isReviewed(item)?'':` · ${candidatesOf(item).length} 张候选`}</small></span></button><button type="button" class="bp-source-preview" data-bp-preview-source="${item.id}" title="打开 ${escape(label)} 所在文件夹" aria-label="预览 ${escape(label)} 所在文件夹">预览</button>`;
      let entry=sourceRows.get(item.id);if(!entry){entry={node:document.createElement('div')};entry.node.className='bp-source-row';sourceRows.set(item.id,entry);}
      if(updateMarkup(entry.node,markup)){entry.button=entry.node.querySelector('[data-bp-source]');entry.input=entry.node.querySelector('input');entry.image=entry.button.querySelector('img');entry.preview=entry.node.querySelector('[data-bp-preview-source]');}
      entry.node.classList.toggle('active',source?.id===item.id);entry.button.classList.toggle('active',source?.id===item.id);entry.button.disabled=navigationBusy();
      const img=entry.image;if(retryImages&&img?.complete&&!img.naturalWidth)img.setAttribute('src',img.getAttribute('src'));
      entry.input.disabled=busy||!eligible;entry.preview.disabled=busy||!sourceFolder(item);
      if(entry.node!==cursor)container.insertBefore(entry.node,cursor);cursor=entry.node.nextElementSibling;
    }
    return true;
  }
  function prepareReviewImages(sources,source){
    if(!visible||tab!=='review'||!source){reviewImages.clear();return;}
    const urls=item=>(isReviewed(item)?[finalReviewAsset(item)]:[original(item),reviewCandidate(item)?.asset]).filter(Boolean).map(asset=>asset.url);
    const index=sources.indexOf(source),next=sources[index+reviewDirection]||sources[index-reviewDirection];
    reviewImages.set(urls(source),next?urls(next):[]);
  }
  function imagePane(kind,asset,label,emptyText){
    const fallback=kind==='original'?'原图不可用':hasActiveTasks(selectedSource())?'正在生成候选图…':'暂无候选图，可补跑未完成任务。';
    return reviewImagePane({kind,asset,label,emptyText:emptyText||fallback,escape,icon});
  }
  function openReviewPreview(kind){
    const resolved=selectedSource();if(isReviewed(resolved)){const asset=finalReviewAsset(resolved);if(asset)openPreview([{...asset,label:resolved.status==='approved'?'已采用的生成图':'保留的原图'}],0);return;}
    const source=selectedSource(),asset=original(source),candidates=candidatesOf(source),preview=reviewCandidate(source),index=Math.max(0,candidates.findIndex(candidate=>candidate.asset.id===preview?.asset.id));
    const results=candidates.map((candidate,i)=>({...candidate.asset,label:`候选图 ${i+1}${candidate.edited?' · 编辑':''}`}));
    if(asset&&results.length&&openComparison){openComparison({sources:[{...asset,label:'原图快照'}],results,resultIndex:index,activePane:kind==='original'?'source':'result',title:'预处理审图 · 原图与候选图对比'});return;}
    const assets=kind==='original'?[asset].filter(Boolean):results;if(assets.length)openPreview(assets,kind==='original'?0:index);
  }
  function renderReviewSelection(changedInput=null){
    const eligible=filteredSources().filter(canApprove),checked=eligible.filter(source=>checkedSourceIds.has(source.id));
    $('check-all').checked=Boolean(eligible.length)&&checked.length===eligible.length;$('check-all').indeterminate=checked.length>0&&checked.length<eligible.length;$('check-all').disabled=busy||!eligible.length;
    $('approve-selected').textContent=`选中覆盖原图${checked.length?`（${checked.length}）`:''}`;$('approve-selected').disabled=busy||!checked.length;
    const rows=changedInput?[sourceRows.get(changedInput.dataset.bpCheckSource)].filter(Boolean):sourceRows.values();
    for(const {input,node}of rows){input.checked=checkedSourceIds.has(input.dataset.bpCheckSource);node.classList.toggle('checked',input.checked);}
  }
  function renderReview(){
    if(tab!=='review')return;
    const retryImages=retryReviewImages;retryReviewImages=false;
    const undo=selectedUndo(),undoSource=selectedSource(),undoCoverage=undoSource?.status==='approved'||undoSource?.undoPending;
    $('undo-review').textContent=`${undoSource?.undoPending?'继续撤回当前覆盖':undoCoverage?'撤销当前覆盖':undoSource?.status==='rejected'?'撤销当前保留':'撤销当前审图'} · Ctrl+Z`;
    $('undo-review').disabled=busy||!undo;$('undo-review').title=undo?undoCoverage?'恢复当前图片的原始文件并重新审图（Ctrl+Z）':'撤销当前图片的保留原图 / 跳过（Ctrl+Z）':undoSource?.undoUnavailableReason||'当前图片没有可撤销的审图操作';
    const sources=filteredSources(),source=selectedSource();if(source)selectedSourceId=source.id;
    const cfg=getSettings(),profiles=(cfg?.profiles||[]).filter(profile=>profile.hasKey),picker=$('regenerate-profile');
    updateMarkup(picker,profiles.map(({id,name,model})=>`<option value="${escape(id)}">${escape(name===model?name:`${name} · ${model}`)}</option>`).join('')||'<option value="">暂无可用接口</option>');
    picker.value=profiles.find(profile=>profile.id===regenerateProfileId)?.id||profiles.find(profile=>profile.id===cfg.activeProfileId)?.id||profiles[0]?.id||'';
    picker.title=picker.selectedOptions[0]?.textContent||'';
    picker.disabled=busy||!profiles.length;
    $('regenerate').disabled=busy||!picker.value||!canRegenerate(source);
    const index=sources.findIndex(item=>item.id===source?.id);
    $('review-position').textContent=current?`${sources.length?index+1:0} / ${sources.length} 张原图`:'请先选择一个批次';$('previous').disabled=navigationBusy()||index<=0;$('next').disabled=navigationBusy()||index<0||index>=sources.length-1;
    const rowsChanged=renderSourceRows(sources,source,retryImages);prepareReviewImages(sources,source);
    if(rowsChanged)renderReviewSelection();
    if(!source){clearReviewViews();updateReviewStage(`<div class="bp-empty">${icon('check')}<h3>${current?'此状态下没有待查看的图片':'先选择批次，再开始审图'}</h3><p>${current?'可以切换审图状态，继续核对其他图片。':'在服饰预处理页面创建或选择历史批次。'}</p></div>`);return;}
    if(isReviewed(source)){
      const approved=source.status==='approved',kind=approved?'candidate':'original',asset=finalReviewAsset(source),message=userErrorMessage(source.error)||(source.cleanupPending?approvedNote(source):'');
      updateReviewStage(`<div class="bp-review-heading"><div class="bp-source-title"><h3 title="${escape(source.relativePath||source.name)}">${escape(source.relativePath||source.name)}</h3><span class="bp-reviewed" title="${approved?escape(approvedNote(source)):''}">${escape(reviewStatus(source))}</span></div>${approved?'':'<button type="button" data-bp-pending>恢复待审</button>'}</div>${message?`<p class="bp-error bp-review-error">${escape(message)}</p>`:''}<div class="bp-compare bp-single"><figure><figcaption><span>${approved?'已采用的生成图':'保留的原图'}</span><small>滚轮缩放 · 拖动查看 · 双击还原</small></figcaption>${imagePane(kind,asset,approved?'已采用的生成图':'保留的原图',approved?'已采用的生成图不可用':'原图不可用')}</figure></div>`,retryImages);
      mountReviewViews(source);if(busy)for(const button of $('review-stage').querySelectorAll('button'))if(!browseScope(busyScope)||!reviewBrowseControl(button))button.disabled=true;return;
    }
    const candidates=candidatesOf(source),excluded=(source.candidates||[]).filter(item=>!candidates.includes(item)),preview=reviewCandidate(source),asset=original(source),pending=source.status==='pending',activeTasks=hasActiveTasks(source),candidateIndex=candidates.indexOf(preview);
    updateReviewStage(`<div class="bp-review-heading"><div class="bp-source-title"><h3 title="${escape(source.relativePath||source.name)}">${escape(source.relativePath||source.name)}</h3><span title="${source.status==='approved'?escape(approvedNote(source)):''}">${escape(sourceStates[source.status]||source.status)}${activeTasks?' · 生成中':''}</span></div><div class="bp-actions">${source.status==='rejected'?'<button type="button" data-bp-pending>恢复待审</button>':''}<button type="button" data-bp-color-correct ${busy||!pending||!preview||!source.colorRecovery||preview.edited||hasActiveTasks(source)?'disabled':''} title="选中 AI 原始候选后，可参照原图进行本地校色">按原图校色</button><button type="button" data-bp-edit ${busy||!pending||!preview||colorRecoveryBusy(source)?'disabled':''}>编辑候选</button><button type="button" data-bp-reject ${busy||!pending||colorRecoveryBusy(source)?'disabled':''}>保留原图 / 跳过</button><button type="button" data-bp-approve class="bp-primary" ${busy||!canApprove(source)?'disabled':''} title="${activeTasks?'此图任务结束后可确认':'使用当前显示的候选图直接覆盖原图'}">确认覆盖原图</button></div></div>${source.error?`<p class="bp-error bp-review-error">${escape(userErrorMessage(source.error))}</p>`:''}${colorRecoveryNote(source)?`<p class="bp-note bp-color-status" role="status">${escape(colorRecoveryNote(source))}</p>`:''}${excluded.length?`<details class="bp-excluded"><summary>已移出 ${excluded.length} 张候选 · 恢复</summary><div>${excluded.map((item,i)=>`<button type="button" data-bp-restore="${item.asset.id}" ${busy||!pending||colorRecoveryBusy(source)?'disabled':''}><img src="${thumbnailUrl(item.asset)}" alt="已移出候选${i+1}" loading="lazy" decoding="async"><span>恢复此图</span></button>`).join('')}</div></details>`:''}<div class="bp-compare"><figure><figcaption><span>原图</span><small>滚轮缩放 · 拖动查看 · 双击还原</small></figcaption>${imagePane('original',asset,'原图')}</figure><figure><figcaption><span>${candidateLabel(preview)}</span><div class="bp-candidate-controls"><button type="button" data-bp-candidate-step="-1" aria-label="上一张候选" ${busy||!pending||colorRecoveryBusy(source)||candidateIndex<=0?'disabled':''}>${icon('chevron')}</button><select id="bp-candidate-picker" aria-label="切换候选图" ${busy||!pending||colorRecoveryBusy(source)||!preview?'disabled':''}>${candidates.map((item,i)=>`<option value="${item.asset.id}" ${item===preview?'selected':''}>${i+1} / ${candidates.length} · ${candidateLabel(item)}</option>`).join('')}</select><button type="button" data-bp-candidate-step="1" aria-label="下一张候选" ${busy||!pending||colorRecoveryBusy(source)||candidateIndex<0||candidateIndex>=candidates.length-1?'disabled':''}>${icon('chevron')}</button>${pending&&preview?`<button type="button" class="bp-exclude" data-bp-exclude="${preview.asset.id}" aria-label="移出当前候选图" ${busy||colorRecoveryBusy(source)?'disabled':''}>移出</button>`:''}</div></figcaption>${imagePane('candidate',preview?.asset,'候选图')}</figure></div>`,retryImages);
    mountReviewViews(source);
    if(busy)for(const button of $('review-stage').querySelectorAll('button'))if(!browseScope(busyScope)||!reviewBrowseControl(button))button.disabled=true;
  }
  function setTab(next){
    if(isPreparationScope(busyScope)&&next!==tab)markReviewBrowse();
    tab=next;
    root.classList.toggle('bp-review-mode',next==='review');
    for(const value of ['process','review','details']){
      $(value).hidden=value!==next;
      $(`tab-${value}`).setAttribute('aria-selected',String(value===next));
    }
    if(next==='process'&&processingDirty)renderMetrics();
    if(next==='details'){renderRequestBatches();renderRequests();}
    renderReview();
  }
  async function loadBatch(id,{syncResults=false}={}){const token=++readSequence;const batch=await api(`/api/batch-processing/${id}${syncResults?'/sync-results':''}`,syncResults?{method:'POST',body:{},timeout:190000}:undefined);if(token===readSequence&&currentId===id)acceptBatch(batch);return batch;}
  async function loadOverview(){
    retryReviewImages=true;reviewImages.clear();const result=await api('/api/batch-processing');outputPolicy=result.outputPolicy||null;sourceOutputReady=outputPolicy?.id==='source-subfolders-v1'&&Array.isArray(result.taskList)&&result.settings?.colorRecovery!==undefined;backendReady=false;
    retryWithCurrentProfiles=result.retryWithCurrentProfiles===true;autoRetrySupported=result.autoRetrySupported===true;
    $('auto-retries-help').textContent=autoRetrySupported?batchAutoRetryHelp:'请重新打开软件加载自动重试功能。';
    const processingSettings=result.settings||{};
    promptOptionsReady=Array.isArray(processingSettings.promptTemplates)&&Array.isArray(processingSettings.referenceImageIds);
    if(Number.isInteger(processingSettings.maxReferenceImages))maxReferenceImages=processingSettings.maxReferenceImages;
    if(promptOptionsReady)promptTemplates=processingSettings.promptTemplates;
    rememberReferenceAssets(processingSettings);
    referenceImages=referenceImages.map(asset=>referenceAssets.get(asset.id)||asset);
    defaultPrompt=processingSettings.defaultPrompt||result.defaultPrompt||'';batches=result.batches||[];dashboard=result.dashboard;
    acceptTaskList(result.taskList,result.settings?.taskListRevision||0);if(!loaded){populate(result.settings);loaded=true;}
    const folder=selectedFolder();currentId=folder?folder.batchId||null:currentId||(!taskList.length?batches[0]?.id:null)||null;scanned=folderScans.get(selectedFolderId)||null;renderScan();renderOutputDirectory();
    if(!sourceOutputReady)throw new Error('批处理源码服务尚未更新，请统一重启后点击“刷新”使用任务列表。');
    if(taskList.some(item=>item.preparation))watchPreparation();
    if(currentId){await loadBatch(currentId,{syncResults:tab!=='details'&&!isPreparationScope(busyScope)});if(busyScope==='prepare-watch')renderReview();}else {current=null;renderBatch();renderReview();}
    await refreshDashboard();
    if(tab==='details'&&!isPreparationScope(busyScope))await loadRequestHistory();
    return result;
  }
  function activeBatch(batch=current){return batch?.sources?.some(source=>source.status==='applying'||hasActiveTasks(source));}
  async function refreshRequestBatch(){
    const previous=requestBatch;
    if(!visible||busy||tab!=='details'||previous?.id===currentId||!activeBatch(previous))return;
    const updated=await api(`/api/batch-processing/${previous.id}`);
    if(visible&&!busy&&tab==='details'&&requestBatch===previous){requestBatch=updated;renderRequests();}
  }
  async function polling(){
    clearTimeout(pollTimer);
    if(!visible)return;
    if(!document.hidden){
      try{
        if(isPreparationScope(busyScope))await refreshFolders({summaryOnly:true});
        else if(!busy){
          if(currentId&&activeBatch())await loadBatch(currentId);
          else if(dashboard?.total.active||dashboard?.total.queued)await refreshDashboard();
          if(!busy)await refreshFolders();
          await refreshRequestBatch();
        }
      }catch(error){
        if(isPreparationScope(busyScope)&&sourceOutputReady)feedback('暂时无法获取准备进度，正在重新连接并核对任务状态，请勿重复提交。');
        else feedback(`批次刷新失败：${userErrorMessage(error)}`,true);
      }
    }
    if(visible)pollTimer=setTimeout(polling,2500);
  }
  async function run(action,scope='all'){
    if(busy||getSettingsBusy())return;
    const sourceBefore=selectedSourceId;
    ++readSequence;setBusy(true,scope);feedback('');
    try{return await action();}
    catch(error){if(busyScope==='prepare-watch'){feedback('暂时无法获取完整任务状态，正在重新连接并核对，请勿重复提交。');return null;}feedback(userErrorMessage(error),true);toast(userErrorMessage(error));if(error.status===409&&currentId)try{await loadBatch(currentId);}catch{}return null;}
    finally{
      if(busy&&busyScope!=='prepare-watch'){
        setBusy(false);
        if(scope==='review'&&tab==='review'&&!reviewBrowseChanged&&selectedSourceId!==sourceBefore)$('sources').querySelector('button.active')?.scrollIntoView({block:'nearest'});
      }
    }
  }
  async function scan(){const sourceDir=selectedDirectory();if(!sourceDir)throw new Error('请先在任务列表中选择文件夹');const result=await api('/api/batch-processing/scan',{method:'POST',body:{sourceDir,fileNameFilter:settings().fileNameFilter},timeout:190000});scanned=result;if(selectedFolderId)folderScans.set(selectedFolderId,result);renderScan();updateSummary();return result;}
  async function save(){const value=settings();if(!value.profileIds.length)throw new Error('请至少选择一个已配置密钥的 API 接口');await api('/api/batch-processing/settings',{method:'POST',body:value});return value;}
  async function retryBatch(){
    if(!retryWithCurrentProfiles)throw new Error('批量补跑服务尚未更新，请重新打开软件后再补跑。');
    const batch=current,tasks=retryableTasks(batch?.sources||[]);
    if(!tasks.length)throw new Error('本批没有需要补跑的任务');
    const {profileIds,autoRetries}=settings(),available=getSettings()?.profiles||[];
    const profiles=profileIds.map(id=>available.find(profile=>profile.id===id&&profile.hasKey));
    const taskIds=tasks.map(task=>task.id),downloadTaskIds=[];
    let generationCount=0,remainingCount=0,saveCount=0;
    for(const task of tasks){
      const missing=task.request.count-task.outputs.length;
      if(task.hasPendingDownload){
        downloadTaskIds.push(task.id);remainingCount+=missing-1;
        if(task.hasPendingSave)saveCount++;
      }
      else generationCount+=missing;
    }
    if(generationCount&&(!profiles.length||profiles.some(profile=>!profile)))throw new Error('请在“调整 API 接口”中选择已配置密钥的接口，再补跑本批。');
    const notes=[];
    if(generationCount){
      const names=profiles.map(({name,model})=>name===model?name:`${name}（${model}）`).join('、');
      notes.push(`用当前选中的 ${names} 补生成 ${generationCount} 张，沿用原图和生成参数。`);
      if(autoRetries)notes.push(`每张图遇到服务商限流或临时错误时，最多自动重试 ${autoRetries} 次。`);
    }
    const downloadCount=downloadTaskIds.length-saveCount;
    if(downloadCount)notes.push(`有 ${downloadCount} 张已有图片地址，本轮补下载。`);
    if(saveCount)notes.push(`有 ${saveCount} 张图片已生成，本轮补保存。`);
    if(remainingCount)notes.push(`对应任务余下 ${remainingCount} 张可在本轮完成后继续补跑。`);
    notes.push('已保存的图片和历史记录都会保留。');
    if(generationCount)notes.push('请先核对服务商的原请求结果和计费，补生成可能再次收费。');
    const confirmLabel=generationCount?'已核对，补跑':saveCount?(downloadCount?'补下载与保存':'补保存图片'):'补下载';
    if(!await confirmAction('补跑未完成任务',notes.join('\n'),confirmLabel))return;
    const latest=settings();
    if(current?.id!==batch.id||latest.autoRetries!==autoRetries||latest.profileIds.length!==profileIds.length||latest.profileIds.some((id,index)=>id!==profileIds[index]))throw new Error('批次或补跑设置已变化，请重新确认后补跑。');
    acceptBatch(await api(`/api/batch-processing/${batch.id}/retry`,{method:'POST',body:{acknowledge:true,profileIds,taskIds,downloadTaskIds,autoRetries},timeout:190000}));
  }
  async function review(action,assetId,source=selectedSource(),extra={}){
    if(!source)return;const viewBefore={sourceId:selectedSourceId,filter:$('filter').value};const batch=await api(`/api/batch-processing/reviews/${source.id}`,{method:'POST',body:{action,assetId,expectedRevision:source.revision,...extra},timeout:190000});
    if(action==='reject'&&source.status==='pending')reviewUndo.record(batch.id,batch.sources.find(item=>item.id===source.id));
    const updated=batch.sources.find(item=>item.id===source.id);
    const follow=busyScope==='review'?!reviewBrowseChanged:selectedSourceId===viewBefore.sourceId&&$('filter').value===viewBefore.filter;
    if(['approve','reject'].includes(action)&&isReviewed(updated)&&selectedSourceId===source.id){
      if(follow&&viewBefore.sourceId===source.id){
        const index=batch.sources.findIndex(item=>item.id===source.id);
        const next=batch.sources.find((item,position)=>position>index&&item.status==='pending');
        $('filter').value='';selectedSourceId=(next||updated).id;reviewDirection=1;
      }else if($('filter').value==='pending'){
        $('filter').value='';
      }
    }else if(['pending','undo-approve'].includes(action)&&follow){$('filter').value='';selectedSourceId=source.id;}
    acceptBatch(batch);return batch;
  }
  async function undoReview(){
    const entry=selectedUndo(),source=selectedSource();if(!entry||!source)return;
    await review(entry.action,undefined,source);if(entry.action==='pending')reviewUndo.remove(entry);
    feedback(entry.action==='undo-approve'?`已撤回覆盖：${source.relativePath||source.name}，原文件已恢复，候选图保留，可重新审图。`:`已撤销保留原图：${source.relativePath||source.name}，已恢复待审。`);
  }
  async function rejectSource(){const source=selectedSource();if(!source)return;const unknown=source.tasks?.some(task=>task.attempts>0&&canRetryTask(task));if(unknown&&!await confirmAction('核对未完成请求后保留原图',`此原图存在结果不明的请求：${source.relativePath||source.name}\n上游可能已经生成图片或计费。请先核对服务商记录；确认后才会将本图标记为保留原图。`,'已核对，保留原图'))return;return review('reject',undefined,source,unknown?{acknowledge:true}:{});}
  async function regenerateSource(){
    const source=selectedSource(),profileId=$('regenerate-profile').value;
    if(!canRegenerate(source)||!profileId)return;
    const assetId=reviewCandidate(source)?.asset.id,acknowledge=Boolean(source.needsAcknowledgement);
    if(acknowledge&&!await confirmAction('核对上次请求后重新生成',`此原图存在结果不明的请求：${source.relativePath||source.name}\n请先核对服务商的生成和计费记录。确认后将用所选模型再生成一张候选。`,'已核对，重新生成'))return;
    await review('regenerate',assetId,source,{profileId,acknowledge});
    feedback(`已提交重新生成：${source.relativePath||source.name}。新结果将加入候选列表。`);
  }
  $('regenerate-profile').onchange=()=>{
    regenerateProfileId=$('regenerate-profile').value;
    try{localStorage.setItem(regenerateProfileKey,regenerateProfileId);}catch{}
    renderReview();
  };
  $('regenerate').onclick=()=>void run(regenerateSource,'review');
  const candidateEditor=createImageEditor({onConfirm:async(result,sourceAsset)=>{
    const target=editingTarget,source=current?.sources?.find(item=>item.id===target?.sourceId);
    if(!target||currentId!==target.batchId||source?.revision!==target.revision||source.status!=='pending'||sourceAsset.id!==target.assetId||!candidatesOf(source).some(item=>item.asset.id===target.assetId))throw new Error('审图记录已变化，请取消编辑并刷新批次后重试');
    const asset=await uploadImage(api,result.blob,result.name),batch=await api(`/api/batch-processing/reviews/${target.sourceId}`,{method:'POST',body:{action:'edit',baseAssetId:target.assetId,assetId:asset.id,expectedRevision:target.revision}});
    acceptBatch(batch);feedback('编辑结果已保存为新的候选图。核对后再确认覆盖原图。');return asset;
  }});
  async function editCandidate(){const source=selectedSource(),candidate=reviewCandidate(source);if(!source||!candidate)return;editingTarget={batchId:currentId,sourceId:source.id,revision:source.revision,assetId:candidate.asset.id};try{await candidateEditor.open(candidate.asset);}finally{editingTarget=null;}}
  function move(step){const list=filteredSources(),index=list.findIndex(source=>source.id===selectedSourceId),next=list[index+step];if(next){markReviewBrowse();reviewDirection=step<0?-1:1;selectedSourceId=next.id;renderReview();$('sources').querySelector('.active')?.scrollIntoView({block:'nearest'});}}

  function selectCandidate(assetId){const source=selectedSource();if(busy||colorRecoveryBusy(source)||source?.status!=='pending'||!candidatesOf(source).some(candidate=>candidate.asset.id===assetId))return;void run(()=>review('select',assetId,source),'review');}
  $('tab-process').onclick=()=>setTab('process');$('tab-review').onclick=()=>setTab('review');$('filter').onchange=()=>{markReviewBrowse();reviewDirection=1;selectedSourceId=null;checkedSourceIds.clear();renderReview();};$('previous').onclick=()=>move(-1);$('next').onclick=()=>move(1);$('undo-review').onclick=()=>run(undoReview,'review');
  $('check-all').onchange=()=>{for(const source of filteredSources().filter(canApprove))if($('check-all').checked)checkedSourceIds.add(source.id);else checkedSourceIds.delete(source.id);renderReviewSelection();};
  root.addEventListener('change',event=>{const input=event.target;if(input.matches('[data-bp-check-source]')){if(busy||input.disabled)return;if(input.checked)checkedSourceIds.add(input.dataset.bpCheckSource);else checkedSourceIds.delete(input.dataset.bpCheckSource);renderReviewSelection(input);}if(input.id==='bp-candidate-picker')selectCandidate(input.value);});
  $('choose').onclick=()=>run(async()=>{const result=await api('/api/storage/pick',{method:'POST',body:{initialPath:$('source-dir').value.trim()||selectedDirectory()},timeout:190000});if(!result.cancelled)await addFolder(result.path);else feedback('已取消添加，任务列表保留。');});
  $('add-folder').onclick=()=>run(()=>addFolder($('source-dir').value));
  $('source-dir').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();if(!busy)void run(()=>addFolder($('source-dir').value));}};
  $('remove-folder').onclick=()=>run(async()=>{const item=selectedFolder();if(!item)return;await saveFolders(taskList.filter(row=>row.id!==item.id));folderErrors.delete(item.id);folderScans.delete(item.id);await selectFolder(selectedFolderId);if(!taskList.length){current=null;currentId=null;scanned=null;renderScan();renderBatch();renderReview();}feedback('已从任务列表删除，历史批次与图片保留。');});
  async function moveFolder(step){const items=[...taskList],index=items.findIndex(item=>item.id===selectedFolderId),next=index+step;if(index<0||next<0||next>=items.length)return;[items[index],items[next]]=[items[next],items[index]];await saveFolders(items);}
  $('folder-up').onclick=()=>run(()=>moveFolder(-1));$('folder-down').onclick=()=>run(()=>moveFolder(1));
  root.addEventListener('click',event=>{const node=event.target.closest('[data-bp-select-folder],[data-bp-folder-row]');if(!node||busy||getSettingsBusy())return;const id=node.dataset.bpSelectFolder||node.dataset.bpFolderRow;if(id!==selectedFolderId)void run(()=>selectFolder(id));});
  async function check(title){await scan();$('check-title').textContent=title;$('check-report').innerHTML=`<p>可处理 ${scanned.total} 张 · 名称不匹配 ${scanned.filteredCount||0} 张 · 跳过 ${scanned.skipped.length} 项</p><p class="bp-note">${escape(scanned.validation)}</p><p class="bp-note">结果目录：${escape($('output-dir').value)}</p><p class="bp-note">已选 ${selectedProfiles().length} 个接口；本次检查未发送生图请求。</p><div class="bp-check-files">${scanned.files.map(file=>`<p>${escape(file.relativePath)}</p>`).join('')}${scanned.skipped.map(file=>`<p class="bp-error">${escape(file.relativePath)}：${escape(userErrorMessage(file.reason))}</p>`).join('')}</div>`;openDialog('check-dialog');}
  $('scan').onclick=()=>run(()=>check('运行自检'));$('document-check').onclick=()=>run(()=>check('检查文档'));$('save').onclick=()=>run(async()=>{await save();feedback('批处理参数已保存，下一批任务使用这些参数。');});
  $('reset-prompt').onclick=async()=>{if(busy)return;if($('prompt').value!==defaultPrompt&&!await confirmAction('恢复服饰预处理默认提示词','将替换已保存的提示词，已创建批次的提示词保留。','恢复默认'))return;void run(async()=>{await api('/api/batch-processing/settings',{method:'POST',body:{...settings(),prompt:defaultPrompt}});$('prompt').value=defaultPrompt;updateSummary();feedback('已恢复并保存默认提示词。');});};
  function setConfigExpanded(expanded){$('config-body').hidden=!expanded;$('collapse').setAttribute('aria-expanded',String(expanded));$('collapse').textContent=expanded?'收起':'展开';}
  $('collapse').onclick=()=>setConfigExpanded($('config-body').hidden);
  $('adjust-profiles').onclick=()=>{renderProfiles();openDialog('profiles-dialog');};
  $('apply-profiles').onclick=()=>{const ids=[...$('profiles').querySelectorAll('input:checked')].map(node=>node.value);if(!ids.length){toast('请至少选择一个已配置密钥的接口');return;}profileIds=ids;syncParameters();$('profiles-dialog').close();void refreshDashboard().catch(error=>feedback(userErrorMessage(error),true));};
  $('endpoint-count').onchange=()=>{const available=(getSettings()?.profiles||[]).filter(p=>p.hasKey).map(p=>p.id),n=Number($('endpoint-count').value);if(!Number.isInteger(n)||n<1||n>available.length){updateSummary();toast(`请选择 1 至 ${available.length} 个可用接口`);return;}profileIds=[...profileIds.filter(id=>available.includes(id)),...available.filter(id=>!profileIds.includes(id))].slice(0,n);syncParameters();void refreshDashboard().catch(error=>feedback(userErrorMessage(error),true));};
  $('edit-file-name').onclick=()=>{$('file-name-draft').value=$('file-name-filter').value;$('file-name-error').hidden=true;openDialog('file-name-dialog');$('file-name-draft').focus();};
  $('clear-file-name').onclick=()=>{$('file-name-draft').value='';$('file-name-draft').focus();};
  $('file-name-draft').oninput=()=>{$('file-name-error').hidden=true;};
  $('apply-file-name').onclick=()=>run(async()=>{try{const result=await api('/api/batch-processing/settings',{method:'POST',body:{...settings(),fileNameFilter:fileNameFilterValue($('file-name-draft').value)}});$('file-name-filter').value=fileNameFilterText(result.fileNameFilter);scanned=null;folderScans.clear();renderScan();updateSummary();$('file-name-dialog').close();if(selectedDirectory())await scan();feedback($('file-name-filter').value?'指定图片名已保存，下一批处理任一名称完全匹配的图片。':'已保存：下一批处理全部图片。');}catch(error){if($('file-name-dialog').open){$('file-name-error').textContent=userErrorMessage(error);$('file-name-error').hidden=false;}throw error;}});

  function promptDialogError(message=''){
    $('prompt-error').textContent=message;
    $('prompt-error').hidden=!message;
  }
  const draftTemplateName=()=>$('template-name').value.trim().normalize('NFC');
  const hasTemplateName=name=>promptTemplates.some(template=>template.name===name);
  function renderPromptDialog(){
    const mode=promptDialogMode,limit=referenceLimit(),count=referenceDraft.length;
    const referenceMode=mode==='reference',issue=referenceError(mode,referenceDraft,limit);
    $('prompt-options').hidden=!promptOptionsReady;
    $('save-as-template').hidden=!promptOptionsReady;
    $('preprocess-mode-help').textContent=referenceMode?'原图为图1，参考图按下方顺序作为图2、图3……发送。':'提示词模式只发送原图和提示词。';
    $('reference-options').hidden=!referenceMode;
    $('add-references').disabled=busy||count>=limit;
    const status=`已添加 ${count} / ${limit} 张 · ${issue||'可上下移动调整发送顺序。'}`;
    if($('reference-status').textContent!==status)$('reference-status').textContent=status;
    $('reference-status').classList.toggle('bp-error',Boolean(count&&issue));
    if(referenceMode)updateMarkup($('reference-list'),referenceDraft.map((asset,index)=>{
      const number=index+2;
      const thumbnail=asset.url?`<img src="${escape(thumbnailUrl(asset))}" alt="" loading="lazy">`:'';
      return `<li><button type="button" class="bp-reference-preview" data-bp-reference-preview="${index}" aria-label="${asset.url?'预览图'+number:'图'+number+'已缺失'}">${thumbnail}<span><strong>图${number}</strong><small title="${escape(asset.name)}">${escape(asset.name)}</small></span></button>
        <div class="bp-actions"><button type="button" data-bp-reference-move="-1" data-index="${index}" aria-label="上移图${number}" ${index===0?'disabled':''}>上移</button><button type="button" data-bp-reference-move="1" data-index="${index}" aria-label="下移图${number}" ${index===count-1?'disabled':''}>下移</button><button type="button" data-bp-reference-remove="${index}" aria-label="移除图${number}">移除</button></div></li>`;
    }).join(''));
    for(const button of $('reference-list').querySelectorAll('button')){
      const {index,bpReferenceMove,bpReferencePreview}=button.dataset;
      const atStart=bpReferenceMove==='-1'&&Number(index)===0;
      const atEnd=bpReferenceMove==='1'&&Number(index)===count-1;
      const unavailable=bpReferencePreview!==undefined&&!referenceDraft[Number(bpReferencePreview)]?.url;
      button.disabled=busy||atStart||atEnd||unavailable;
    }
    const name=draftTemplateName(),sameName=hasTemplateName(name);
    const templateLimitReached=!sameName&&promptTemplates.length>=maxPromptTemplates;
    $('save-template').textContent=sameName?'覆盖同名模板':'保存模板';
    $('template-status').textContent=sameName?'保存后，此模板会使用当前编辑的提示词。':templateLimitReached?`最多保存 ${maxPromptTemplates} 个模板。输入已有名称可覆盖该模板。`:'模板保存提示词正文。';
    $('save-template').disabled=busy||!name||templateLimitReached||Boolean(issue);
    $('apply-prompt').disabled=busy||Boolean(issue);
  }
  function toggleTemplateSave(open){
    $('template-save-panel').hidden=!open;
    $('save-as-template').setAttribute('aria-expanded',String(open));
    if(open)$('template-name').focus();
  }
  function openPromptDialog(mode=preprocessMode){
    const savedPrompt=$('prompt').value;
    $('prompt-draft').value=savedPrompt;
    promptDialogMode=mode;
    promptDialogFocus=readFocus();
    referenceDraft=[...referenceImages];
    $('prompt-template').replaceChildren(new Option('当前提示词','current'),new Option('默认提示词','default'),...promptTemplates.map((template,index)=>new Option(template.name,String(index))));
    const savedIndex=promptTemplates.findIndex(template=>template.prompt===savedPrompt);
    $('prompt-template').value=savedIndex>=0?String(savedIndex):savedPrompt===defaultPrompt?'default':'current';
    $('note-status').textContent='';
    $('template-name').value='';
    toggleTemplateSave(false);
    promptDialogError();
    renderPromptDialog();
    openDialog('prompt-dialog');
  }
  async function savePromptDialog(templateName=''){
    promptDialogError();
    try{
      const prompt=$('prompt-draft').value.trim();
      if(!prompt)throw new Error('提示词不能为空');
      const mode=promptDialogMode,issue=referenceError(mode,referenceDraft);
      if(issue)throw new Error(issue);
      const body={...settings(),prompt};
      if(promptOptionsReady){
        body.preprocessMode=mode;
        body.referenceImageIds=referenceDraft.map(asset=>asset.id);
      }
      if(templateName)body.promptTemplate={name:templateName,prompt};
      const result=await api('/api/batch-processing/settings',{method:'POST',body});
      if(promptOptionsReady)syncPromptSettings(result);
      $('prompt').value=prompt;
      $('prompt-dialog').close();
      savedFocus=promptDialogFocus;
      updateSummary();
      feedback(templateName?`已保存模板“${templateName}”，下一批任务使用当前设置。`:'提示词已保存，将在下一批任务生效。');
    }catch(error){promptDialogError(userErrorMessage(error));throw error;}
  }
  async function addPromptReferences(files){
    promptDialogError();
    try{
      const remaining=referenceLimit()-referenceDraft.length;
      if(files.length>remaining)throw new Error(`还可添加 ${remaining} 张参考图，请减少所选图片。`);
      for(const [index,file] of files.entries()){
        $('reference-status').textContent=`正在添加参考图 ${index+1} / ${files.length}…`;
        const asset=await uploadImage(api,file);
        referenceAssets.set(asset.id,asset);
        if(!referenceDraft.some(reference=>reference.id===asset.id))referenceDraft.push(asset);
      }
    }catch(error){promptDialogError(userErrorMessage(error));throw error;}
  }
  $('edit-prompt').onclick=()=>openPromptDialog();
  $('preprocess-mode').onclick=event=>{
    const button=event.target.closest('[data-bp-preprocess-mode]');
    if(!button||busy||getSettingsBusy()||!promptOptionsReady)return;
    const mode=button.dataset.bpPreprocessMode;
    if(referenceError(mode,referenceImages)){
      openPromptDialog(mode);
      return;
    }
    if(mode===preprocessMode)return;
    preprocessMode=mode;
    updateSummary();
    feedback(`已切换为${button.textContent}，保存参数或开始任务后生效。`);
  };
  $('prompt-template').onchange=()=>{
    const value=$('prompt-template').value;
    $('prompt-draft').value=value==='current'?$('prompt').value:value==='default'?defaultPrompt:promptTemplates[Number(value)].prompt;
    $('note-status').textContent='';
    promptDialogError();
  };
  $('save-as-template').onclick=()=>toggleTemplateSave($('template-save-panel').hidden);
  $('template-name').oninput=()=>{promptDialogError();renderPromptDialog();};
  $('template-name').onkeydown=event=>{
    if(event.key!=='Enter'||event.isComposing)return;
    event.preventDefault();
    if(hasTemplateName(draftTemplateName()))$('save-template').focus();
    else $('save-template').click();
  };
  $('save-template').onclick=()=>run(()=>savePromptDialog(draftTemplateName()));
  $('add-references').onclick=()=>$('reference-files').click();
  $('reference-files').onchange=event=>{
    const files=[...event.target.files];
    event.target.value='';
    if(files.length)void run(()=>addPromptReferences(files));
  };
  $('reference-list').onclick=event=>{
    const button=event.target.closest('button');
    if(!button||busy||button.disabled)return;
    if(button.hasAttribute('data-bp-reference-preview')){
      const selected=referenceDraft[Number(button.dataset.bpReferencePreview)];
      const assets=referenceDraft.map((asset,index)=>({...asset,label:'参考图',number:index+2})).filter(asset=>asset.url);
      openPreview(assets,assets.findIndex(asset=>asset.id===selected.id));
      return;
    }
    const removing=button.hasAttribute('data-bp-reference-remove');
    const index=Number(removing?button.dataset.bpReferenceRemove:button.dataset.index);
    const target=removing?Math.min(index,referenceDraft.length-2):index+Number(button.dataset.bpReferenceMove);
    const [asset]=referenceDraft.splice(index,1);
    if(!removing)referenceDraft.splice(target,0,asset);
    promptDialogError();
    renderPromptDialog();
    ($('reference-list').querySelector(`[data-bp-reference-preview="${target}"]:not(:disabled),[data-bp-reference-remove="${target}"]`)||$('add-references')).focus();
  };
  $('prompt-draft').oninput=()=>promptDialogError();
  $('insert-note').onclick=()=>{const draft=$('prompt-draft'),placeholder='{custom_note}';if(draft.value.includes(placeholder)){const start=draft.value.indexOf(placeholder);draft.focus();draft.setSelectionRange(start,start+placeholder.length);$('note-status').textContent='已定位自定义备注占位符';return;}const start=draft.selectionStart,end=draft.selectionEnd;if(draft.value.length-(end-start)+placeholder.length>draft.maxLength){$('note-status').textContent='提示词最多 6000 字，请先删减内容再插入';return;}draft.setRangeText(placeholder,start,end,'end');draft.focus();$('note-status').textContent='占位符已插入，保存提示词后生效';};
  $('apply-prompt').onclick=()=>run(()=>savePromptDialog());
  $('source-dir').oninput=()=>{$('add-folder').disabled=busy||!$('source-dir').value.trim();};$('prompt').oninput=updateSummary;for(const id of ['variants','count'])$(id).oninput=updateSummary;
  for(const id of ['quality','ratio','resolution','color-recovery','auto-retries'])$(id).onchange=updateSummary;
  $('form').onsubmit=event=>{event.preventDefault();void run(async()=>{
    if(!backendReady)throw new Error('批处理源码服务尚未更新，请重启后刷新页面');
    const pending=taskList.filter(item=>!item.batchId);if(!pending.length)throw new Error('请先添加待运行的文件夹；已有任务可选中后补跑未完成项。');
    const value=await save();setConfigExpanded(false);feedback(`正在准备 ${pending.length} 个文件夹，扫描和图片校验进度会显示在任务列表中…`);
    let result;try{result=await api('/api/batch-processing/start-list',{method:'POST',body:{...value,expectedRevision:taskListRevision},timeout:190000});}
    catch(error){
      if(!error.status){watchPreparation();void refreshFolders({summaryOnly:true}).catch(()=>{if(busyScope==='prepare-watch')feedback('暂时无法连接本地服务，正在核对任务状态，请勿重复提交。');});return;}
      try{await refreshFolders({force:true,summaryOnly:reviewBrowseChanged});}catch{watchPreparation();feedback('暂时无法获取任务状态，正在重新连接并核对，请勿重复提交。');return;}
      if(taskList.some(item=>item.preparation)){watchPreparation();return;}
      throw error;
    }
    ++readSequence;
    for(const item of result.items||[])if(item.error)folderErrors.set(item.id,item.error);else folderErrors.delete(item.id);
    batches=result.batches||batches;acceptTaskList(result.taskList,result.settings?.taskListRevision??taskListRevision);
    const selected=selectedFolder(),firstStarted=taskList.find(item=>pending.some(row=>row.id===item.id)&&item.batchId);
    if(!reviewBrowseChanged)await selectFolder(selected?.batchId?selected.id:firstStarted?.id||selectedFolderId);
    const failed=(result.items||[]).filter(item=>item.error),started=pending.filter(item=>taskList.find(row=>row.id===item.id)?.batchId).length;
    feedback(`已提交 ${started} 个文件夹，生成结果进入人工审图。${failed.length?`${failed.length} 个文件夹准备失败，请查看列表中的原因后再次运行。`:''}`,Boolean(failed.length));
  },'prepare');};
  $('batch').onchange=()=>run(()=>loadRequestBatch($('batch').value));$('refresh').onclick=()=>run(loadOverview);
  function openRequestHistory(preferredId){
    setTab('details');
    $('tab-details').focus({preventScroll:true});
    return run(async()=>{renderRequests();await loadRequestHistory(preferredId);});
  }
  $('tab-details').onclick=()=>openRequestHistory();
  $('requests').onclick=()=>openRequestHistory(currentId||undefined);
  $('request-previous').onclick=()=>{requestPage--;renderRequests();};$('request-next').onclick=()=>{requestPage++;renderRequests();};
  $('load-history').onclick=()=>run(async()=>{
    if(!requestBatch)return;
    const batch=await api(`/api/batch-processing/${requestBatch.id}/sync-results`,{method:'POST',body:{},timeout:190000});
    selectedSourceId=null;selectedFolderId=taskList.find(item=>item.batchId===batch.id)?.id||null;
    acceptBatch(batch);populate({...batch.config,profileIds,autoRetries:settings().autoRetries});
    scanned=null;renderScan();renderOutputDirectory();setTab('process');savedFocus='#bp-tab-process';
    feedback('已载入历史批次，已有结果已同步到对应原图目录，可继续审图或补跑。');
  });
  $('request-records').onclick=event=>{
    const button=event.target.closest('[data-bp-request-preview]');
    if(!button||button.disabled)return;
    const id=button.closest('[data-bp-request-task]').dataset.bpRequestTask;
    const source=requestBatch?.sources?.find(source=>source.tasks.some(task=>task.id===id));
    const task=source?.tasks.find(task=>task.id===id);
    if(!task)return;
    const asset=original(source),results=task.images.map((image,index)=>({...image,label:`生成图 ${index+1}`}));
    const sourcePreview=button.dataset.bpRequestPreview==='original',resultIndex=results.length-1;
    if(asset&&results.length&&openComparison){
      openComparison({sources:[{...asset,label:'原图'}],results,resultIndex,activePane:sourcePreview?'source':'result',title:'服饰预处理 · 生成详情'});
    }else if(sourcePreview&&asset)openPreview([{...asset,label:'原图'}],0);
    else if(results.length)openPreview(results,resultIndex);
  };
  $('prompt-dialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  for(const dialog of root.querySelectorAll('dialog.bp-dialog'))dialog.addEventListener('click',event=>{if(event.target===dialog&&(dialog!==$('prompt-dialog')||!busy)){const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();}});
  $('approve-selected').onclick=()=>run(async()=>{
    const sources=filteredSources().filter(source=>checkedSourceIds.has(source.id)&&canApprove(source)),plans=sources.map(source=>({source,assetId:reviewCandidate(source).asset.id}));
    if(!plans.length)return;
    let count=0;for(const {source,assetId}of plans){try{await review('approve',assetId,source);checkedSourceIds.delete(source.id);count++;}catch(error){try{await loadBatch(currentId);}catch{}feedback(`已确认覆盖 ${count} / ${plans.length} 张；${source.relativePath||source.name}：${userErrorMessage(error)}。请核对尚未覆盖的勾选项后继续。`,true);toast(userErrorMessage(error));return;}}
    feedback(`已确认覆盖 ${count} / ${plans.length} 张原图。`);
  },'review');
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||button.disabled)return;
    if(button.hasAttribute('data-bp-close')){button.closest('dialog').close();return;}
    if(button.hasAttribute('data-bp-settings')){for(const dialog of root.querySelectorAll('dialog[open]'))dialog.close();openSettings?.();return;}
    if(button.hasAttribute('data-bp-output-index')){void run(async()=>{const pending=pendingFolderRequest,directory=pending?.directories[Number(button.dataset.bpOutputIndex)];if(!directory)throw new Error('结果目录已变化，请重新打开目录列表');const result=await api('/api/batch-processing/open-folder',{method:'POST',body:{...pending.body,directory}});if(result.opened)$('output-dialog').close();else throw new Error('未能打开此结果目录，请刷新后重试');});return;}
    if(button.dataset.bpFolder){void run(async()=>{const kind=button.dataset.bpFolder,batch=kind==='output'?matchingBatch():null,body={kind,fileNameFilter:settings().fileNameFilter||'',sourceDir:selectedDirectory(),...(batch?{batchId:batch.id}:{})},result=await api('/api/batch-processing/open-folder',{method:'POST',body});if(kind==='output'&&!result.opened){const directories=result.directories||[];if(!directories.length)throw new Error('暂无结果目录，请先选择并扫描图库');pendingFolderRequest={body,directories};$('output-folders').innerHTML=directories.map((directory,index)=>`<button type="button" data-bp-output-index="${index}" title="${escape(directory)}">${icon('folder')}<span>${escape(directory)}</span></button>`).join('');openDialog('output-dialog');}});return;}
    if(button.hasAttribute('data-bp-review')){setTab('review');return;}
    if(button.dataset.bpPreviewSource){void run(async()=>{const source=current?.sources?.find(item=>item.id===button.dataset.bpPreviewSource),directory=sourceFolder(source);if(!directory)throw new Error('原图所在文件夹不可用，请刷新批次后重试');const result=await api('/api/batch-processing/open-folder',{method:'POST',body:{kind:'source',sourceDir:directory}});if(!result.opened)throw new Error('无法打开原图所在文件夹，请在资源管理器中检查该目录');if(result.foreground===false)throw new Error('文件夹已打开，但未能显示到前台，请点击任务栏中的文件资源管理器');});return;}
    if(button.dataset.bpSource){const list=filteredSources(),before=list.findIndex(source=>source.id===selectedSourceId),after=list.findIndex(source=>source.id===button.dataset.bpSource);if(before>=0&&after>=0&&before!==after)reviewDirection=after>before?1:-1;markReviewBrowse();selectedSourceId=button.dataset.bpSource;if(!filteredSources().some(source=>source.id===selectedSourceId))$('filter').value='';setTab('review');return;}
    if(button.hasAttribute('data-bp-copy')){populate(current.config);scanned=null;renderScan();setTab('process');feedback('已载入本批参数。扫描后可创建新的批次。');return;}
    if(button.hasAttribute('data-bp-preview')){openReviewPreview(button.dataset.bpPreview);return;}
    if(button.hasAttribute('data-bp-candidate-step')){const source=selectedSource(),candidates=candidatesOf(source),next=candidates[candidates.indexOf(reviewCandidate(source))+Number(button.dataset.bpCandidateStep)];if(next)selectCandidate(next.asset.id);return;}
    if(button.dataset.bpExclude){void run(()=>review('exclude',button.dataset.bpExclude));return;}
    if(button.dataset.bpRestore){void run(()=>review('restore',button.dataset.bpRestore));return;}
    if(button.hasAttribute('data-bp-color-correct')){void run(async()=>{const source=selectedSource(),candidate=reviewCandidate(source);if(!source||!candidate||hasActiveTasks(source)||candidate.edited)return;const batch=await review('color-correct',null,source,{baseAssetId:candidate.asset.id});const updated=batch.sources.find(item=>item.id===source.id);feedback(colorRecoveryNote(updated)||'本地保色校正已结束，原 AI 候选保留。',updated?.colorRecovery?.status==='failed');},'review');return;}
    if(button.hasAttribute('data-bp-edit')){void run(editCandidate);return;}
    if(button.hasAttribute('data-bp-approve')){void run(async()=>{const source=selectedSource(),candidate=reviewCandidate(source);if(canApprove(source)&&candidate){const batch=await review('approve',candidate.asset.id,source),updated=batch.sources.find(item=>item.id===source.id);feedback(`已确认覆盖：${source.relativePath||source.name}${updated?.cleanupPending?'；生成副本尚未清理，请刷新重试':''}`,Boolean(updated?.cleanupPending));}},'review');return;}
    if(button.hasAttribute('data-bp-reject')){void run(rejectSource,'review');return;}
    if(button.hasAttribute('data-bp-pending')){void run(()=>review('pending'));return;}
    if(button.hasAttribute('data-bp-cancel')||button.hasAttribute('data-bp-stop-after')){const afterCurrent=button.hasAttribute('data-bp-stop-after');void run(async()=>{if(await confirmAction(afterCurrent?'完成后终止本批':'立即停止本批',afterCurrent?'停止本批尚未发送的排队任务，当前运行任务继续完成其全部输出；已生成候选与审图记录保留。':'立即停止本批排队与运行任务的本机等待，已生成候选与审图记录保留。上游请求可能继续生成或计费，请核对服务商记录后再补跑。',afterCurrent?'完成后终止':'立即停止'))acceptBatch(await api(`/api/batch-processing/${current.id}/cancel`,{method:'POST',body:{acknowledge:true,afterCurrent}}));});return;}
    if(button.hasAttribute('data-bp-retry'))void run(retryBatch);
  });
  document.addEventListener('keydown',event=>{
    const regenerate=event.code==='NumpadAdd',input=event.target.closest('input,textarea,select,[contenteditable=true]');
    if(!visible||tab!=='review'||event.defaultPrevented||event.isComposing||document.querySelector('dialog[open]')||input&&!(regenerate&&input===$('regenerate-profile')))return;
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='z'){
      event.preventDefault();if(!busy&&!event.repeat&&selectedUndo())void run(undoReview,'review');return;
    }
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const mutating=regenerate||event.code==='Space'||event.key==='Enter'||event.key==='Delete'||/^[1-9]$/.test(event.key);
    if(event.repeat&&mutating){event.preventDefault();return;}if(navigationBusy())return;
    const focusedButton=event.target.closest('button,a,[role=button]');
    if((event.key==='Enter'||event.code==='Space')&&focusedButton&&!focusedButton.hasAttribute('data-bp-source'))return;
    let button;
    if(event.key==='ArrowLeft'){event.preventDefault();move(-1);return;}if(event.key==='ArrowRight'){event.preventDefault();move(1);return;}
    if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();move(event.key==='ArrowUp'?-1:1);return;}
    if(busy)return;
    if(/^[1-9]$/.test(event.key)){const candidate=candidatesOf(selectedSource())[Number(event.key)-1];if(candidate){event.preventDefault();selectCandidate(candidate.asset.id);}return;}
    if(event.key==='Enter')button=$('review-stage').querySelector('[data-bp-approve]');
    if(event.key==='Delete')button=$('review-stage').querySelector(`[data-bp-exclude="${reviewCandidate(selectedSource())?.asset.id}"]`);
    if(event.code==='Space')button=$('review-stage').querySelector('[data-bp-reject]');
    if(regenerate)button=$('regenerate');
    if(button&&!button.disabled){event.preventDefault();button.click();}
  });
  renderProfiles();syncParameters();renderBatch();renderReview();
  return {async show(){visible=true;root.hidden=false;const token=++viewSequence;await run(loadOverview);if(visible&&token===viewSequence){setTab(tab);void polling();}},hide(){visible=false;reviewImages.clear();++viewSequence;++readSequence;++dashboardSequence;for(const dialog of root.querySelectorAll('dialog[open]'))dialog.close();clearReviewViews();root.hidden=true;clearTimeout(pollTimer);},settingsChanged(){const values=settings();profileIds=profileIds.filter(id=>(getSettings()?.profiles||[]).some(p=>p.id===id&&p.hasKey));renderProfiles();syncParameters(values);renderReview();if(visible)void refreshDashboard().catch(error=>feedback(userErrorMessage(error),true));},get busy(){return busy;}};
}
