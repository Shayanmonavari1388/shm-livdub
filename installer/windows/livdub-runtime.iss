; Sh.M LiveDub Local Engine - Inno Setup 6 installer script.
; Do not run ISCC on this file directly: run build-setup.bat.
; It downloads Node.js, copies the runtime into staging\ and passes AppVersion.

#ifndef AppVersion
  #define AppVersion "1.4.0"
#endif

#define AppName "Sh.M LiveDub Local Engine"
#define AppPublisher "Shayan Monavari"
#define AppURL "https://shayanmonavari.ir/"
#define Staging "staging"

[Setup]
AppId={{8F3C1B7E-5A64-4C1D-9B0E-2F6D7A9C4E11}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
AppUpdatesURL={#AppURL}
VersionInfoVersion={#AppVersion}
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} setup
DefaultDirName={localappdata}\Programs\ShM LiveDub
DefaultGroupName=Sh.M LiveDub
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\..\dist
OutputBaseFilename=ShM-LiveDub-Setup-{#AppVersion}
SetupIconFile=..\icons\shm-livdub.ico
UninstallDisplayIcon={app}\shm-livdub.ico
UninstallDisplayName={#AppName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
LicenseFile=..\..\LICENSE

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"; Flags: checkedonce
Name: "autostart"; Description: "Start the engine when Windows starts"; GroupDescription: "Startup:"; Flags: checkedonce

[Files]
Source: "{#Staging}\node\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "{#Staging}\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "start-hidden.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\icons\shm-livdub.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Sh.M LiveDub - Local Engine"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-hidden.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\shm-livdub.ico"
Name: "{group}\Remove Sh.M LiveDub"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Sh.M LiveDub"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-hidden.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\shm-livdub.ico"; Tasks: desktopicon
Name: "{userstartup}\Sh.M LiveDub"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-hidden.vbs"""; WorkingDir: "{app}"; Tasks: autostart

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-hidden.vbs"""; Description: "Open the Sh.M LiveDub control panel"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Get-CimInstance Win32_Process | Where-Object {{ $_.Name -eq 'node.exe' -and $_.CommandLine -like '*livdub-runtime*' } | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"""; Flags: runhidden; RunOnceId: "StopLocalEngine"
