@echo off
setlocal EnableExtensions
title Tally Dashboard - Setup
cd /d "%~dp0"
if not defined TD_DIR set "TD_DIR=%LOCALAPPDATA%\TallyDashboard"

echo.
echo   ==============================================
echo     Tally Dashboard - Setup
echo   ==============================================
echo.
echo   It will be installed in:
echo     %TD_DIR%
echo.

rem An older copy that is running has to stop first.
if exist "%TD_DIR%\stop.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "%TD_DIR%\stop.ps1" >nul 2>&1

echo   Copying files, please wait...
robocopy "%~dp0app" "%TD_DIR%\app" /MIR /XF .env /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed
robocopy "%~dp0runtime" "%TD_DIR%\runtime" /MIR /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed
robocopy "%~dp0tools" "%TD_DIR%" /E /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed

"%TD_DIR%\runtime\node.exe" "%TD_DIR%\app\scripts\setup.js"
if errorlevel 1 goto :failed

echo.
echo   You can close this window.
if not defined TD_NONINTERACTIVE pause
exit /b 0

:failed
echo.
echo   Setup could not finish. Please send a photo of this window to whoever gave you the setup.
echo   More details may be in:  %TD_DIR%\logs\app.log
if not defined TD_NONINTERACTIVE pause
exit /b 1
