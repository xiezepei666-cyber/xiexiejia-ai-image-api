const {readFileSync}=require('node:fs');
const MAX_BYTES=40*1024*1024,MAX_PIXELS=20000000;
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const luma=(r,g,b)=>.2126*r+.7152*g+.0722*b;
const begin=performance.now();let peakRss=process.memoryUsage().rss;
const sampleMemory=()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);};
function reply(report,bytes){
  sampleMemory();const usage=process.resourceUsage();
  report.metrics={...report.metrics,workerMs:Math.round(performance.now()-begin),sampledPeakRssMiB:Math.round(Math.max(peakRss,usage.maxRSS*1024)/1048576)};
  const header=Buffer.from(JSON.stringify(report)),size=Buffer.alloc(4);size.writeUInt32BE(header.length);
  process.stdout.write(size);process.stdout.write(header);if(bytes)process.stdout.write(bytes);
}
function gray(rgb){const out=new Float32Array(rgb.length/3);for(let i=0;i<out.length;i++)out[i]=luma(rgb[i*3],rgb[i*3+1],rgb[i*3+2]);return out;}
function gradients(values,w,h){
  const out=new Float32Array(values.length*2);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const p=y*w+x;out[p*2]=(values[p+1]-values[p-1])*.5;out[p*2+1]=(values[p+w]-values[p-w])*.5;}
  return out;
}
function correlation(a,b,w,h,{dx=0,dy=0,left=8,top=8,right=w-8,bottom=h-8}={}){
  let aa=0,bb=0,ab=0,n=0;
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
    const p=(y*w+x)*2,q=((y+dy)*w+x+dx)*2;
    for(let c=0;c<2;c++){aa+=a[p+c]*a[p+c];bb+=b[q+c]*b[q+c];ab+=a[p+c]*b[q+c];}n++;
  }
  return {score:ab/Math.sqrt(aa*bb||1),energy:Math.min(aa,bb)/(n||1)};
}
function blur(rgb,w,h,sigma=1){
  const radius=Math.ceil(sigma*2),weights=[];let sum=0;
  for(let d=-radius;d<=radius;d++){const weight=Math.exp(-d*d/(2*sigma*sigma));weights.push(weight);sum+=weight;}
  for(let i=0;i<weights.length;i++)weights[i]/=sum;
  const temp=new Float32Array(rgb.length),out=new Float32Array(rgb.length);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<3;c++){
    let v=0;for(let d=-radius;d<=radius;d++)v+=rgb[(y*w+clamp(x+d,0,w-1))*3+c]*weights[d+radius];temp[(y*w+x)*3+c]=v;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<3;c++){
    let v=0;for(let d=-radius;d<=radius;d++)v+=temp[(clamp(y+d,0,h-1)*w+x)*3+c]*weights[d+radius];out[(y*w+x)*3+c]=v;
  }
  return out;
}
function colorError(a,b){
  let chroma=0,luminance=0;
  for(let p=0;p<a.length;p+=3){const dr=a[p]-b[p],dg=a[p+1]-b[p+1],db=a[p+2]-b[p+2],dy=luma(dr,dg,db);chroma+=(dr-dy)**2+(dg-dy)**2+(db-dy)**2;luminance+=Math.abs(dy);}
  return {chromaRms:Math.sqrt(chroma/a.length),lumaMeanAbsolute:luminance/(a.length/3)};
}
async function main(){
  let sharp;try{sharp=require(process.argv[2]);}catch{return reply({status:'failed',code:'runtime',reason:'本地保色处理组件不可用'});}
  sharp.cache(false);sharp.concurrency(1);
  const input=readFileSync(0);if(input.length<8)throw Error('input');
  const sourceLength=input.readUInt32BE(0),candidateLength=input.readUInt32BE(4);
  if(!sourceLength||!candidateLength||sourceLength>MAX_BYTES||candidateLength>MAX_BYTES||input.length!==8+sourceLength+candidateLength)throw Error('input');
  const source=input.subarray(8,8+sourceLength),candidate=input.subarray(8+sourceLength);
  const options={failOn:'warning',limitInputPixels:50000000};
  const meta=await Promise.all([source,candidate].map(bytes=>sharp(bytes,options).metadata()));sampleMemory();
  const dimensions=meta.map(m=>[5,6,7,8].includes(m.orientation)?{width:m.height,height:m.width}:{width:m.width,height:m.height});
  const [s,c]=dimensions,metrics={sourceWidth:s.width,sourceHeight:s.height,width:c.width,height:c.height,method:'local-chroma-v1'};
  const skip=reason=>reply({status:'skipped',reason,metrics});
  if(!s.width||!s.height||!c.width||!c.height)return skip('图片缺少有效尺寸');
  if(c.width*c.height>MAX_PIXELS||s.width*s.height>50000000)return skip('图片超过本地保色的 2000 万输出像素限制');
  if(Math.min(s.width,s.height,c.width,c.height)<64)return skip('图片过小，无法可靠核对构图');
  if(meta.some(m=>m.hasAlpha))return skip('透明图片保留原候选，未自动校色');
  metrics.aspectDifference=Math.abs((s.width/s.height)/(c.width/c.height)-1);
  if(metrics.aspectDifference>.005)return skip('原图与候选比例不一致，未自动校色');
  const w=Math.max(1,Math.round(256*c.width/Math.max(c.width,c.height))),h=Math.max(1,Math.round(256*c.height/Math.max(c.width,c.height)));
  if(Math.min(w,h)<48)return skip('画幅过窄，无法可靠核对构图');
  const rgb=await Promise.all([source,candidate].map(bytes=>sharp(bytes,options).rotate().resize(w,h,{fit:'fill'}).removeAlpha().toColourspace('srgb').raw().toBuffer()));
  // Compare scene structure after a shared low pass. Added fine weave and
  // different resize/JPEG sampling are the purpose of enhancement, not proof
  // of a changed pose; they must not dominate the local alignment check.
  const low=rgb.map(bytes=>blur(bytes,w,h)),gs=low.map(bytes=>gradients(gray(bytes),w,h)),aligned=correlation(gs[0],gs[1],w,h);metrics.alignment=aligned.score;metrics.structureEnergy=aligned.energy;
  if(aligned.energy<1)return skip('图片结构信息不足，未自动校色');
  let best={score:aligned.score,dx:0,dy:0};
  for(let dy=-6;dy<=6;dy++)for(let dx=-6;dx<=6;dx++){if(!dx&&!dy)continue;const score=correlation(gs[0],gs[1],w,h,{dx,dy}).score;if(score>best.score)best={score,dx,dy};}
  metrics.bestShift={x:best.dx,y:best.dy};
  if(aligned.score<.94||Math.abs(best.dx)>1||Math.abs(best.dy)>1)return skip('原图与候选构图变化较大，未自动校色');
  const cols=Math.ceil(w/16),rows=Math.ceil(h/16),confidence=new Float32Array(cols*rows);let valid=0,good=0;
  for(let ty=0;ty<rows;ty++)for(let tx=0;tx<cols;tx++){
    const cell=correlation(gs[0],gs[1],w,h,{left:Math.max(1,tx*16),top:Math.max(1,ty*16),right:Math.min(w-1,(tx+1)*16),bottom:Math.min(h-1,(ty+1)*16)});
    if(cell.energy>=1){valid++;if(cell.score>=.85)good++;}confidence[ty*cols+tx]=cell.energy<1?1:clamp((cell.score-.7)/.2,0,1);
  }
  metrics.localAgreement=valid?good/valid:0;
  if(valid<4||metrics.localAgreement<.9)return skip('局部姿态或物体位置变化，未自动校色');
  const before=colorError(low[0],low[1]);metrics.colorBefore=before;
  if(before.chromaRms<.65&&before.lumaMeanAbsolute<1.2)return skip('原候选已接近原图颜色，无需校色');
  const delta=new Float32Array(w*h*3);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const p=(y*w+x)*3,dr=low[0][p]-low[1][p],dg=low[0][p+1]-low[1][p+1],db=low[0][p+2]-low[1][p+2],dy=luma(dr,dg,db),light=.2*clamp(dy,-10,10),trust=confidence[Math.floor(y/16)*cols+Math.floor(x/16)];
    for(let k=0;k<3;k++)delta[p+k]=.9*clamp([dr,dg,db][k]-dy+light,-24,24)*trust;
  }
  const {data,info}=await sharp(candidate,options).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});sampleMemory();
  let clipped=0,edgeSkipped=0;
  for(let y=0;y<info.height;y++){
    const gy=clamp((y+.5)*h/info.height-.5,0,h-1),y0=Math.floor(gy),y1=Math.min(h-1,y0+1),fy=gy-y0;
    for(let x=0;x<info.width;x++){
      const gx=clamp((x+.5)*w/info.width-.5,0,w-1),x0=Math.floor(gx),x1=Math.min(w-1,x0+1),fx=gx-x0,p=(y*info.width+x)*3;
      let r=0,g=0,b=0,total=0,bestDistance=Infinity;
      for(let k=0;k<4;k++){
        const q=((k<2?y0:y1)*w+(k%2?x1:x0))*3,bilinear=(k%2?fx:1-fx)*(k<2?1-fy:fy),rd=data[p]-rgb[1][q],gd=data[p+1]-rgb[1][q+1],bd=data[p+2]-rgb[1][q+2],distance=rd*rd+gd*gd+bd*bd,denominator=1+distance/900,weight=bilinear/(denominator*denominator);
        bestDistance=Math.min(bestDistance,distance);total+=weight;r+=delta[q]*weight;g+=delta[q+1]*weight;b+=delta[q+2]*weight;
      }
      if(bestDistance>10000||total<1e-8){edgeSkipped++;continue;}
      const vr=data[p]+r/total,vg=data[p+1]+g/total,vb=data[p+2]+b/total;
      if(vr<0||vr>255)clipped++;if(vg<0||vg>255)clipped++;if(vb<0||vb>255)clipped++;
      data[p]=Math.round(clamp(vr,0,255));data[p+1]=Math.round(clamp(vg,0,255));data[p+2]=Math.round(clamp(vb,0,255));
    }
  }
  sampleMemory();metrics.clippedChannelFraction=clipped/data.length;metrics.edgeSkippedFraction=edgeSkipped/(info.width*info.height);
  const afterRgb=await sharp(data,{raw:{width:info.width,height:info.height,channels:3}}).resize(w,h,{fit:'fill'}).raw().toBuffer();
  metrics.colorAfter=colorError(low[0],blur(afterRgb,w,h));
  const afterGradient=gradients(gray(afterRgb),w,h),baseGradient=gradients(gray(rgb[1]),w,h);let beforePower=0,afterPower=0;for(let i=0;i<afterGradient.length;i++){beforePower+=baseGradient[i]**2;afterPower+=afterGradient[i]**2;}
  metrics.detailGradientRatio=Math.sqrt(afterPower/(beforePower||1));
  if(metrics.clippedChannelFraction>.03||metrics.detailGradientRatio<.85||metrics.detailGradientRatio>1.15)return skip('校色可能影响边缘或高光，保留原候选');
  if(metrics.colorAfter.chromaRms>before.chromaRms*.95&&metrics.colorAfter.lumaMeanAbsolute>before.lumaMeanAbsolute*.95)return skip('未得到可靠的颜色改善，保留原候选');
  const bytes=await sharp(data,{raw:{width:info.width,height:info.height,channels:3}}).png({compressionLevel:1}).toBuffer();sampleMemory();
  if(bytes.length>MAX_BYTES)return skip('校色 PNG 超过 40MB，保留原候选');
  reply({status:'corrected',reason:'按原图恢复局部颜色，保留原候选细节',metrics},bytes);
}
main().catch(()=>{reply({status:'failed',code:'invalid-image',reason:'本地保色无法完整解码或处理图片'});process.exitCode=1;});
