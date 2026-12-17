# Stops the Tally Connector (only the copy that lives in this folder).
$here = $PSScriptRoot
$node = [IO.Path]::GetFullPath((Join-Path $here 'runtime\node.exe'))
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.ExecutablePath -and ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq $node) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
