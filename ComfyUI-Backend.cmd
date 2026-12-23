@echo off
setlocal
title ComfyUI - AMD - 127.0.0.1:8188
cd /d "%~dp0Backend" || goto failed
curl.exe --noproxy "*" -fs -o NUL --max-time 3 http://127.0.0.1:8188/system_stats
if not errorlevel 1 (
  echo ComfyUI is already running on http://127.0.0.1:8188
  pause
  exit /b 0
)
echo Keep this window open. The editor runs independently.
".\python_embeded\python.exe" -s "ComfyUI\main.py" --windows-standalone-build --extra-model-paths-config ..\desktop\genesect_nodes.yaml --disable-auto-launch --listen 127.0.0.1 --port 8188 --offline --disable-metadata --cache-classic --disable-async-offload --disable-pinned-memory --reserve-vram 2
if not errorlevel 1 exit /b 0
:failed
echo ComfyUI stopped. Check the message above.
pause
