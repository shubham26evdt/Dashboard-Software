$here = $PSScriptRoot
if (-not (Test-Path (Join-Path $here 'stop.ps1')) -or -not (Test-Path (Join-Path $here 'runtime\node.exe'))) { Write-Host '  This does not look like the Tally Connector folder. Nothing was changed.'; exit 1 }
Write-Host ''
Write-Host '  This removes Tally Connector from this computer, with its saved settings'
Write-Host '  (the dashboard address and key). Nothing in TallyPrime or on the dashboard is touched.'
Write-Host ''
$answer = Read-Host '  Type Y and press Enter to continue'
if ($answer -notmatch '^[Yy]') { Write-Host '  Nothing was changed.'; exit 0 }

& (Join-Path $here 'stop.ps1')
foreach ($folder in 'Desktop', 'Programs', 'Startup') {
  $link = Join-Path ([Environment]::GetFolderPath($folder)) 'Tally Connector.lnk'
  if (Test-Path $link) { Remove-Item $link -Force }
}
foreach ($name in 'app', 'runtime', 'data', 'window') {
  $dir = Join-Path $here $name
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
}
Write-Host ''
Write-Host '  Tally Connector was removed. You can delete this folder now:'
Write-Host "  $here"
