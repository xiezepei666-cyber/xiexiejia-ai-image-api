import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, statSync, lstatSync, fstatSync, openSync, writeSync, closeSync, fsyncSync, renameSync, unlinkSync, readdirSync } from 'node:fs';
import { join, resolve, isAbsolute, parse } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveSize, QUALITY_OPTIONS, MAX_TASK_IMAGES } from '../public/image-options.mjs';
import { creationTemplate, validateCreationPrompt, inputImages, normalizeAutoDesignOptions, MODEL_GENDERS, MODEL_AGES, WATERMARK_RATIOS } from '../public/creation-prompt.mjs';
import { validateImagePixels, validateImagePixelsAsync } from './image-validation.mjs';
import { MAX_UPLOAD_BYTES } from '../public/image-upload.mjs';
import { normalizeSeriesPlan, seriesPlanCount, normalizeSeriesShots, isPlannedSeriesStrategy } from '../public/series-plan.mjs';
import { IMAGE_PROTOCOL_OPTIONS, resolveImageProtocol, resolveProtocolSize, imageCapabilities } from '../public/image-protocol.mjs';
import { MAX_MONEY_CENTS, LOW_BALANCE_CENTS } from '../public/money.mjs';
import { assertStorageRootActive, resolveStoredDirectory } from './storage-location.mjs';
import { normalizeFashionDesign, validateFashionInputs } from '../public/fashion-design.mjs';
import { freeRequestFields } from './free-planning.mjs';
import { normalizeFreeShots } from '../public/free-plan.mjs';
import { planningRequestFields, normalizePlanningModel } from './planning-provider.mjs';
import { RESOLUTION_SUPPORT_STATES, resolutionKind, resolutionCheck, resolutionMatches } from '../public/resolution-support.mjs';

export const DEFAULT_ROOT = 'E:/AIData/CreationStudioReview/data/creation_studio';
export const SCHEMA_VERSION = 8;
export const DEFAULT_SETTINGS = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-2.5-sunburst', promptModel:'gpt-5.6-luna', autoPrompt:false, concurrency: 2, timeout: 600, editFormat: 'multipart', imageProtocol:'auto', priceCents:0 };
const PROFILE_FIELDS=['baseUrl','model','promptModel','autoPrompt','timeout','editFormat','imageProtocol','priceCents','resolutionSupport'];
const DEFAULT_PROFILE_ID='default';
function profileFields(value){return Object.fromEntries(PROFILE_FIELDS.map(key=>[key,value[key]??(key==='resolutionSupport'?{}:DEFAULT_SETTINGS[key])]));}
function profileName(value){const name=typeof value==='string'?value.trim():'';if(!name||name.length>40||/[\x00-\x1f\x7f]/.test(name))throw fail('接口名称须为 1 至 40 字，且不能包含控制字符');return name;}
function profileId(value){if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(value))throw fail('接口配置标识无效');return value;}
function profileKey(value){const key=typeof value==='string'?value.trim():'';if(key&&(key.length>4096||/\s/.test(key)))throw fail('密钥格式不正确');return key;}
function providerSnapshot(profile){
  return {profileId:profile.id,profileName:profile.name,baseUrl:profile.baseUrl,model:profile.model,timeout:profile.timeout,editFormat:profile.editFormat,imageProtocol:resolveImageProtocol(profile),priceCents:profile.priceCents,resolutionScope:resolutionScope(profile)};
}
function resolutionScope(profile){return hash(JSON.stringify([profile.baseUrl,profile.model,resolveImageProtocol(profile),profile.editFormat,profile.protectedKey||'']));}
function imageRouteSignature({provider,size,quality}){
  return hash(JSON.stringify([provider.baseUrl,provider.model,provider.imageProtocol,provider.editFormat,size,quality])).slice(0,16);
}
export const MODES = {
  free: { title: '自由创作', reference: false, instruction: '' },
  watermark: { title: '主图加水印', reference: false, instruction: '' },
  prompt: { title: '提示词换图', reference: false, instruction: '' },
  change: { title: '自由换衣', reference: true, instruction: '将服装主图中的衣服真实地穿在参考图人物身上，保持参考图人物的身份、脸部、发型、姿态、构图和背景。以服装图为服装结构与颜色的唯一依据。' },
  model: { title: '模特图', reference: false, instruction: '为服装主图的服装创作真实的电商模特展示照片。若有参考图，沿用参考图的人物、姿态与场景。若无参考图，创作自然的成年模特和简洁摄影场景。完整保留服装结构和细节。' },
  group: { title: '多人模特', reference: false, instruction: '创作同一画面包含多位成年模特的服装展示照片，让人物自然互动，穿着服装主图中的服装。参考图若有多人，保持人数与布局。所有服装保持主图的原始设计。' },
  series: { title: '模特套图', reference: false, instruction: '创作一张属于同一系列的电商模特服装照片。保持同一人物身份、服装和场景，按本次指定镜头拍摄；只输出一张完整照片，不要拼图。' },
  flat: { title: '服装转平铺', reference: false, instruction: '将服装主图中的服装转换为专业电商平铺摄影，去掉人物、人体和衣架，服装完整平铺，自然褶皱与真实面料，保持款式、版型、图案、颜色、纽扣和缝线，背景干净。' },
  volume: { title: '服装转3D', reference: false, instruction: '将服装主图中的服装转换为有真实体积感的隐形人台服装展示图，画面不出现人物、人台或衣架，保持服装结构、颜色、面料与原图一致，专业柔和布光。' },
  detail: { title: '细节图', reference: false, instruction: '基于服装主图和细节图创作真实的服装细节特写照片。展示面料纹理与实际缝制工艺，不编造图中不存在的设计、标签、图案或文字。' },
  scene: { title: '换头换背景', reference: true, instruction: '以服装主图为待编辑照片，以参考图为人物头部、发型或新场景参考。按用户要求替换头部或背景，保持服装、身体姿势和服装细节不变，光线融合自然；用户未要求的部分保持原样。' }
};
export function fail(message, status = 400) { return Object.assign(new Error(message), { status }); }
export function batchRetryLimit(value=0) {
  if(!Number.isInteger(value)||value<0||value>5)throw fail('自动重试次数须为 0 至 5 的整数',422);
  return value;
}
export function hash(value) { return createHash('sha256').update(value).digest('hex'); }
const outputSavePrefix='local-output:';
const outputSaveName=/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(\d{1,3})-([0-9a-f]{64})\.image$/;
const maxPendingOutputBytes=64*1024*1024;
export function isPendingOutputSave(checkpoint) { return checkpoint?.url?.startsWith(outputSavePrefix)===true; }
export function outputIndexAt(task,position) { return task.request.outputIndices?.[position]??position; }
export function outputAssetAt(task,index) { return task.outputs[task.request.outputIndices?.indexOf(index)??index]; }
function canWriteOutput(task,index){
  return task.status==='running'&&Number.isInteger(index)&&index>=0&&index<task.request.count&&
    (task.request.parallelOutputs===true?!outputAssetAt(task,index):index===task.outputs.length);
}
function imageType(bytes) {
  let type;
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) type=['image/png', 'png'];
  else if (bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) type=['image/jpeg', 'jpg'];
  else if (bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') type=['image/webp', 'webp'];
  else throw fail('文件内容不是受支持的 PNG、JPEG 或 WebP 图片');
  return type;
}
export function detectImage(bytes,onMetadata) {
  const type=imageType(bytes),metadata=validateImagePixels(bytes,type[0].slice(6));onMetadata?.(metadata);
  return type;
}
function assertImageSize(bytes,folder) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>MAX_UPLOAD_BYTES && folder==='uploads' || bytes.length>40*1024*1024) throw fail('图片大小超出限制');
}
function protect(value, decrypt = false) {
  if (process.platform !== 'win32') throw fail('此平台请通过 OPENAI_API_KEY 环境变量配置密钥，不支持保存密钥');
  const code = `[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Security;$v=[Console]::In.ReadToEnd();` + (decrypt
    ? `[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
    : `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], { input: value, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (result.status !== 0 || !result.stdout?.trim()) throw fail('Windows 密钥保护操作失败，请重新输入密钥或使用环境变量', 500);
  return result.stdout.trim();
}
export function validateSettings(input, current = DEFAULT_SETTINGS) {
  const value = { ...current };
  if (input.baseUrl !== undefined) {
    let url; try { url = new URL(String(input.baseUrl).trim()); } catch { throw fail('请输入有效的 Base URL'); }
    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw fail('Base URL 必须使用 HTTPS，且不能包含密钥、查询参数或片段');
    value.baseUrl = url.toString().replace(/\/+$/, '');
  }
  for(const field of ['model','promptModel'])if (input[field] !== undefined) {
    const model = String(input[field]).trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,149}$/.test(model)) throw fail('模型名格式不正确');
    value[field] = model;
  }
  if(input.autoPrompt!==undefined){if(typeof input.autoPrompt!=='boolean')throw fail('自动识图选项无效');value.autoPrompt=input.autoPrompt;}
  for (const [key, min, max] of [['concurrency',1,999],['timeout',30,1200]]) {
    if (input[key] !== undefined) { const n = Number(input[key]); if (!Number.isInteger(n) || n < min || n > max) throw fail(`${key === 'concurrency' ? '并发数' : '超时时间'}超出允许范围`); value[key] = n; }
  }
  if (input.editFormat !== undefined) { if (!['multipart','json'].includes(input.editFormat)) throw fail('不支持的图片请求格式'); value.editFormat = input.editFormat; }
  if (input.imageProtocol !== undefined) {if(!IMAGE_PROTOCOL_OPTIONS.some(([protocol])=>protocol===input.imageProtocol))throw fail('不支持的生图协议');value.imageProtocol=input.imageProtocol;}
  if(input.priceCents!==undefined){if(!Number.isSafeInteger(input.priceCents)||input.priceCents<0||input.priceCents>MAX_MONEY_CENTS)throw fail('单价须为有效的非负金额');value.priceCents=input.priceCents;}
  if(input.resolutionSupport!==undefined){
    const support=input.resolutionSupport;
    if(!support||typeof support!=='object'||Array.isArray(support)||Object.entries(support).some(([tier,state])=>!['1K','2K','4K'].includes(tier)||!RESOLUTION_SUPPORT_STATES.includes(state)))throw fail('接口分辨率设置无效');
    if(['1K','2K','4K'].every(tier=>support[tier]==='unsupported'))throw fail('请至少保留一个可用分辨率');
    value.resolutionSupport={...support};
  }
  return value;
}
export function outputSize(ratio, resolution) {
  try{return resolveSize(ratio,resolution);}catch(e){throw fail(e.message);}
}
export function prepareDataRoot(root) {
  let directory=resolve(root);
  assertStorageRootActive(directory);
  const drive=(process.env.STUDIO_STORAGE_DRIVE||'E:').toUpperCase();
  if(!/^[A-Z]:$/.test(drive))throw fail('安装数据盘配置无效',500);
  if(process.platform==='win32'&&parse(directory).root.toUpperCase()!==drive+'\\')throw fail(`数据目录必须位于 ${drive} 盘`,500);
  mkdirSync(directory,{recursive:true});directory=realpathSync(directory);
  if(process.platform==='win32'&&parse(directory).root.toUpperCase()!==drive+'\\')throw fail(`数据目录物理位置必须位于 ${drive} 盘`,500);
  return directory;
}
export class Store {
  #taskOutputScope=null;
  constructor(root = DEFAULT_ROOT, { apiKey } = {}) {
    this.root = prepareDataRoot(root);
    for (const folder of ['uploads','outputs']) mkdirSync(join(this.root,folder), {recursive:true});
    this.db = new DatabaseSync(join(this.root, 'studio.sqlite3'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) { this.db.close(); throw fail('数据库来自更新版本，请使用对应版本的软件', 500); }
    this.transaction(()=>{
      this.db.exec(`CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, ext TEXT NOT NULL, folder TEXT NOT NULL, bytes INTEGER NOT NULL, created TEXT NOT NULL, storage_dir TEXT);
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, request TEXT NOT NULL, outputs TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, updated TEXT NOT NULL, started TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', elapsed_ms INTEGER NOT NULL DEFAULT 0, favorite INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, superseded_by TEXT REFERENCES tasks(id));
      CREATE TABLE IF NOT EXISTS image_downloads (task_id TEXT NOT NULL REFERENCES tasks(id), output_index INTEGER NOT NULL CHECK(output_index>=0), url TEXT NOT NULL, provider_request_id TEXT NOT NULL DEFAULT '', gateway_id TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, resume_only INTEGER NOT NULL DEFAULT 0 CHECK(resume_only IN (0,1)), PRIMARY KEY(task_id,output_index));
      CREATE TABLE IF NOT EXISTS image_resolution_checks (profile_id TEXT NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL, ratio TEXT NOT NULL, resolution TEXT NOT NULL, status TEXT NOT NULL, width INTEGER, height INTEGER, http_status INTEGER, updated TEXT NOT NULL, PRIMARY KEY(profile_id,scope,kind,ratio,resolution));
      CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, hash TEXT NOT NULL, tasks TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_analyses (cache_key TEXT PRIMARY KEY, status TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('detail','conversation')), title TEXT NOT NULL, content TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_balance (id INTEGER PRIMARY KEY CHECK(id=1), balance_cents INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0, configured INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO local_balance(id,balance_cents,revision,configured) VALUES(1,0,0,0);
      CREATE TABLE IF NOT EXISTS model_library (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, name TEXT NOT NULL, gender TEXT NOT NULL DEFAULT '', age TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS watermark_library (asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id), created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watermark_sources (id TEXT PRIMARY KEY NOT NULL,directory TEXT NOT NULL,identity TEXT NOT NULL,UNIQUE(directory,identity));
      CREATE INDEX IF NOT EXISTS tasks_created ON tasks(created DESC);
      CREATE INDEX IF NOT EXISTS tasks_conversation ON tasks(json_extract(request,'$.conversationId'),created DESC);
      CREATE INDEX IF NOT EXISTS documents_kind_updated ON documents(kind,updated DESC);
      CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status,created);`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS processing_settings (id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS processing_batches (id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,config TEXT NOT NULL,created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS processing_sources (id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,source_path TEXT NOT NULL,relative_path TEXT NOT NULL,source_hash TEXT NOT NULL,source_asset_id TEXT NOT NULL,task_ids TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',selected_asset_id TEXT,revision INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',apply_json TEXT,approved_path TEXT,excluded_asset_ids TEXT NOT NULL DEFAULT '[]');
      CREATE INDEX IF NOT EXISTS processing_sources_batch ON processing_sources(batch_id);
      CREATE INDEX IF NOT EXISTS processing_sources_path ON processing_sources(source_path,source_hash);`);
      if(!this.db.prepare('PRAGMA table_info(processing_sources)').all().some(column=>column.name==='excluded_asset_ids'))this.db.exec("ALTER TABLE processing_sources ADD COLUMN excluded_asset_ids TEXT NOT NULL DEFAULT '[]'");
      if(!this.db.prepare('PRAGMA table_info(processing_sources)').all().some(column=>column.name==='edited_candidates'))this.db.exec("ALTER TABLE processing_sources ADD COLUMN edited_candidates TEXT NOT NULL DEFAULT '[]'");
      if(!this.db.prepare('PRAGMA table_info(processing_sources)').all().some(column=>column.name==='uncertain_ack'))this.db.exec('ALTER TABLE processing_sources ADD COLUMN uncertain_ack INTEGER NOT NULL DEFAULT 0');
      if(!this.db.prepare('PRAGMA table_info(processing_sources)').all().some(column=>column.name==='archive_done'))this.db.exec('ALTER TABLE processing_sources ADD COLUMN archive_done INTEGER NOT NULL DEFAULT 0');
      if(!this.db.prepare('PRAGMA table_info(processing_sources)').all().some(column=>column.name==='color_recovery'))this.db.exec("ALTER TABLE processing_sources ADD COLUMN color_recovery TEXT NOT NULL DEFAULT '{}'");
      if(!this.db.prepare('PRAGMA table_info(assets)').all().some(column=>column.name==='storage_dir'))this.db.exec('ALTER TABLE assets ADD COLUMN storage_dir TEXT');
      if(!this.db.prepare('PRAGMA table_info(tasks)').all().some(column=>column.name==='superseded_by'))this.db.exec('ALTER TABLE tasks ADD COLUMN superseded_by TEXT REFERENCES tasks(id)');
      this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    });
    this.secretOverride = apiKey;
    this.keyCache = new Map();
  }
  transaction(fn,{taskOutputDir}={}) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.#taskOutputScope=taskOutputDir===undefined?null:{input:taskOutputDir,directory:this.prepareOutputDir(taskOutputDir)};
      const result=fn(),scope=this.#taskOutputScope;
      if(scope){const directory=this.prepareOutputDir(scope.input);if(process.platform==='win32'?directory.toLowerCase()!==scope.directory.toLowerCase():directory!==scope.directory)throw fail('生成图片保存目录位置发生变化，任务尚未提交，请核对目录后重试',409);}
      this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    finally{this.#taskOutputScope=null;}
  }
  balance() {
    const row=this.db.prepare('SELECT balance_cents,revision,configured FROM local_balance WHERE id=1').get();
    return {balanceCents:row.balance_cents,revision:row.revision,configured:Boolean(row.configured),lowBalance:Boolean(row.configured)&&row.balance_cents<LOW_BALANCE_CENTS};
  }
  setBalance(input) {
    if(!input||!Number.isSafeInteger(input.balanceCents)||Math.abs(input.balanceCents)>MAX_MONEY_CENTS)throw fail('余额须为有效金额');
    if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)throw fail('缺少有效的余额版本');
    const result=this.db.prepare('UPDATE local_balance SET balance_cents=?,revision=revision+1,configured=1 WHERE id=1 AND revision=?').run(input.balanceCents,input.expectedRevision);
    if(result.changes!==1)throw fail('余额已发生变化，请核对最新余额后再次保存',409);
    return this.balance();
  }
  completeOutput(id,index,assetId,elapsedMs,dimensions) {
    let checkpoint;
    const completed=this.transaction(()=>{
      const task=this.task(id);
      if(!Number.isInteger(index)||index<0||index>=task.request.count)throw fail('输出序号无效',409);
      const existing=outputAssetAt(task,index);
      if(existing){if(existing!==assetId)throw fail('该输出序号已保存其他图片',409);return task;}
      if(!canWriteOutput(task,index))throw fail('任务状态或输出顺序已变化',409);
      const asset=this.asset(assetId);if(asset.folder!=='outputs')throw fail('输出图片尚未保存',409);
      const request=task.request;
      const backup=request.activeBackups?.[index]??(request.activeBackup?.index===index?request.activeBackup.provider:null);
      const provider=backup||request.provider;
      if(dimensions&&provider.resolutionScope&&request.ratio!=='auto'&&request.resolution!=='auto'){
        const matches=resolutionMatches(provider,request,dimensions);
        request.outputDimensions={...request.outputDimensions,[index]:{width:dimensions.width,height:dimensions.height,matches}};
        // Only attribute evidence when the request used the snapshotted key and
        // route. Queued tasks may outlive an edit to their saved configuration.
        if(dimensions.resolutionScope===provider.resolutionScope)this.recordResolutionCheck(provider,request,{status:matches?'verified':'mismatch',...dimensions});
      }
      const price=(backup||task.request.provider)?.priceCents??0;
      if(!Number.isSafeInteger(price)||price<0||price>MAX_MONEY_CENTS)throw fail('任务保存的单价无效',500);
      if(price){
        const balance=this.balance();
        if(balance.balanceCents-price < -MAX_MONEY_CENTS)throw fail('本地余额超出允许范围，请先调整余额',422);
        this.db.prepare('UPDATE local_balance SET balance_cents=balance_cents-?,revision=revision+1,configured=1 WHERE id=1').run(price);
      }
      const outputs=[...task.outputs];
      if(request.parallelOutputs){
        const indices=outputs.map((_,position)=>outputIndexAt(task,position));
        const next=indices.findIndex(slot=>slot>index),position=next===-1?indices.length:next;
        indices.splice(position,0,index);outputs.splice(position,0,assetId);
        if(indices.some((slot,i)=>slot!==i))request.outputIndices=indices;
        else delete request.outputIndices;
      }else outputs.push(assetId);
      this.updateTask(id,{outputs,elapsed_ms:elapsedMs});
      if(backup){
        if(request.activeBackups){
          delete request.activeBackups[index];
          if(!Object.keys(request.activeBackups).length)delete request.activeBackups;
        }
        if(request.activeBackup?.index===index)delete request.activeBackup;
        request.outputProviders={...request.outputProviders,[index]:backup};
      }
      if(request.parallelOutputs||backup||dimensions)this.db.prepare('UPDATE tasks SET request=? WHERE id=?').run(JSON.stringify(request),id);
      checkpoint=this.imageDownload(id,index);
      this.db.prepare('DELETE FROM image_downloads WHERE task_id=? AND output_index=?').run(id,index);
      return this.task(id);
    });
    if(isPendingOutputSave(checkpoint)){
      try{unlinkSync(this.#pendingOutputPath(id,index,checkpoint.url.slice(outputSavePrefix.length)));}catch{/* A completed staging file can be cleaned up on restart. */}
    }
    return completed;
  }
  imageDownload(id,index) { return this.db.prepare('SELECT * FROM image_downloads WHERE task_id=? AND output_index=?').get(id,index)||null; }
  pendingOutputSave(id,index) { return isPendingOutputSave(this.imageDownload(id,index)); }
  pendingImageDownloads(task) {
    if(task.request.parallelOutputs)return this.db.prepare('SELECT * FROM image_downloads WHERE task_id=? ORDER BY output_index').all(task.id);
    const checkpoint=this.imageDownload(task.id,task.outputs.length);
    return checkpoint?[checkpoint]:[];
  }
  recordImageAttempt(id,index,backup,switchedFrom){
    if(!backup){
      const backupPath=`$.activeBackups."${index}"`;
      this.db.prepare(`UPDATE tasks SET attempts=attempts+1,
        request=CASE WHEN json_type(request,'$.parallelOutputs')='true' THEN json_remove(request,?)
          WHEN json_type(request,'$.activeBackup') IS NULL THEN request ELSE json_remove(request,'$.activeBackup') END,
        updated=? WHERE id=?`).run(backupPath,new Date().toISOString(),id);
      return;
    }
    const task=this.task(id),request=task.request,previous=request.backupAttempts?.[backup.profileId];
    if(request.parallelOutputs)request.activeBackups={...request.activeBackups,[index]:backup};
    else request.activeBackup={index,provider:backup};
    request.backupAttempts={...request.backupAttempts,[backup.profileId]:{
      provider:backup,count:(previous?.count??0)+1,...(switchedFrom?{switchedFrom}:{})
    }};
    this.db.prepare('UPDATE tasks SET request=?,attempts=attempts+1,updated=? WHERE id=?').run(JSON.stringify(request),new Date().toISOString(),id);
  }
  #pendingOutputDirectory(create=false) {
    const directory=join(this.root,'.pending-output-saves');
    if(create)mkdirSync(directory,{recursive:true});
    const info=lstatSync(directory),physical=realpathSync(directory);
    if(info.isSymbolicLink()||!info.isDirectory()||(process.platform==='win32'?physical.toLowerCase()!==directory.toLowerCase():physical!==directory))throw fail('已生成图片的本地暂存目录不可用，请检查存储位置',409);
    return directory;
  }
  #pendingOutputPath(id,index,digest,create=false) {
    const name=`${id}-${index}-${digest}.image`;
    if(!outputSaveName.test(name))throw fail('已生成图片的本地暂存标识无效，已停止保存',409);
    return join(this.#pendingOutputDirectory(create),name);
  }
  #markOutputSave(id,index,digest,providerRequestId='',gatewayId='') {
    this.db.prepare(`INSERT INTO image_downloads(task_id,output_index,url,provider_request_id,gateway_id,created)
      VALUES(?,?,?,?,?,?) ON CONFLICT(task_id,output_index) DO UPDATE SET url=excluded.url`)
      .run(id,index,outputSavePrefix+digest,providerRequestId,gatewayId,new Date().toISOString());
  }
  stageImageOutput(id,index,bytes,{providerRequestId='',gatewayId=''}={}) {
    const task=this.task(id);
    if(!canWriteOutput(task,index))throw fail('任务状态或输出顺序已变化，已停止暂存',409);
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxPendingOutputBytes)throw fail('已生成图片大小超出本地暂存范围',422);
    detectImage(bytes);
    const digest=hash(bytes),file=this.#pendingOutputPath(id,index,digest,true);
    const previous=this.imageDownload(id,index);
    if(isPendingOutputSave(previous)){
      if(previous.url!==outputSavePrefix+digest)throw fail('此输出已暂存其他图片，请继续保存已生成图片',409);
      return previous;
    }
    const exists=existsSync(file);
    if(!exists){
      const temporary=`${file}.${randomUUID()}.tmp`;
      let fd;
      try{
        fd=openSync(temporary,'wx');writeFileSync(fd,bytes);fsyncSync(fd);closeSync(fd);fd=undefined;
        renameSync(temporary,file);
      }catch(error){
        if(fd!==undefined)try{closeSync(fd);}catch{}
        try{unlinkSync(temporary);}catch{}
        throw error;
      }
    }
    const info=lstatSync(file);
    if(info.isSymbolicLink()||!info.isFile()||info.size!==bytes.length||exists&&hash(readFileSync(file))!==digest)throw fail('已生成图片的本地暂存内容异常，已停止保存',409);
    this.#markOutputSave(id,index,digest,providerRequestId,gatewayId);
    return this.imageDownload(id,index);
  }
  readPendingOutputSave(checkpoint) {
    if(!isPendingOutputSave(checkpoint))throw fail('找不到已生成图片的本地暂存记录',409);
    if(this.imageDownload(checkpoint.task_id,checkpoint.output_index)?.url!==checkpoint.url)throw fail('已生成图片的本地暂存记录已变化，请刷新后重试',409);
    try{
      const digest=checkpoint.url.slice(outputSavePrefix.length),file=this.#pendingOutputPath(checkpoint.task_id,checkpoint.output_index,digest);
      const info=lstatSync(file);
      if(info.isSymbolicLink()||!info.isFile()||!info.size||info.size>maxPendingOutputBytes)throw new Error('invalid staging file');
      const bytes=readFileSync(file);
      if(bytes.length!==info.size)throw new Error('changed staging file size');
      if(hash(bytes)!==digest)throw new Error('changed staging file');
      return bytes;
    }catch{throw fail('已生成图片的本地暂存文件无法读取或已变化，请先核对本机存储',409);}
  }
  #recoverOutputSaves() {
    if(!existsSync(join(this.root,'.pending-output-saves')))return;
    let directory,entries;
    try{directory=this.#pendingOutputDirectory();entries=readdirSync(directory,{withFileTypes:true});}catch{return;}
    const taskById=this.db.prepare('SELECT * FROM tasks WHERE id=?');
    for(const entry of entries){
      const match=entry.isFile()&&outputSaveName.exec(entry.name);
      if(!match)continue;
      const [,id,indexText,digest]=match,index=Number(indexText),task=this.decodeRow(taskById.get(id));
      if(!task)continue;
      if(outputAssetAt(task,index)){try{unlinkSync(join(directory,entry.name));}catch{}continue;}
      if(task.superseded_by||task.status==='succeeded'||index>=task.request.count||(!task.request.parallelOutputs&&index!==task.outputs.length)||isPendingOutputSave(this.imageDownload(id,index)))continue;
      let info;
      try{info=lstatSync(join(directory,entry.name));}catch{continue;}
      if(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=maxPendingOutputBytes)this.#markOutputSave(id,index,digest);
    }
  }
  saveImageDownload(id,index,{url,providerRequestId='',gatewayId=''}={}) {
    let address;try{address=new URL(url);}catch{throw fail('接口返回的图片地址无效',502);}
    if(typeof url!=='string'||url.length>8192||address.protocol!=='https:'||address.username||address.password)throw fail('接口返回的图片地址必须是 HTTPS',502);
    const safeId=(value,max)=>typeof value==='string'&&new RegExp(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,${max-1}}$`).test(value)?value:'';
    return this.transaction(()=>{
      const task=this.task(id);
      if(!canWriteOutput(task,index))throw fail('任务状态或输出顺序已变化，原图下载已停止',409);
      const existing=this.imageDownload(id,index);
      if(existing){if(existing.url!==address.href)throw fail('此输出已有原图地址，请先补下载原图',409);return existing;}
      this.db.prepare('INSERT INTO image_downloads(task_id,output_index,url,provider_request_id,gateway_id,created) VALUES(?,?,?,?,?,?)').run(id,index,address.href,safeId(providerRequestId,96),safeId(gatewayId,64),new Date().toISOString());
      return this.imageDownload(id,index);
    });
  }
  retryImageDownload(id,{withinTransaction=false}={}) {
    const resume=()=>{
      const task=this.task(id),checkpoints=this.pendingImageDownloads(task);
      if(task.superseded_by||!['failed','interrupted','canceled'].includes(task.status)||!checkpoints.length)throw fail('原图下载状态已变化，请刷新任务后再试',409);
      for(const checkpoint of checkpoints)this.db.prepare('UPDATE image_downloads SET resume_only=1 WHERE task_id=? AND output_index=?').run(id,checkpoint.output_index);
      this.updateTask(id,{status:'queued',error:'',started:null});return this.task(id);
    };
    return withinTransaction?resume():this.transaction(resume);
  }
  rawSettings() {
    const row=this.db.prepare('SELECT value FROM settings WHERE id=1').get(),stored=row?JSON.parse(row.value):DEFAULT_SETTINGS;
    const planning=stored.planning===undefined?{}:{planning:stored.planning};
    const diagnostics=stored.diagnosticsDownloadDir===undefined?{}:{diagnosticsDownloadDir:stored.diagnosticsDownloadDir||null};
    const outputLimit=Number.isInteger(stored.outputMaxMB)&&stored.outputMaxMB>0&&stored.outputMaxMB<=40?{outputMaxMB:stored.outputMaxMB}:{};
    const backup=stored.backupProfiles===undefined?{}:{backupProfiles:stored.backupProfiles};
    // Read legacy settings without rewriting either the encrypted key or old task snapshots.
    if(!Array.isArray(stored.profiles))return {activeProfileId:DEFAULT_PROFILE_ID,profiles:[{id:DEFAULT_PROFILE_ID,name:'原有接口',...profileFields(stored),...(stored.protectedKey?{protectedKey:stored.protectedKey}:{})}],concurrency:stored.concurrency??DEFAULT_SETTINGS.concurrency,outputDir:stored.outputDir||null,downloadDir:stored.downloadDir||null,...planning,...diagnostics,...outputLimit};
    if(!stored.profiles.length||!stored.profiles.some(profile=>profile.id===stored.activeProfileId))throw fail('接口配置数据无效，请恢复设置备份',500);
    return {activeProfileId:stored.activeProfileId,profiles:stored.profiles.map(profile=>({id:profile.id,name:profile.name,...profileFields(profile),...(profile.planningModel?{planningModel:profile.planningModel}:{}),...(profile.protectedKey?{protectedKey:profile.protectedKey}:{})})),concurrency:stored.concurrency??DEFAULT_SETTINGS.concurrency,outputDir:stored.outputDir||null,downloadDir:stored.downloadDir||null,...planning,...diagnostics,...outputLimit,...backup};
  }
  settings(selectedId) {
    const value=this.rawSettings(),id=selectedId===undefined?value.activeProfileId:profileId(selectedId);
    const visible=profile=>({id:profile.id,name:profile.name,...profileFields(profile),resolutionScope:resolutionScope(profile),resolutionChecks:this.resolutionChecks(profile),...(profile.planningModel?{planningModel:profile.planningModel}:{}),hasKey:Boolean(profile.protectedKey||(profile.id===DEFAULT_PROFILE_ID&&(this.secretOverride||process.env.OPENAI_API_KEY)))});
    const selected=value.profiles.find(profile=>profile.id===id);if(!selected)throw fail('找不到这套接口配置，请重新选择',422);
    const defaultOutputDir=join(this.root,'outputs'),defaultDiagnosticsDownloadDir=join(this.root,'diagnostics');
    const configuredDiagnosticsDownloadDir=value.diagnosticsDownloadDir||null;
    const diagnosticsDownloadDir=resolveStoredDirectory(this.root,configuredDiagnosticsDownloadDir||defaultDiagnosticsDownloadDir);
    const outputMaxMB=value.outputMaxMB??0;
    return {...visible(selected),profileId:selected.id,activeProfileId:value.activeProfileId,profiles:value.profiles.map(visible),concurrency:value.concurrency,dataDir:this.root,outputDir:resolveStoredDirectory(this.root,value.outputDir||defaultOutputDir),defaultOutputDir,downloadDir:value.downloadDir,diagnosticsDownloadDir,configuredDiagnosticsDownloadDir,defaultDiagnosticsDownloadDir,outputMaxMB,outputMaxBytes:outputMaxMB*1_000_000,backupProfiles:value.backupProfiles??{image:[],planning:[]}};
  }
  apiKey(selectedId) {
    const settings=this.rawSettings(),id=selectedId===undefined?settings.activeProfileId:profileId(selectedId);
    const profile=settings.profiles.find(item=>item.id===id);if(!profile)throw fail('找不到这套接口配置，请重新选择',422);
    if(id===DEFAULT_PROFILE_ID&&(this.secretOverride||process.env.OPENAI_API_KEY))return this.secretOverride||process.env.OPENAI_API_KEY;
    const encrypted=profile.protectedKey||'',cached=this.keyCache.get(id);
    if(cached?.encrypted===encrypted)return cached.key;
    const key=encrypted?protect(encrypted,true):'';this.keyCache.set(id,{encrypted,key});return key;
  }
  providerSettings(provider) {
    const cfg=this.settings(provider.profileId??DEFAULT_PROFILE_ID);
    if(cfg.baseUrl!==provider.baseUrl)throw fail('任务的接口地址与其保存的接口配置不同。请恢复原接口地址后再重试，或以当前设置重新生成。',422);
    return cfg;
  }
  resolutionChecks(profile){
    return this.db.prepare('SELECT kind,ratio,resolution,status,width,height,http_status AS httpStatus,updated FROM image_resolution_checks WHERE profile_id=? AND scope=? ORDER BY updated DESC').all(profile.id,resolutionScope(profile));
  }
  recordResolutionCheck(provider,request,{status,width=null,height=null,httpStatus=null}){
    // Old snapshots lack a credential/configuration scope and cannot establish
    // capabilities for today's key. Recording never modifies the task payload.
    if(!provider.resolutionScope||request.ratio==='auto'||request.resolution==='auto')return;
    this.db.prepare(`INSERT INTO image_resolution_checks(profile_id,scope,kind,ratio,resolution,status,width,height,http_status,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile_id,scope,kind,ratio,resolution)
      DO UPDATE SET status=excluded.status,width=excluded.width,height=excluded.height,http_status=excluded.http_status,updated=excluded.updated`).run(
      provider.profileId,provider.resolutionScope,resolutionKind(request),request.ratio,request.resolution,status,width,height,httpStatus,new Date().toISOString());
  }
  backupProviderSnapshots(kind,primaryId){
    const value=this.rawSettings(),byId=new Map(value.profiles.map(profile=>[profile.id,profile]));
    return (value.backupProfiles?.[kind]||[]).filter(id=>id!==primaryId).map(id=>byId.get(id))
      .filter(profile=>profile&&(profile.protectedKey||profile.id===DEFAULT_PROFILE_ID&&(this.secretOverride||process.env.OPENAI_API_KEY)))
      .map(profile=>({...providerSnapshot(profile),...(kind==='planning'?{promptModel:(value.planning?.profileId===profile.id?value.planning.model:profile.planningModel)||profile.promptModel}:{})}));
  }
  imageBackupRoutes(request,{verified4K=false}={}){
    const backups=this.backupProviderSnapshots('image',request.provider.profileId??DEFAULT_PROFILE_ID);
    if(!backups.length)return [];
    const inputs=inputImages(request).length;
    const profiles=this.settings().profiles;
    return backups.flatMap(provider=>{
      const cfg=profiles.find(profile=>profile.id===provider.profileId),caps=imageCapabilities(cfg);
      if(inputs>caps.maxInputImages||!caps.ratios.includes(request.ratio)||!caps.resolutions.some(([value])=>value===request.resolution))return [];
      if(verified4K&&request.resolution==='4K'&&resolutionCheck(cfg,{...request,kind:resolutionKind(request)})?.status!=='verified')return [];
      if(request.mode==='watermark'&&caps.protocol==='openai'&&request.resolution==='auto')return [];
      const quality=caps.qualities.some(([value])=>value===request.quality)?request.quality:'auto';
      return [{provider,size:resolveProtocolSize(provider,request.ratio,request.resolution),quality}];
    });
  }
  queueImageRetry(task){
    const {id,request}=task;
    const original=new Map((request.imageBackupRoutes||[]).map(route=>[route.provider.profileId,imageRouteSignature(route)]));
    const routes=(request.resolutionProbe?[]:this.imageBackupRoutes(request,{verified4K:request.verifiedResolutionBackups===true})).map(route=>{
      // A different payload or destination needs a different key on the same profile.
      const signature=imageRouteSignature(route);
      return original.get(route.provider.profileId)===signature?route:{...route,idempotencyVariant:signature};
    });
    const nextRequest={...request};
    if(JSON.stringify(routes)===JSON.stringify(request.imageBackupRoutes||[]))delete nextRequest.retryImageBackupRoutes;
    else nextRequest.retryImageBackupRoutes=routes;
    const changed=this.db.prepare(`UPDATE tasks SET request=?,
      status='queued',error='',started=NULL,updated=? WHERE id=? AND superseded_by IS NULL
      AND status IN ('failed','interrupted','canceled')`).run(JSON.stringify(nextRequest),new Date().toISOString(),id);
    if(changed.changes!==1)throw fail('任务状态已变化，请刷新后再补跑',409);
  }
  planningSettings() {
    const value=this.rawSettings(),stored=value.planning;
    if(stored!==undefined&&(!stored||typeof stored!=='object'||Array.isArray(stored)))throw fail('解析接口设置无效，请重新保存',422);
    const configuredProfileId=stored===undefined?null:profileId(stored.profileId),configuredModel=stored===undefined?null:normalizePlanningModel(stored.model);
    if(configuredProfileId!==null&&!value.profiles.some(profile=>profile.id===configuredProfileId))return {configuredProfileId,configuredModel,profileId:configuredProfileId,model:configuredModel||'',profileName:'已删除的解析接口',hasKey:false};
    const id=configuredProfileId??value.activeProfileId,cfg=this.settings(id);
    return {configuredProfileId,configuredModel,profileId:cfg.profileId,model:configuredModel||cfg.promptModel,profileName:cfg.name,hasKey:cfg.hasKey};
  }
  savePlanningSettings(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('解析接口设置格式无效',422);
    if(input.action!==undefined){
      if(input.action!=='createProfile')throw fail('不支持的解析接口配置操作',422);
      if(typeof input.requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.requestId))throw fail('新增解析接口缺少有效的提交标识',422);
      const id=input.requestId.toLowerCase(),name=profileName(input.name),model=normalizePlanningModel(input.model),apiKey=profileKey(input.apiKey);
      if(!apiKey)throw fail('新增解析接口时请填写 API Key',422);
      if(typeof input.baseUrl!=='string'||!input.baseUrl.trim())throw fail('请填写解析接口 Base URL',422);
      const {baseUrl}=validateSettings({baseUrl:input.baseUrl});
      return this.transaction(()=>{
        const existing=this.rawSettings().profiles.find(profile=>profile.id===id);
        if(existing){
          if(existing.name!==name||existing.baseUrl!==baseUrl||this.apiKey(id)!==apiKey)throw fail('此提交标识已用于另一套解析接口，请重新添加',409);
        }else this.saveSettings({action:'createProfile',name,baseUrl,apiKey},{activateNewProfile:false,newProfileId:id});
        return this.savePlanningSettings({profileId:id,model});
      });
    }
    const id=profileId(input.profileId),cfg=this.settings(id),model=normalizePlanningModel(input.model);
    if(!cfg.hasKey)throw fail('所选解析接口尚未保存可用的 API Key',422);
    const row=this.db.prepare('SELECT value FROM settings WHERE id=1').get(),value=row?JSON.parse(row.value):{...DEFAULT_SETTINGS};
    if(Array.isArray(value.profiles)){
      const previous=value.profiles.find(profile=>profile.id===value.planning?.profileId);
      if(previous)previous.planningModel=value.planning.model;
      value.profiles.find(profile=>profile.id===id).planningModel=model;
    }
    this.db.prepare('INSERT INTO settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify({...value,planning:{profileId:id,model}}));
    return this.planningSettings();
  }
  saveSettings(input,{activateNewProfile=true,newProfileId}={}) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('接口设置格式无效');
    if(input.action!==undefined&&!['createProfile','switchProfile','deleteProfile','saveBackupProfiles'].includes(input.action))throw fail('不支持的接口配置操作');
    const value=this.rawSettings();let selected,deletedId;
    if(input.action==='saveBackupProfiles'){
      const {kind,profileIds}=input;
      if(!['image','planning'].includes(kind)||!Array.isArray(profileIds)||profileIds.length>20||new Set(profileIds).size!==profileIds.length)throw fail('备用接口列表无效',422);
      for(const id of profileIds)if(!this.settings(profileId(id)).hasKey)throw fail('备用接口需要已保存的 API Key',422);
      value.backupProfiles={image:[],planning:[],...value.backupProfiles,[kind]:profileIds};
    }else if(input.action==='switchProfile'){
      const id=profileId(input.profileId);if(!value.profiles.some(profile=>profile.id===id))throw fail('找不到这套接口配置，请重新选择',422);
      // Switching never changes credentials or parameters and never retries existing tasks.
      value.activeProfileId=id;
    }else if(input.action==='deleteProfile'){
      const id=profileId(input.profileId),index=value.profiles.findIndex(profile=>profile.id===id);
      if(index<0)throw fail('找不到这套接口配置，请重新选择',422);
      if(value.profiles.length===1)throw fail('至少保留一套接口配置；不再使用时可清除已保存的密钥',422);
      const pending=this.db.prepare(`SELECT id FROM tasks WHERE status IN ('queued','running') AND (
        COALESCE(json_extract(request,'$.provider.profileId'),'default')=?
        OR EXISTS(SELECT 1 FROM json_each(COALESCE(json_extract(request,'$.retryImageBackupRoutes'),json_extract(request,'$.imageBackupRoutes')))
          WHERE json_extract(value,'$.provider.profileId')=?)
        OR (mode='free' AND json_extract(request,'$.freeStrategy')='planned-v1' AND json_extract(request,'$.freeShots') IS NULL AND
          (json_extract(request,'$.planningProvider.profileId')=? OR EXISTS(SELECT 1 FROM json_each(request,'$.planningBackupProviders') WHERE json_extract(value,'$.profileId')=?)))
        ) LIMIT 1`).get(id,id,id,id);
      if(pending)throw fail('这套接口还有排队或生成中的任务，请结束后再删除',409);
      value.profiles.splice(index,1);deletedId=id;
      if(value.backupProfiles)for(const kind of ['image','planning'])value.backupProfiles[kind]=value.backupProfiles[kind].filter(profile=>profile!==id);
      if(value.activeProfileId===id)value.activeProfileId=value.profiles[0].id;
    }else{
      if(input.action==='createProfile'){
        if(input.profileId!==undefined)throw fail('新增接口时不能指定已有配置标识');
        if(value.profiles.length>=20)throw fail('最多保存 20 套接口配置');
        const id=newProfileId===undefined?randomUUID():profileId(newProfileId);
        if(value.profiles.some(profile=>profile.id===id))throw fail('接口配置标识已存在',409);
        selected={id,name:profileName(input.name),...profileFields(DEFAULT_SETTINGS)};value.profiles.push(selected);if(activateNewProfile)value.activeProfileId=selected.id;
      }else{
        const id=input.profileId===undefined?value.activeProfileId:profileId(input.profileId);
        selected=value.profiles.find(profile=>profile.id===id);if(!selected)throw fail('找不到这套接口配置，请重新选择',422);
        if(input.name!==undefined)selected.name=profileName(input.name);
      }
      const validated=validateSettings(input,{...selected,concurrency:value.concurrency});
      Object.assign(selected,profileFields(validated));value.concurrency=validated.concurrency;
      if(input.clearKey===true)delete selected.protectedKey;
      const key=profileKey(input.apiKey);if(key)selected.protectedKey=protect(key);
      if(input.outputDir!==undefined){
        if(typeof input.outputDir!=='string')throw fail('生成图片保存目录格式无效');
        const directory=input.outputDir.trim();
        const checked=this.prepareOutputDir(directory||undefined,{create:true});
        value.outputDir=directory?checked:null;
      }
    }
    this.db.prepare('INSERT INTO settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(value));
    if(selected)this.keyCache.delete(selected.id);
    if(deletedId)this.keyCache.delete(deletedId);
    return this.settings(input.action==='createProfile'&&!activateNewProfile?selected.id:undefined);
  }
  asset(id) { const row=this.db.prepare('SELECT * FROM assets WHERE id=?').get(String(id));if(!row)throw fail('找不到图片，请重新上传',404);return {...row,url:`/media/${row.id}`}; }
  saveStorageSettings(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('存储设置格式无效');
    const value=this.rawSettings();
    if(input.outputMaxMB!==undefined){
      const max=input.outputMaxMB;
      if(!Number.isInteger(max)||max<0||max>40)throw fail('生成图片大小上限须为 0 至 40 MB 的整数，0 表示关闭',422);
      if(max===0)delete value.outputMaxMB;
      else value.outputMaxMB=max;
    }
    for(const field of ['outputDir','downloadDir','diagnosticsDownloadDir'])if(input[field]!==undefined){
      if(typeof input[field]!=='string')throw fail('保存目录格式无效');
      const directory=input[field].trim();
      value[field]=directory?this.prepareOutputDir(directory,{create:true}):null;
    }
    this.db.prepare('INSERT INTO settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(value));
    return this.settings();
  }
  prepareOutputDir(directory=join(this.root,'outputs'),{create=false}={}) {
    if(typeof directory!=='string'||!directory.trim()||/[\x00-\x1f]/.test(directory))throw fail('请输入本机绝对保存目录');
    directory=resolveStoredDirectory(this.root,directory.trim());
    const local=path=>process.platform==='win32'?/^[a-z]:[\\/]/i.test(path)&&!/[<>"|?*:]/.test(path.slice(2)):isAbsolute(path)&&!path.startsWith('//');
    if(!local(directory))throw fail('保存目录须为本机绝对路径，不支持相对路径、网址或网络目录');
    directory=resolve(directory);
    if(directory===parse(directory).root)throw fail('请选择具体文件夹，不能使用盘符根目录');
    try{
      if(create)mkdirSync(directory,{recursive:true});
      directory=realpathSync(directory);
      if(!local(directory)||directory===parse(directory).root||!statSync(directory).isDirectory())throw fail('请选择本机上的具体保存文件夹');
      const probe=join(directory,`.xiaoxiejia-write-${randomUUID()}.tmp`);let handle;
      try{handle=openSync(probe,'wx');writeSync(handle,'1');}
      finally{try{if(handle!==undefined)closeSync(handle);}finally{if(handle!==undefined)unlinkSync(probe);}}
      return directory;
    }catch(error){
      if(error.status)throw error;
      throw fail(`生成图片保存目录不可用，请确认目录存在且可写${error.code?`（${error.code}）`:''}`,422);
    }
  }
  assetPath(asset) { return join(asset.folder==='outputs'&&asset.storage_dir?resolveStoredDirectory(this.root,asset.storage_dir):join(this.root,asset.folder),`${asset.id}.${asset.ext}`); }
  saveImage(bytes, name, folder = 'uploads', {outputDir,onMetadata} = {}) {
    assertImageSize(bytes,folder);
    return this.#persistImage(bytes,name,folder,outputDir,detectImage(bytes,onMetadata));
  }
  async saveImageAsync(bytes, name, folder = 'uploads', {outputDir,onMetadata} = {}) {
    assertImageSize(bytes,folder);
    // An await must not let the caller mutate the buffer after pixel validation.
    const stable=Buffer.from(bytes),type=imageType(stable),metadata=await validateImagePixelsAsync(stable,type[0].slice(6));onMetadata?.(metadata);
    return this.#persistImage(stable,name,folder,outputDir,type);
  }
  #persistImage(bytes,name,folder,outputDir,[mime,ext]) {
    const directory=folder==='outputs'?this.prepareOutputDir(outputDir):null;
    const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
    const storage_dir=directory&&!samePath(directory,join(this.root,'outputs'))?directory:null;
    const domain=storage_dir?`${folder}\0${process.platform==='win32'?storage_dir.toLowerCase():storage_dir}\0`:folder;
    const id=hash(Buffer.concat([Buffer.from(domain),bytes]));
    const existing=this.db.prepare('SELECT id FROM assets WHERE id=?').get(id);if(existing)return this.asset(id);
    const asset={id,name:String(name||'图片').replace(/[\x00-\x1f]/g,'').slice(0,180),mime,ext,folder,storage_dir,bytes:bytes.length,created:new Date().toISOString()};
    if(!existsSync(this.assetPath(asset)))writeFileSync(this.assetPath(asset),bytes,{flag:'wx'});
    this.db.prepare('INSERT INTO assets(id,name,mime,ext,folder,bytes,created,storage_dir) VALUES(?,?,?,?,?,?,?,?)').run(id,asset.name,mime,ext,folder,bytes.length,asset.created,storage_dir);
    return this.asset(id);
  }
  modelEntry(id) {
    const row=this.db.prepare('SELECT * FROM model_library WHERE id=?').get(id);
    if(!row)throw fail('模特库记录不存在',404);
    return {...row,hidden:Boolean(row.hidden),asset:this.asset(row.asset_id)};
  }
  modelLibrary({gender='',age='',hidden=false}={}) {
    if(gender&&!MODEL_GENDERS.includes(gender)||age&&!MODEL_AGES.includes(age))throw fail('模特性别或年龄选项无效');
    const where=['hidden=?'],params=[hidden?1:0];
    if(gender){where.push('gender=?');params.push(gender);}
    if(age){where.push('age=?');params.push(age);}
    return this.db.prepare(`SELECT * FROM model_library WHERE ${where.join(' AND ')} ORDER BY created DESC,rowid DESC`).all(...params).map(row=>({...row,hidden:Boolean(row.hidden),asset:this.asset(row.asset_id)}));
  }
  saveModel(input) {
    if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.assetId!=='string'||!input.assetId)throw fail('模特图片参数无效');
    const asset=this.asset(input.assetId),name=input.name??asset.name,gender=input.gender??'',age=input.age??'';
    if(typeof name!=='string'||!name.trim()||name.trim().length>80||/[\x00-\x1f\x7f]/.test(name))throw fail('模特名称须为 1 至 80 字');
    if(typeof gender!=='string'||gender&&!MODEL_GENDERS.includes(gender)||typeof age!=='string'||age&&!MODEL_AGES.includes(age))throw fail('模特性别或年龄选项无效');
    const id=randomUUID();
    this.db.prepare('INSERT INTO model_library(id,asset_id,name,gender,age,created) VALUES(?,?,?,?,?,?)').run(id,asset.id,name.trim(),gender,age,new Date().toISOString());
    return this.modelEntry(id);
  }
  hideModel(id) {
    this.modelEntry(id);
    this.db.prepare('UPDATE model_library SET hidden=1 WHERE id=?').run(id);
    return this.modelEntry(id);
  }
  watermarkLibrary() {
    return this.db.prepare('SELECT asset_id FROM watermark_library ORDER BY created DESC,rowid DESC').all().map(({asset_id})=>this.asset(asset_id));
  }
  saveWatermarkSource(directory,identity) {
    this.db.prepare('INSERT INTO watermark_sources(id,directory,identity) VALUES(?,?,?) ON CONFLICT(directory,identity) DO NOTHING').run(randomUUID(),directory,identity);
    return this.db.prepare('SELECT id FROM watermark_sources WHERE directory=? AND identity=?').get(directory,identity).id;
  }
  watermarkSource(id) {
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))return null;
    const source=this.db.prepare('SELECT directory,identity FROM watermark_sources WHERE id=?').get(id);
    return source?{...source}:null;
  }
  saveWatermark(input) {
    if(!input||typeof input.assetId!=='string'||!/^[a-f0-9]{64}$/.test(input.assetId))throw fail('水印图片参数无效');
    const asset=this.asset(input.assetId);
    let handle;
    try{
      handle=openSync(this.assetPath(asset),'r');
      const info=fstatSync(handle);
      if(!info.isFile()||info.size!==asset.bytes)throw fail('水印原图已变化，请选择可用的水印图',422);
    }catch(error){
      if(error.status)throw error;
      throw fail('无法读取水印原图，请检查文件后再保存',422);
    }finally{
      if(handle!==undefined)closeSync(handle);
    }
    this.db.prepare('INSERT INTO watermark_library(asset_id,created) VALUES(?,?) ON CONFLICT(asset_id) DO NOTHING').run(asset.id,new Date().toISOString());
    return asset;
  }
  decodeRow(row) { return row ? {...row,request:JSON.parse(row.request),outputs:JSON.parse(row.outputs),favorite:Boolean(row.favorite)} : null; }
  task(id) { const row=this.decodeRow(this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id));if(!row)throw fail('任务不存在',404);return row; }
  document(id) {
    const row=this.db.prepare('SELECT * FROM documents WHERE id=?').get(id);
    if(!row)throw fail('项目或对话不存在',404);
    return {...row,content:JSON.parse(row.content),favorite:Boolean(row.favorite)};
  }
  saveDocument(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('项目或对话格式无效');
    const {id,kind,expectedRevision}=input;
    if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw fail('项目或对话标识无效');
    if(!['detail','conversation'].includes(kind))throw fail('项目或对话类型无效');
    if(typeof input.title!=='string'||!input.title.trim()||input.title.trim().length>120||/[\x00-\x1f\x7f]/.test(input.title))throw fail('项目或对话名称须为 1 至 120 字');
    if(!input.content||typeof input.content!=='object'||Array.isArray(input.content))throw fail('项目或对话内容须为对象');
    if(input.favorite!==undefined&&typeof input.favorite!=='boolean')throw fail('收藏状态无效');
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw fail('缺少有效的项目或对话版本');
    const content=JSON.stringify(input.content);if(Buffer.byteLength(content)>2*1024*1024)throw fail('项目或对话内容超过 2MB，请减少内容');
    return this.transaction(()=>{
      const current=this.db.prepare('SELECT kind,revision FROM documents WHERE id=?').get(id),now=new Date().toISOString();
      if(current){
        if(current.kind!==kind)throw fail('项目或对话类型不能更改',409);
        if(current.revision!==expectedRevision)throw fail('项目或对话已在其他页面更新，请重新打开后再保存',409);
        this.db.prepare('UPDATE documents SET title=?,content=?,favorite=?,revision=revision+1,updated=? WHERE id=? AND revision=?').run(input.title.trim(),content,input.favorite?1:0,now,id,expectedRevision);
      }else{
        if(expectedRevision!==0)throw fail('项目或对话已变化，请重新打开后再保存',409);
        this.db.prepare('INSERT INTO documents(id,kind,title,content,favorite,created,updated) VALUES(?,?,?,?,?,?,?)').run(id,kind,input.title.trim(),content,input.favorite?1:0,now,now);
      }
      return this.document(id);
    });
  }
  listDocuments({kind,favorite=false,offset=0,limit=100}={}) {
    if(!['detail','conversation'].includes(kind))throw fail('请选择详情页项目或创作对话');
    const where='kind=?'+(favorite?' AND favorite=1':'');
    const total=this.db.prepare(`SELECT count(*) AS n FROM documents WHERE ${where}`).get(kind).n;
    const rows=this.db.prepare(`SELECT * FROM documents WHERE ${where} ORDER BY updated DESC,rowid DESC LIMIT ? OFFSET ?`).all(kind,Math.min(200,Math.max(1,Number(limit)||100)),Math.max(0,Number(offset)||0));
    return {documents:rows.map(row=>({...row,content:JSON.parse(row.content),favorite:Boolean(row.favorite)})),total};
  }
  validateRequest(input,{analysis=false,planning=false,batchReferenceIds}={}) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw fail('创作参数格式无效');
    if (!MODES[input.mode]) throw fail('不支持的创作模式');
    if(input.mode==='prompt'&&analysis)throw fail('提示词换图直接使用你填写的提示词，无需识图',422);
    const watermark=input.mode==='watermark';
    const watermarkFields={};
    if(watermark){
      if(analysis||planning)throw fail('主图加水印直接使用内置提示词，无需识图',422);
      if(typeof input.watermarkId!=='string'||!input.watermarkId)throw fail('请先上传水印图');
      if(typeof input.garmentId!=='string'||!input.garmentId)throw fail('请先上传模特图');
      this.asset(input.watermarkId);
      watermarkFields.watermarkId=input.watermarkId;
      if(input.watermarkSourceId!==undefined){
        if(!this.watermarkSource(input.watermarkSourceId))throw fail('无法确认模特原图文件夹，请重新选择模特图',422);
        watermarkFields.watermarkSourceId=input.watermarkSourceId;
      }
    }else{
      if(input.watermarkId!==undefined||input.ratios!==undefined)throw fail('水印图与多比例仅用于主图加水印');
      if(input.watermarkSourceId!==undefined)throw fail('模特原图文件夹仅用于主图加水印');
    }
    const sourceFields={},auto=input.referenceMode==='auto-design';
    if(input.batchReferenceIds!==undefined)throw fail('批量参考图请从服饰预处理提交',422);
    if(batchReferenceIds?.length){
      if(input.mode!=='prompt')throw fail('批量参考图仅用于服饰预处理',422);
      sourceFields.batchReferenceIds=[...batchReferenceIds];
    }
    if(input.referenceMode!==undefined&&!['upload','auto-design'].includes(input.referenceMode))throw fail('参考图方式无效');
    if(auto){
      if(!['change','model','group'].includes(input.mode))throw fail('当前模式不支持智能设计');
      if(analysis)throw fail('智能设计直接使用拍摄方案，无需额外识图',422);
      sourceFields.referenceMode='auto-design';
      try{sourceFields.autoDesignOptions=normalizeAutoDesignOptions(input.autoDesignOptions);}catch(error){throw fail(error.message);}
    }else if(input.autoDesignOptions!==undefined)throw fail('拍摄方案选项仅用于智能设计');
    if(input.modelId!==undefined){
      if(!['change','model','group','series'].includes(input.mode)||typeof input.modelId!=='string'||!input.modelId)throw fail('模特图片仅用于换衣、模特与套图模式');
      this.asset(input.modelId);sourceFields.modelId=input.modelId;
    }
    const free=input.mode==='free',freeFields={};
    if(input.fashionDesign!==undefined){
      if(!free||input.freeStrategy!==undefined||input.freeContext!==undefined||input.freeContextTaskId!==undefined)throw fail('服装设计请使用独立素材与直接生成');
      try{freeFields.fashionDesign=validateFashionInputs(normalizeFashionDesign(input.fashionDesign),input.inputIds);}catch(error){throw fail(error.message);}
    }
    if(free&&analysis)throw fail('自由创作直接使用你填写的描述，无需服装识图',422);
    const garmentId=free?null:String(input.garmentId||'');if(!free)this.asset(garmentId);
    const details=Array.isArray(input.detailIds)?input.detailIds:[];
    const references=Array.isArray(input.referenceIds)?input.referenceIds:[];
    if(auto&&(references.length||input.referenceId))throw fail('智能设计不使用参考图，请移除参考图后提交');
    if(free){
      if(input.garmentId||details.length||references.length)throw fail('自由创作请使用参考素材列表');
      const ids=input.inputIds??[];
      if(!Array.isArray(ids)||ids.length>10)throw fail('自由创作最多上传 10 张参考素材');
      for(const id of ids){if(typeof id!=='string')throw fail('参考素材参数不正确');this.asset(id);}
      freeFields.inputIds=[...ids];
      if(input.conversationId!==undefined){
        if(typeof input.conversationId!=='string'||this.document(input.conversationId).kind!=='conversation')throw fail('创作对话标识无效');
        freeFields.conversationId=input.conversationId;
      }
    }else if(input.inputIds!==undefined||input.conversationId!==undefined)throw fail('创作对话与素材列表仅用于自由创作');
    if(input.mode==='prompt'&&(details.length||references.length))throw fail('提示词换图只使用一张原图，不接收细节图或参考图');
    if(watermark&&(input.referenceId||[input.detailIds,input.referenceIds].some(ids=>ids!==undefined&&(!Array.isArray(ids)||ids.length))))throw fail('主图加水印只接收水印图和模特图');
    if(details.length>4 || references.length>8)throw fail('最多上传 4 张细节图和 8 张参考图');
    for (const id of [...details,...references]) { if(typeof id!=='string')throw fail('图片参数不正确');this.asset(id); }
    if(!analysis&&MODES[input.mode].reference && !references.length&&!auto)throw fail('请至少上传一张参考图');
    const seriesFields={};let count;
    if(input.seriesPlan!==undefined){
      if(input.mode!=='series')throw fail('套图计划仅用于模特套图');
      try{seriesFields.seriesPlan=normalizeSeriesPlan(input.seriesPlan);}catch(error){throw fail(error.message);}
      if(references.length!==1)throw fail('模特套图必须且只能上传一张套图参考图');
      count=seriesPlanCount(seriesFields.seriesPlan);
      if(!analysis&&input.count!==undefined&&Number(input.count)!==count)throw fail('套图张数必须与正面、侧面、背面计划的合计一致');
    }else{
      const maxCount=watermark?1:input.mode==='series'?4:MAX_TASK_IMAGES;
      count=Number(input.count??1);if(!Number.isInteger(count)||count<1||count>maxCount)throw fail(watermark?'每个所选比例生成 1 张':`每个任务生成 1 至 ${maxCount} 张`);
    }
    if(input.seriesStrategy!==undefined){
      if(input.mode!=='series'||!seriesFields.seriesPlan||!isPlannedSeriesStrategy(input.seriesStrategy))throw fail('套图解析方式无效');
      seriesFields.seriesStrategy=input.seriesStrategy;
      if(input.seriesShots!==undefined){
        try{seriesFields.seriesShots=normalizeSeriesShots(input.seriesShots,seriesFields.seriesPlan);}catch(error){throw fail(error.message);}
      }else if(!analysis&&!planning)throw fail('请先完成整套拍摄计划解析',422);
    }else if(input.seriesShots!==undefined)throw fail('拍摄镜头方案仅用于新版模特套图');
    Object.assign(freeFields,freeRequestFields(this,input,{planning,analysis,count}));
    const planningFields=planningRequestFields(this,input);
    if(watermark&&input.prompt!==undefined&&typeof input.prompt!=='string')throw fail('补充描述格式无效');
    const prompt=String(input.prompt||'').trim();if(prompt.length>6000)throw fail('补充描述不能超过 6000 字');
    if(input.mode==='prompt'&&!prompt)throw fail('请填写要修改图片的提示词');
    if(free){if(!prompt)throw fail('请填写图片创作描述');try{validateCreationPrompt(prompt,{mode:'free',...freeFields});}catch(error){throw fail(error.message);}}
    let quality=input.quality||'auto';if(!QUALITY_OPTIONS.some(([key])=>key===quality))throw fail('不支持的画质');
    const ratios=watermark?(input.ratios===undefined?[input.ratio]:input.ratios):[input.ratio||'3:4'];
    if(watermark&&(!Array.isArray(ratios)||!ratios.length||ratios.length>WATERMARK_RATIOS.length||new Set(ratios).size!==ratios.length||[...ratios].some(ratio=>!WATERMARK_RATIOS.includes(ratio))||(input.ratios!==undefined&&input.ratio!==undefined)))throw fail('请选择一个或多个不重复的比例：1:1、2:3、3:4');
    const [ratio]=ratios,resolution=input.resolution||'1K';
    const attrs={};if(input.mode!=='prompt'&&!free&&!watermark)for(const key of ['garmentType','gender','age','people','focus','sceneAction']) { const val=String(input.attributes?.[key]||'').slice(0,80);if(val)attrs[key]=val; }
    const sceneFields={};
    if(input.sceneSources!==undefined){
      if(typeof input.sceneSources!=='boolean'||input.mode!=='scene')throw fail('场景图片来源选项无效');
      sceneFields.sceneSources=input.sceneSources;
    }
    if(input.personId!==undefined){
      if(typeof input.personId!=='string'||!input.personId||input.mode!=='scene'||input.sceneSources!==true||attrs.sceneAction!=='换头与背景')throw fail('人物参考图仅用于换头与背景的双来源任务');
      this.asset(input.personId);sceneFields.personId=input.personId;
    }
    if(input.mode==='scene'&&input.sceneSources===true&&attrs.sceneAction==='换头与背景'&&!sceneFields.personId)throw fail('换头与背景请先上传人物参考图');
    const cfg=this.settings(input.profileId);
    const imageProtocol=resolveImageProtocol(cfg),capabilities=imageCapabilities(cfg);let ratioVariants;
    if(watermark&&imageProtocol==='openai'&&resolution==='auto')throw fail('主图加水印使用 GPT 接口时，请选择 1K、2K 或 4K，以应用所选比例');
    try{ratioVariants=ratios.map(ratio=>({ratio,size:analysis?'auto':resolveProtocolSize(cfg,ratio,resolution)}));}catch(error){throw fail(error.message);}
    if(!capabilities.qualities.some(([value])=>value===quality))quality='auto';
    const imagePrompts={};
    if(input.imagePrompts!==undefined){if(!input.imagePrompts||typeof input.imagePrompts!=='object'||Array.isArray(input.imagePrompts))throw fail('识图提示词格式无效');for(const id of references.length?references:['garment']){const text=input.imagePrompts[id];if(text!==undefined){if(typeof text!=='string'||text.length>5000)throw fail('每张识图提示词最多 5000 字');if(input.mode!=='prompt'&&!auto&&!watermark)imagePrompts[id]=text.trim();}}}
    if(input.creationPrompts!==undefined&&(!input.creationPrompts||typeof input.creationPrompts!=='object'||Array.isArray(input.creationPrompts)))throw fail('创作提示词格式无效');
    const creationPrompts={};
    for(const referenceId of references.length?references:[null]){
      const single={mode:input.mode,garmentId,detailIds:details,referenceId,attributes:attrs,...sceneFields,...seriesFields,...freeFields,...sourceFields,...watermarkFields};
      if(!analysis&&inputImages(single).length>capabilities.maxInputImages){
        if(sourceFields.batchReferenceIds)throw fail(`当前模型每次最多接收 ${capabilities.maxInputImages} 张输入图（含原图），请减少参考图`,422);
        throw fail(`当前模型每次最多接收 ${capabilities.maxInputImages} 张输入图（含主图、细节图和本次参考图），请减少细节图后再提交`);
      }
      const provided=watermark?(input.creationPrompt===''?undefined:input.creationPrompt):input.creationPrompts?.[referenceId||'garment'];
      const text=input.mode==='prompt'||free?'':provided===undefined?creationTemplate(single,MODES[input.mode].instruction):provided;
      try{
        creationPrompts[referenceId||'garment']=validateCreationPrompt(text,single);
        if(watermark)validateCreationPrompt(prompt,single);
      }catch(error){throw fail(error.message);}
    }
    return {mode:input.mode,garmentId,detailIds:details,referenceIds:references,count,prompt,imagePrompts,creationPrompts,quality,ratio,resolution,size:ratioVariants[0].size,...(watermark?{ratioVariants}:{}),attributes:attrs,...sceneFields,...seriesFields,...freeFields,...sourceFields,...planningFields,...watermarkFields,provider:{profileId:cfg.profileId,profileName:cfg.name,baseUrl:cfg.baseUrl,model:cfg.model,timeout:cfg.timeout,editFormat:cfg.editFormat,imageProtocol,priceCents:cfg.priceCents,resolutionScope:cfg.resolutionScope}};
  }
  submissionState(input,requestId){
    if(!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId||''))throw fail('缺少有效的提交标识');
    const digest=hash(JSON.stringify(input));
    const previous=this.db.prepare('SELECT * FROM submissions WHERE id=?').get(requestId);
    if(previous&&previous.hash!==digest)throw fail('同一提交标识不能用于不同参数',409);
    return {digest,tasks:previous?JSON.parse(previous.tasks).map(id=>this.task(id)):null};
  }
  createTasks(input, requestId, {outputDir:trustedOutputDir,withinTransaction=false,submissionInput=input,deferFreePlanning=false,retryFreePlanning=false,batchAutoRetries=0,batchReferenceIds,resolutionProbe=false}={}) {
    const autoRetries=batchRetryLimit(batchAutoRetries);
    const submission=autoRetries||batchReferenceIds?.length?{...submissionInput,...(autoRetries?{batchAutoRetries:autoRetries}:{}),...(batchReferenceIds?.length?{batchReferenceIds}:{})}:submissionInput;
    const {digest,tasks:previous}=this.submissionState(submission,requestId);
    if(previous)return previous;
    if(deferFreePlanning&&!(input?.mode==='free'&&input.freeStrategy==='planned-v1'&&input.freeShots===undefined))throw fail('仅智能自由创作支持后台解析',422);
    const {ratioVariants,...req}=this.validateRequest(input,{planning:deferFreePlanning,batchReferenceIds}),cfg=this.settings(req.provider.profileId);if(!cfg.hasKey)throw fail('请先在接口设置中填写 API Key',422);
    const planningProfile=deferFreePlanning?this.settings(req.planningProfileId):null;
    const scope=this.#taskOutputScope,outputDir=withinTransaction&&trustedOutputDir!==undefined&&scope?.input===trustedOutputDir?scope.directory:this.prepareOutputDir(trustedOutputDir??cfg.outputDir);
    const batchId=randomUUID(), now=new Date().toISOString();
    const insert=()=>{
      const variants=ratioVariants??(req.referenceIds.length?req.referenceIds:[null]).map(referenceId=>({referenceId}));
      const tasks=variants.map(({referenceId=null,...dimensions})=>{
        const id=randomUUID();const request={...req,...dimensions,referenceId,outputDir,imagePrompt:req.imagePrompts[referenceId||'garment']||'',creationPrompt:req.creationPrompts[referenceId||'garment'],...(deferFreePlanning?{freePlanningProfile:{model:planningProfile.model,imageProtocol:planningProfile.imageProtocol}}:{}),...(deferFreePlanning&&retryFreePlanning?{freePlanningAttempted:true}:{})}; delete request.referenceIds;delete request.imagePrompts;delete request.creationPrompts;
        if(autoRetries)request.batchAutoRetries=autoRetries;
        if(request.count>1)request.parallelOutputs=true;
        request.verifiedResolutionBackups=true;
        if(resolutionProbe)request.resolutionProbe=true;
        if(cfg.outputMaxBytes)request.outputMaxBytes=cfg.outputMaxBytes;
        if(!resolutionProbe&&cfg.backupProfiles.image.length){
          const backups=this.imageBackupRoutes(request,{verified4K:true});
          if(backups.length)request.imageBackupRoutes=backups;
        }
        if(deferFreePlanning&&cfg.backupProfiles.planning.length){
          const planningBackups=this.backupProviderSnapshots('planning',request.planningProfileId);
          if(planningBackups.length)request.planningBackupProviders=planningBackups;
        }
        this.db.prepare('INSERT INTO tasks(id,batch_id,mode,status,request,created,updated) VALUES(?,?,?,?,?,?,?)').run(id,batchId,req.mode,'queued',JSON.stringify(request),now,now);return this.task(id);
      });
      this.db.prepare('INSERT INTO submissions(id,hash,tasks) VALUES(?,?,?)').run(requestId,digest,JSON.stringify(tasks.map(t=>t.id)));return tasks;
    };
    return withinTransaction?insert():this.transaction(insert);
  }
  markFreePlanning(id){
    const changed=this.db.prepare("UPDATE tasks SET request=json_set(request,'$.freePlanningAttempted',json('true')),updated=? WHERE id=? AND status='running' AND mode='free' AND json_extract(request,'$.freeStrategy')='planned-v1' AND json_extract(request,'$.freeShots') IS NULL AND attempts=0 AND outputs='[]'").run(new Date().toISOString(),id).changes;
    if(changed!==1)throw fail('任务状态已变化，无法开始解析',409);
  }
  completeFreePlanning(id,shots){
    return this.transaction(()=>{
      const task=this.task(id),request=task.request;
      if(task.status!=='running'||task.mode!=='free'||request.freeStrategy!=='planned-v1'||request.freeShots!==undefined||task.attempts||task.outputs.length)throw fail('任务状态已变化，无法保存解析方案',409);
      request.freeShots=normalizeFreeShots(shots,request.count);
      this.db.prepare('UPDATE tasks SET request=?,updated=? WHERE id=?').run(JSON.stringify(request),new Date().toISOString(),id);
      return this.task(id);
    });
  }
  supersedeTask(id,successorId){
    const result=this.db.prepare(`UPDATE tasks SET superseded_by=?
      WHERE id=? AND id<>? AND superseded_by IS NULL AND status IN ('failed','interrupted','canceled')
        AND json_array_length(outputs)<json_extract(request,'$.count')
        AND NOT EXISTS(SELECT 1 FROM image_downloads WHERE task_id=tasks.id)
        AND EXISTS(SELECT 1 FROM tasks successor WHERE successor.id=? AND successor.status='queued' AND successor.superseded_by IS NULL)`)
      .run(successorId,id,successorId,successorId);
    if(result.changes!==1)throw fail('原任务状态已变化，请刷新后再补跑',409);
  }
  updateTask(id, fields) {
    const allowed=['status','outputs','started','attempts','error','elapsed_ms','favorite','hidden'];
    const pairs=Object.entries(fields).filter(([k])=>allowed.includes(k));if(!pairs.length)return;
    const values=pairs.map(([k,v])=>k==='outputs'?JSON.stringify(v):v);
    this.db.prepare(`UPDATE tasks SET ${pairs.map(([k])=>`${k}=?`).join(',')},updated=? WHERE id=?`).run(...values,new Date().toISOString(),id);
  }
  recover() {this.#recoverOutputSaves();this.db.prepare("UPDATE prompt_analyses SET status='interrupted',error='上次识图中断，请确认后手动重新识图',updated=? WHERE status='running'").run(new Date().toISOString());return this.db.prepare("UPDATE tasks SET status='interrupted',error='上次运行中断，上游结果未知。请核对服务商记录后再重试，以免重复计费。',updated=? WHERE status='running'").run(new Date().toISOString()).changes; }
  analysis(key){return this.db.prepare('SELECT * FROM prompt_analyses WHERE cache_key=?').get(key)||null;}
  saveAnalysis(key,status,prompt='',error=''){this.db.prepare('INSERT INTO prompt_analyses(cache_key,status,prompt,error,updated) VALUES(?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET status=excluded.status,prompt=excluded.prompt,error=excluded.error,updated=excluded.updated').run(key,status,prompt,error,new Date().toISOString());return this.analysis(key);}
  list({mode='',status='',from='',to='',conversationId='',search='',profileId='',garmentId='',groupBy='',favorite=false,hidden=false,keepWatermarkBatches=false,offset=0,limit=30}={}, {creationOnly=false}={}) {
    if(!['','garment'].includes(groupBy))throw fail('不支持的历史分组方式');
    if(typeof search!=='string'||[...search.trim()].length>200)throw fail('搜索内容最多 200 字');
    if(typeof profileId!=='string'||typeof garmentId!=='string')throw fail('历史筛选参数无效');
    const sourceId="COALESCE(NULLIF(json_extract(t.request,'$.provider.profileId'),''),'default')";
    const garment="json_extract(t.request,'$.garmentId')";
    // Batch membership is recorded for the original task and any retry successor.
    const scope=creationOnly?"t.id NOT IN (SELECT link.value FROM processing_sources s CROSS JOIN json_each(s.task_ids) link WHERE link.type='text')":'1';
    const where=[scope,hidden?'t.hidden=1':'t.hidden=0'], args=[];
    if(conversationId){if(this.document(conversationId).kind!=='conversation')throw fail('创作对话标识无效');where.push("json_extract(t.request,'$.conversationId')=?");args.push(conversationId);}
    if(mode){where.push('t.mode=?');args.push(mode);}if(status){where.push('t.status=?');args.push(status);}
    if(profileId){where.push(`${sourceId}=?`);args.push(profileId);}
    if(garmentId){where.push(`${garment}=?`);args.push(garmentId);}
    if(groupBy==='garment')where.push(`${garment} IS NOT NULL`,`${garment}<>''`);
    if(favorite)where.push('t.favorite=1');
    for(const [v,op]of [[from,'>='],[to,'<=']])if(v){if(!/^\d{4}-\d{2}-\d{2}$/.test(v))throw fail('日期格式错误');where.push(`date(t.created,'+8 hours')${op}?`);args.push(v);}
    const query=search.trim().toLowerCase();
    if(query){
      const fields=['t.id','t.batch_id',"json_extract(t.request,'$.provider.profileName')",...['prompt','imagePrompt','creationPrompt'].map(field=>`json_extract(t.request,'$.${field}')`)];
      const matches=fields.map(field=>`instr(lower(COALESCE(${field},'')),?)>0`);args.push(...fields.map(()=>query));
      matches.push(`EXISTS(SELECT 1 FROM assets a WHERE a.id=${garment} AND instr(lower(a.name),?)>0)`);args.push(query);
      const modes=Object.entries(MODES).filter(([,value])=>value.title.toLowerCase().includes(query)).map(([id])=>id);
      if(modes.length){matches.push(`t.mode IN (${modes.map(()=>'?').join(',')})`);args.push(...modes);}
      where.push(`(${matches.join(' OR ')})`);
    }
    const filter=where.join(' AND '),pageLimit=Math.min(50,Math.max(1,Number(limit)||30)),pageOffset=Math.max(0,Number(offset)||0);
    const keepBatches=keepWatermarkBatches===true&&groupBy==='';
    let total,taskTotal,pageTotal,rows;
    if(groupBy==='garment'){
      const groupKey=garment;
      const counts=this.db.prepare(`SELECT count(*) AS total,COALESCE(sum(task_count),0) AS task_total FROM (SELECT count(*) AS task_count FROM tasks t WHERE ${filter} GROUP BY ${groupKey})`).get(...args);
      total=counts.total;taskTotal=counts.task_total;
      rows=this.db.prepare(`WITH filtered AS (
        SELECT t.id,t.created,t.rowid AS history_rowid,${garment} AS garment_id,${groupKey} AS group_key,json_array_length(t.outputs) AS image_count FROM tasks t WHERE ${filter}
      ),ranked AS (
        SELECT *,count(*) OVER(PARTITION BY group_key) AS task_count,sum(image_count) OVER(PARTITION BY group_key) AS group_image_count,row_number() OVER(PARTITION BY group_key ORDER BY created DESC,history_rowid DESC) AS position FROM filtered
      ),page AS (
        SELECT * FROM ranked WHERE position=1 ORDER BY created DESC,history_rowid DESC LIMIT ? OFFSET ?
      ) SELECT t.*,page.garment_id AS history_garment_id,page.task_count AS history_task_count,page.group_image_count AS history_image_count FROM page JOIN tasks t ON t.id=page.id ORDER BY page.created DESC,page.history_rowid DESC`).all(...args,pageLimit,pageOffset);
    }else if(keepBatches&&(!mode||mode==='watermark')){
      const unit="CASE WHEN t.mode='watermark' THEN t.batch_id ELSE t.rowid END";
      const counts=this.db.prepare(`SELECT count(*) AS total,count(DISTINCT ${unit}) AS page_total FROM tasks t WHERE ${filter}`).get(...args);
      total=counts.total;pageTotal=counts.page_total;
      // Watermark siblings share a creation timestamp, so the newest rowid breaks ties for each batch.
      rows=this.db.prepare(`WITH filtered AS (
        SELECT t.rowid AS task_rowid,t.created,${unit} AS unit FROM tasks t WHERE ${filter}
      ),page AS (
        SELECT unit,max(created) AS created,max(task_rowid) AS newest_rowid FROM filtered
        GROUP BY unit ORDER BY created DESC,newest_rowid DESC LIMIT ? OFFSET ?
      ) SELECT t.* FROM page JOIN filtered ON filtered.unit=page.unit JOIN tasks t ON t.rowid=filtered.task_rowid
      ORDER BY page.created DESC,page.newest_rowid DESC,filtered.task_rowid DESC`).all(...args,pageLimit,pageOffset);
    }else{
      total=this.db.prepare(`SELECT count(*) AS n FROM tasks t WHERE ${filter}`).get(...args).n;
      rows=this.db.prepare(`SELECT t.* FROM tasks t WHERE ${filter} ORDER BY t.created DESC,t.rowid DESC LIMIT ? OFFSET ?`).all(...args,pageLimit,pageOffset);
    }
    const profiles=this.db.prepare(`WITH sources AS (
      SELECT ${sourceId} AS id,json_extract(t.request,'$.provider.profileName') AS name,row_number() OVER(PARTITION BY ${sourceId} ORDER BY t.created DESC,t.rowid DESC) AS position FROM tasks t WHERE ${scope}
    ) SELECT id,COALESCE(NULLIF(name,''),CASE WHEN id='default' THEN '原有接口' ELSE '历史接口' END) AS name FROM sources WHERE position=1 ORDER BY id`).all();
    const stats=this.db.prepare(`SELECT t.status,count(*) AS n FROM tasks t WHERE ${scope} AND t.hidden=0 GROUP BY t.status`).all();
    const tasks=rows.map(row=>{
      if(groupBy!=='garment')return this.decodeRow(row);
      const {history_garment_id,history_task_count,history_image_count,...task}=row;
      return {...this.decodeRow(task),historyGroup:{garmentId:history_garment_id,taskCount:history_task_count,imageCount:history_image_count}};
    });
    return {tasks,total,stats:Object.fromEntries(stats.map(r=>[r.status,r.n])),profiles,...(groupBy==='garment'?{taskTotal}:{}),...(keepBatches?{pageTotal:pageTotal??total}:{})};
  }
  queued() { return this.db.prepare("SELECT id FROM tasks WHERE status='queued' ORDER BY created,rowid LIMIT 1").get()?.id; }
  claim(id) { return this.db.prepare("UPDATE tasks SET status='running',started=?,updated=? WHERE id=? AND status='queued'").run(new Date().toISOString(),new Date().toISOString(),id).changes===1; }
  close() { this.db.close(); }
}
