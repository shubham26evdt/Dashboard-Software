@echo off
echo Restarting the Tally Dashboard...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1"
start "" wscript.exe "%~dp0start-hidden.vbs"
echo Done. Give it a minute, then open the dashboard from the Desktop icon.
timeout /t 5 >nul
