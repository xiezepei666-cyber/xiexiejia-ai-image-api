// A small decoded-image working set for review navigation. This never selects,
// saves or replaces an image; a failed warm-up leaves the real preview alone.
export function createReviewImageCache({Image:ImageCtor=globalThis.Image,clock=globalThis,maxEntries=4,maxConcurrent=1,delayMs=120}={}){
  if(typeof ImageCtor!=='function')throw new TypeError('Image constructor is required');
  if(!Number.isInteger(maxEntries)||maxEntries<1||maxEntries>4)throw new RangeError('Review cache supports 1–4 entries');
  if(maxConcurrent!==1)throw new RangeError('Review image decode uses one concurrent slot');
  const entries=new Map(),active=new Set();let current=[],ahead=[],wanted=[],timer=null,idle=null,destroyed=false,notBefore=0;
  const call=(name,...args)=>clock[name].call(clock,...args);
  const now=()=>typeof clock.now==='function'?clock.now():typeof clock.now==='number'?clock.now:clock.performance?.now?.()??Date.now();
  const urls=value=>Array.isArray(value)?[...new Set(value.filter(url=>typeof url==='string'&&url.trim()).map(url=>url.trim()))]:[];
  const priority=url=>current.includes(url)?'current':'ahead';
  function cancelSchedule(){if(timer!==null){call('clearTimeout',timer);timer=null;}if(idle!==null){call('cancelIdleCallback',idle);idle=null;}}
  function release(entry){
    const img=entry.image;entry.image=null;
    if(img){img.onload=null;img.onerror=null;try{
      // Removing src can leave Chromium's pending decode promise unresolved.
      // A non-image data URL rejects that native promise without another fetch;
      // finish() still owns the active slot until the rejection settles.
      if(active.has(entry)&&typeof img.decode==='function')img.src='data:,';
      else if(typeof img.removeAttribute==='function')img.removeAttribute('src');else img.src='';
    }catch{}}
    entry.rejectLoad?.(new Error('Review image warm-up canceled'));entry.rejectLoad=null;
  }
  function remove(entry){release(entry);if(entries.get(entry.url)===entry)entries.delete(entry.url);}
  function cancel(entry){entry.canceled=true;entry.state='canceling';release(entry);if(!active.has(entry))entries.delete(entry.url);}
  function schedule(wait=0){
    if(destroyed||timer!==null||idle!==null||active.size>=maxConcurrent||!wanted.some(url=>!entries.has(url)))return;
    timer=call('setTimeout',()=>{timer=null;if(destroyed)return;if(typeof clock.requestIdleCallback==='function'&&typeof clock.cancelIdleCallback==='function')idle=call('requestIdleCallback',()=>{idle=null;pump();},{timeout:800});else pump();},Math.max(wait,notBefore-now()));
  }
  function finish(entry,ok){
    active.delete(entry);entry.rejectLoad=null;
    if(entry.canceled||destroyed||!wanted.includes(entry.url)){remove(entry);}
    else if(ok){entry.state='ready';if(entry.image){entry.image.onload=null;entry.image.onerror=null;}}
    else{entry.state='failed';release(entry);}
    schedule();
  }
  function start(url){
    const entry={url,state:'loading',image:null,canceled:false,rejectLoad:null};entries.set(url,entry);active.add(entry);
    try{
      const img=entry.image=new ImageCtor();img.decoding='async';img.fetchPriority=priority(url)==='ahead'?'low':'auto';
      let decoded;
      if(typeof img.decode==='function'){img.src=url;decoded=img.decode();}
      else{decoded=new Promise((resolve,reject)=>{entry.rejectLoad=reject;img.onload=()=>resolve();img.onerror=()=>reject(new Error('Review image load failed'));img.src=url;});}
      Promise.resolve(decoded).then(()=>finish(entry,true),()=>finish(entry,false));
    }catch{finish(entry,false);}
  }
  function pump(){
    if(destroyed||active.size>=maxConcurrent||entries.size>=maxEntries)return;
    const next=wanted.find(url=>!entries.has(url));if(next)start(next);
  }
  function clear(){cancelSchedule();current=[];ahead=[];wanted=[];notBefore=0;for(const entry of [...entries.values()])active.has(entry)?cancel(entry):remove(entry);}
  return {
    set(currentUrls=[],nextUrls=[]){
      if(destroyed)return;
      const nextCurrent=urls(currentUrls).slice(0,Math.min(2,maxEntries)),nextAhead=urls(nextUrls).filter(url=>!nextCurrent.includes(url)).slice(0,Math.min(2,maxEntries-nextCurrent.length));
      if(JSON.stringify(nextCurrent)===JSON.stringify(current)&&JSON.stringify(nextAhead)===JSON.stringify(ahead))return;
      cancelSchedule();current=nextCurrent;ahead=nextAhead;wanted=[...current,...ahead];notBefore=now()+Math.max(0,Number(delayMs)||0);
      const waitingCurrent=current.some(url=>!entries.has(url)||entries.get(url).canceled);
      for(const entry of [...entries.values()]){
        if(!wanted.includes(entry.url)){active.has(entry)?cancel(entry):remove(entry);}
        else if(active.has(entry)&&!current.includes(entry.url)&&waitingCurrent)cancel(entry);
      }
      schedule(Math.max(0,Number(delayMs)||0));
    },
    isReady(url){return entries.get(url)?.state==='ready';},
    clear,
    destroy(){if(destroyed)return;destroyed=true;clear();},
    snapshot(){return {destroyed,maxEntries,maxConcurrent,current:[...current],ahead:[...ahead],active:active.size,scheduled:timer!==null||idle!==null,entries:[...entries.values()].map(entry=>({url:entry.url,state:entry.state,priority:priority(entry.url),retained:Boolean(entry.image)})),queued:wanted.filter(url=>!entries.has(url))};}
  };
}
