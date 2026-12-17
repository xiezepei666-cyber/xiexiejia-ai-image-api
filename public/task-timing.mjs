// Saved elapsed_ms includes earlier outputs from the current run.
// Read the running clock from started so polling cannot double-count it.
export function taskRunSeconds(task,now=Date.now()){
  const started=Date.parse(task.started);
  return task.status==='running'&&Number.isFinite(started)?Math.max(0,Math.floor((now-started)/1000)):null;
}

export function taskTimingText(task,now=Date.now()){
  const seconds=taskRunSeconds(task,now),prefix=`${task.attempts} 次请求`;
  if(seconds!==null)return `${prefix} · 本轮已运行 ${seconds} 秒`;
  return prefix+(task.elapsed_ms>0?` · 总耗时 ${(task.elapsed_ms/1000).toFixed(1)} 秒`:'');
}

export function taskElapsedText(task,now=Date.now()){
  let seconds=taskRunSeconds(task,now),label='已用时';
  if(task.status==='queued')return '排队等待中';
  if(task.status!=='running'){
    seconds=Number.isFinite(task.elapsed_ms)&&task.elapsed_ms>0?Math.floor(task.elapsed_ms/1000):null;
    label='总耗时';
  }
  return seconds===null?(task.status==='running'?'正在处理':''):`${label} ${formatTime(seconds)}`;
}

function formatTime(seconds){
  const minutes=Math.floor(seconds/60);
  return `${String(minutes).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
}
