@echo off
setlocal
cd /d "%~dp0"
if not exist "bin\livecast.exe" (
  echo [LiveAuthCast] missing bin\livecast.exe
  pause
  exit /b 1
)
echo [LiveAuthCast] starting...
if not exist "tmp" mkdir "tmp"
if not exist "www\hls" mkdir "www\hls"
start "" /min "bin\livecast.exe"
set "csc=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%csc%" set "csc=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if exist "%csc%" (
  "%csc%" /nologo /optimize+ /target:winexe /out:tmp\DeviceMonitor.exe tools\DeviceMonitor.cs
  if not errorlevel 1 start "" "tmp\DeviceMonitor.exe"
)
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8080/admin"
endlocal
