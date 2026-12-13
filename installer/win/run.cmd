@echo off
cd /d "%~dp0app"
if not exist "%~dp0logs" mkdir "%~dp0logs"
rem keep the log from growing for ever
for %%F in ("%~dp0logs\app.log") do if exist "%%~F" if %%~zF GTR 5000000 move /y "%%~F" "%~dp0logs\app.old.log" >nul
"%~dp0runtime\node.exe" scripts\run-all.js >> "%~dp0logs\app.log" 2>&1
