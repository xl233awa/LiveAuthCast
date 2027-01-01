@echo off
setlocal
cd /d "%~dp0"
call "tools\control.bat" stop
if errorlevel 1 exit /b 1
endlocal
