@echo off
setlocal
title Genesect - Release build
cd /d "%~dp0" || exit /b 1
call env.cmd || exit /b 1
call npm.cmd run build || exit /b 1
if /I "%~1"=="--stage" exit /b 0
copy /Y "src-tauri\target\release\genesect.exe" "..\Genesect.exe" >nul || exit /b 1
echo Genesect.exe built successfully.
