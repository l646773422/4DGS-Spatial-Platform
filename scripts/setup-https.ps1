$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskPython = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) { throw 'Bundled Python with cryptography was not found.' }
& $taskPython (Join-Path $taskRoot 'tools/build/setup-lan-tls.py')
if ($LASTEXITCODE -ne 0) { throw 'Certificate generation failed.' }
$taskIdentity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls (Join-Path $taskRoot '.tls') /inheritance:r /grant:r "${taskIdentity}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' | Out-Null
$taskConfig = Get-Content -LiteralPath (Join-Path $taskRoot 'ar/setup/certificate.json') -Raw | ConvertFrom-Json
if (-not (Test-Path "Cert:\CurrentUser\Root\$($taskConfig.thumbprintSHA1)")) {
    Import-Certificate -FilePath (Join-Path $taskRoot 'ar/setup/root-ca.cer') -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
}
if (Test-Path -LiteralPath (Join-Path $taskRoot 'server-process.json')) { & (Join-Path $taskRoot 'stop-lan.ps1') }
& (Join-Path $taskRoot 'start-lan.ps1')
