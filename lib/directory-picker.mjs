import { spawn } from 'node:child_process';

const pickerScript=String.raw`
[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class PickerWindowPlacement {
  private delegate bool WindowCallback(IntPtr window, IntPtr value);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern bool EnumThreadWindows(uint thread, WindowCallback callback, IntPtr value);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window,uint flags);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window,StringBuilder text,int count);
  [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window,int index);
  [DllImport("user32.dll",EntryPoint="SetWindowLongPtrW")] private static extern IntPtr SetOwner64(IntPtr window,int index,IntPtr owner);
  [DllImport("user32.dll",EntryPoint="SetWindowLongW")] private static extern int SetOwner32(IntPtr window,int index,int owner);
  private static bool focusAttempted;
  public static IntPtr CaptureBrowserOwner() {
    IntPtr window=GetAncestor(GetForegroundWindow(),3);
    if(window==IntPtr.Zero||!IsWindowVisible(window))return IntPtr.Zero;
    var title=new StringBuilder(512);GetWindowText(window,title,title.Capacity);
    if(!title.ToString().Contains("小谢家")||!title.ToString().Contains("图片创作"))return IntPtr.Zero;
    uint pid;GetWindowThreadProcessId(window,out pid);
    try {using(var process=Process.GetProcessById((int)pid)) {
      if(process.ProcessName!="chrome"&&process.ProcessName!="msedge")return IntPtr.Zero;
    }}catch{return IntPtr.Zero;}
    return window;
  }
  public static bool BindBrowserOwner(IntPtr owner,IntPtr browser) {
    if(browser==IntPtr.Zero||!IsWindowVisible(browser))return false;
    // Only our transparent bridge is owned by the browser. ShowDialog still
    // disables only this bridge, so cancellation/child termination cannot leave
    // the external browser disabled.
    if(IntPtr.Size==8)SetOwner64(owner,-8,browser);else SetOwner32(owner,-8,browser.ToInt32());
    return GetWindow(owner,4)==browser;
  }
  private static bool Above(IntPtr window,IntPtr browser) {
    // Check the actual top-level Z order, with a bound even during window churn.
    for(int n=0;n<1024&&window!=IntPtr.Zero;n++,window=GetWindow(window,2))if(window==browser)return true;
    return false;
  }
  public static bool RaiseOwnedDialog(IntPtr owner,IntPtr browser) {
    bool raised=false;
    EnumThreadWindows(GetCurrentThreadId(),delegate(IntPtr window, IntPtr value) {
      // GW_OWNER: only the dialog created by this picker's hidden owner.
      if(window!=owner && IsWindowVisible(window) && GetWindow(window,4)==owner) {
        // Separate Z order from activation: Windows may reject foreground focus
        // for a background service, even when the native call reports success.
        SetWindowPos(window,new IntPtr(-1),0,0,0,0,0x0053);
        if(!focusAttempted){focusAttempted=true;SetForegroundWindow(window);}
        raised=(GetWindowLong(window,-20)&8)!=0 ||
          (browser!=IntPtr.Zero&&GetWindow(owner,4)==browser&&Above(window,browser));
        return false;
      }
      return true;
    },IntPtr.Zero);
    return raised;
  }
}
'@
$inputData=[Console]::In.ReadToEnd()|ConvertFrom-Json
$saving=$inputData.mode -eq 'save'
$opening=$inputData.mode -eq 'open'
$dialog=if($saving){New-Object System.Windows.Forms.SaveFileDialog}elseif($opening){New-Object System.Windows.Forms.OpenFileDialog}else{New-Object System.Windows.Forms.FolderBrowserDialog}
$browserOwner=[PickerWindowPlacement]::CaptureBrowserOwner()
$owner=New-Object System.Windows.Forms.Form
$frontTimer=New-Object System.Windows.Forms.Timer
$frontDeadline=New-Object Diagnostics.Stopwatch
$frontTimer.Interval=80
$frontTimer.Add_Tick({if([PickerWindowPlacement]::RaiseOwnedDialog($owner.Handle,$browserOwner) -or $frontDeadline.ElapsedMilliseconds -ge 2500){$frontTimer.Stop()}})
try {
  if($saving){
    $dialog.Title='原图另存为（已有同名文件不会覆盖）'
    $dialog.AddExtension=$true;$dialog.DefaultExt=$inputData.extension;$dialog.FileName=$inputData.fileName
    $dialog.Filter='原图文件 (*.'+$inputData.extension+')|*.'+$inputData.extension
    $dialog.CheckPathExists=$true;$dialog.OverwritePrompt=$false
    if($inputData.initialPath -and [IO.Directory]::Exists($inputData.initialPath)){$dialog.InitialDirectory=$inputData.initialPath}
  }elseif($opening){
    $dialog.Title='选择模特原图'
    $dialog.Filter='图片文件 (*.png;*.jpg;*.jpeg;*.webp)|*.png;*.jpg;*.jpeg;*.webp'
    $dialog.CheckPathExists=$true;$dialog.CheckFileExists=$true;$dialog.Multiselect=$false;$dialog.RestoreDirectory=$true
    if($inputData.initialPath -and [IO.Directory]::Exists($inputData.initialPath)){$dialog.InitialDirectory=$inputData.initialPath}
  }else{
    $dialog.Description=if($inputData.description){$inputData.description}else{'选择软件保存文件夹'}
    $dialog.ShowNewFolderButton=$true
    if($inputData.initialPath -and [IO.Directory]::Exists($inputData.initialPath)){$dialog.SelectedPath=$inputData.initialPath}
  }
  $owner.ShowInTaskbar=$false;$owner.TopMost=$true;$owner.Opacity=0;$owner.Width=1;$owner.Height=1
  $owner.Show();$owner.Activate()
  if(![PickerWindowPlacement]::BindBrowserOwner($owner.Handle,$browserOwner)){$browserOwner=[IntPtr]::Zero}
  $frontDeadline.Start()
  $frontTimer.Start()
  if($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK){$result=@{path=$(if($saving -or $opening){$dialog.FileName}else{$dialog.SelectedPath})}}else{$result=@{path=$null}}
  [Console]::WriteLine(($result|ConvertTo-Json -Compress))
}finally{$frontTimer.Stop();$frontTimer.Dispose();$dialog.Dispose();$owner.Dispose()}
`;
const fail=(message,status)=>Object.assign(new Error(message),{status});

export function createDirectoryPicker({spawnImpl=spawn,platform=process.platform}={}) {
  let current=null,stopping=false;
  return {
    get active(){return Boolean(current);},
    pick(initialPath='',{mode='folder',fileName='',extension='png',description}={}) {
      if(stopping)throw fail('服务正在停止，请稍后选择文件夹',503);
      if(platform!=='win32')throw fail(mode==='open'?'此系统无法打开原生选图窗口':'此系统请直接填写作品保存目录',501);
      if(current)throw fail('文件夹选择窗口已打开，请先完成或取消选择',409);
      if(typeof initialPath!=='string'||initialPath.length>32768)throw fail('初始文件夹路径无效',400);
      if(!['folder','save','open'].includes(mode)||typeof fileName!=='string'||fileName.length>240||!['png','jpg','jpeg','webp'].includes(extension))throw fail('文件选择参数无效',400);
      if(description!==undefined&&(mode!=='folder'||typeof description!=='string'||!description.trim()||description.length>160))throw fail('文件夹说明无效',400);
      const child=spawnImpl('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',pickerScript],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,...Object.fromEntries(['TEMP','TMP','TMPDIR'].map(name=>[name,process.env.STUDIO_TEMP_DIR||'E:/Temp/CreationStudioReview']))}});
      const entry={child,promise:null};current=entry;
      entry.promise=new Promise((resolve,reject)=>{
        let output='',length=0,timedOut=false,settled=false;
        const timer=setTimeout(()=>{timedOut=true;child.kill();},180000);timer.unref?.();
        const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(current===entry)current=null;error?reject(error):resolve(value);};
        child.stdout.setEncoding('utf8');
        child.stdout.on('data',chunk=>{length+=Buffer.byteLength(chunk);if(length>128*1024){child.kill();finish(fail('文件夹选择返回内容过大，请直接填写路径',502));}else output+=chunk;});
        child.stderr.resume();child.stdin.on('error',()=>{});
        child.once('error',()=>finish(fail('无法打开系统文件夹选择器，请直接填写路径',500)));
        child.once('close',code=>{
          if(stopping)return finish(fail('服务已停止，文件夹选择已取消',503));
          if(timedOut)return finish(fail('文件夹选择已超时，请重新打开或直接填写路径',408));
          try{const value=JSON.parse(output.replace(/^\uFEFF/,''));if(code!==0||(value.path!==null&&typeof value.path!=='string'))throw new Error();finish(null,value.path);}
          catch{finish(fail('未能读取选择结果，请直接填写作品保存目录',502));}
        });
        const input=mode==='save'?{initialPath,mode,fileName,extension}:mode==='open'?{initialPath,mode}:{initialPath,...(description?{description}:{})};
        child.stdin.end(JSON.stringify(input));
      });
      return entry.promise;
    },
    async stop(){stopping=true;const entry=current;if(entry){entry.child.kill();await Promise.allSettled([entry.promise]);}}
  };
}
