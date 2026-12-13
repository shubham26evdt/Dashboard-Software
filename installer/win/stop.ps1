# Stops the dashboard: asks it to shut down properly, and only forces it if it does not.
$here = $PSScriptRoot
$node = [IO.Path]::GetFullPath((Join-Path $here 'runtime\node.exe'))
function Running {
  @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -and ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq $node) })
}
if ((Running).Count -eq 0) { exit 0 }
New-Item -ItemType File -Force -Path (Join-Path $here 'stop.signal') | Out-Null
for ($i = 0; $i -lt 20 -and (Running).Count -gt 0; $i++) { Start-Sleep -Milliseconds 750 }
Running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-Item (Join-Path $here 'stop.signal') -Force -ErrorAction SilentlyContinue
