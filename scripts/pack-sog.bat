@echo off
setlocal EnableExtensions EnableDelayedExpansion
if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pack-sog.ps1"
  set "EC=!errorlevel!"
  if not "%PACK_SOG_NO_PAUSE%"=="1" pause
  exit /b !EC!
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pack-sog.ps1" %*
set "EC=!errorlevel!"
set "CMDLINE=!cmdcmdline!"
if not "%PACK_SOG_NO_PAUSE%"=="1" (
  echo !CMDLINE!| find /i "/c" >nul
  if not errorlevel 1 pause
)
exit /b !EC!
