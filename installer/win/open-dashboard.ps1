# Opens the dashboard in the browser, starting it first if it is not running.
$here = $PSScriptRoot
$port = 4000
$envFile = Join-Path $here 'app\.env'
if (Test-Path $envFile) {
  $m = Select-String -Path $envFile -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
  if ($m) { $port = [int]$m.Matches[0].Groups[1].Value }
}
function Up { try { (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/api/health" -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
if (-not (Up)) {
  Start-Process wscript.exe -ArgumentList ('"{0}"' -f (Join-Path $here 'start-hidden.vbs'))
  for ($i = 0; $i -lt 60 -and -not (Up); $i++) { Start-Sleep -Seconds 2 }
}
Start-Process "http://localhost:$port"
