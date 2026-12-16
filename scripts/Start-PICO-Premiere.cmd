@echo off
call "%~dp0Start-Lumina.cmd" --premiere --pico %*
exit /b %errorlevel%
