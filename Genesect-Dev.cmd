@echo off
setlocal
title Genesect - Development
cd /d "%~dp0desktop" || exit /b 1
call env.cmd || goto failed
call node_modules\.bin\tauri.cmd dev --no-dev-server %*
if not errorlevel 1 exit /b 0
:failed
echo Genesect Dev could not start. See the messages above.
if "%~1"=="" pause
exit /b 1
