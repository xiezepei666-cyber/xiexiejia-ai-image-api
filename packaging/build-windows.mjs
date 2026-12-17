import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const runtime='E:/SoftwareCaches/CreationStudioReview/runtime/node';
const cache='E:/SoftwareCaches/CreationStudioReviewPackaging';
const nodeVersion='24.22.1';
const nodeExe=path.join(cache,`Node-v${nodeVersion}-win-x64.exe`);
const sha=b=>createHash('sha256').update(b).digest('hex');
if(!fs.existsSync(nodeExe)||sha(fs.readFileSync(nodeExe))!=='d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5')throw Error(`Missing or invalid official Node.js executable: ${nodeExe}`);
const version=JSON.parse(fs.readFileSync(path.join(repo,'package.json'))).version;
const work=fs.mkdtempSync('E:/Temp/CreationStudioReview/creation-package-build-'),stage=path.join(work,'stage');
const output=path.resolve(process.argv[2]||`E:/AIData/CreationStudioReview/Exports/CreationStudio-${version}-Windows-x64`);
if(!/^E:\\/i.test(output))throw Error('Build outputs must be on E');
fs.mkdirSync(output,{recursive:true});fs.mkdirSync(stage,{recursive:true});
const copy=(src,dst)=>{fs.mkdirSync(path.dirname(dst),{recursive:true});fs.cpSync(src,dst,{recursive:true,dereference:true});};
const included=['lib','public','server.mjs','package.json','start.ps1','stop.ps1','launch-settings.ps1','launcher.vbs','启动图片创作.cmd','退出图片创作.cmd','packaging/configure-install.ps1','packaging/使用说明.txt'];
for(const name of included)copy(path.join(repo,name),path.join(stage,name));
const env={...process.env,TEMP:'E:/Temp/CreationStudioReview',TMP:'E:/Temp/CreationStudioReview',TMPDIR:'E:/Temp/CreationStudioReview',NODE_PATH:'',NODE_COMPILE_CACHE:path.join(work,'cache')};delete env.OPENAI_API_KEY;
copy(nodeExe,path.join(stage,'runtime/node.exe'));
const bundledNode=spawnSync(path.join(stage,'runtime/node.exe'),['--version'],{cwd:stage,env,encoding:'utf8',windowsHide:true});
if(bundledNode.status!==0||bundledNode.stdout?.trim()!==`v${nodeVersion}`)throw Error(`Bundled Node.js must be v${nodeVersion}`);
const license=path.join(cache,`Node-v${nodeVersion}-LICENSE.txt`);
if(!fs.existsSync(license))throw Error(`Missing Node.js ${nodeVersion} license: ${license}`);
copy(license,path.join(stage,'runtime/Node-LICENSE.txt'));
const modules=['sharp','@img/colour','@img/sharp-win32-x64','detect-libc','semver','undici'];
const dependencies=[];
for(const name of modules){
  const source=path.join(runtime,'node_modules',name==='undici'?'pnpm/dist/node_modules/undici':name);
  const pkg=JSON.parse(fs.readFileSync(path.join(source,'package.json')));
  copy(source,path.join(stage,'runtime/node_modules',name));
  dependencies.push({name,version:pkg.version,license:pkg.license});
}
const sharp=require(path.join(stage,'runtime/node_modules/sharp'));
const png=await sharp(fs.readFileSync(path.join(repo,'public/favicon.svg'))).resize(256,256).png().toBuffer();
const ico=Buffer.alloc(22);ico.writeUInt16LE(1,2);ico.writeUInt16LE(1,4);ico.writeUInt16LE(1,10);ico.writeUInt16LE(32,12);ico.writeUInt32LE(png.length,14);ico.writeUInt32LE(22,18);
fs.writeFileSync(path.join(stage,'studio.ico'),Buffer.concat([ico,png]));
fs.writeFileSync(path.join(stage,'THIRD-PARTY.txt'),`Bundled runtime: Node.js ${nodeVersion} (MIT and bundled licenses in runtime/Node-LICENSE.txt).\n${dependencies.map(d=>`${d.name} ${d.version}: ${d.license}; see runtime/node_modules/${d.name}/LICENSE`).join('\n')}\n\nSharp/libvips DLLs are unmodified and replaceable. Corresponding upstream source/build scripts: https://github.com/lovell/sharp/tree/v0.35.5 and https://github.com/lovell/sharp-libvips . Native dependency versions are recorded in runtime/node_modules/@img/sharp-win32-x64/versions.json.\nInstaller: NSIS 3.13, https://nsis.sourceforge.io/ ; see NSIS-COPYING.txt.\n`);
copy(path.join(cache,'nsis/nsis-3.13/COPYING'),path.join(stage,'NSIS-COPYING.txt'));
// Windows PowerShell 5.1 requires a BOM for Chinese scripts; cmd uses the system code page.
for(const name of ['start.ps1','stop.ps1','launch-settings.ps1','packaging/configure-install.ps1']){
  const p=path.join(stage,name);fs.writeFileSync(p,'\uFEFF'+fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
}
const cmd=Buffer.from('@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"\r\nif errorlevel 1 pause\r\n');
fs.writeFileSync(path.join(stage,'启动图片创作.cmd'),cmd);
fs.writeFileSync(path.join(stage,'退出图片创作.cmd'),Buffer.from(cmd.toString().replace('start.ps1','stop.ps1')));
const check=spawnSync(path.join(stage,'runtime/node.exe'),['--disable-warning=ExperimentalWarning','-e',`const s=require('./runtime/node_modules/sharp');const {Agent,ProxyAgent}=require('./runtime/node_modules/undici');const {DatabaseSync}=require('node:sqlite');if(typeof Agent!=='function'||typeof ProxyAgent!=='function')throw Error('Bundled network components unavailable');new DatabaseSync(':memory:').close();s({create:{width:2,height:2,channels:3,background:'#fff'}}).png().toBuffer().then(b=>console.log(JSON.stringify({node:process.version,sharp:s.versions.sharp,png:b.length,agent:typeof Agent,proxyAgent:typeof ProxyAgent})));`],{cwd:stage,env,encoding:'utf8',windowsHide:true});
if(check.status!==0)throw Error(check.stderr);console.log(check.stdout.trim());
const files=[],dirs=[];
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory()){dirs.push(path.relative(stage,p));walk(p);}else{if(e.isSymbolicLink())throw Error('No links in payload');files.push(path.relative(stage,p));}}}walk(stage);
for(const f of files){if(/\.sqlite|\.protected|instance\.lock|install\.json|\.log$|(^|[\\/])\.env$/.test(f))throw Error('Private state in payload: '+f);}
for(const f of included.filter(f=>fs.statSync(path.join(repo,f)).isFile())){if(/sk-[A-Za-z0-9]{20,}/.test(fs.readFileSync(path.join(stage,f),'utf8')))throw Error('Credential-shaped data in payload');}
const manifest={version,platform:'win32-x64',node:nodeVersion,dependencies,files:files.map(file=>({file,sha256:sha(fs.readFileSync(path.join(stage,file)))}))};
fs.writeFileSync(path.join(stage,'package-manifest.json'),JSON.stringify(manifest,null,2));files.push('package-manifest.json');
const escaped=s=>s.replaceAll('$','$$').replaceAll('"','$\\"');
const remove=path.join(work,'remove.nsh');fs.writeFileSync(remove,files.map(f=>`Delete "$INSTDIR\\${escaped(f)}"`).concat(dirs.sort((a,b)=>b.length-a.length).map(d=>`RMDir "$INSTDIR\\${escaped(d)}"`)).join('\n'));
const exe=path.join(output,`XiaoxiejiaStudio-${version}-Windows-x64-Setup.exe`);
const compile=spawnSync(path.join(cache,'nsis/nsis-3.13/makensis.exe'),['/V2',`/DSTAGE=${stage}`,`/DOUTPUT=${exe}`,`/DREMOVE_MANIFEST=${remove}`,path.join(repo,'packaging/studio.nsi')],{cwd:work,env,encoding:'utf8',windowsHide:true});
fs.writeFileSync(path.join(work,'compile.log'),compile.stdout+compile.stderr);
if(compile.status!==0)throw Error(compile.stdout+compile.stderr);
copy(path.join(stage,'packaging/使用说明.txt'),path.join(output,'安装与使用说明.txt'));
fs.writeFileSync(path.join(output,'SHA256.txt'),`${sha(fs.readFileSync(exe))}  ${path.basename(exe)}\n`);
fs.writeFileSync(path.join(work,'build.json'),JSON.stringify({work,stage,output,exe,bytes:fs.statSync(exe).size,files:files.length},null,2));
console.log(JSON.stringify({work,stage,output,exe,bytes:fs.statSync(exe).size,files:files.length}));
