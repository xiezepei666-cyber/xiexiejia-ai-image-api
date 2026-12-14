import { spawn } from 'node:child_process';
import { realpathSync,statSync } from 'node:fs';
import { isAbsolute,parse } from 'node:path';
import { fail } from './store.mjs';

// Paths are passed as JSON on stdin, never interpolated into PowerShell source.
const foregroundScript=String.raw`
[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
try {
  $inputData=[Console]::In.ReadToEnd()|ConvertFrom-Json
  $target=[IO.Path]::GetFullPath([string]$inputData.path).TrimEnd([char[]]"\/")
  Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DirectoryWindowPlacement {
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window,int command);
  [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window,int index);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static void Raise(IntPtr window) {
    if(IsIconic(window))ShowWindowAsync(window,9);
    bool topmost=(GetWindowLong(window,-20)&8)!=0;
    try {
      // Async window placement does not wait on an unresponsive Explorer UI thread.
      SetWindowPos(window,new IntPtr(-1),0,0,0,0,0x4043);
      SetForegroundWindow(window);
    } finally {
      if(!topmost)SetWindowPos(window,new IntPtr(-2),0,0,0,0,0x4013);
    }
    SetForegroundWindow(window);
  }
}
'@
  $shell=New-Object -ComObject Shell.Application
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $raised=$false
  while($watch.ElapsedMilliseconds -lt 4500 -and !$raised) {
    foreach($window in $shell.Windows()) {
      try {
        if([IO.Path]::GetFileName([string]$window.FullName) -ine 'explorer.exe'){continue}
        $path=[IO.Path]::GetFullPath([string]$window.Document.Folder.Self.Path).TrimEnd([char[]]"\/")
        if(![String]::Equals($path,$target,[StringComparison]::OrdinalIgnoreCase)){continue}
        $handle=[IntPtr][long]$window.HWND
        [DirectoryWindowPlacement]::Raise($handle)
        if([DirectoryWindowPlacement]::GetForegroundWindow() -eq $handle){$raised=$true;break}
      }catch{}
    }
    if(!$raised){Start-Sleep -Milliseconds 100}
  }
  [Console]::WriteLine((@{foreground=$raised}|ConvertTo-Json -Compress))
} catch { [Console]::WriteLine('{"foreground":false}') }
`;

export function raiseDirectoryWindow(directory,{spawnImpl=spawn,timeoutMs=8000}={}){
  return new Promise(resolve=>{
    let child;try{child=spawnImpl('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',foregroundScript],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}});}catch{return resolve(false);}
    let output='',length=0,settled=false;
    const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
    const timer=setTimeout(()=>{child.kill();finish(false);},timeoutMs);timer.unref?.();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{length+=Buffer.byteLength(chunk);if(length>16384){child.kill();finish(false);}else output+=chunk;});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.once('error',()=>finish(false));
    child.once('close',code=>{try{finish(code===0&&JSON.parse(output.replace(/^\uFEFF/,'')).foreground===true);}catch{finish(false);}});
    child.stdin.end(JSON.stringify({path:directory}));
  });
}

export async function openDirectory(directory,{spawnImpl=spawn,foregroundImpl=raiseDirectoryWindow}={}){
  if(typeof directory!=='string'||!isAbsolute(directory)||/[\x00-\x1f"]/.test(directory))throw fail('文件夹路径无效');
  let physical;try{physical=realpathSync(directory);if(!statSync(physical).isDirectory())throw new Error();}catch{throw fail('文件夹不存在或不可读取',422);}
  if(physical===parse(physical).root)throw fail('请选择具体文件夹');
  if(process.platform!=='win32')throw fail('打开文件夹仅支持 Windows',422);
  await new Promise((resolve,reject)=>{const child=spawnImpl('explorer.exe',[physical],{shell:false,windowsHide:false,stdio:'ignore'});child.once('error',()=>reject(fail('无法打开文件夹，请在资源管理器中打开',500)));child.once('spawn',()=>{child.unref();resolve();});});
  let foreground=false;try{foreground=await foregroundImpl(physical)===true;}catch{}
  return {opened:true,path:physical,foreground};
}
