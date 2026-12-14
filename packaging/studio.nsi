; -*- coding: utf-8 -*-
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include x64.nsh
!include WinVer.nsh
!include nsDialogs.nsh
Name "小谢家图片创作"
OutFile "${OUTPUT}"
InstallDir "E:\Apps\CreationStudioReview"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\XiaoxiejiaCreationStudio" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
VIProductVersion "1.12.10.0"
VIAddVersionKey /LANG=2052 "ProductName" "小谢家图片创作"
VIAddVersionKey /LANG=2052 "FileDescription" "小谢家图片创作离线安装包"
VIAddVersionKey /LANG=2052 "FileVersion" "1.12.10"
VIAddVersionKey /LANG=2052 "LegalCopyright" "小谢家"
Var DataHome
Var DataInput
Var Port
Var NoShortcuts
Var Dialog
Var Params
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\XiaoxiejiaCreationStudio"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "安装图片创作工作区及独立运行环境。$\r$\n$\r$\n安装后请在接口设置填写自己的 API。图片和记录保存于本机。$\r$\n$\r$\nWindows 10 / 11，64 位 x64。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom DataPage DataLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "安装完成。请打开桌面快捷方式，在接口设置中添加自己的 API。$\r$\n$\r$\n退出后台服务请使用开始菜单中的“退出图片创作”。"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "此安装包需要 64 位 Windows。"
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "此安装包需要 Windows 10 或更新版本。"
    Abort
  ${EndIf}
  SetShellVarContext current
  StrCpy $DataHome "E:\AIData\CreationStudioReviewInstalled"
  IfFileExists "E:\*.*" haveE noE
  noE:
    ${If} $INSTDIR == "E:\Apps\CreationStudioReview"
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\XiaoxiejiaCreationStudio"
    ${EndIf}
    StrCpy $DataHome "$LOCALAPPDATA\XiaoxiejiaCreationStudio"
    Goto pathsReady
  haveE:
    CreateDirectory "E:\Temp\CreationStudioReview"
  pathsReady:
  StrCpy $Port "4318"
  ${GetParameters} $Params
  ${GetOptions} $Params "/TESTISOLATED" $NoShortcuts
  ${IfNot} ${Errors}
    StrCpy $NoShortcuts "1"
  ${Else}
    StrCpy $NoShortcuts "0"
  ${EndIf}
  ClearErrors
  ${GetOptions} $Params "/DATA=" $0
  ${IfNot} ${Errors}
    StrCpy $DataHome $0
  ${EndIf}
  ClearErrors
  ${GetOptions} $Params "/PORT=" $0
  ${IfNot} ${Errors}
    StrCpy $Port $0
  ${EndIf}
FunctionEnd

Function DataPage
  !insertmacro MUI_HEADER_TEXT "图片与创作记录" "选择可写的数据目录。升级将保留原安装的目录设置。"
  nsDialogs::Create 1018
  Pop $Dialog
  ${NSD_CreateLabel} 0 0 100% 28u "图片、密钥和历史记录放在这里。卸载时保留。$\r$\n有 E 盘时优先使用 E 盘；程序目录与数据目录应分开。"
  Pop $0
  ${NSD_CreateDirRequest} 0 40u 82% 14u "$DataHome"
  Pop $DataInput
  ${NSD_CreateBrowseButton} 84% 39u 16% 16u "浏览…"
  Pop $0
  ${NSD_OnClick} $0 DataBrowse
  nsDialogs::Show
FunctionEnd
Function DataBrowse
  nsDialogs::SelectFolderDialog "选择数据目录" "$DataHome"
  Pop $0
  ${If} $0 != "error"
    ${NSD_SetText} $DataInput "$0"
  ${EndIf}
FunctionEnd
Function DataLeave
  ${NSD_GetText} $DataInput $DataHome
  ${If} $DataHome == ""
    MessageBox MB_ICONSTOP "请选择数据目录。"
    Abort
  ${EndIf}
FunctionEnd

Section "安装"
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\install.json" 0 copyFiles
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\stop.ps1" -Quiet'
    Pop $0
    Pop $1
    ${If} $0 != "0"
      MessageBox MB_ICONSTOP "原程序尚未安全退出。请等待生成任务结束，再运行安装包。$\r$\n$1" /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
  copyFiles:
  File /r "${STAGE}\*.*"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\packaging\configure-install.ps1" -DataHome "$DataHome" -Port $Port'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    MessageBox MB_ICONSTOP "目录配置失败，请检查目录权限后重新安装。$\r$\n$1" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} $NoShortcuts == "1"
    FileOpen $0 "$INSTDIR\isolated-install.flag" w
    FileClose $0
  ${Else}
    CreateDirectory "$SMPROGRAMS\小谢家图片创作"
    CreateShortcut "$DESKTOP\小谢家图片创作.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher.vbs"' "$INSTDIR\studio.ico"
    CreateShortcut "$SMPROGRAMS\小谢家图片创作\图片创作.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher.vbs"' "$INSTDIR\studio.ico"
    CreateShortcut "$SMPROGRAMS\小谢家图片创作\退出图片创作.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher.vbs" stop' "$INSTDIR\studio.ico"
    WriteRegStr HKCU "${REGKEY}" "DisplayName" "小谢家图片创作"
    WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "1.12.10"
    WriteRegStr HKCU "${REGKEY}" "Publisher" "小谢家"
    WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\studio.ico"
    WriteRegStr HKCU "${REGKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
    WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
    WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
  ${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\stop.ps1" -Quiet'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    MessageBox MB_ICONSTOP "无法安全退出。请等待任务结束后重试卸载。$\r$\n$1" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\isolated-install.flag" skipRegistry 0
    Delete "$DESKTOP\小谢家图片创作.lnk"
    Delete "$SMPROGRAMS\小谢家图片创作\图片创作.lnk"
    Delete "$SMPROGRAMS\小谢家图片创作\退出图片创作.lnk"
    RMDir "$SMPROGRAMS\小谢家图片创作"
    DeleteRegKey HKCU "${REGKEY}"
  skipRegistry:
  !include "${REMOVE_MANIFEST}"
  Delete "$INSTDIR\isolated-install.flag"
  Delete "$INSTDIR\Uninstall.exe"
  ; install.json and all user data are deliberately retained.
SectionEnd
