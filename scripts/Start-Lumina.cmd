@echo off
setlocal
if exist "%~dp0review.py" (
  cd /d "%~dp0"
  set "APP=review.py"
) else (
  cd /d "%~dp0.."
  set "APP=tools\stages\review.py"
)
set "PYTHONUTF8=1"
where python >nul 2>nul
if errorlevel 1 (
  py -3 "%APP%" %*
) else (
  python "%APP%" %*
)
if errorlevel 1 (
  echo Review could not start. Check the message above, Python 3.10+, and ADB for USB mode.
  pause
  exit /b 1
)
