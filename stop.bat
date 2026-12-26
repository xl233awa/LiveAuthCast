@echo off
setlocal
cd /d "%~dp0"
echo [LiveAuthCast] stopping...
taskkill /IM livecast.exe /F >nul 2>nul
taskkill /IM rtmp_gateway.exe /F >nul 2>nul
echo [LiveAuthCast] stopped
endlocal
