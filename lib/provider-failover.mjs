export const providerFailover=Symbol('providerFailover');
export const permanentProviderFailure=/insufficient[ _-]+(?:balance|funds|credits?|quota)|quota[ _-]+(?:exceeded|exhausted)|billing[ _-]+hard[ _-]+limit|exceeded your current quota|invalid[ _-]+(?:api[ _-]*key|token|model|argument)|(?:api[ _-]*key|token)[^\n]{0,25}(?:invalid|expired|not valid)|unauthenticated|unauthorized|authentication[ _-]+(?:error|failed)|permission[ _-]+denied|region[ _-]+restricted|unsupported[ _-]+(?:country|region|model)|model[^\n]{0,90}(?:not[ _-]+found|does not exist|not supported|not available for this group)|no eligible[^\n]*model|content[ _-]+(?:policy|filter)|(?:image[ _-]+)?safety|prohibited[ _-]+content|blocklist|moderation|余额不足|额度不足|配额不足|密钥无效|地区限制|不支持模型|模型不存在|内容审核/i;

// A timeout, an incomplete response or an empty success may already be billed.
// Only use a backup after a complete, explicit rejection by the provider.
export function providerCanFailOver(status,data,raw='',{allowDeletedKeyGroup=false}={}){
  const info=data?.error;
  if(data?.data?.length||data?.candidates?.length||data?.choices?.length||data?.promptFeedback||data?.prompt_feedback||data?.respect_moderation===false)return false;
  const code=info?.code??data?.code;
  const errorMessage=typeof info==='string'?info:info?.message;
  const message=errorMessage??data?.message;
  const reason=[code,info?.status,info?.type,errorMessage,data?.message,raw.slice(0,4096)].filter(Boolean).join(' ');
  if(allowDeletedKeyGroup&&status===403){
    // This gateway rejects deleted key groups before generation.
    return typeof message==='string'&&
      /^API\s*Key\s*所属分组已删除[。！!]?$/i.test(message.trim())&&
      ![400,401,402,404,451,504,524].includes(Number(code))&&
      !permanentProviderFailure.test(reason);
  }
  if([400,401,402,403,404,451,504,524].includes(Number(code))||permanentProviderFailure.test(reason)||/quota|billing|invalid|unauthorised|forbidden|permission|region[ _-]+restrict|unsupported|not supported|not found|timed?[ _-]*out|timeout|余额|额度|配额|密钥|风控|超时/i.test(reason))return false;
  if([429,500,502,503].includes(status))return true;
  return status===200&&Boolean(info)&&([429,500,502,503].includes(Number(code))||/\b(?:rate[ _-]?limit(?:[ _-]?exceeded)?|too[ _-]?many[ _-]?requests|service[ _-]?unavailable|overloaded|server[ _-]?error|internal[ _-]?error)\b/i.test(reason));
}
