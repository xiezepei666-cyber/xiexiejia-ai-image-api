const invalid=message=>Object.assign(new Error(message),{status:502});

// Read one Chat Completions SSE response. A partial plan is never a complete one.
export async function readPlanningStream(response,{signal,maxBytes=2*1024*1024,label='拍摄解析'}={}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1)throw new TypeError('解析响应大小限制无效');
  if(!response.body)throw invalid(`${label}接口未返回流式内容，请核对后明确重新解析。`);
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='',data=[],eventType='',content='',finishReason=null,usage,bytes=0,done=false,closed=false,cancelled=false;
  const malformed=()=>invalid(`${label}接口返回的流式数据格式无效，请核对后明确重新解析。`);
  function cancel(reason){
    if(cancelled||closed)return;cancelled=true;
    try{Promise.resolve(reader.cancel(reason)).catch(()=>{});}catch{/* Cleanup must not hide the original failure. */}
  }
  function read(){
    signal?.throwIfAborted();
    if(!signal)return reader.read();
    return new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(failed,value)=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);failed?reject(value):resolve(value);};
      const abort=()=>{cancel(signal.reason);finish(true,signal.reason);};
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted){abort();return;}
      reader.read().then(value=>finish(false,value),error=>finish(true,error));
    });
  }
  function dispatch(){
    const kind=eventType;eventType='';
    if(!data.length){if(kind==='error')throw invalid(`${label}接口返回流式错误，请核对后明确重新解析。`);return;}
    const text=data.join('\n');data=[];
    if(text.trim()==='[DONE]'){
      if(!finishReason)throw invalid(`${label}流式结果尚未完整结束，请核对后明确重新解析。`);
      done=true;return;
    }
    let value;try{value=JSON.parse(text);}catch{throw malformed();}
    if(!value||typeof value!=='object'||Array.isArray(value))throw malformed();
    if(kind==='error'||value.error){
      const detail=String(value.error?.message||value.error||value.message||'接口返回错误').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,300);
      throw invalid(`${label}接口失败：${detail}`);
    }
    if(value.usage&&typeof value.usage==='object')usage=value.usage;
    if(!Array.isArray(value.choices))return;
    const choice=value.choices.find(item=>item?.index===0)||value.choices.find(item=>item&&item.index===undefined);
    if(!choice)return;
    const delta=choice.delta?.content;
    let fragment='';
    if(typeof delta==='string')fragment=delta;
    else if(Array.isArray(delta)){
      for(const part of delta)if(part?.type==='text'){
        if(typeof part.text!=='string')throw malformed();
        fragment+=part.text;
      }
    }else if(delta!==undefined&&delta!==null)throw malformed();
    if(finishReason&&fragment)throw malformed();
    content+=fragment;
    if(choice.finish_reason!==undefined&&choice.finish_reason!==null){
      const reason=choice.finish_reason;
      if(reason==='content_filter')throw invalid(`${label}内容被接口安全检查拦截，方案未完整返回，请调整需求后明确重新解析。`);
      if(!['stop','length'].includes(reason))throw invalid(`${label}接口未返回完整文本，请核对模型能力后明确重新解析。`);
      if(finishReason&&finishReason!==reason)throw malformed();
      finishReason=reason;
    }
  }
  function line(text){
    if(!text){dispatch();return;}
    if(text.startsWith(':'))return;
    const colon=text.indexOf(':'),field=colon<0?text:text.slice(0,colon);
    let value=colon<0?'':text.slice(colon+1);if(value.startsWith(' '))value=value.slice(1);
    if(field==='data')data.push(value);else if(field==='event')eventType=value;
  }
  function consume(flush=false){
    while(!done){
      const at=buffer.search(/[\r\n]/);if(at<0)break;
      if(buffer[at]==='\r'&&at===buffer.length-1&&!flush)break;
      const width=buffer[at]==='\r'&&buffer[at+1]==='\n'?2:1,text=buffer.slice(0,at);
      buffer=buffer.slice(at+width);line(text);
    }
    if(flush&&!done){if(buffer){line(buffer);buffer='';}dispatch();}
  }
  try{
    signal?.throwIfAborted();
    while(!done){
      const part=await read();
      if(part.done){closed=true;try{buffer+=decoder.decode();}catch{throw malformed();}consume(true);break;}
      if(!(part.value instanceof Uint8Array))throw malformed();
      bytes+=part.value.byteLength;
      if(bytes>maxBytes)throw invalid(`${label}接口响应内容过大，已停止接收，请减少本次内容后明确重新解析。`);
      try{buffer+=decoder.decode(part.value,{stream:true});}catch{throw malformed();}
      consume();
    }
    signal?.throwIfAborted();
    if(!done)throw invalid(`${label}流式响应中断，方案未完整返回，请核对后明确重新解析。`);
    return {choices:[{message:{content},finish_reason:finishReason}],...(usage?{usage}:{})};
  }finally{
    cancel();
    reader.releaseLock();
  }
}
