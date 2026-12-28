@echo off
setlocal EnableExtensions
chcp 65001 >nul
rem ============================================================
rem  Sh.M LiveDub - Windows setup builder (Inno Setup 6)
rem  Needs: Inno Setup 6 (ISCC.exe), curl or PowerShell, internet
rem  Output: dist\ShM-LiveDub-Setup-<version>.exe
rem ============================================================
set "HERE=%~dp0"
for %%I in ("%HERE%..\..") do set "ROOT=%%~fI"
set "STAGE=%HERE%staging"
set "CACHE=%ROOT%\build\cache"
set "NODE_VERSION=v26.15.1"

rem --- Node.js portable (downloaded once) ---
if not exist "%CACHE%" mkdir "%CACHE%"
set "NODE_ZIP=%CACHE%\node-%NODE_VERSION%-win-x64.zip"
if not exist "%NODE_ZIP%" (
  echo Downloading Node.js %NODE_VERSION% for Windows x64...
  curl -fL --retry 3 -o "%NODE_ZIP%" "https://nodejs.org/dist/%NODE_VERSION%/node-%NODE_VERSION%-win-x64.zip"
)
if not exist "%NODE_ZIP%" (
  echo.
  echo Could not download Node.js. Check the internet connection.
  echo Or download this file by hand and save it as:
  echo   %NODE_ZIP%
  echo   https://nodejs.org/dist/%NODE_VERSION%/node-%NODE_VERSION%-win-x64.zip
  goto :fail
)

rem --- app version from runtime\package.json ---
set "APP_VERSION="
for /f "usebackq delims=" %%V in (`powershell -NoProfile -Command "(Get-Content -Raw '%ROOT%\runtime\package.json' | ConvertFrom-Json).version"`) do set "APP_VERSION=%%V"
if not defined APP_VERSION set "APP_VERSION=1.4.8"
echo Building Sh.M LiveDub Local Engine %APP_VERSION%

rem --- clean staging ---
if exist "%STAGE%" rmdir /s /q "%STAGE%"
mkdir "%STAGE%\node" "%STAGE%\runtime"

echo Unpacking node.exe...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%NODE_ZIP%' -DestinationPath '%STAGE%\unpack' -Force"
if errorlevel 1 goto :fail
copy /y "%STAGE%\unpack\node-%NODE_VERSION%-win-x64\node.exe" "%STAGE%\node\node.exe" >nul
if errorlevel 1 goto :fail
rmdir /s /q "%STAGE%\unpack"

echo Copying the runtime...
if not exist "%ROOT%\runtime\node_modules" (
  echo Runtime dependencies are missing. Run: npm ci --prefix runtime
  goto :fail
)
xcopy "%ROOT%\runtime\bin" "%STAGE%\runtime\bin" /E /I /Y /Q >nul
xcopy "%ROOT%\runtime\src" "%STAGE%\runtime\src" /E /I /Y /Q >nul
xcopy "%ROOT%\runtime\ui" "%STAGE%\runtime\ui" /E /I /Y /Q >nul
xcopy "%ROOT%\runtime\node_modules" "%STAGE%\runtime\node_modules" /E /I /Y /Q >nul
xcopy "%ROOT%\runtime\native" "%STAGE%\runtime\native" /E /I /Y /Q >nul
if exist "%ROOT%\runtime\native-bin" xcopy "%ROOT%\runtime\native-bin" "%STAGE%\runtime\native-bin" /E /I /Y /Q >nul
copy /y "%ROOT%\runtime\package.json" "%STAGE%\runtime\package.json" >nul
copy /y "%ROOT%\runtime\package-lock.json" "%STAGE%\runtime\package-lock.json" >nul
copy /y "%ROOT%\runtime\start-windows.cmd" "%STAGE%\runtime\start-windows.cmd" >nul
"%STAGE%\node\node.exe" "%ROOT%\tools\restore-icons.mjs"

rem --- native launcher: real .exe identity, icon and AppUserModelID ---
set "CSC="
if exist "%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not defined CSC if exist "%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not defined CSC (
  echo C# compiler csc.exe was not found; cannot build ShM-LiveDub.exe.
  goto :fail
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "(Get-Content -Raw '%HERE%launcher.cs').Replace('__VERSION__', '%APP_VERSION%') | Set-Content -Encoding UTF8 '%STAGE%\launcher.cs'"
"%CSC%" /nologo /target:winexe /platform:x64 /win32icon:"%ROOT%\installer\icons\shm-livdub.ico" /reference:System.Windows.Forms.dll /out:"%STAGE%\ShM-LiveDub.exe" "%STAGE%\launcher.cs"
if errorlevel 1 goto :fail
if not exist "%STAGE%\ShM-LiveDub.exe" goto :fail
if not exist "%STAGE%\node\node.exe" goto :fail
if not exist "%STAGE%\runtime\bin\livdub-runtime.js" goto :fail

rem --- locate Inno Setup 6 (ISCC.exe) ---
set "ISCC="
if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC for %%P in (ISCC.exe) do if not "%%~$PATH:P"=="" set "ISCC=%%~$PATH:P"
if not defined ISCC (
  echo.
  echo Inno Setup 6 was not found.
  echo Install it from https://jrsoftware.org/isdl.php and run this file again.
  goto :fail
)

echo Compiling the installer with "%ISCC%"...
"%ISCC%" /Qp /DAppVersion=%APP_VERSION% "%HERE%livdub-runtime.iss"
if errorlevel 1 goto :fail

echo.
echo Setup written to: %ROOT%\dist\ShM-LiveDub-Setup-%APP_VERSION%.exe
exit /b 0

:fail
echo.
echo Build failed.
exit /b 1
