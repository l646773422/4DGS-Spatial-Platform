@echo off
call "%~dp0Start-Lumina.cmd" --premiere %*
exit /b %errorlevel%
