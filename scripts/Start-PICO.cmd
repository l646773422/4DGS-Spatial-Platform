@echo off
call "%~dp0Start-Lumina.cmd" --pico %*
exit /b %errorlevel%
