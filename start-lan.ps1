$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
$taskPython = (Get-Command python -ErrorAction Stop).Source
try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/health' -TimeoutSec 2
    if ($health.service -eq 'luca4d-lan') {
        Write-Output '4DGS LAN server is already running on port 8765.'
        exit 0
    }
} catch {}
$taskArguments = @('-u', (Join-Path $taskRoot 'serve.py'), '--port', '8765','--keep-awake','--local-storage')
if ((Test-Path -LiteralPath (Join-Path $taskRoot '.tls/server.pem')) -and (Test-Path -LiteralPath (Join-Path $taskRoot '.tls/server-key.pem'))) {
    $taskArguments += @('--https-port','8443','--cert',(Join-Path $taskRoot '.tls/server.pem'),'--key',(Join-Path $taskRoot '.tls/server-key.pem'))
}
$taskProcess = Start-Process -FilePath $taskPython -ArgumentList $taskArguments -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskRoot 'server.log') -RedirectStandardError (Join-Path $taskRoot 'server-error.log') -PassThru
$taskProcess.Id | Set-Content -LiteralPath (Join-Path $taskRoot 'server.pid')
@{Pid=$taskProcess.Id;Program=$taskPython;StartedUtcTicks=[string]$taskProcess.StartTime.ToUniversalTime().Ticks} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskRoot 'server-process.json')
Start-Sleep -Milliseconds 800
$health = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/health' -TimeoutSec 5
if ($health.service -ne 'luca4d-lan') { throw 'Unexpected server on port 8765.' }
Get-Content -LiteralPath (Join-Path $taskRoot 'server.log')
