import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, createReadStream, openSync, fstatSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve, parse } from 'node:path';
import { Store, DEFAULT_ROOT, MODES, fail, hash, isPendingOutputSave, outputIndexAt } from './lib/store.mjs';
import { GenerationQueue, cleanError, boundedBody, generationErrorMessage } from './lib/generation.mjs';
import { zipFiles } from './lib/zip.mjs';
import { acquireInstance } from './lib/instance.mjs';
import { PromptAnalysis } from './lib/prompt-analysis.mjs';
import { createDirectoryPicker } from './lib/directory-picker.mjs';
import { imageModelRequest } from './public/image-protocol.mjs';
import { isPlannedSeriesStrategy } from './public/series-plan.mjs';
import { assetFileFailure, assetFileErrorHTML } from './lib/asset-file-error.mjs';
import { createDownloads } from './lib/downloads.mjs';
import { DEFAULT_LOCATION_FILE, readStorageLocation, stageStorageLocation, applyStorageLocation } from './lib/storage-location.mjs';
import { BatchProcessing } from './lib/batch-processing.mjs';
import { WatermarkBatches } from './lib/watermark-batch.mjs';
import { openDirectory as openLocalDirectory } from './lib/open-directory.mjs';
import { createMediaPreviews } from './lib/media-previews.mjs';
import { createDiagnostics } from './lib/diagnostics.mjs';
import { importWatermarkSource, receiveUploadedImage, saveUploadedImage } from './lib/image-upload.mjs';
import { userErrorMessage } from './public/error-messages.mjs';

const projectRoot=dirname(fileURLToPath(import.meta.url));
const appVersion='1.12.10';
const staticFiles={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css','/favicon.svg':'favicon.svg','/image-options.mjs':'image-options.mjs','/image-protocol.mjs':'image-protocol.mjs','/creation-prompt.mjs':'creation-prompt.mjs','/series-plan.mjs':'series-plan.mjs','/image-viewer.mjs':'image-viewer.mjs','/money.mjs':'money.mjs','/free-creation.mjs':'free-creation.mjs','/free-creation.css':'free-creation.css','/detail-editor.mjs':'detail-editor.mjs','/detail-editor.css':'detail-editor.css','/detail-model.mjs':'detail-model.mjs'};
const mime={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};
Object.assign(staticFiles,{'/creation-controls.mjs':'creation-controls.mjs','/creation-controls.css':'creation-controls.css','/image-editor.mjs':'image-editor.mjs','/image-editor.css':'image-editor.css','/history-browser.mjs':'history-browser.mjs','/history-browser.css':'history-browser.css','/generation-preferences.mjs':'generation-preferences.mjs','/downloads.mjs':'downloads.mjs'});
Object.assign(staticFiles,{'/image-downloads.mjs':'image-downloads.mjs','/storage-settings.mjs':'storage-settings.mjs','/storage-settings.css':'storage-settings.css'});
Object.assign(staticFiles,{'/batch-processing.mjs':'batch-processing.mjs','/batch-processing.css':'batch-processing.css','/watermark-batch.mjs':'watermark-batch.mjs','/watermark-review.mjs':'watermark-review.mjs'});
Object.assign(staticFiles,{'/free-plan.mjs':'free-plan.mjs','/fashion-design.mjs':'fashion-design.mjs','/fashion-design.css':'fashion-design.css'});
Object.assign(staticFiles,{'/planning-settings.mjs':'planning-settings.mjs'});
Object.assign(staticFiles,{'/backup-settings.mjs':'backup-settings.mjs'});
Object.assign(staticFiles,{'/planning-options.mjs':'planning-options.mjs'});
Object.assign(staticFiles,{'/review-image-cache.mjs':'review-image-cache.mjs'});
Object.assign(staticFiles,{'/error-messages.mjs':'error-messages.mjs'});
Object.assign(staticFiles,{'/image-upload.mjs':'image-upload.mjs'});
Object.assign(staticFiles,{'/resolution-support.mjs':'resolution-support.mjs','/resolution-settings.mjs':'resolution-settings.mjs'});
Object.assign(staticFiles,{'/design-color-picker.mjs':'design-color-picker.mjs'});
Object.assign(staticFiles,{'/result-design.mjs':'result-design.mjs','/result-design.css':'result-design.css'});
Object.assign(staticFiles,{'/task-timing.mjs':'task-timing.mjs'});
const displayError=(value,options={})=>value?userErrorMessage(typeof value==='object'?{message:cleanError(value),code:value.code,name:value.name}:cleanError(value),options):'';
const analysisView=result=>({...result,error:displayError(result.error)});
async function jsonBody(req,max=24*1024*1024,tooLarge='本机请求内容过大'){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>max)throw fail(tooLarge,413);chunks.push(c);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('请求内容不是有效 JSON');}}
function sendJson(res,data,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
function sendMediaFailure(req,res,failure){
  if(res.destroyed)return;
  if(String(req.headers.accept||'').split(',').some(type=>type.trim().split(';')[0]==='application/json'))return sendJson(res,failure.payload,failure.status);
  const html=assetFileErrorHTML(failure.payload);
  res.writeHead(failure.status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Length':Buffer.byteLength(html)});res.end(html);
}
function taskView(store,task){const checkpoints=store.pendingImageDownloads(task);return {...task,hasPendingDownload:checkpoints.length>0,hasPendingSave:checkpoints.some(isPendingOutputSave),error:displayError(generationErrorMessage(task.error,task.request.provider?.model),{model:task.request.provider?.model}),garment:task.request.garmentId?store.asset(task.request.garmentId):null,details:task.request.detailIds.map(id=>store.asset(id)),person:task.request.personId?store.asset(task.request.personId):null,model:task.request.modelId?store.asset(task.request.modelId):null,reference:task.request.referenceId?store.asset(task.request.referenceId):null,...(task.mode==='free'?{inputs:task.request.inputIds.map(id=>store.asset(id))}:{}),...(task.mode==='watermark'?{watermark:store.asset(task.request.watermarkId)}:{}),images:task.outputs.map(id=>store.asset(id))};}

export async function startServer({root=process.env.STUDIO_DATA_DIR||DEFAULT_ROOT,port=Number(process.env.STUDIO_PORT)||4318,apiKey,fetchImpl,pickDirectory,openDirectory=openLocalDirectory,desktopDir,locationFile,diagnosticsLogDirectory=process.env.STUDIO_TEMP_DIR}={}){
  let store,queue,prompts,downloads,batches,watermarkBatches,mediaPreviews,closing=false,releaseInstance,pendingWrites=0;
  const directoryPicker=pickDirectory?{pick:pickDirectory,stop:async()=>{},active:false}:createDirectoryPicker();
  const diagnostics=createDiagnostics({logDirectory:diagnosticsLogDirectory,version:appVersion});
  const onTiming=record=>{
    const safe=diagnostics.record(record);
    if(safe)console.info('[image-timing] '+JSON.stringify(safe));
  };
  const sameDirectory=(a,b)=>process.platform==='win32'?resolve(a).toLowerCase()===resolve(b).toLowerCase():resolve(a)===resolve(b);
  function planningFingerprint(profileId,request){
    const ids=[...new Set([profileId,request.planningProvider?.profileId].filter(Boolean))];
    return hash(JSON.stringify([store.planningSettings(),ids.map(id=>[store.settings(id),store.apiKey(id)])]));
  }
  async function prepareFreePlan(id,signal){
    // Let the local submission response flush before image reads or base64 work.
    await new Promise(resolve=>setImmediate(resolve));signal.throwIfAborted();
    const task=store.task(id),request=task.request;
    const fingerprint=()=>hash(JSON.stringify([...new Set([request.provider.profileId,request.planningProvider.profileId])].map(profileId=>{
      const cfg=store.settings(profileId);return [profileId,cfg.baseUrl,store.apiKey(profileId)];
    })));
    const before=fingerprint();
    const check=()=>{signal.throwIfAborted();if(closing||before!==fingerprint())throw fail('解析期间接口设置已变化，尚未开始生成图片，请核对后重试',409);};
    const plan=await prompts.planFree(request,{frozenRequest:true,waitForSlot:true,signal,submissionId:`${id}_${randomUUID()}`,force:request.freePlanningAttempted===true,onStart:()=>{check();store.markFreePlanning(id);}});
    check();
    if(plan.status!=='succeeded'){
      // A shared cached failure also needs explicit consent before a paid retry.
      store.markFreePlanning(id);
      throw fail(`自由创作解析未完成，尚未请求图片。${displayError(plan.error)||'请检查解析接口设置后手动重试。'}`,422);
    }
    store.completeFreePlanning(id,plan.shots);
  }
  function storageInfo(){
    const location=locationFile?readStorageLocation({configFile:locationFile,currentRoot:store.root}):{dataDir:store.root,pendingDataDir:null};
    const settings=store.settings();
    return {dataDir:store.root,pendingDataDir:location.pendingDataDir,canChangeDataDir:Boolean(locationFile),outputDir:settings.outputDir,defaultOutputDir:settings.defaultOutputDir,outputMaxMB:settings.outputMaxMB,downloadDir:downloads.getDirectory(),configuredDownloadDir:settings.downloadDir,defaultDownloadDir:downloads.getDesktopDir(),diagnosticsDownloadDir:settings.diagnosticsDownloadDir,configuredDiagnosticsDownloadDir:settings.configuredDiagnosticsDownloadDir,defaultDiagnosticsDownloadDir:settings.defaultDiagnosticsDownloadDir,migrationError:displayError(process.env.STUDIO_STORAGE_MIGRATION_ERROR||'')};
  }
  const server=createServer(async(req,res)=>{
    let pendingWrite=false;
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try{
      const host=req.headers.host||'';if(!/^127\.0\.0\.1:\d+$/.test(host)&&!/^localhost:\d+$/.test(host))throw fail('不允许的访问地址',403);
      const url=new URL(req.url,`http://${host}`),path=url.pathname;
      const contentType=String(req.headers['content-type']||'');
      const binaryUpload=req.method==='POST'&&path==='/api/uploads'&&contentType.split(';',1)[0].trim().toLowerCase()==='application/octet-stream';
      if(!store)throw fail('服务正在初始化',503);
      if(closing)throw fail('服务正在停止，请稍后重试',503);
      if(!['GET','HEAD'].includes(req.method)){
        if(req.headers.origin && req.headers.origin!==`http://${host}`)throw fail('不允许跨站请求',403);
        if(req.headers['x-local-studio']!=='1')throw fail('缺少本机请求标识',403);
        if(!binaryUpload&&!contentType.startsWith('application/json'))throw fail('仅支持 JSON 请求',415);
        if(path!=='/api/shutdown'){pendingWrites++;pendingWrite=true;}
      }
      if(req.method==='GET'&&path==='/api/status')return sendJson(res,{app:'xiaoxiejia-creation-studio',version:appVersion,settings:store.settings(),balance:store.balance(),modes:MODES,active:queue.active.size,analysing:prompts.active.size,choosingFolder:directoryPicker.active,batchActive:batches.active||watermarkBatches.active});
      if(req.method==='GET'&&path==='/api/image-backup-notice')return sendJson(res,queue.latestBackupSwitch);
      if(['GET','POST'].includes(req.method)&&path==='/api/diagnostics/export'){
        if(req.headers['x-local-studio']!=='1'||req.headers.origin&&req.headers.origin!==`http://${host}`)throw fail('请从软件内导出诊断日志',403);
        let directory;
        if(req.method==='POST'){
          const input=await jsonBody(req,2000);
          if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw fail('诊断日志导出参数无效，请从软件内导出');
          directory=store.settings().diagnosticsDownloadDir;
        }
        const report=await diagnostics.exportReport(store.db);
        const body=JSON.stringify(report,null,2)+'\n';
        if(directory){
          const day=new Date(report.exportedAt).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}).replaceAll('-','');
          return sendJson(res,await downloads.saveDiagnosticReport({directory,name:`xiaoxiejia-diagnostics-${day}.json`,data:Buffer.from(body)}));
        }
        const date=report.exportedAt.slice(0,10).replaceAll('-','');
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="xiaoxiejia-diagnostics-${date}.json"`,'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','Content-Length':Buffer.byteLength(body)});
        return res.end(body);
      }
      if(req.method==='GET'&&path==='/api/storage')return sendJson(res,storageInfo());
      if(req.method==='GET'&&path==='/api/planning-settings')return sendJson(res,{planning:store.planningSettings(),profiles:store.settings().profiles});
      if(req.method==='POST'&&path==='/api/planning-settings'){
        if(prompts.active.size)throw fail('还有拍摄解析正在处理，请完成后再修改解析接口',409);
        const input=await jsonBody(req,16*1024);
        if(prompts.active.size)throw fail('还有拍摄解析正在处理，请完成后再修改解析接口',409);
        const planning=store.savePlanningSettings(input);return sendJson(res,{planning,...(input?.action==='createProfile'?{settings:store.settings()}:{})});
      }
      if(req.method==='POST'&&path==='/api/storage'){
        const input=await jsonBody(req,128*1024,'存储路径过长');
        if(!input||typeof input!=='object'||Array.isArray(input))throw fail('存储设置格式无效');
        const before=store.db.prepare('SELECT value FROM settings WHERE id=1').get();
        const current=storageInfo();
        let target=store.root,changeData=false;
        if(input.dataDir!==undefined){
          if(typeof input.dataDir!=='string'||!input.dataDir.trim())throw fail('请填写任务记录与上传图的保存目录');
          target=store.prepareOutputDir(input.dataDir,{create:true});changeData=!sameDirectory(target,store.root)||Boolean(current.pendingDataDir);
          if(changeData){
            if(!locationFile)throw fail('请通过软件启动器打开后修改任务数据目录',422);
            if(pendingWrites>1||queue.active.size||store.queued()||prompts.active.size||directoryPicker.active||batches.active||watermarkBatches.active)throw fail('还有任务或保存操作正在进行，请完成后再修改任务数据目录',409);
          }
        }
        try{
          store.saveStorageSettings(input);
          if(changeData)stageStorageLocation({configFile:locationFile,currentRoot:store.root,targetRoot:target});
        }catch(error){
          if(before)store.db.prepare('UPDATE settings SET value=? WHERE id=1').run(before.value);else store.db.prepare('DELETE FROM settings WHERE id=1').run();
          throw error;
        }
        return sendJson(res,{settings:store.settings(),storage:storageInfo()});
      }
      if(req.method==='POST'&&path==='/api/downloads'){
        const input=await jsonBody(req,180*1024*1024,'导出图片过大，请分批下载');
        return sendJson(res,await downloads.save(input));
      }
      if(req.method==='GET'&&path==='/api/balance')return sendJson(res,store.balance());
      if(req.method==='POST'&&path==='/api/balance')return sendJson(res,store.setBalance(await jsonBody(req,2000)));
      if(req.method==='GET'&&path==='/api/model-library')return sendJson(res,{models:store.modelLibrary({gender:url.searchParams.get('gender')||'',age:url.searchParams.get('age')||''})});
      if(req.method==='POST'&&path==='/api/model-library')return sendJson(res,store.saveModel(await jsonBody(req,4000)),201);
      if(req.method==='GET'&&path==='/api/watermark-library')return sendJson(res,{watermarks:store.watermarkLibrary()});
      if(req.method==='POST'&&path==='/api/watermark-library')return sendJson(res,store.saveWatermark(await jsonBody(req,2000)),201);
      if(req.method==='POST'&&path==='/api/watermark-source'){
        const input=await jsonBody(req,2000);
        if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw fail('请通过原生窗口选择模特原图');
        const selected=await directoryPicker.pick('',{mode:'open'});
        if(selected===null)return sendJson(res,{cancelled:true});
        if(res.destroyed)return;
        const {asset,directory,identity}=await importWatermarkSource(store,selected);
        if(res.destroyed)return;
        return sendJson(res,{asset,sourceId:store.saveWatermarkSource(directory,identity)});
      }
      const hideModel=path.match(/^\/api\/model-library\/([a-f0-9-]{36})\/hide$/);
      if(req.method==='POST'&&hideModel){await jsonBody(req,2000);return sendJson(res,store.hideModel(hideModel[1]));}
      if(req.method==='POST'&&path==='/api/shutdown'){
        const {token}=await jsonBody(req,2000);
        const owner=JSON.parse(readFileSync(join(store.root,'instance.lock'),'utf8'));
        if(owner.pid!==process.pid||typeof token!=='string'||token!==owner.token)throw fail('退出令牌无效',403);
        if(pendingWrites||queue.active.size||store.queued()||prompts.active.size||directoryPicker.active||batches.active||watermarkBatches.active)throw fail('还有生成任务或操作正在进行，请完成后再退出',409);
        const stopped=close();sendJson(res,{ok:true});void stopped;return;
      }
      if(req.method==='POST'&&path==='/api/storage/pick'){const {initialPath=''}=await jsonBody(req,128*1024);const selected=await directoryPicker.pick(initialPath);return sendJson(res,{path:selected,cancelled:selected===null});}
      if(req.method==='POST'&&path==='/api/prompts'){const input=await jsonBody(req,64000);if(isPlannedSeriesStrategy(input.seriesStrategy))throw fail('新版套图在提交时统一解析，无需单张识图补充',422);return sendJson(res,analysisView(await prompts.analyze(input,{force:input.force===true})));}
      if(req.method==='POST'&&path==='/api/design-writing'){const input=await jsonBody(req,64000);return sendJson(res,analysisView(await prompts.writeDesign(input,{force:input.force===true})));}
      if(req.method==='POST'&&path==='/api/settings'){
        const input=await jsonBody(req,16000);
        if(input?.action==='deleteProfile'&&[...prompts.active.values()].some(entry=>entry.profileId===input.profileId||entry.profileIds?.includes(input.profileId)))throw fail('这套接口正在识图或用于备用解析，请完成后再删除',409);
        const value=store.saveSettings(input);queue.pump();return sendJson(res,value);
      }
      if(req.method==='POST'&&path==='/api/settings/test'){
        const {profileId}=await jsonBody(req,2000),cfg=store.settings(profileId),key=store.apiKey(cfg.profileId);if(!key)throw fail('请先保存此接口的 API Key',422);
        const modelRequest=imageModelRequest(cfg,key);
        const response=await queue.fetchImpl(modelRequest.url,{headers:modelRequest.headers,signal:AbortSignal.timeout(20000),redirect:'error'});
        if(!response.ok){let reason='请检查地址、密钥或服务商访问限制';try{const data=JSON.parse((await boundedBody(response,64*1024)).toString('utf8'));const message=typeof data.error==='object'?data.error?.message:data.error||data.message;if(message)reason=String(message);if(data.error?.code==='region_restricted')reason='服务商地区限制：'+reason;}catch{}throw fail(cleanError(`连接失败（HTTP ${response.status}）：${reason}`,key),422);}
        await response.body?.cancel();return sendJson(res,{ok:true,message:'接口连通。此测试不生成图片；模型权限需以实际生成结果为准。'});
      }
      if(req.method==='POST'&&path==='/api/settings/resolution-test'){
        const input=await jsonBody(req,4000);
        if(input.acknowledge!==true)throw fail('单张验证会调用生图接口，可能计费，请确认后提交',422);
        if(!['generation','edit'].includes(input.kind))throw fail('请选择文生图或图生图',422);
        if(!['1K','2K','4K'].includes(input.resolution)||input.ratio==='auto')throw fail('请选择具体比例和分辨率',422);
        if(input.kind==='edit'&&(!input.inputId||store.asset(input.inputId).folder!=='uploads'))throw fail('图生图验证请先上传参考图',422);
        const request={mode:'free',profileId:input.profileId,inputIds:input.kind==='edit'?[input.inputId]:[],
          prompt:input.kind==='edit'?'保留参考图主体，制作一张清晰的商品展示照片。':'一只白色陶瓷杯放在浅灰色桌面上，简洁商品摄影。',
          count:1,quality:'auto',ratio:input.ratio,resolution:input.resolution};
        const tasks=store.createTasks(request,input.requestId,{resolutionProbe:true});
        queue.pump();return sendJson(res,{task:taskView(store,tasks[0])},201);
      }
      if(req.method==='POST'&&path==='/api/uploads'){
        if(binaryUpload)return sendJson(res,await receiveUploadedImage(store,req,res));
        const input=await jsonBody(req,24*1024*1024,'旧上传请求格式容量不足，请刷新页面后重新上传原文件');
        if(typeof input?.data!=='string'||!/^[A-Za-z0-9+/=]+$/.test(input.data))throw fail('图片编码无效');
        return sendJson(res,await saveUploadedImage(store,Buffer.from(input.data,'base64'),input.name));
      }
      if(req.method==='GET'&&path==='/api/watermark-batches')return sendJson(res,watermarkBatches.list());
      if(req.method==='POST'&&path==='/api/watermark-batches/scan')return sendJson(res,await watermarkBatches.scan(await jsonBody(req,256*1024)));
      if(req.method==='POST'&&path==='/api/watermark-batches')return sendJson(res,await watermarkBatches.start(await jsonBody(req,256*1024)),201);
      const watermarkBatch=path.match(/^\/api\/watermark-batches\/([a-f0-9-]{36})(?:\/(retry|sync-results|review))?$/i);
      if(watermarkBatch){
        const [,id,action]=watermarkBatch;
        if(req.method==='GET'&&!action)return sendJson(res,watermarkBatches.batch(id,{includeDashboard:url.searchParams.get('dashboard')==='1'}));
        if(req.method==='POST'&&action){
          const input=await jsonBody(req,2000);
          const verb=action.toLowerCase();
          return sendJson(res,verb==='review'?watermarkBatches.review(id,input):verb==='retry'?watermarkBatches.retry(id,input):await watermarkBatches.sync(id));
        }
      }
      if(req.method==='GET'&&path==='/api/batch-processing')return sendJson(res,batches.overview());
      if(req.method==='GET'&&path==='/api/batch-processing/history')return sendJson(res,batches.history());
      if(req.method==='GET'&&path==='/api/batch-processing/dashboard')return sendJson(res,batches.dashboard.read((url.searchParams.get('profiles')||'').split(',').filter(Boolean),url.searchParams.get('batchId')||null));
      if(req.method==='POST'&&path==='/api/batch-processing/open-folder'){
        const input=await jsonBody(req,64000);if(!['source','output'].includes(input.kind))throw fail('不支持此目录类型');
        if(input.kind==='source')return sendJson(res,await openDirectory(batches.sourceDirectory(input.sourceDir)));
        const directories=await batches.resultDirectories(input);
        if(!directories.length)throw fail('图库中没有可处理图片或结果目录，请先选择图库并扫描',422);
        if(!input.directory&&directories.length>1)return sendJson(res,{opened:false,directories});
        const directory=input.directory||directories[0];
        if(!directories.includes(directory))throw fail('请选择当前图库对应的结果文件夹',422);
        return sendJson(res,await openDirectory(directory));
      }
      if(req.method==='POST'&&path==='/api/batch-processing/settings')return sendJson(res,batches.saveSettings(await jsonBody(req,64000)));
      if(req.method==='GET'&&path==='/api/batch-processing/task-list')return sendJson(res,batches.taskList());
      if(req.method==='POST'&&path==='/api/batch-processing/task-list')return sendJson(res,batches.saveTaskList(await jsonBody(req,128*1024)));
      if(req.method==='POST'&&path==='/api/batch-processing/start-list')return sendJson(res,await batches.startList(await jsonBody(req,64000)),201);
      if(req.method==='POST'&&path==='/api/batch-processing/scan')return sendJson(res,await batches.scan(await jsonBody(req,64000)));
      if(req.method==='POST'&&path==='/api/batch-processing/start')return sendJson(res,await batches.start(await jsonBody(req,64000)),201);
      const processingBatch=path.match(/^\/api\/batch-processing\/([a-f0-9-]{36})$/i);
      if(req.method==='GET'&&processingBatch)return sendJson(res,batches.batch(processingBatch[1]));
      const processingAction=path.match(/^\/api\/batch-processing\/([a-f0-9-]{36})\/(retry|cancel|review-all|sync-results)$/i);
      if(req.method==='POST'&&processingAction){
        const [,id,action]=processingAction,input=await jsonBody(req,action==='retry'?896*1024:64000);
        if(action==='retry'&&(!Array.isArray(input?.taskIds)||!Array.isArray(input?.profileIds)))throw fail('请刷新批量处理页面，核对当前接口和计费后再补跑',422);
        return sendJson(res,action==='retry'?await batches.retry(id,input):action==='cancel'?batches.cancel(id,input):action==='sync-results'?await batches.syncResults(id):await batches.reviewAll(id,input));
      }
      const processingReview=path.match(/^\/api\/batch-processing\/reviews\/([a-f0-9-]{36})$/i);
      if(req.method==='POST'&&processingReview)return sendJson(res,await batches.review(processingReview[1],await jsonBody(req,64000)));
      if(req.method==='GET'&&path==='/api/documents'){const query=Object.fromEntries(url.searchParams);query.favorite=query.favorite==='true';return sendJson(res,store.listDocuments(query));}
      if(req.method==='POST'&&path==='/api/documents')return sendJson(res,store.saveDocument(await jsonBody(req,2*1024*1024+32*1024,'项目或对话内容过大，请减少内容')));
      const document=path.match(/^\/api\/documents\/([a-f0-9-]{36})$/i);
      if(req.method==='GET'&&document)return sendJson(res,store.document(document[1]));
      if(req.method==='GET'&&path==='/api/tasks'){
        const q=Object.fromEntries(url.searchParams);q.favorite=q.favorite==='true';q.hidden=q.hidden==='true';q.keepWatermarkBatches=q.keepWatermarkBatches==='true';const result=store.list(q,{creationOnly:true});result.tasks=result.tasks.map(t=>taskView(store,t));result.balance=store.balance();return sendJson(res,result);
      }
      const submission=path.match(/^\/api\/submissions\/([a-zA-Z0-9_-]{8,100})(\/cancel)?$/);
      if(submission&&(req.method==='GET'&&!submission[2]||req.method==='POST'&&submission[2])){
        const id=submission[1];if(req.method==='POST')await jsonBody(req,2000);
        const saved=store.db.prepare('SELECT tasks FROM submissions WHERE id=?').get(id);
        if(saved){
          const tasks=JSON.parse(saved.tasks).map(taskId=>taskView(store,store.task(taskId)));
          return sendJson(res,{requestId:id,stage:'submitted',tasks,...(req.method==='POST'?{code:'submission_created',error:'本次拍摄计划已提交生成。请在生成任务上取消，不能再取消解析。'}:{})},req.method==='POST'?409:200);
        }
        if(req.method==='POST'){
          const result=prompts.cancelSubmission(id);
          if(!result)return sendJson(res,{code:'submission_unknown',requestId:id,stage:'unknown',error:'本地尚未找到此次解析，请停止本机等待后核对结果。'},404);
          return sendJson(res,{...analysisView(result),stage:'canceled',cancelled:true});
        }
        const progress=prompts.submissionProgress(id);
        return sendJson(res,progress?{...analysisView(progress),stage:progress.status}:{requestId:id,stage:'unknown',error:'本地尚未收到此提交，或服务已重新启动；请等待原请求结果或核对后重新提交。'});
      }
      if(req.method==='POST'&&path==='/api/tasks'){
        const input=await jsonBody(req,640*1024,'创作参数过大，请减少提示词内容');
        let request=input.request;
        if(input.deferPlanning===true&&request?.mode==='free'&&request.freeStrategy==='planned-v1'&&request.freeShots===undefined){
          const tasks=store.createTasks(request,input.requestId,{deferFreePlanning:true,retryFreePlanning:input.retryPlanning===true});queue.pump();
          return sendJson(res,{tasks:tasks.map(t=>taskView(store,t))},201);
        }
        if(request?.mode==='series'&&isPlannedSeriesStrategy(request.seriesStrategy)&&request.seriesShots===undefined){
          const previous=store.submissionState(request,input.requestId).tasks;
          if(previous)return sendJson(res,{tasks:previous.map(t=>taskView(store,t))},201);
          const checked=store.validateRequest(request,{planning:true}),profileId=checked.provider.profileId;
          const fingerprint=()=>planningFingerprint(profileId,checked);
          const before=fingerprint();
          const plan=await prompts.planSeries({...request,profileId},{force:input.retryPlanning===true,submissionId:input.requestId});
          if(plan.cancelled||prompts.submissionProgress(input.requestId)?.cancelled)throw Object.assign(fail('本次套图解析已取消，尚未创建生成任务。文本接口可能已计费，请核对后再明确重新解析。',409),{detail:{code:'series_planning_canceled',canRetryPlanning:true,planningStatus:'canceled'}});
          if(plan.status!=='succeeded')throw Object.assign(fail(`套图解析失败，尚未开始生成图片。${displayError(plan.error)||'请检查接口设置中的识图模型后重新提交。'}`,422),{detail:{code:'series_planning_failed',canRetryPlanning:true,planningStatus:plan.status}});
          if(closing||res.destroyed)throw fail('提交已中断，拍摄计划已保留，请重新提交后再开始生成',409);
          if(before!==fingerprint())throw fail('解析期间接口或存储设置已变化，尚未开始生成图片，请核对后重新提交',409);
          request={...request,profileId,planningProfileId:checked.planningProfileId,planningModel:checked.planningModel,seriesShots:plan.shots};
        }
        if(request?.freeStrategy==='planned-v1'&&request.freeShots===undefined){
          const previous=store.submissionState(request,input.requestId).tasks;
          if(previous)return sendJson(res,{tasks:previous.map(t=>taskView(store,t))},201);
          const checked=store.validateRequest(request,{planning:true}),profileId=checked.provider.profileId;
          const fingerprint=()=>planningFingerprint(profileId,checked);
          const before=fingerprint();
          const plan=await prompts.planFree({...request,profileId},{force:input.retryPlanning===true});
          if(plan.status!=='succeeded')throw Object.assign(fail(`自由创作解析未完成，尚未开始生成图片。${displayError(plan.error)||'请检查接口设置中的识图模型后重试。'}`,422),{detail:{code:'free_planning_failed',canRetryPlanning:true,planningStatus:plan.status}});
          if(closing||res.destroyed)throw fail('提交已中断，创作方案已保留，请重新提交后再开始生成',409);
          if(before!==fingerprint())throw fail('解析期间接口或存储设置已变化，尚未开始生成图片，请核对后重新提交',409);
          request={...request,profileId,planningProfileId:checked.planningProfileId,planningModel:checked.planningModel,inputIds:plan.inputIds,freeShots:plan.shots,...(plan.context?{freeContext:plan.context}:{})};
        }
        const tasks=store.createTasks(request,input.requestId,{submissionInput:input.request});queue.pump();return sendJson(res,{tasks:tasks.map(t=>taskView(store,t))},201);
      }
      const taskById=path.match(/^\/api\/tasks\/([a-f0-9-]{36})$/);
      if(req.method==='GET'&&taskById)return sendJson(res,{...taskView(store,store.task(taskById[1])),balance:store.balance()});
      const action=path.match(/^\/api\/tasks\/([a-f0-9-]{36})\/(retry|cancel|favorite|hide|restore)$/);
      if(req.method==='POST'&&action){
        const [,id,verb]=action,input=await jsonBody(req,2000),task=store.task(id);
        if(verb==='retry')queue.retry(id,input.acknowledge===true,{downloadOnly:input.downloadOnly===true});
        if(verb==='cancel')queue.cancel(id);
        if(verb==='favorite')store.updateTask(id,{favorite:input.value?1:0});
        if(verb==='hide'){if(['queued','running'].includes(task.status))throw fail('请先取消任务再移入回收站',409);store.updateTask(id,{hidden:1});}
        if(verb==='restore')store.updateTask(id,{hidden:0});
        return sendJson(res,taskView(store,store.task(id)));
      }
      if(req.method==='POST'&&path==='/api/export'){
        const {ids}=await jsonBody(req,10000);if(!Array.isArray(ids)||!ids.length||ids.length>100)throw fail('请选择 1 至 100 个任务');
        const files=[];let size=0;
        for(const id of [...new Set(ids)]){const task=store.task(id);for(let i=0;i<task.outputs.length;i++){
          let asset,file,bytes;
          try{asset=store.asset(task.outputs[i]);file=store.assetPath(asset);}
          catch(error){const failure=assetFileFailure(error,{file,recordMissing:!asset&&error.status===404});return sendJson(res,failure.payload,failure.status);}
          size+=asset.bytes;if(size>200*1024*1024)throw fail('本次导出超过 200MB，请分批下载');
          try{bytes=readFileSync(file);}
          catch(error){const failure=assetFileFailure(error,{file});return sendJson(res,failure.payload,failure.status);}
          files.push({name:`${MODES[task.mode].title}_${task.id.slice(0,8)}_${outputIndexAt(task,i)+1}.${asset.ext}`,bytes});
        }}
        if(!files.length)throw fail('选择的任务还没有生成图片');const archive=zipFiles(files);
        res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="xiaoxiejia-images.zip"','Content-Length':archive.length});return res.end(archive);
      }
      const thumbnail=path.match(/^\/media\/([a-f0-9]{64})\/thumbnail$/);
      if(req.method==='GET'&&thumbnail){
        try{const bytes=await mediaPreviews.get(thumbnail[1]);res.writeHead(200,{'Content-Type':'image/webp','Content-Length':bytes.length,'Cache-Control':'private, max-age=31536000, immutable'});return res.end(bytes);}
        catch(error){if(error.previewCode){if(error.status===503)res.setHeader('Retry-After','1');return sendJson(res,{code:error.previewCode,error:displayError(error)},error.status);}return sendMediaFailure(req,res,assetFileFailure(error,{file:error.file,recordMissing:error.recordMissing}));}
      }
      if(req.method==='GET'&&/^\/media\/[a-f0-9]{64}$/.test(path)){
        let asset,file,handle;
        try{
          asset=store.asset(path.split('/')[2]);file=store.assetPath(asset);handle=openSync(file,'r');const info=fstatSync(handle);
          if(!info.isFile())throw Object.assign(new Error(),{code:'EISDIR'});
          const headers={'Content-Type':asset.mime,'Content-Length':info.size,'Cache-Control':'private, max-age=31536000, immutable'};
          if(url.searchParams.has('download'))headers['Content-Disposition']=`attachment; filename="${asset.id.slice(0,16)}.${asset.ext}"; filename*=UTF-8''${encodeURIComponent(asset.name+'.'+asset.ext)}`;
          const stream=createReadStream(file,{fd:handle,autoClose:true});handle=undefined;
          res.once('close',()=>stream.destroy());
          stream.once('error',error=>{if(!res.headersSent)sendMediaFailure(req,res,assetFileFailure(error,{file}));else res.destroy();});
          stream.once('readable',()=>{if(!res.destroyed){res.writeHead(200,headers);stream.pipe(res);}else stream.destroy();});return;
        }catch(error){if(handle!==undefined)try{closeSync(handle);}catch{}return sendMediaFailure(req,res,assetFileFailure(error,{file,recordMissing:!asset&&error.status===404}));}
      }
      if(req.method==='GET'&&staticFiles[path]){const file=staticFiles[path],bytes=readFileSync(join(projectRoot,'public',file));res.writeHead(200,{'Content-Type':mime[file.split('.').pop()],'Cache-Control':'no-cache'});return res.end(bytes);}
      throw fail('找不到这个页面或接口',404);
    }catch(error){if(!res.headersSent)sendJson(res,{...(error.detail||{}),error:displayError(error,{httpStatus:error.status||500}),...(error.downloadResult||{})},error.status||500);else res.destroy();}
    finally{if(pendingWrite)pendingWrites--;}
  });
  server.requestTimeout=60000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
  try{
    releaseInstance=acquireInstance(root);store=new Store(root,{apiKey});store.recover();mediaPreviews=createMediaPreviews(store);
    downloads=createDownloads({store,desktopDir,
      saveAs:({initialPath,fileName,extension})=>directoryPicker.pick(initialPath,{mode:'save',fileName,extension}),
      pickWatermarkDirectory:()=>directoryPicker.pick('',{description:'选择模特原图所在文件夹'}),
      watermarkBatchDestination:task=>watermarkBatches.downloadDestination(task)
    });
    queue=new GenerationQueue(store,{fetchImpl,prepareFreePlan,onTiming});batches=new BatchProcessing(store,queue);watermarkBatches=new WatermarkBatches(store,queue,batches);prompts=new PromptAnalysis(store,{fetchImpl:queue.fetchImpl});queue.pump();watermarkBatches.recover();
  }catch(e){server.close();await mediaPreviews?.close();store?.close();releaseInstance?.();throw e;}
  const address=`http://127.0.0.1:${server.address().port}`;
  let closePromise;
  const close=()=>closePromise??=(async()=>{closing=true;await Promise.all([queue.stop(),prompts.stop(),directoryPicker.stop(),mediaPreviews.close()]);await Promise.all([batches.idle(),watermarkBatches.idle()]);await new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();});store.close();releaseInstance();})();
  return {server,store,queue,prompts,downloads,batches,watermarkBatches,address,close};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  Promise.resolve().then(()=>{
    const locationFile=process.env.STUDIO_LOCATION_FILE||DEFAULT_LOCATION_FILE;
    const location=process.env.STUDIO_STORAGE_RESOLVED==='1'?{dataDir:process.env.STUDIO_DATA_DIR||DEFAULT_ROOT}:applyStorageLocation({configFile:locationFile,currentRoot:process.env.STUDIO_DATA_DIR||DEFAULT_ROOT});
    process.env.STUDIO_STORAGE_DRIVE=parse(location.dataDir).root.replace(/[\\/]+$/,'').toUpperCase();
    return startServer({root:location.dataDir,locationFile});
  }).then(app=>{
    console.log(`小谢家图片创作已启动：${app.address}`);console.log(`数据目录：${app.store.root}`);
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close().then(()=>process.exit(0)));
  }).catch(e=>{console.error(e.code==='EADDRINUSE'?'端口 4318 已被占用。请打开已有实例，或设置 STUDIO_PORT。':displayError(e));process.exitCode=1;});
}
