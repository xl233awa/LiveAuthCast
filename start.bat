@echo off
setlocal
cd /d "%~dp0"
if not exist "bin\livecast.exe" (
  echo [LiveAuthCast] missing bin\livecast.exe
  pause
  exit /b 1
)
echo [LiveAuthCast] starting...
start "" /min "bin\livecast.exe"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8080/admin"
endlocal
