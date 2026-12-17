const clamp=(v,max)=>Math.min(max,Math.max(0,Number(v)||0));
export const rgbToHex=values=>'#'+values.map(v=>Math.round(clamp(v,255)).toString(16).padStart(2,'0')).join('');
export const hexToRgb=value=>/^#[0-9a-f]{6}$/i.test(value)?[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)):null;
export function rgbToHsl(values){
  const [r,g,b]=values.map(v=>clamp(v,255)/255),hi=Math.max(r,g,b),lo=Math.min(r,g,b),delta=hi-lo,l=(hi+lo)/2;
  let h=0;if(delta)h=(hi===r?(g-b)/delta+(g<b?6:0):hi===g?(b-r)/delta+2:(r-g)/delta+4)*60;
  return [Math.round(h),Math.round((delta?delta/(1-Math.abs(2*l-1)):0)*100),Math.round(l*100)];
}
export function hslToRgb([h,s,l]){
  h=clamp(h,360)%360;s=clamp(s,100)/100;l=clamp(l,100)/100;
  const a=s*Math.min(l,1-l),f=n=>{const k=(n+h/30)%12;return Math.round((l-a*Math.max(-1,Math.min(k-3,9-k,1)))*255);};return [f(0),f(8),f(4)];
}
export function rgbToHsb(values){
  const [r,g,b]=values.map(v=>clamp(v,255)/255),hi=Math.max(r,g,b),lo=Math.min(r,g,b),delta=hi-lo;
  const hue=delta?(hi===r?((g-b)/delta+6)%6:hi===g?(b-r)/delta+2:(r-g)/delta+4)*60:0;
  return [Math.round(hue),Math.round((hi?delta/hi:0)*100),Math.round(hi*100)];
}
export function hsbToRgb([h,s,b]){
  h=clamp(h,360)%360;s=clamp(s,100)/100;b=clamp(b,100)/100;
  const c=b*s,x=c*(1-Math.abs(h/60%2-1)),m=b-c;
  const rgb=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];
  return rgb.map(v=>Math.round((v+m)*255));
}
export function extractImagePalette(data,limit=5){
  const buckets=new Map();for(let i=0;i+3<data.length;i+=4){if(data[i+3]<200)continue;const rgb=[data[i],data[i+1],data[i+2]],key=rgb.map(v=>Math.round(v/32)).join(','),bucket=buckets.get(key)||{rgb:[0,0,0],count:0};rgb.forEach((v,n)=>bucket.rgb[n]+=v);bucket.count++;buckets.set(key,bucket);}
  return [...buckets.values()].sort((a,b)=>b.count-a.count).slice(0,Math.min(12,Math.max(1,limit))).map(b=>rgbToHex(b.rgb.map(v=>v/b.count)));
}
const COLORS=['#ffffff','#f4efe4','#d9c7aa','#bca88a','#8c7560','#584638','#30251e','#141414','#b85249','#ce8568','#dfb78b','#e4d39a','#9caa88','#5c7362','#70929a','#36566d','#8c8eac','#65546e','#b68b9b','#e1c8c6'];
const HISTORY='xiaoxiejia-design-colors-v1';
export function createDesignColorPicker({onSelect,onError=()=>{}}){
  const dialog=document.createElement('dialog');dialog.className='design-color-dialog';dialog.setAttribute('aria-label','设计颜色');document.body.append(dialog);
  dialog.innerHTML=`<header><strong>选择颜色</strong><button type="button" data-close aria-label="关闭颜色选择">×</button></header><nav>${['常用颜色','调色板','最近使用','图片取色'].map((name,i)=>`<button type="button" data-tab="${i}" aria-pressed="${i===0}">${name}</button>`).join('')}</nav><section data-panel="0" class="design-color-grid"></section><section data-panel="1" hidden><input type="color" data-spectrum aria-label="调色板"><label class="design-color-format">数值模式<select data-color-mode aria-label="颜色数值模式">${['HEX','RGB','HSB','HSL'].map(mode=>`<option>${mode}</option>`).join('')}</select></label><div class="design-color-channels"><label data-mode="HEX">HEX<input data-hex maxlength="7" aria-label="HEX"></label>${['R','G','B','H','S','L','H','S','B'].map((name,i)=>`<label data-mode="${i<3?'RGB':i<6?'HSL':'HSB'}" hidden>${name}<input type="number" data-channel="${i}" aria-label="${i<3?'RGB':i<6?'HSL':'HSB'} ${name}" min="0" max="${i<3?255:i%3===0?360:100}"></label>`).join('')}</div><button type="button" data-eyedropper>屏幕取色</button></section><section data-panel="2" hidden><div class="design-history-heading"><span>最近使用的颜色</span><button type="button" data-clear-history>清空</button></div><div class="design-color-grid" data-history-colors></div></section><section data-panel="3" hidden><label class="quiet-button">选择用于取色的图片<input type="file" data-file accept="image/png,image/jpeg,image/webp" hidden></label><p>点击图片采样，也可选择下方提取的常见颜色。</p><canvas data-sample hidden aria-label="点击图片取色"></canvas><div class="design-color-grid" data-extracted></div></section><footer><span data-preview></span><output data-value></output><button type="button" data-apply class="gold-button">用作颜色图</button></footer><p data-error role="status"></p>`;
  const $=s=>dialog.querySelector(s);let color='#584638',recent=[],busy=false,source=null;
  function swatches(element,values){element.replaceChildren(...values.map(value=>{const b=document.createElement('button');b.type='button';b.dataset.color=value;b.style.backgroundColor=value;b.title=value;b.setAttribute('aria-label',value);return b;}));if(!values.length)element.textContent='暂时没有使用记录';}
  function setColor(value){const rgb=hexToRgb(value);if(!rgb)return false;color=rgbToHex(rgb);$('[data-spectrum]').value=color;$('[data-hex]').value=color;$('[data-preview]').style.backgroundColor=color;$('[data-value]').textContent=color;[...rgb,...rgbToHsl(rgb),...rgbToHsb(rgb)].forEach((v,i)=>$(`[data-channel="${i}"]`).value=v);return true;}
  function renderHistory(){swatches($('[data-history-colors]'),recent);$('[data-clear-history]').disabled=!recent.length;}
  async function apply(){if(busy)return;const selected=color;busy=true;$('[data-apply]').disabled=true;try{await onSelect(selected);recent=[selected,...recent.filter(v=>v!==selected)].slice(0,20);try{localStorage.setItem(HISTORY,JSON.stringify(recent));}catch{}dialog.close();}catch(error){$('[data-error]').textContent=error.message;onError(error);}finally{busy=false;$('[data-apply]').disabled=false;}}
  swatches($('[data-panel="0"]'),COLORS);$('[data-eyedropper]').disabled=!globalThis.EyeDropper;if(!globalThis.EyeDropper)$('[data-eyedropper]').title='此浏览器不支持屏幕取色，请使用图片取色';
  dialog.addEventListener('click',async e=>{
    const b=e.target.closest('button');if(!b||busy)return;
    if(b.hasAttribute('data-close'))return dialog.close();
    if(b.dataset.color){setColor(b.dataset.color);if(b.closest('[data-panel="0"],[data-panel="2"]'))await apply();return;}
    if(b.hasAttribute('data-clear-history')){recent=[];try{localStorage.removeItem(HISTORY);}catch{}renderHistory();return;}
    if(b.dataset.tab!==undefined){for(const p of dialog.querySelectorAll('[data-panel]'))p.hidden=p.dataset.panel!==b.dataset.tab;for(const t of dialog.querySelectorAll('[data-tab]'))t.setAttribute('aria-pressed',String(t===b));return;}
    if(b.hasAttribute('data-eyedropper')){try{const result=await new EyeDropper().open();setColor(result.sRGBHex);}catch(error){if(error.name!=='AbortError')$('[data-error]').textContent='屏幕取色失败，请使用图片取色';}return;}
    if(b.hasAttribute('data-apply'))await apply();
  });
  $('[data-spectrum]').oninput=e=>setColor(e.target.value);$('[data-hex]').onchange=e=>{if(!setColor(e.target.value)){$('[data-error]').textContent='请输入 # 加 6 位十六进制颜色';setColor(color);}else $('[data-error]').textContent='';};
  $('[data-color-mode]').onchange=e=>{for(const label of dialog.querySelectorAll('[data-mode]'))label.hidden=label.dataset.mode!==e.target.value;};
  for(const el of dialog.querySelectorAll('[data-channel]'))el.onchange=()=>{const i=Number(el.dataset.channel),offset=Math.floor(i/3)*3,v=Array.from({length:3},(_,n)=>clamp($(`[data-channel="${n+offset}"]`).value,offset===0?255:n===0?360:100));setColor(rgbToHex(offset===0?v:offset===3?hslToRgb(v):hsbToRgb(v)));if(offset)for(let n=0;n<3;n++)$(`[data-channel="${offset+n}"]`).value=v[n];};
  $('[data-file]').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';if(!file)return;
    if(file.size>15*1024*1024){$('[data-error]').textContent='取色图片请小于15MB';return;}
    try{const img=await createImageBitmap(file);if(img.width*img.height>50000000){img.close();throw new Error('图片超过5000万像素，请先缩小');}
      const c=$('[data-sample]'),scale=Math.min(1,1024/Math.max(img.width,img.height));c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));const ctx=c.getContext('2d',{willReadFrequently:true});ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);img.close();source=c;c.hidden=false;
      const sample=document.createElement('canvas');sample.width=sample.height=100;const sampleContext=sample.getContext('2d');sampleContext.drawImage(c,0,0,100,100);swatches($('[data-extracted]'),extractImagePalette(sampleContext.getImageData(0,0,100,100).data));$('[data-error]').textContent='';
    }catch(error){$('[data-error]').textContent=error.message;}
  };
  $('[data-sample]').onclick=e=>{if(!source)return;const r=source.getBoundingClientRect(),x=Math.min(source.width-1,Math.floor((e.clientX-r.left)/r.width*source.width)),y=Math.min(source.height-1,Math.floor((e.clientY-r.top)/r.height*source.height));setColor(rgbToHex([...source.getContext('2d').getImageData(x,y,1,1).data].slice(0,3)));};
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  return {open(value){if(dialog.open)return;try{recent=JSON.parse(localStorage.getItem(HISTORY)||'[]').filter(v=>hexToRgb(v)).slice(0,20);}catch{recent=[];}renderHistory();setColor(value);$('[data-error]').textContent='';dialog.showModal();}};
}
