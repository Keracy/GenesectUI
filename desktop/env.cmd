@echo off
if exist "%~dp0.tools\rust\bin\cargo.exe" (
  set "PATH=%~dp0.tools\rust\bin;%PATH%"
  set "CARGO_HOME=%~dp0.tools\cargo"
  set "CARGO_NET_OFFLINE=true"
)
where cargo.exe >nul || exit /b 1
where node.exe >nul || exit /b 1
if not exist "%~dp0node_modules\.bin\tauri.cmd" call npm.cmd ci --no-audit --no-fund
if errorlevel 1 exit /b 1
exit /b 0
