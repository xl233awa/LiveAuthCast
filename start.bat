@echo off
setlocal
cd /d "%~dp0"
call "tools\control.bat" start
if errorlevel 1 (
  echo [LiveAuthCast] Startup failed. Check the message above.
  if /i not "%~1"=="--no-browser" pause
  exit /b 1
)
if /i not "%~1"=="--no-browser" start "" "http://127.0.0.1:8080/admin"
endlocal
exit /b 0
