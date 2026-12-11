@echo off
rem Sae-A Libro local runner for Windows. Real checks/setup live in scripts\windows\run.ps1
rem Usage: run.bat [start ^| check ^| desktop ^| stop ^| reset ^| help]   (default: start)
setlocal
cd /d "%~dp0"
chcp 65001 >nul
where powershell >/dev/null 2>nul
if errorlevel 1 (
  echo [X] Windows PowerShell 을 찾을 수 없습니다. Windows 10 이상에서 실행해 주세요.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\run.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo 종료 코드 %RC%. 위 메시지를 확인해 주세요.
  pause
)
exit /b %RC%
