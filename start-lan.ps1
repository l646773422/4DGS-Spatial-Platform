param(
    [ValidateRange(1, 65535)][int]$Port = 8765,
    [ValidateRange(1, 65535)][int]$HttpsPort = 8443,
    [switch]$Loopback
)

$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
$healthUrl = "http://127.0.0.1:${Port}/health"

function Write-LocalShowEditorLink {
    $sessionPath = Join-Path $taskRoot 'test-results/editor-session.json'
    try {
        $editor = Get-Content -LiteralPath $sessionPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($editor.port -eq $Port -and $editor.url -cmatch "^http://127\.0\.0\.1:${Port}/ar/xr/editor/#token=[a-f0-9]{32}$" -and
            (Get-Process -Id $editor.pid -ErrorAction SilentlyContinue)) {
            Write-Output ('Local Show Editor: ' + $editor.url)
            return
        }
    } catch {}
    Write-Warning "No live editor session for this workspace. Check port $Port or choose a different -Port."
}

$taskPython = (Get-Command python -ErrorAction Stop).Source
$health = $null
try { $health = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2 } catch {}
if ($health.service -eq 'luca4d-lan') {
    Write-Output "4DGS LAN server is already running on port $Port."
    Write-LocalShowEditorLink
    exit 0
}

$taskArguments = @('-u', 'serve.py', '--port', "$Port", '--local-storage', '--editor-session-only')
if ($Loopback) {
    $taskArguments += @('--host', '127.0.0.1')
} else {
    $taskArguments += '--keep-awake'
}
if ((Test-Path -LiteralPath (Join-Path $taskRoot '.tls/server.pem')) -and (Test-Path -LiteralPath (Join-Path $taskRoot '.tls/server-key.pem'))) {
    if ($Port -eq $HttpsPort) { throw 'Choose different ports for HTTP and HTTPS.' }
    $taskArguments += @('--https-port', "$HttpsPort", '--cert', '.tls/server.pem', '--key', '.tls/server-key.pem')
}
$taskProcess = Start-Process -FilePath $taskPython -ArgumentList $taskArguments -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskRoot 'server.log') -RedirectStandardError (Join-Path $taskRoot 'server-error.log') -PassThru
$taskProcess.Id | Set-Content -LiteralPath (Join-Path $taskRoot 'server.pid')
@{Pid=$taskProcess.Id;Program=$taskPython;StartedUtcTicks=[string]$taskProcess.StartTime.ToUniversalTime().Ticks} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskRoot 'server-process.json')
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Milliseconds 150
    if ($taskProcess.HasExited) { throw 'The LAN server exited. See server-error.log for details.' }
    try { $health = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 1 } catch { continue }
    if ($health.service -eq 'luca4d-lan') { break }
}
if ($health.service -ne 'luca4d-lan') { throw "No 4DGS server on port $Port. See server-error.log for details." }
Get-Content -LiteralPath (Join-Path $taskRoot 'server.log')
Write-LocalShowEditorLink
