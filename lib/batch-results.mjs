import {mkdirSync,lstatSync,realpathSync,existsSync,accessSync,constants,unlinkSync} from 'node:fs';
import {join,dirname,basename,extname} from 'node:path';
import {fail,hash,outputAssetAt,outputIndexAt} from './store.mjs';

export const BATCH_OUTPUT_POLICY=Object.freeze({id:'source-subfolders-v1',folderName:'图片预处理结果',description:'每张原图所在文件夹下的「图片预处理结果」'});

// Task assets stay in the existing E-drive ledger. These are user-facing
// result files, owned by a particular source and output slot, never shared.
export class BatchResults {
  constructor(processing,{readRegular,durableWrite,inside,same}){
    this.processing=processing;this.store=processing.store;this.read=readRegular;this.write=durableWrite;this.inside=inside;this.same=same;this.taskSources=new Map();
  }
  directory(path){return join(dirname(path),BATCH_OUTPUT_POLICY.folderName);}
  directories(rows){return [...new Set(rows.map(row=>this.directory(typeof row==='string'?row:row.source_path)))].sort((a,b)=>a.localeCompare(b,'zh-CN'));}
  registerBatch(id){for(const row of this.store.db.prepare('SELECT id,task_ids FROM processing_sources WHERE batch_id=?').all(id))for(const taskId of JSON.parse(row.task_ids))this.taskSources.set(taskId,row.id);}
  sourceForTask(taskId){
    if(!this.taskSources.has(taskId)){
      const row=this.store.db.prepare(`SELECT s.id FROM processing_sources s JOIN processing_batches b ON b.id=s.batch_id
        JOIN json_each(s.task_ids) link WHERE link.value=? AND json_extract(b.config,'$.kind') IS NOT 'watermark' LIMIT 1`).get(taskId);
      this.taskSources.set(taskId,row?.id||null);
    }
    const sourceId=this.taskSources.get(taskId);return sourceId?this.processing.row(sourceId):null;
  }
  root(row){const batch=this.store.db.prepare('SELECT config FROM processing_batches WHERE id=?').get(row.batch_id);if(!batch)throw fail('批处理记录不存在',404);return JSON.parse(batch.config).sourceDir;}
  prepare(sourcePath,root){
    root=this.processing.sourceDirectory(root);
    const parent=dirname(sourcePath);
    if(!this.inside(root,parent)||!this.same(realpathSync(parent),parent))throw fail('原图所在文件夹发生变化，结果保存已停止',409);
    const directory=this.directory(sourcePath);
    if(existsSync(directory)&&lstatSync(directory).isSymbolicLink())throw fail('结果文件夹不能使用链接，请核对原图库',409);
    mkdirSync(directory,{recursive:true});
    if(!this.same(realpathSync(directory),directory)||!this.inside(root,directory))throw fail('结果文件夹位置发生变化，请核对原图库',409);
    accessSync(directory,constants.W_OK);return directory;
  }
  file(row,{asset,taskId,index,edited=false}){
    const stem=Array.from(basename(row.source_path,extname(row.source_path))).slice(0,40).join('');
    const name=edited?`${stem}_${row.id}_编辑_${asset.id}.${asset.ext}`:`${stem}_${row.id}_${taskId}_${index+1}.${asset.ext}`;
    return join(this.directory(row.source_path),name);
  }
  candidates(row){
    const candidates=[];
    for(const taskId of JSON.parse(row.task_ids)){const task=this.store.task(taskId);for(const [position,id]of task.outputs.entries())candidates.push({asset:this.store.asset(id),taskId,index:outputIndexAt(task,position)});}
    for(const entry of JSON.parse(row.edited_candidates||'[]'))candidates.push({asset:this.store.asset(entry.assetId),taskId:entry.taskId,index:entry.index,edited:true,baseAssetId:entry.baseAssetId,...(entry.kind?{kind:entry.kind}:{} )});
    return candidates;
  }
  publish(row,candidate){
    this.prepare(row.source_path,this.root(row));
    const bytes=this.processing.assetBytes(candidate.asset),file=this.file(row,candidate);
    if(existsSync(file)){
      const current=this.read(file,40*1024*1024,true);
      if(current.equals(bytes))return file;
      if(current.length<bytes.length&&bytes.subarray(0,current.length).equals(current))this.write(file,bytes);
      else throw fail('结果文件已被外部修改，保留原文件，请核对后再同步',409);
    }else this.write(file,bytes,true);
    return file;
  }
  publishSource(row){
    if(row.status!=='pending')return;
    for(const candidate of this.candidates(row))this.publish(row,candidate);
    this.store.db.prepare("UPDATE processing_sources SET error='' WHERE id=? AND error LIKE '结果保存未完成：%'").run(row.id);
  }
  output(taskId,index){
    const row=this.sourceForTask(taskId);if(!row||row.status!=='pending')return;
    try{const task=this.store.task(taskId);this.publish(row,{asset:this.store.asset(outputAssetAt(task,index)),taskId,index});}
    catch(error){this.report(row,error);}
  }
  settled(taskId){const row=this.sourceForTask(taskId);if(row?.status==='pending')try{this.publishSource(row);}catch(error){this.report(row,error);}}
  report(row,error){this.store.db.prepare('UPDATE processing_sources SET error=? WHERE id=?').run(('结果保存未完成：'+String(error?.message||error)).slice(0,650),row.id);}
  cleanupPlan(row,assetId){
    const candidates=this.candidates(row),selected=candidates.filter(c=>c.asset.id===assetId),keys=new Set(selected.map(c=>`${c.taskId}:${c.index}`));
    // Edited candidates retain their original output slot even after a chain
    // of edits; consume that original generated file along with the edit.
    const consumed=candidates.filter(c=>c.asset.id===assetId||!c.edited&&keys.has(`${c.taskId}:${c.index}`));
    const files=new Map();for(const candidate of consumed){const path=this.file(row,candidate);files.set(path,{path,hash:hash(this.processing.assetBytes(candidate.asset))});}
    return [...files.values()];
  }
  cleanup(row,journal){
    const expected=new Map(this.cleanupPlan(row,row.selected_asset_id).map(entry=>[entry.path,entry.hash]));
    if(!Array.isArray(journal.cleanup)||journal.cleanup.length!==expected.size)throw fail('结果清理记录无效，请核对已覆盖图片',409);
    const paths=new Set();
    for(const entry of journal.cleanup){
      if(!entry||paths.has(entry.path)||expected.get(entry.path)!==entry.hash||!this.same(dirname(entry.path),this.directory(row.source_path)))throw fail('结果清理路径或内容记录不匹配，已保留文件',409);
      paths.add(entry.path);
    }
    this.prepare(row.source_path,this.root(row));
    for(const entry of journal.cleanup){
      if(!existsSync(entry.path))continue;
      if(hash(this.read(entry.path,40*1024*1024))!==entry.hash)throw fail('原图已覆盖；对应的 AI 结果被外部修改，已保留该文件，请核对',409);
      unlinkSync(entry.path);
    }
  }
}
