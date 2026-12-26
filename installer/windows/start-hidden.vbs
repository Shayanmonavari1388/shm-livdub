' Starts the Sh.M LiveDub local engine without a console window.
' The control panel opens in its own app window; the engine keeps running in
' the background until the "Shut down engine" button is pressed.
Option Explicit
Dim shell, fso, here, node, cli
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
node = fso.BuildPath(here, "node\node.exe")
cli = fso.BuildPath(here, "runtime\bin\livdub-runtime.js")
If Not fso.FileExists(node) Then
  MsgBox "The bundled Node.js is missing. Install Sh.M LiveDub again.", vbCritical, "Sh.M LiveDub"
  WScript.Quit 1
End If
shell.CurrentDirectory = here
shell.Run """" & node & """ """ & cli & """ serve --open --quiet", 0, False
