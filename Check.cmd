@echo off
setlocal
cd /d "%~dp0desktop" || exit /b 1
call env.cmd || exit /b 1
for %%T in (prettier tsc playwright-core pyright) do (
  if not exist "node_modules\.bin\%%T.cmd" (
    call npm.cmd ci --no-audit --no-fund || exit /b 1
  )
)
set "PYTHON=python.exe"
if exist "..\Backend\python_embeded\python.exe" set "PYTHON=..\Backend\python_embeded\python.exe"
set "RUFF=ruff.exe"
if exist ".tools\style\bin\ruff.exe" set "RUFF=.tools\style\bin\ruff.exe"
"%RUFF%" check --no-cache --select E9,F *.py tests genesect ..\installer ..\*.py || exit /b 1
"%RUFF%" format --no-cache --check --line-length 110 genesect_storage.py genesect_queue.py genesect_contracts.py genesect_diagnostics.py genesect_gallery.py || exit /b 1
call node_modules\.bin\pyright.cmd --pythonpath "%PYTHON%" --pythonversion 3.12 genesect_queue.py genesect_storage.py genesect_gallery.py genesect_diagnostics.py genesect_contracts.py || exit /b 1
call npm.cmd run format:check || exit /b 1
call npm.cmd run types || exit /b 1
call npm.cmd run assets || exit /b 1
"%PYTHON%" -B -X utf8 tests\unit.py desktop || exit /b 1
"%PYTHON%" -B -X utf8 tests\unit.py installer || exit /b 1
"%PYTHON%" -B -X utf8 tests\ui_host.py --dev || exit /b 1
"%PYTHON%" -B -X utf8 tests\ui_host.py || exit /b 1
cargo.exe check --locked --manifest-path src-tauri\Cargo.toml || exit /b 1
echo All checks passed.
