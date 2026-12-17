param(
    [Parameter(Mandatory)][string]$Serial,
    [Parameter(Mandatory)][string]$Bundle
)

$ErrorActionPreference = 'Stop'
python -X utf8 (Join-Path $PSScriptRoot 'deploy.py') --serial $Serial --bundle $Bundle
if ($LASTEXITCODE -ne 0) { throw 'PICO deployment failed' }
