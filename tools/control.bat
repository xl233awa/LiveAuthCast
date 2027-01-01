@echo off
setlocal
cd /d "%~dp0.."
if not exist "tmp" mkdir "tmp"
set "csc=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%csc%" set "csc=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%csc%" (
  echo [LiveAuthCast] Windows .NET Framework 4.x compiler not found.
  exit /b 1
)
rem mkdir is atomic: only one invocation may compile or control this installation.
set "lock=tmp\control-busy"
:waitlock
mkdir "%lock%" 2>nul
if errorlevel 1 (
  ping -n 2 127.0.0.1 >nul
  goto waitlock
)
if not exist "tmp\DeviceMonitor.exe" (
  "%csc%" /nologo /optimize+ /target:winexe /out:tmp\DeviceMonitor.exe tools\DeviceMonitor.cs
  if errorlevel 1 echo [LiveAuthCast] Device metrics unavailable: could not compile DeviceMonitor.
)
set /a helperId=1
if exist "tmp\control-sequence.txt" set /p helperId=<"tmp\control-sequence.txt"
set /a helperId+=1
>"tmp\control-sequence.txt" echo %helperId%
set "helper=tmp\LiveCastControl.%helperId%.exe"
set "compileAttempt=0"
:compile
"%csc%" /nologo /optimize+ /target:exe /out:"%helper%" tools\ServiceControl.cs
if not errorlevel 1 goto compiled
ping -n 2 127.0.0.1 >nul
del /q "%helper%" >nul 2>nul
set /a compileAttempt+=1
if %compileAttempt% LSS 10 goto compile
rmdir /s /q "%lock%" 2>nul
exit /b 1
:compiled
set "attempt=0"
:runhelper
"%helper%" "%~1" "%csc%"
set "result=%errorlevel%"
if not "%result%"=="3" goto cleanup
set /a attempt+=1
if %attempt% GEQ 10 (
  echo [LiveAuthCast] Another start or stop is still in progress.
  set "result=1"
  goto cleanup
)
ping -n 2 127.0.0.1 >nul
goto runhelper
:cleanup
del /q "%helper%" >nul 2>nul
rmdir /s /q "%lock%" 2>nul
exit /b %result%
