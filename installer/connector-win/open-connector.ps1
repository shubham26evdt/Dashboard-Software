# Opens the Tally Connector's window, starting the connector first if it is not running.
# The window is a plain app window of Microsoft Edge (or Chrome), so nothing else has to be installed.
$here = $PSScriptRoot
$port = 47600
$config = Join-Path $here 'data\config.json'
if (Test-Path $config) {
  try { $saved = [int](Get-Content $config -Raw | ConvertFrom-Json).uiPort; if ($saved -gt 0) { $port = $saved } } catch { }
}
$url = "http://127.0.0.1:$port/"
function Up { try { (Invoke-WebRequest -UseBasicParsing $url -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
if (-not (Up)) {
  Start-Process wscript.exe -ArgumentList ('"{0}"' -f (Join-Path $here 'start-hidden.vbs'))
  for ($i = 0; $i -lt 30 -and -not (Up); $i++) { Start-Sleep -Seconds 1 }
}
$browser = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) {
  $profile = Join-Path $here 'window'
  Start-Process $browser -ArgumentList @("--app=$url", "--user-data-dir=`"$profile`"", '--window-size=1100,760', '--no-first-run')
} else {
  Start-Process $url
}
