import { spawn } from 'node:child_process';

const proxyError=message=>Object.assign(new Error(message),{status:503});
export const PIPIO_IMAGE_HOST='images.tenant.example';
const invalidProxy=()=>proxyError('代理地址无效或协议不受支持。请在系统代理或 HTTP(S)_PROXY 中配置 HTTP/HTTPS 代理，检查后重试；本次未改为直连。');
const registryScript=String.raw`
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if(Test-Path -LiteralPath $key){$settings=Get-ItemProperty -LiteralPath $key}else{$settings=@{}}
[Console]::WriteLine((@{ProxyEnable=$settings.ProxyEnable;ProxyServer=$settings.ProxyServer;ProxyOverride=$settings.ProxyOverride;AutoConfigURL=$settings.AutoConfigURL}|ConvertTo-Json -Compress))
`;

// Read the current user's manual Internet Settings only. No registry writes,
// PAC evaluation, browser changes or credentials appear in diagnostics.
export function readWindowsProxy() {
  return new Promise((resolve,reject)=>{
    let child,output='',length=0,settled=false,timer;
    const fail=()=>proxyError('无法读取 Windows 系统代理，请检查系统代理设置后重试；本次未改为直连。');
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    try {
      child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',registryScript],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}});
      timer=setTimeout(()=>{child.kill();finish(fail());},5000);timer.unref?.();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk=>{length+=Buffer.byteLength(chunk);if(length>64*1024){child.kill();finish(fail());}else output+=chunk;});
      child.stderr.resume();
      child.once('error',()=>finish(fail()));
      child.once('close',code=>{try{const value=JSON.parse(output.replace(/^\uFEFF/,''));if(code!==0||!value||typeof value!=='object'||Array.isArray(value))throw new Error();finish(null,value);}catch{finish(fail());}});
    }catch{finish(fail());}
  });
}

function proxyAddress(value) {
  if(typeof value!=='string'||!value.trim()||value.length>8192)throw invalidProxy();
  let raw=value.trim();
  if(!raw.includes('://'))raw=`http://${raw}`;
  try {
    const address=new URL(raw);
    if(!['http:','https:'].includes(address.protocol)||!address.hostname||address.search||address.hash||address.pathname!=='/')throw new Error();
    // ProxyAgent decodes these when constructing Proxy-Authorization.
    decodeURIComponent(address.username);decodeURIComponent(address.password);
    return address.href;
  }catch{throw invalidProxy();}
}

const effectivePort=address=>address.port||({ 'http:':'80','https:':'443' }[address.protocol]||'');
function hostAndPort(value) {
  const match=/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value);
  return match?{host:match[1].toLowerCase(),port:match[2]}:null;
}
function isLoopback(host) {
  host=host.replace(/\.$/,'');
  return host==='localhost'||host.endsWith('.localhost')||host==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(host);
}
function noProxyMatches(value,address,ignoredHost) {
  const host=address.hostname.toLowerCase(),port=effectivePort(address);
  return String(value||'').split(/[,\s]+/).some(entry=>{
    if(entry==='*')return true;
    const part=hostAndPort(entry);
    if(!part||(part.port&&part.port!==port)||(!part.port&&part.host===ignoredHost))return false;
    return /^[.*]/.test(part.host)?host.endsWith(part.host.replace(/^\*/,'')):host===part.host;
  });
}
function windowsBypass(value,address) {
  const host=address.hostname.toLowerCase(),port=effectivePort(address);
  return String(value||'').split(';').some(raw=>{
    const entry=raw.trim().toLowerCase();if(!entry)return false;
    if(entry==='<local>')return !host.includes('.')&&!host.includes(':');
    const part=hostAndPort(entry);if(!part||(part.port&&part.port!==port))return false;
    const pattern=part.host.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.');
    return new RegExp(`^${pattern}$`,'i').test(host);
  });
}
const envValue=(env,lower,upper)=>env[lower]??env[upper];

export function createSystemProxyResolver({env=process.env,platform=process.platform,readSystemProxy=readWindowsProxy,now=Date.now,cacheMs=10000}={}) {
  let cache,pending,expires=0;
  const systemSettings=async()=>{
    if(cache&&now()<expires){if(cache.error)throw cache.error;return cache.value;}
    if(!pending)pending=Promise.resolve().then(()=>readSystemProxy()).then(value=>{
      if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
      cache={value};expires=now()+cacheMs;return value;
    }).catch(()=>{
      const error=proxyError('无法读取 Windows 系统代理，请检查系统代理设置后重试；本次未改为直连。');
      cache={error};expires=now()+cacheMs;throw error;
    }).finally(()=>{pending=null;});
    return pending;
  };
  return async function resolveProxy(input,{retryOriginalDownload=false}={}) {
    const address=new URL(input);
    if(isLoopback(address.hostname.toLowerCase()))return null;
    // Ignore only the launcher's implicit bypass for this original-image retry.
    const useProxy=retryOriginalDownload&&env.STUDIO_PIPIO_IMAGE_PROXY_RETRY==='1'&&
      address.protocol==='https:'&&address.hostname===PIPIO_IMAGE_HOST&&!address.port;
    if(noProxyMatches(envValue(env,'no_proxy','NO_PROXY'),address,useProxy?PIPIO_IMAGE_HOST:undefined))return null;
    const http=envValue(env,'http_proxy','HTTP_PROXY'),https=envValue(env,'https_proxy','HTTPS_PROXY'),all=envValue(env,'all_proxy','ALL_PROXY');
    const explicit=address.protocol==='https:'?(https||all||http):(http||all);
    if(explicit)return proxyAddress(explicit);
    if(platform!=='win32')return null;
    const settings=await systemSettings();
    if(Number(settings.ProxyEnable)!==1){
      if(settings.AutoConfigURL)throw proxyError('当前系统仅配置了 PAC 自动代理，本地服务暂不执行 PAC。请配置 HTTP/HTTPS 手动代理后重试；本次未改为直连。');
      return null;
    }
    if(windowsBypass(settings.ProxyOverride,address))return null;
    const server=String(settings.ProxyServer||'').trim();
    if(!server)throw invalidProxy();
    if(!/^\s*[a-z][a-z\d+.-]*\s*=/i.test(server))return proxyAddress(server);
    const protocols=new Map();
    for(const part of server.split(';').filter(part=>part.trim())){
      const match=/^\s*([a-z][a-z\d+.-]*)\s*=\s*(.*?)\s*$/i.exec(part);if(!match||!match[2])throw invalidProxy();
      protocols.set(match[1].toLowerCase(),match[2]);
    }
    const selected=protocols.get(address.protocol.slice(0,-1));
    if(selected)return proxyAddress(selected);
    if(protocols.has('socks')||protocols.has('socks5'))throw invalidProxy();
    return null;
  };
}
