@echo off
echo Restarting the Tally Connector...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1"
start "" wscript.exe "%~dp0start-hidden.vbs"
echo Done. Open "Tally Connector" from the Desktop icon.
timeout /t 4 >nul
