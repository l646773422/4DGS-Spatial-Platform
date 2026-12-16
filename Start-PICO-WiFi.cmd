@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
where python >nul 2>nul
if errorlevel 1 (
  py -3 tools\stages\premiere_lan.py %*
) else (
  python tools\stages\premiere_lan.py %*
)
if errorlevel 1 pause
