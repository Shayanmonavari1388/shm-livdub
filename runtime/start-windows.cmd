@echo off
rem Sh.M LiveDub Local Runtime - Windows starter.
rem Opens the control panel in an app window. The panel installs what this
rem computer needs, so there is nothing to type here.
chcp 65001 >nul
title Sh.M LiveDub - Local Engine
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
node bin\livdub-runtime.js serve --open
echo.
echo The engine stopped. You can close this window.
pause
