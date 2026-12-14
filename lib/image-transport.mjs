import { createRequire } from 'node:module';
import { createSystemProxyResolver } from './system-proxy.mjs';

export const DEFAULT_UNDICI_MODULE='E:/SoftwareCaches/CreationStudioReview/runtime/node/node_modules/pnpm/dist/node_modules/undici';
const require=createRequire(import.meta.url);
const defaultProxyResolver=createSystemProxyResolver();
const closedError=()=>Object.assign(new Error('图片网络连接已关闭，请重新启动本地服务'),{status:503});

function resolveWithSignal(promise,signal) {
  if(!signal)return promise;
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

// Generation and original downloads supply their own deadline signals.
// fetch otherwise has an independent 300-second headers/body timeout.
export function createImageTransport({proxyResolver=defaultProxyResolver}={}) {
  let Agent,ProxyAgent,Pool;
  try { ({Agent,ProxyAgent,Pool}=require(process.env.STUDIO_UNDICI_MODULE||DEFAULT_UNDICI_MODULE));if([Agent,ProxyAgent,Pool].some(value=>typeof value!=='function'))throw new Error(); }
  catch { throw Object.assign(new Error('图片网络组件不可用，请检查 E 盘运行环境或 STUDIO_UNDICI_MODULE 配置'),{status:500}); }
  const direct=new Agent({headersTimeout:0,bodyTimeout:0}),retired=new Set();
  let current=null,closing;
  function retire(entry) {
    if(!entry||entry.closing)return entry?.closing;
    entry.closing=entry.dispatcher.close();retired.add(entry.closing);
    entry.closing.then(()=>retired.delete(entry.closing),()=>retired.delete(entry.closing));
    return entry.closing;
  }
  function createProxy(uri) {
    const entry={uri,dispatcher:null,awaitingHeaders:0,connecting:new Set(),closing:null};
    entry.abortOrphans=()=>{if(!entry.awaitingHeaders)for(const controller of entry.connecting)controller.abort();};
    let token;
    try {const address=new URL(uri);if(address.username||address.password)token=`Basic ${Buffer.from(`${decodeURIComponent(address.username)}:${decodeURIComponent(address.password)}`).toString('base64')}`;}
    catch {throw Object.assign(new Error('代理地址无效，请检查系统代理或 HTTP(S)_PROXY 后重试；本次未改为直连'),{status:503});}
    entry.dispatcher=new ProxyAgent({uri,token,headersTimeout:0,bodyTimeout:0,clientFactory(origin,options){
      const pool=new Pool(origin,{...options,headersTimeout:0,bodyTimeout:0}),connect=pool.connect.bind(pool);
      // Undici 6 does not forward the target request signal into CONNECT. An
      // aborted fetch must not leave an orphan tunnel waiting during close().
      pool.connect=async options=>{
        const controller=new AbortController();entry.connecting.add(controller);entry.abortOrphans();
        try{return await connect({...options,signal:options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal});}
        finally{entry.connecting.delete(controller);}
      };
      return pool;
    }});
    return entry;
  }
  return {
    async fetch(url,{retryOriginalDownload=false,...options}={}) {
      if(closing)throw closedError();options.signal?.throwIfAborted();
      const retry=retryOriginalDownload&&(!options.method||options.method==='GET')&&!options.headers;
      const uri=await resolveWithSignal(Promise.resolve().then(()=>proxyResolver(url,{retryOriginalDownload:retry})),options.signal);
      if(closing)throw closedError();options.signal?.throwIfAborted();
      let entry;
      if(uri){
        if(current?.uri!==uri){const previous=current;current=createProxy(uri);retire(previous);}
        entry=current;
      }
      // A direct request selects the direct dispatcher without retiring the
      // still-current proxy. Mixed routes can reuse its existing tunnels;
      // only a different proxy URI or close() retires that bounded single pool.
      if(entry)entry.awaitingHeaders++;
      try{return await fetch(url,{...options,dispatcher:entry?.dispatcher||direct});}
      finally{if(entry){entry.awaitingHeaders--;entry.abortOrphans();}}
    },
    close() {
      if(!closing){const pending=[direct.close(),...retired];if(current)pending.push(retire(current));closing=Promise.all(pending).then(()=>undefined);}
      return closing;
    }
  };
}

const networkCodes=new Set(['UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','ECONNRESET','ECONNREFUSED','EPIPE','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH']);
export function imageNetworkMessage(error) {
  const pending=[error],seen=new Set();let code;
  for(let n=0;n<8&&pending.length;n++){
    const item=pending.shift();if(!item||typeof item!=='object'||seen.has(item))continue;seen.add(item);
    if(networkCodes.has(item.code)){code=item.code;break;}
    pending.push(item.cause);if(Array.isArray(item.errors))pending.push(...item.errors.slice(0,3));
  }
  const reason=code?code.includes('TIMEOUT')||code==='ETIMEDOUT'?'等待图片接口响应超时':'图片接口网络连接失败':null;
  if(!reason&&!['fetch failed','terminated'].includes(error?.message))return null;
  return `${reason||'图片接口网络请求失败'}${code?`（${code}）`:''}。本地未收到完整图片，上游结果未知；请先核对服务商记录后再手动重试，以免重复计费。`;
}
