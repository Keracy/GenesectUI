@echo off
setlocal
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
Backend\python_embeded\python.exe -B -X utf8 installer\release.py %*
set "code=%errorlevel%"
if "%~1"=="" pause
exit /b %code%
