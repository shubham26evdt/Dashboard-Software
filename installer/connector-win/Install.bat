@echo off
setlocal EnableExtensions
title Tally Connector - Setup
cd /d "%~dp0"
if not defined TC_DIR set "TC_DIR=%LOCALAPPDATA%\TallyConnector"

echo.
echo   ==============================================
echo     Tally Connector - Setup
echo   ==============================================
echo.
echo   It will be installed in:
echo     %TC_DIR%
echo.

rem An older copy that is running has to stop first.
if exist "%TC_DIR%\stop.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "%TC_DIR%\stop.ps1" >nul 2>&1

echo   Copying files, please wait...
rem /MIR only touches app and runtime: the saved settings (data) and the log are not part of the package.
robocopy "%~dp0app" "%TC_DIR%\app" /MIR /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed
robocopy "%~dp0runtime" "%TC_DIR%\runtime" /MIR /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed
robocopy "%~dp0tools" "%TC_DIR%" /E /NFL /NDL /NJH /NJS /NP >nul
if %errorlevel% GEQ 8 goto :failed

"%TC_DIR%\runtime\node.exe" "%TC_DIR%\app\setup.js"
if errorlevel 1 goto :failed

echo.
echo   You can close this window.
if not defined TC_NONINTERACTIVE pause
exit /b 0

:failed
echo.
echo   Setup could not finish. Please send a photo of this window to whoever gave you the setup.
echo   More details may be in:  %TC_DIR%\logs\app.log
if not defined TC_NONINTERACTIVE pause
exit /b 1
