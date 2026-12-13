$here = $PSScriptRoot
if (-not (Test-Path (Join-Path $here 'stop.ps1')) -or -not (Test-Path (Join-Path $here 'runtime\node.exe'))) { Write-Host '  This does not look like the Tally Dashboard folder. Nothing was changed.'; exit 1 }
Write-Host ''
Write-Host '  This removes Tally Dashboard from this computer.'
Write-Host "  Your saved data stays in: $here\data"
Write-Host '  (delete that folder yourself if you no longer need it)'
Write-Host ''
$answer = Read-Host '  Type Y and press Enter to continue'
if ($answer -notmatch '^[Yy]') { Write-Host '  Nothing was changed.'; exit 0 }

& (Join-Path $here 'stop.ps1')
foreach ($folder in 'Desktop', 'Startup') {
  $link = Join-Path ([Environment]::GetFolderPath($folder)) 'Tally Dashboard.lnk'
  if (Test-Path $link) { Remove-Item $link -Force }
}
foreach ($name in 'app', 'runtime') {
  $dir = Join-Path $here $name
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
}
Write-Host ''
Write-Host '  Tally Dashboard was removed. Your data was kept.'
