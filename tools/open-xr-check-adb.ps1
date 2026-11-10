param(
    [string]$Serial,
    [int]$HttpsPort = 8443
)
$ErrorActionPreference = 'Stop'
$probeRoot = Split-Path -Parent $PSScriptRoot
if ($HttpsPort -lt 1 -or $HttpsPort -gt 65535) { throw 'Use a valid HTTPS TCP port.' }
$probeAdb = (Get-Command adb -ErrorAction Stop).Source
$probeLines = @(& $probeAdb devices)
if ($LASTEXITCODE -ne 0) { throw 'ADB is unavailable. Check the USB connection and adb server.' }
$probeDevices = @($probeLines | ForEach-Object {
    if ($_ -match '^([\w.:-]+)\s+device(?:\s|$)') { $Matches[1] }
})
if ($Serial) {
    if ($Serial -notin $probeDevices) { throw 'The requested device is not authorized/online. Allow USB debugging in the headset.' }
    $probeSerial = $Serial
} elseif ($probeDevices.Count -eq 1) {
    $probeSerial = $probeDevices[0]
} elseif ($probeDevices.Count -gt 1) {
    throw 'Multiple devices are connected. Run this script with -Serial <PICO serial>.'
} else {
    throw 'No authorized device is online. Turn on the headset, connect USB and allow USB debugging.'
}
$probePython = (Get-Command python -ErrorAction Stop).Source
$probeCa = Join-Path $probeRoot '.tls\ca.pem'
if (-not (Test-Path -LiteralPath $probeCa)) { throw 'Project CA missing. Set up the LAN HTTPS certificate first.' }
$probeHealthRaw = & $probePython -c 'import ssl,sys,urllib.request; print(urllib.request.urlopen(sys.argv[1], context=ssl.create_default_context(cafile=sys.argv[2]), timeout=5).read().decode())' "https://localhost:$HttpsPort/health" $probeCa
if ($LASTEXITCODE -ne 0) { throw "Project HTTPS health check failed. Check the server and certificate on port $HttpsPort." }
$probeHealth = ($probeHealthRaw -join "`n") | ConvertFrom-Json
if ($probeHealth.service -ne 'luca4d-lan' -or $probeHealth.httpsPort -ne $HttpsPort) { throw 'The project server is not advertising the requested HTTPS port. Check start-lan.ps1 / serve.py.' }
& $probeAdb -s $probeSerial reverse "tcp:$HttpsPort" "tcp:$HttpsPort"
if ($LASTEXITCODE -ne 0) { throw "Could not reverse TCP port $HttpsPort." }
$probeUrl = "https://localhost:$HttpsPort/ar/xr-check/"
Write-Output "Device: $probeSerial"
Write-Output "WebXR probe: $probeUrl"
Write-Output "Public CA file if needed: $probeRoot\ar\setup\root-ca.cer"
& $probeAdb -s $probeSerial shell am start -a android.intent.action.VIEW -d $probeUrl
if ($LASTEXITCODE -ne 0) { throw 'Could not open the browser. Enter the probe URL in PICO Browser manually.' }
Write-Output 'Open this URL in PICO Browser. A trusted HTTPS certificate is required.'
