// Read-only reporting over the existing task ledger. No new task or billing state.
export class BatchDashboard {
  constructor(store,queue){
    this.store=store;this.queue=queue;this.sessions=new Map();this.taskBatches=new Map();
    this.pending=store.db.prepare(`SELECT 1 FROM processing_sources s JOIN json_each(s.task_ids) link JOIN tasks t ON t.id=link.value
      WHERE s.batch_id=? AND t.status IN ('queued','running') LIMIT 1`);
    queue.onSettled?.(id=>{const batchId=this.taskBatches.get(id);if(batchId)this.settle(batchId);});
  }
  tasks(batchId){
    return this.store.db.prepare(`SELECT t.id,t.status,json_array_length(t.outputs) AS saved FROM processing_sources s JOIN json_each(s.task_ids) link JOIN tasks t ON t.id=link.value WHERE s.batch_id=?`).all(batchId);
  }
  begin(batchId){
    const tasks=this.tasks(batchId),saved=tasks.reduce((n,t)=>n+t.saved,0),previous=this.sessions.get(batchId);
    for(const task of tasks)this.taskBatches.set(task.id,batchId);
    if(previous?.active)return;
    this.sessions.set(batchId,{start:performance.now(),end:null,active:true,base:saved,totalMs:(previous?.totalMs||0)+(previous?previous.end-previous.start:0),totalSaved:(previous?.totalSaved||0)+(previous?.roundSaved||0)});
  }
  settle(batchId,tasks){
    const session=this.sessions.get(batchId);
    if(!session?.active)return;
    if(tasks?tasks.some(t=>['queued','running'].includes(t.status)):this.pending.get(batchId))return;
    tasks??=this.tasks(batchId);
    session.end=performance.now();session.roundSaved=Math.max(0,tasks.reduce((n,t)=>n+t.saved,0)-session.base);session.active=false;
    for(const task of tasks)this.taskBatches.delete(task.id);
  }
  timing(batchId){
    const session=this.sessions.get(batchId);if(!session)return null;
    const tasks=session.active?this.tasks(batchId):null;
    if(tasks)this.settle(batchId,tasks);
    const roundMs=(session.end??performance.now())-session.start,roundSaved=session.active?Math.max(0,tasks.reduce((n,t)=>n+t.saved,0)-session.base):session.roundSaved;
    return {active:session.active,roundMs:Math.round(roundMs),totalMs:Math.round(session.totalMs+roundMs),roundSaved,totalSaved:session.totalSaved+roundSaved};
  }
  read(profileIds=[],batchId=null){
    const cfg=this.store.settings(),selected=new Set(profileIds),byId=new Map(cfg.profiles.map(p=>[p.id,p]));
    const rows=this.store.db.prepare(`WITH routes AS (
      SELECT coalesce(json_extract(request,'$.provider.profileId'),'default') AS id,
        json_extract(request,'$.provider.profileName') AS name,json_extract(request,'$.provider.model') AS model,
        json_array_length(outputs)-(SELECT count(*) FROM json_each(request,'$.outputProviders')) AS saved,
        attempts-coalesce((SELECT sum(json_extract(value,'$.count')) FROM json_each(request,'$.backupAttempts')),0) AS submitted,
        coalesce(json_extract(request,'$.provider.priceCents'),0) AS price,
        status='running' AND json_type(request,'$.parallelOutputs') IS NOT 'true' AND json_extract(request,'$.activeBackup') IS NULL AS active,status='queued' AS queued,0 AS backup
      FROM tasks
      UNION ALL
      SELECT a.key,json_extract(a.value,'$.provider.profileName'),json_extract(a.value,'$.provider.model'),
        0,json_extract(a.value,'$.count'),0,
        t.status='running' AND coalesce(json_extract(t.request,'$.activeBackup.provider.profileId')=a.key,0),0,1
      FROM tasks t JOIN json_each(t.request,'$.backupAttempts') a
      UNION ALL
      SELECT json_extract(o.value,'$.profileId'),json_extract(o.value,'$.profileName'),json_extract(o.value,'$.model'),
        1,0,coalesce(json_extract(o.value,'$.priceCents'),0),0,0,1
      FROM tasks t JOIN json_each(t.request,'$.outputProviders') o
    )
    SELECT id,max(name) AS name,max(model) AS model,sum(saved) AS saved,sum(submitted) AS submitted,
      sum(saved*price) AS costCents,sum(active) AS active,sum(queued) AS queued,max(backup) AS backup FROM routes GROUP BY id`).all();
    const unknown=this.store.db.prepare(`SELECT coalesce(json_extract(t.request,'$.activeBackup.provider.profileId'),json_extract(t.request,'$.provider.profileId'),'default') AS id,count(*) AS n
      FROM processing_sources s JOIN json_each(s.task_ids) link JOIN tasks t ON t.id=link.value
      WHERE s.uncertain_ack=0 AND t.superseded_by IS NULL AND t.status IN ('failed','interrupted','canceled') AND t.attempts>0 AND json_array_length(t.outputs)<json_extract(t.request,'$.count')
      GROUP BY 1`).all();
    const unknownById=new Map(unknown.map(row=>[row.id,row.n])),history=new Map(rows.map(row=>[row.id,{...row,unconfirmed:unknownById.get(row.id)||0}]));
    for(const [taskId,entry] of this.queue?.active??[]){
      if(!entry.indices?.size)continue;
      const {request}=this.store.task(taskId);
      for(const index of entry.indices){
        const row=history.get((request.activeBackups?.[index]??request.provider).profileId);
        if(row)row.active++;
      }
    }
    const ids=[...selected,...[...history.values()].filter(r=>!selected.has(r.id)&&(r.active||r.queued||r.unconfirmed||r.backup)).map(r=>r.id)];
    const endpoints=ids.map(id=>{const profile=byId.get(id),row=history.get(id)||{saved:0,submitted:0,costCents:0,active:0,queued:0,unconfirmed:0};return {...row,id,name:profile?.name||row.name||id,model:profile?.model||row.model||'历史模型',priceCents:profile?.priceCents??null,limit:cfg.concurrency,historical:!selected.has(id)};});
    const total={saved:0,submitted:0,costCents:0,active:0,queued:0,unconfirmed:0};for(const row of history.values())for(const key of Object.keys(total))total[key]+=row[key]||0;
    return {endpoints,total,concurrency:cfg.concurrency,timing:batchId?this.timing(batchId):null};
  }
}
