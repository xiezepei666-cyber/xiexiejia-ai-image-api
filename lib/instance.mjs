import { writeFileSync, readFileSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fail, prepareDataRoot, SCHEMA_VERSION } from './store.mjs';
import { assertStorageRootActive, withStorageRootLock } from './storage-location.mjs';

export function acquireInstance(root) {
  const directory=prepareDataRoot(root),file=join(directory,'instance.lock'),database=join(directory,'studio.sqlite3');
  const token=randomUUID();
  function alive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
  function marker(){
    let raw,mtimeMs;
    try{raw=readFileSync(file,'utf8');mtimeMs=statSync(file).mtimeMs;}catch(error){if(error.code==='ENOENT')return null;throw error;}
    let value;try{value=JSON.parse(raw);}catch{}
    return {raw,value,mtimeMs};
  }
  function checkMarker(){
    const previous=marker();
    if(previous&&(alive(previous.value?.pid)||(!Number.isInteger(previous.value?.pid)||previous.value.pid<=0)&&Date.now()-previous.mtimeMs<3000))throw fail('同一数据目录已有运行中的实例，请使用已有窗口。',409);
  }
  function arbitrate(change,onRollback=()=>{}){
    let db,transaction=false;
    try{
      db=new DatabaseSync(database);db.exec('PRAGMA busy_timeout=1000');
      if(db.prepare('PRAGMA user_version').get().user_version>SCHEMA_VERSION)throw fail('数据库来自更新版本，请使用对应版本的软件',500);
      db.exec('BEGIN IMMEDIATE');transaction=true;
      const result=change(db);db.exec('COMMIT');transaction=false;return result;
    }catch(error){
      if(transaction){try{onRollback();}catch{}try{db.exec('ROLLBACK');}catch{}}
      if([5,6].includes(Number(error.errcode)&255))throw fail('其他实例正在启动，请稍后使用已有窗口。',409);
      throw error;
    }finally{db?.close();}
  }
  // The JSON remains visible to older versions; only the short SQLite transaction
  // may replace a stale marker, so concurrent starters cannot delete a new owner.
  withStorageRootLock(directory,()=>{
    checkMarker();
    arbitrate(db=>{
    assertStorageRootActive(directory);
    db.exec('CREATE TABLE IF NOT EXISTS instance_lease (id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL,token TEXT NOT NULL,created TEXT NOT NULL)');
    const previous=db.prepare('SELECT pid FROM instance_lease WHERE id=1').get();
    if(previous&&alive(previous.pid))throw fail('同一数据目录已有运行中的实例，请使用已有窗口。',409);
    checkMarker();
    const created=new Date().toISOString();
    db.prepare('INSERT INTO instance_lease(id,pid,token,created) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET pid=excluded.pid,token=excluded.token,created=excluded.created').run(process.pid,token,created);
    writeFileSync(file,JSON.stringify({pid:process.pid,token,created}));
    },()=>{if(marker()?.value?.token===token)unlinkSync(file);});
  });
  return ()=>{
    let removed;
    arbitrate(db=>{
      const owner=db.prepare('SELECT token FROM instance_lease WHERE id=1').get();
      if(owner?.token!==token)return;
      const current=marker();
      if(current?.value?.token===token){unlinkSync(file);removed=current.raw;}
      db.prepare('DELETE FROM instance_lease WHERE id=1 AND token=?').run(token);
    },()=>{if(removed!==undefined&&!marker())writeFileSync(file,removed);});
  };
}
