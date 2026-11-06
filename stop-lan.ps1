$ErrorActionPreference = 'Stop'
$taskRecord = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'server-process.json') -Raw | ConvertFrom-Json
$taskProcess = Get-Process -Id $taskRecord.Pid -ErrorAction SilentlyContinue
if (-not $taskProcess) { Write-Output '4DGS LAN server is already stopped.'; exit 0 }
if ($taskProcess.Path -ne $taskRecord.Program -or [string]$taskProcess.StartTime.ToUniversalTime().Ticks -ne $taskRecord.StartedUtcTicks) {
    throw 'The recorded process no longer matches the LAN server; refusing to stop another process.'
}
Stop-Process -Id $taskProcess.Id
Write-Output 'Stopped the 4DGS LAN server.'
