Option Explicit
Dim shell, fs, root, script, code
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
root = fs.GetParentFolderName(WScript.ScriptFullName)
script = "start.ps1"
If WScript.Arguments.Count > 0 Then
    If WScript.Arguments(0) = "stop" Then script = "stop.ps1"
End If
shell.CurrentDirectory = root
code = shell.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & root & "\" & script & """", 0, True)
If code <> 0 Then MsgBox ChrW(25805) & ChrW(20316) & ChrW(26410) & ChrW(23436) & ChrW(25104) & ChrW(12290) & ChrW(35831) & ChrW(36816) & ChrW(34892) & ChrW(23433) & ChrW(35013) & ChrW(30446) & ChrW(24405) & ChrW(20013) & ChrW(30340) & ChrW(21551) & ChrW(21160) & ChrW(25110) & ChrW(36864) & ChrW(20986) & ChrW(21629) & ChrW(20196) & ChrW(65292) & ChrW(26597) & ChrW(30475) & ChrW(35814) & ChrW(32454) & ChrW(20449) & ChrW(24687) & ChrW(12290), 48, ChrW(22270) & ChrW(29255) & ChrW(21019) & ChrW(20316)
