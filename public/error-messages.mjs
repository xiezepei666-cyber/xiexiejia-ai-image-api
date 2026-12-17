// Display-only localization. Keep stored errors, task states and retry decisions
// untouched; never use translated text as a machine-readable error code.
const han=/[\u3400-\u9fff]/;
const unknown='操作未完成，收到暂时无法识别的错误。请核对当前结果后再操作。';
const network='网络连接中断或无法连接，未收到完整结果。请检查网络和代理；如涉及生成任务，请先核对服务商记录，避免重复计费。';
const waiting='请求等待超时，结果尚未确认。请先核对任务和服务商记录，避免重复提交或计费。';
const provider='服务暂时无法完成本次请求，未能返回完整结果。涉及生成任务时，请先核对服务商记录，避免重复计费。';
const rules=[
  [/not supported by any configured account in this group|no eligible[^\n]*model/i,'当前接口分组没有可用的所选模型，请核对模型名称或切换接口。'],
  [/upstream gateway error|bad gateway|upstream connect error|upstream (?:server )?error/i,'服务商的上游网关发生错误，未能返回完整结果。请先核对服务商记录，避免重复计费。'],
  [/gateway[ _-]*timeout|upstream[^\n]{0,40}tim(?:e|ed)[ _-]*out|request[ _-]*tim(?:e|ed)[ _-]*out|deadline exceeded/i,waiting],
  [/insufficient[ _-]*(?:balance|funds|credits?|quota)|quota[ _-]*(?:exceeded|exhausted)|exceeded your current quota|billing[ _-]*hard[ _-]*limit/i,'服务商账户余额或额度不足，请核对该接口账户的余额和可用额度。'],
  [/(?:invalid|incorrect|expired|missing|no)[ _-]*(?:api[ _-]*)?(?:key|token)|api[ _-]*key[^\n]{0,25}(?:invalid|incorrect|expired)|unauthori[sz]ed|authentication (?:failed|error)/i,'接口密钥无效、缺失或已过期，请在接口设置中核对密钥。'],
  [/region[ _-]*restricted|unsupported (?:country|region)|(?:country|region)[^\n]{0,40}(?:not supported|blocked|restricted)/i,'服务商限制了当前访问地区，请核对服务商支持的地区和网络出口。'],
  [/rate[ _-]*limit|too many requests|requests? per minute|resource[ _-]*exhausted/i,'服务商请求过于频繁或并发已满，请稍后核对任务状态，再决定是否重试。'],
  [/model[^\n]{0,90}(?:not found|does not exist|not available|not supported)|(?:unknown|unsupported|invalid)[ _-]*model|no available (?:channel|account)|channel[^\n]{0,40}(?:not available|not found)/i,'所选模型不存在、暂不可用或当前接口无权使用，请核对模型名称和接口分组。'],
  [/content[ _-]*(?:policy|filter)|safety(?:[ _-]*(?:policy|check|filter))?|moderation|prohibited[ _-]*content|blocklist|recitation/i,'服务商未通过本次内容审核，未返回可保存的结果。请调整素材或描述，并核对服务商记录。'],
  [/service unavailable|temporarily unavailable|server (?:is )?(?:busy|overloaded)|overloaded|internal server error|internal error/i,provider],
  [/context[ _-]*(?:length|window)|maximum[^\n]{0,25}tokens?|too many tokens|token limit/i,'输入内容超出模型允许的长度，请减少文字或参考素材后再提交。'],
  [/payload too large|request entity too large|content length[^\n]{0,25}exceed/i,'本次提交内容过大，请减少图片数量或缩小文件后再提交。'],
  [/unsupported (?:image|file|media|input)[^\n]{0,20}(?:format|type)|input buffer contains unsupported image format|(?:image|source)[^\n]{0,40}(?:could not|cannot|failed to) (?:be )?decode|corrupt(?:ed)? image|invalid image|premature end|pngload|jpegload|vips(?:foreign|jpeg|png)/i,'图片无法完整读取或格式不受支持，请检查图片能否正常打开，必要时重新保存为 PNG、JPG 或 WebP。'],
  [/unexpected (?:token|end)|(?:not valid|invalid) json|json[^\n]{0,30}(?:parse|syntax)|failed to (?:parse|decode)[^\n]{0,20}json/i,'返回内容格式异常，无法读取有效结果。请核对接口地址、协议和服务商返回记录。'],
  [/ENOENT|ENOTDIR|no such file or directory|file not found|cannot find (?:the )?(?:file|path)/i,'找不到所需文件或文件夹，可能已被移动、改名或删除，请检查原位置。'],
  [/ENOSPC|no space left|disk (?:is )?full/i,'保存磁盘空间不足，请释放空间或更换保存位置后再操作。'],
  [/EACCES|EPERM|permission denied|access (?:is )?denied|operation not permitted/i,'没有执行此操作或读写文件的权限，请检查接口权限或文件夹访问权限。'],
  [/EBUSY|resource busy|being used by another process|file is locked|database is locked|SQLITE_BUSY/i,'文件或数据正在被其他操作占用，请等待当前操作结束后再试。'],
  [/EEXIST|file (?:already )?exists/i,'目标文件已存在，请更换名称或检查原文件后再操作。'],
  [/ERR_INVALID_URL|invalid url|failed to parse url/i,'地址格式无效，请核对接口地址是否完整，并以 http:// 或 https:// 开头。'],
  [/notallowederror|not allowed|permission[^\n]{0,30}denied/i,'当前操作未获得许可，请检查浏览器授权或相关访问权限。'],
  [/quotaexceedederror|storage quota|exceeded[^\n]{0,25}storage/i,'本地可用存储空间不足，当前内容未能保存，请检查存储空间。'],
  [/invalidstateerror|canvas[^\n]{0,40}(?:tainted|export)|securityerror|cross.origin/i,'浏览器无法读取或导出当前图片，请重新打开素材后再操作。'],
  [/UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT|ETIMEDOUT|timed? out|timeout(?:error)?/i,waiting],
  [/UND_ERR_SOCKET|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|fetch failed|failed to fetch|networkerror|network request failed|load failed|socket hang up|terminated/i,network],
  [/aborterror|(?:operation|request)[^\n]{0,25}abort|aborted|signal is aborted/i,'本次等待已中止，已提交的任务可能仍在处理，请先核对结果再决定是否重试。'],
  [/forbidden|permission_denied|access denied/i,'服务商拒绝访问，请核对接口密钥、模型权限及访问限制。'],
  [/not found/i,'找不到请求的资源或接口，请核对地址和所选内容。'],
  [/bad request|invalid (?:request|argument|parameter)|unsupported parameter|validation error/i,'接口不接受本次请求参数，请核对模型、协议、图片和生成参数。']
];
const statusMessages={400:'接口不接受本次请求参数，请核对模型、协议和生成参数。',401:'接口身份验证失败，请在接口设置中核对密钥。',402:'服务商要求先补充账户余额或额度，请核对服务商账户。',403:'服务商拒绝访问，请核对接口权限和访问限制。',404:'找不到请求的资源或接口，请核对接口地址和模型名称。',408:waiting,409:'当前操作存在冲突，请刷新状态并核对结果后再操作。',413:'本次提交内容过大，请减少图片数量或缩小文件。',415:'接口不支持本次内容格式，请核对图片格式和接口协议。',422:'接口无法处理本次参数，请核对素材和生成设置。',429:'服务商请求过于频繁或并发已满，请稍后核对任务状态再操作。',500:provider,502:provider,503:provider,504:waiting};
const redact=value=>value.replace(/Bearer\s+[^\s，；。]+/gi,'密钥 [已隐藏]').replace(/sk-[\w-]{6,}/g,'[已隐藏密钥]').replace(/((?:api[_-]?key|access[_-]?token|authorization)\s*[=:]\s*)[^\s,，；。]+/gi,'密钥：[已隐藏]');
function codes(text){return [...new Set(text.match(/\b(?:UND_ERR_[A-Z_]+|ERR_[A-Z_]+|E(?:NOENT|NOTDIR|ACCES|PERM|NOSPC|BUSY|EXIST|TIMEDOUT|CONNRESET|CONNREFUSED|PIPE|NOTFOUND|AI_AGAIN|NETUNREACH|HOSTUNREACH)|SQLITE_[A-Z_]+)\b/g)||[])].slice(0,3);}
function english(text,status,fallback){
  if(status===451&&/\bmodel returned no image\b/i.test(text))return '服务商报告模型未返回图片，可能与内容审核有关。请按请求编号核对具体原因和计费，再决定是否重试。';
  for(const [pattern,message]of rules)if(pattern.test(text))return message;
  if(status===451)return '本次请求被接口拒绝。请按服务商请求编号核对原因和计费，再决定是否重试。';
  return statusMessages[status]||fallback||unknown;
}
export function userErrorMessage(value,{model='',httpStatus,fallback}={}){
  let raw=typeof value==='string'?value:typeof value?.message==='string'?value.message:typeof value?.error==='string'?value.error:'';
  if(!raw.trim())return '';
  raw=redact(raw).replace(/\r\n/g,'\n').split(/\n\s*at\s/)[0].trim().replace(/^(?:Error|TypeError|RangeError|SyntaxError|DOMException):\s*/,'').slice(0,2400);
  const responseDetail=/（阶段：[^\n（）]*）$/.exec(raw)?.[0]||'';
  if(responseDetail)raw=raw.slice(0,-responseDetail.length);
  const status=Number((/\bHTTP\s*[:：]?\s*(\d{3})\b/i.exec(raw)||[])[1]||httpStatus)||undefined;
  const diagnostic=`${value?.name||''} ${value?.code||''} ${raw}`;
  let message;
  // System error prefixes can contain Chinese filenames; classify these before
  // the Chinese-message fast path without displaying stack traces or paths.
  if(/^(?:Error: |TypeError: |DOMException: )?(?:ENOENT|ENOTDIR|EACCES|EPERM|ENOSPC|EBUSY|EEXIST|SQLITE_[A-Z_]+)\b/.test(raw))message=english(raw,status,fallback);
  else if(!han.test(raw.replace(/\[已隐藏(?:密钥)?\]/g,'')))message=english(diagnostic,status,fallback);
  else{
    const paths=[];
    const display=raw.replace(/(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|https?:\/\/)[^\n，；。]*/g,path=>{paths.push(path);return `\uE000${paths.length-1}\uE001`;});
    message=display;
    // Translate a provider's foreign-language reason after an existing local
    // Chinese prefix, while keeping the local explanation and HTTP code.
    const colon=display.includes('：')?display.lastIndexOf('：'):display.indexOf(':');
    const tail=colon>=0?[display,display.slice(0,colon+1),display.slice(colon+1).trim()]:null;
    const unclosed=tail?Math.max(0,(tail[1].match(/[（(]/g)||[]).length-(tail[1].match(/[）)]/g)||[]).length):0;
    const closing=unclosed?(tail[2].match(/[）)]+$/)?.[0]||'').slice(-unclosed):'';
    const protectedText=text=>/^(?:https?:|[A-Z]:[\\/]|\\\\)/i.test(text.trim())||/^[\w .-]+\.(?:png|jpe?g|webp|bmp|zip)$/i.test(text.trim())||text.trim()===model;
    const protectedField=tail&&/(?:错误码|模型名称|接口名称)[：:]\s*$/.test(tail[1]);
    if(tail&&han.test(tail[1])&&!protectedField&&!han.test(tail[2].replace(/\[已隐藏(?:密钥)?\]/g,''))&&/[a-z]{3,}/i.test(tail[2])&&!protectedText(tail[2]))message=tail[1]+english(tail[2],status,fallback)+closing;
    // A foreign library sentence can contain a Chinese filename. Recognize its
    // error vocabulary, rather than translating arbitrary English file names.
    if(message===display){
      const body=tail&&han.test(tail[1])?tail[2]:display;
      if(!protectedField&&!protectedText(body)&&(/^[A-Z]?[a-z]+(?:\s+[A-Za-z][\w'-]*){1,}/.test(body)||/^(?:The |Input |Failed |Cannot |Unable |Unexpected |Invalid |Upstream |Network|Request |Internal |Unauthorized|Forbidden)/i.test(body)))message=(tail&&han.test(tail[1])?tail[1]:'')+english(body,status,fallback)+closing;
    }
    // The Gemini protocol reports these enum names in an otherwise Chinese
    // sentence; replace the enum rather than discarding the surrounding detail.
    const labels={BLOCK_REASON_UNSPECIFIED:'未说明原因',IMAGE_SAFETY:'图片安全审核',PROHIBITED_CONTENT:'内容限制',BLOCKLIST:'内容拦截',RECITATION:'内容重复限制',SAFETY:'安全审核',MAX_TOKENS:'输出长度上限',OTHER:'服务商未说明原因'};
    message=message.replace(/(未生成(?:可保存的)?图片|请求被拦截|服务商已拦截本次结果|未返回(?:可保存的最终)?图片)[（(](BLOCK_REASON_UNSPECIFIED|IMAGE_SAFETY|PROHIBITED_CONTENT|BLOCKLIST|RECITATION|SAFETY|MAX_TOKENS|OTHER)[）)]/g,(_,prefix,code)=>`${prefix}（${labels[code]}）`);
    message=message.replace(/[（(]([^\u3400-\u9fff()（）]+)[）)]/g,(part,body,offset)=>/[a-z]{2,}\s+[a-z]{2,}/i.test(body)&&(rules.some(([pattern])=>pattern.test(body))||/(?:异常|错误|失败|返回)[^，；。]{0,8}$/.test(message.slice(0,offset)))?`（${english(body,status,fallback)}）`:part);
    message=message.replace(/\uE000(\d+)\uE001/g,(_,index)=>paths[Number(index)]);
  }
  if(model&&/not supported by any configured account in this group|no eligible[^\n]*model/i.test(raw))message=`当前接口分组不支持模型“${redact(String(model)).slice(0,200)}”。请在接口设置中选择该分组支持的模型，或切换到支持此模型的接口；本次未保存图片。`;
  if(status&&!new RegExp(`HTTP\\s*${status}\\b`,'i').test(message))message+=`（HTTP ${status}）`;
  const extra=codes(diagnostic).filter(code=>!message.includes(code));if(extra.length)message+=`（错误码：${extra.join('、')}）`;
  return (message+responseDetail).slice(0,1000);
}
