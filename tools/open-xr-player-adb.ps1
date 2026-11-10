param([string]$Device, [switch]$Wireless, [int]$Port=18765)
$ErrorActionPreference='Stop'
if($Port -lt 1 -or $Port -gt 65535){throw 'Use a valid TCP port.'}
$xrRoot=Split-Path -Parent $PSScriptRoot
$xrAdb=(Get-Command adb -ErrorAction Stop).Source
if($Device -match '^\d+\.\d+\.\d+\.\d+:\d+$'){
    & $xrAdb connect $Device
}
$xrDevices=@(& $xrAdb devices | ForEach-Object {if($_ -match '^([\w.:-]+)\s+device(?:\s|$)'){$Matches[1]}})
if($Device){if($Device -notin $xrDevices){throw 'Requested device is not online/authorized.'};$xrTarget=$Device}
elseif($xrDevices.Count -eq 1){$xrTarget=$xrDevices[0]}
else{throw 'Specify -Device <serial or ip:port> when zero/multiple devices are online.'}
if($Wireless -and $xrTarget -notmatch '^\d+\.\d+\.\d+\.\d+:\d+$'){
    $xrAddress=((& $xrAdb -s $xrTarget shell ip -f inet addr show wlan0) -join "`n")
    if($xrAddress -notmatch '\binet\s+(\d+\.\d+\.\d+\.\d+)/'){throw 'The headset needs a Wi-Fi IPv4 address.'}
    $xrWifiTarget=$Matches[1]+':5555'
    & $xrAdb -s $xrTarget tcpip 5555
    if($LASTEXITCODE -ne 0){throw 'Could not enable wireless adb.'}
    Start-Sleep -Seconds 1
    & $xrAdb connect $xrWifiTarget
    $xrTarget=$xrWifiTarget
}
& $xrAdb -s $xrTarget get-state
if($LASTEXITCODE -ne 0){throw 'ADB device is not ready.'}
$xrPython=(Get-Command python -ErrorAction Stop).Source
try{$xrHealth=Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2}catch{$xrHealth=$null}
if(-not $xrHealth){
    $xrOut=Join-Path $xrRoot 'test-results\xr-player';New-Item -ItemType Directory -Path $xrOut -Force | Out-Null
    $xrServer=Join-Path $xrRoot 'tools\serve-xr-player.py'
    $xrProc=Start-Process -FilePath $xrPython -ArgumentList @('-u',('"'+$xrServer+'"'),'--port',[string]$Port) -WorkingDirectory $xrRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $xrOut 'server.log') -RedirectStandardError (Join-Path $xrOut 'server-error.log') -PassThru
    @{Pid=$xrProc.Id;Program=$xrPython;StartedUtcTicks=[string]$xrProc.StartTime.ToUniversalTime().Ticks} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $xrOut 'server-process.json')
    for($xrAttempt=0;$xrAttempt -lt 10;$xrAttempt++){
        Start-Sleep -Milliseconds 200
        try{$xrHealth=Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 1;break}catch{}
    }
}
if($xrHealth.service -ne 'luca4d-lan'){throw 'Unexpected or unavailable loopback server. No existing process was stopped.'}
& $xrAdb -s $xrTarget reverse "tcp:$Port" "tcp:$Port"
if($LASTEXITCODE -ne 0){throw 'Could not establish adb reverse.'}
$xrUrl="http://localhost:$Port/ar/xr/"
Write-Output "Device: $xrTarget"
Write-Output "Player: $xrUrl"
& $xrAdb -s $xrTarget shell am start -a android.intent.action.VIEW -d $xrUrl
if($LASTEXITCODE -ne 0){throw 'Open the player URL in the headset browser manually.'}
Write-Output 'Wireless adb is ready when the device above is an IP:port. Keep both devices on the same LAN.'
