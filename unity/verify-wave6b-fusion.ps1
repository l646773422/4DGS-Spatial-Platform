param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\wave6b-unity-fusion\pc",
    [int]$Port = 18776,
    [int]$Width = 1280,
    [int]$Height = 720
)

$ErrorActionPreference = "Stop"

if (-not $ExePath) {
    $ExePath = Join-Path $PSScriptRoot "LuminaPlayer\Builds\Windows\LuminaPlayer.exe"
}
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "LuminaPlayer.exe not found at $ExePath. Run .\unity\build-lumina.ps1 -Action pc first."
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$logPath = Join-Path $OutDir "Player_wave6b.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

$isolatedCwd = Join-Path $env:TEMP ("lumina-wave6b-e2e-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $isolatedCwd | Out-Null

$baseUrl = "http://127.0.0.1:$Port"
$failures = [System.Collections.Generic.List[string]]::new()
$stageMetrics = [System.Collections.Generic.List[object]]::new()

Add-Type -AssemblyName System.Drawing

function Assert-True([bool]$cond, [string]$msg) {
    if (-not $cond) {
        $failures.Add($msg)
        Write-Host "  [FAIL] $msg" -ForegroundColor Red
    } else {
        Write-Host "  [PASS] $msg" -ForegroundColor Green
    }
}

function Invoke-AutoGet([string]$path, [int]$timeoutSec = 15) {
    return Invoke-RestMethod -Uri ($baseUrl + $path) -Method Get -TimeoutSec $timeoutSec
}

function Invoke-AutoAction([hashtable]$payload, [int]$timeoutSec = 25) {
    $json = $payload | ConvertTo-Json -Compress -Depth 6
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    return Invoke-RestMethod -Uri ($baseUrl + "/action") -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec $timeoutSec
}

function Save-Shot([string]$fileName) {
    $full = Join-Path $OutDir $fileName
    $encoded = [Uri]::EscapeDataString($full)
    $res = Invoke-AutoGet ("/screenshot?format=json&path=" + $encoded) 20
    Assert-True ($res.ok -eq $true -and (Test-Path -LiteralPath $full)) "Captured $fileName ($($res.width)x$($res.height), $($res.bytes) B)"
    return $full
}

function Wait-Until([scriptblock]$predicate, [int]$timeoutMs = 15000, [int]$pollMs = 150) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        try {
            $r = & $predicate
            if ($r) { return $r }
        } catch { }
        Start-Sleep -Milliseconds $pollMs
    }
    return $null
}

function Measure-RgbRegionDiff([string]$pathA, [string]$pathB, [double]$x0, [double]$y0, [double]$x1, [double]$y1) {
    $bmpA = [System.Drawing.Bitmap]::FromFile($pathA)
    $bmpB = [System.Drawing.Bitmap]::FromFile($pathB)
    try {
        $ix0 = [int]($bmpA.Width * $x0); $ix1 = [int]($bmpA.Width * $x1)
        $iy0 = [int]($bmpA.Height * $y0); $iy1 = [int]($bmpA.Height * $y1)
        $sumRgb = 0.0; $maxRgb = 0.0; $sumR = 0.0; $sumG = 0.0; $sumB = 0.0; $n = 0; $changedPx = 0
        for ($y = $iy0; $y -lt $iy1; $y += 2) {
            for ($x = $ix0; $x -lt $ix1; $x += 2) {
                $ca = $bmpA.GetPixel($x, $y)
                $cb = $bmpB.GetPixel($x, $y)
                $dr = [Math]::Abs([double]$cb.R - [double]$ca.R)
                $dg = [Math]::Abs([double]$cb.G - [double]$ca.G)
                $db = [Math]::Abs([double]$cb.B - [double]$ca.B)
                $d = ($dr + $dg + $db) / 3.0
                $sumRgb += $d
                $sumR += ([double]$cb.R - [double]$ca.R)
                $sumG += ([double]$cb.G - [double]$ca.G)
                $sumB += ([double]$cb.B - [double]$ca.B)
                if ($d -gt $maxRgb) { $maxRgb = $d }
                if ($d -ge 5.0) { $changedPx++ }
                $n++
            }
        }
        $denom = [Math]::Max(1, $n)
        return [ordered]@{
            meanRgbDiff = [Math]::Round($sumRgb / $denom, 2)
            maxRgbDiff  = [Math]::Round($maxRgb, 1)
            changedPct  = [Math]::Round(100.0 * $changedPx / $denom, 2)
            signedDR    = [Math]::Round($sumR / $denom, 2)
            signedDG    = [Math]::Round($sumG / $denom, 2)
            signedDB    = [Math]::Round($sumB / $denom, 2)
        }
    } finally {
        $bmpA.Dispose()
        $bmpB.Dispose()
    }
}

Write-Host "=== Wave 6B Unity Phase 2 Real-Time Fusion PC E2E & 3-Mode Visual Audit ===" -ForegroundColor Cyan
Write-Host "  Exe:    $ExePath"
Write-Host "  OutDir: $OutDir"

$argList = @(
    "--automation-port", $Port.ToString(),
    "--offline",
    "-screen-width", $Width.ToString(),
    "-screen-height", $Height.ToString(),
    "-screen-fullscreen", "0",
    "-logFile", "`"$logPath`""
)

$proc = Start-Process -FilePath $ExePath -ArgumentList $argList -WorkingDirectory $isolatedCwd -PassThru
$telemetrySummary = [ordered]@{}

try {
    $lobby = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8 -and $st.allCoversLoaded) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $lobby) "Offline Cinema Lobby booted cleanly (shows=$($lobby.shows.Count))"

    Write-Host "`n[1] 7-Row QualitySettingsPanel (3-Tier Fusion Mode + Bottom Legacy Ray Debug)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $false } | Out-Null
    Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $true } | Out-Null
    Start-Sleep -Milliseconds 350
    Save-Shot "00_quality_panel_3tier_fusion.png" | Out-Null
    Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $false } | Out-Null

    Write-Host "`n[2] Quality Preset Linkage & Zero-Cost Off Telemetry (Yangshuo Karst)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $ysLive = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $ysLive) "Yangshuo Karst live with 4DGS actor (splats=$($ysLive.splatCount))"

    # Verify Low preset: Eco RG16F + lightweight 9-SH ON + Rim OFF
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "low" } | Out-Null
    Start-Sleep -Milliseconds 300
    $stLow = Invoke-AutoGet "/state" 5
    Assert-True ($stLow.fusionMode -eq "phase2" -and $stLow.sh9Active -eq $true -and $stLow.rimActive -eq $false -and $stLow.shadowVolumeMode -eq "rg16f" -and $stLow.shadowEffectiveTier -eq "eco") "Low preset: Eco RG16F + 9-SH ON + Rim OFF (vram=$($stLow.shadowVramBytes) B)"
    $telemetrySummary["low"] = @{ fusionMode = $stLow.fusionMode; sh9Active = $stLow.sh9Active; rimActive = $stLow.rimActive; shadowVolumeMode = $stLow.shadowVolumeMode; shadowVramBytes = $stLow.shadowVramBytes }

    # Verify Balanced preset: 256^2 RG16F + ribbon curve + 9-SH ON + light Rim ON
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Start-Sleep -Milliseconds 300
    $stBal = Invoke-AutoGet "/state" 5
    Assert-True ($stBal.fusionMode -eq "phase2" -and $stBal.sh9Active -eq $true -and $stBal.rimActive -eq $true -and $stBal.ribbonSoftCurveActive -eq $true -and $stBal.shadowVolumeMode -eq "rg16f" -and $stBal.shadowSunMapSize -eq 256) "Balanced preset: 256^2 RG16F + RibbonSoft + 9-SH + Light Rim (vram=$($stBal.shadowVramBytes) B)"
    $telemetrySummary["balanced"] = @{ fusionMode = $stBal.fusionMode; sh9Active = $stBal.sh9Active; rimActive = $stBal.rimActive; ribbonSoftCurveActive = $stBal.ribbonSoftCurveActive; shadowVolumeMode = $stBal.shadowVolumeMode; shadowVramBytes = $stBal.shadowVramBytes }

    # Verify High preset (PC): 512^2 RGBA16F Beer-Lambert+VSM + full 9-SH + Rim
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $false } | Out-Null
    Start-Sleep -Milliseconds 300
    $stHigh = Invoke-AutoGet "/state" 5
    Assert-True ($stHigh.fusionMode -eq "phase2" -and $stHigh.sh9Active -eq $true -and $stHigh.rimActive -eq $true -and $stHigh.shadowVolumeMode -eq "rgba16f_vsm" -and $stHigh.shadowSunMapSize -eq 512) "High PC preset: 512^2 RGBA16F VSM + full 9-SH + Rim (vram=$($stHigh.shadowVramBytes) B)"
    $telemetrySummary["high_pc"] = @{ fusionMode = $stHigh.fusionMode; sh9Active = $stHigh.sh9Active; rimActive = $stHigh.rimActive; shadowVolumeMode = $stHigh.shadowVolumeMode; shadowVramBytes = $stHigh.shadowVramBytes }

    # Verify set_fusion_mode=off -> strictly 0 B VRAM, shadowPassActive=false, sh9Active=false, rimActive=false
    Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "off" } | Out-Null
    Start-Sleep -Milliseconds 350
    $stOff = Invoke-AutoGet "/state" 5
    Assert-True ($stOff.fusionMode -eq "off" -and $stOff.actorFusion -eq $false -and $stOff.sh9Active -eq $false -and $stOff.rimActive -eq $false -and $stOff.shadowPassActive -eq $false -and $stOff.shadowVramBytes -eq 0) "Off mode strictly zero-cost: shadowPassActive=false, shadowVramBytes=0, sh9Active=false, rimActive=false"
    $telemetrySummary["off"] = @{ fusionMode = $stOff.fusionMode; shadowPassActive = $stOff.shadowPassActive; shadowVramBytes = $stOff.shadowVramBytes; sh9Active = $stOff.sh9Active; rimActive = $stOff.rimActive }

    # Verify set_fusion_mode=phase1 -> RG16F shadow ON, SH9/Rim OFF
    Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "phase1" } | Out-Null
    Start-Sleep -Milliseconds 350
    $stP1 = Invoke-AutoGet "/state" 5
    Assert-True ($stP1.fusionMode -eq "phase1" -and $stP1.actorFusion -eq $true -and $stP1.sh9Active -eq $false -and $stP1.rimActive -eq $false -and $stP1.shadowVolumeMode -eq "rg16f" -and $stP1.shadowPassActive -eq $true) "Phase 1 mode: RG16F shadow ON, SH9/Rim OFF (vram=$($stP1.shadowVramBytes) B)"
    $telemetrySummary["phase1"] = @{ fusionMode = $stP1.fusionMode; shadowPassActive = $stP1.shadowPassActive; shadowVolumeMode = $stP1.shadowVolumeMode; shadowVramBytes = $stP1.shadowVramBytes; sh9Active = $stP1.sh9Active; rimActive = $stP1.rimActive }

    # Restore High + Phase 1+2 for 6-stage 3-mode visual comparison
    Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "phase2" } | Out-Null
    Start-Sleep -Milliseconds 250

    $stageSpecs = @(
        @{
            id = "snowfield-sunrise"; prefix = "01_snowfield_sunrise"; frame = 133
            camPos = @(0.95, 1.55, -2.95); lookAt = @(0.0, 0.72, 0.0)
            actorBox = @(0.30, 0.12, 0.70, 0.78); groundBox = @(0.15, 0.50, 0.85, 0.94)
        },
        @{
            id = "yangshuo-karst"; prefix = "02_yangshuo_karst"; frame = 143
            camPos = @(-1.05, 1.65, -2.85); lookAt = @(-0.10, 0.70, 0.10)
            actorBox = @(0.30, 0.12, 0.70, 0.78); groundBox = @(0.15, 0.50, 0.85, 0.94)
        },
        @{
            id = "coastal-retreat"; prefix = "03_coastal_retreat"; frame = 90
            camPos = @(-1.15, 1.72, -3.45); lookAt = @(0.0, 0.58, -1.15)
            actorBox = @(0.30, 0.12, 0.70, 0.76); groundBox = @(0.18, 0.48, 0.82, 0.94)
        },
        @{
            id = "seychelles-beach"; prefix = "04_seychelles_beach"; frame = 120
            camPos = @(-0.95, 1.62, -2.75); lookAt = @(-0.10, 0.68, 0.10)
            actorBox = @(0.30, 0.12, 0.70, 0.78); groundBox = @(0.15, 0.50, 0.85, 0.94)
        },
        @{
            id = "heidu-mountain"; prefix = "05_heidu_mountain"; frame = 133
            camPos = @(-0.95, 1.60, -2.80); lookAt = @(-0.08, 0.70, 0.08)
            actorBox = @(0.30, 0.12, 0.70, 0.78); groundBox = @(0.15, 0.50, 0.85, 0.94)
        },
        @{
            id = "basketball-arena"; prefix = "06_basketball_arena"; frame = 133
            camPos = @(-1.00, 1.60, -2.85); lookAt = @(0.0, 0.70, 0.0)
            actorBox = @(0.30, 0.12, 0.70, 0.78); groundBox = @(0.15, 0.50, 0.85, 0.94)
        }
    )

    foreach ($sp in $stageSpecs) {
        Write-Host "`n[Stage] $($sp.id) — 3-Mode Capture (Off / Phase 1 / Phase 1+2)" -ForegroundColor Yellow
        Invoke-AutoAction @{ action = "switch_stage"; stageId = $sp.id; autoStart = $true } | Out-Null
        Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
        $ready = Wait-Until {
            $st = Invoke-AutoGet "/state" 5
            if (-not $st.inOpening -and $st.currentStageId -eq $sp.id -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 20000) { return $st }
            return $null
        } 15000 150
        Assert-True ($null -ne $ready) "Stage '$($sp.id)' ready (splats=$($ready.splatCount))"

        Invoke-AutoAction @{ action = "seek_frame"; frame = $sp.frame; pause = $true } | Out-Null
        Invoke-AutoAction @{ action = "set_camera"; pos = $sp.camPos; lookAt = $sp.lookAt } | Out-Null
        Start-Sleep -Milliseconds 350

        # Mode 0: Off
        Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "off" } | Out-Null
        Start-Sleep -Milliseconds 350
        $s0 = Invoke-AutoGet "/state" 5
        Assert-True ($s0.fusionMode -eq "off" -and $s0.shadowPassActive -eq $false -and $s0.shadowVramBytes -eq 0) "$($sp.id) Off: shadowPassActive=false, shadowVramBytes=0"
        $pOff = Save-Shot "$($sp.prefix)_01_off.png"

        # Mode 1: Phase 1
        Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "phase1" } | Out-Null
        Start-Sleep -Milliseconds 350
        $s1 = Invoke-AutoGet "/state" 5
        Assert-True ($s1.fusionMode -eq "phase1" -and $s1.shadowPassActive -eq $true -and $s1.sh9Active -eq $false -and $s1.rimActive -eq $false) "$($sp.id) Phase 1: shadowPassActive=true, SH9/Rim OFF"
        $pP1 = Save-Shot "$($sp.prefix)_02_phase1.png"

        # Mode 2: Phase 1+2 (High PC)
        Invoke-AutoAction @{ action = "set_fusion_mode"; fusionMode = "phase2" } | Out-Null
        Start-Sleep -Milliseconds 350
        $s2 = Invoke-AutoGet "/state" 5
        Assert-True ($s2.fusionMode -eq "phase2" -and $s2.shadowPassActive -eq $true -and $s2.sh9Active -eq $true -and $s2.rimActive -eq $true -and $s2.shadowVolumeMode -eq "rgba16f_vsm") "$($sp.id) Phase 1+2: SH9+Rim ON, RGBA16F VSM active (bidir=$($s2.bidirectionalShadowActive))"
        if ($sp.id -eq "seychelles-beach") {
            Assert-True ($s2.bidirectionalShadowActive -eq $true) "seychelles-beach bidirectional palm flipbook shadow active on actor"
        }
        $pP2 = Save-Shot "$($sp.prefix)_03_phase1and2.png"

        $gBox = $sp.groundBox
        $aBox = $sp.actorBox
        $diffP1vsOffGround = Measure-RgbRegionDiff $pOff $pP1 $gBox[0] $gBox[1] $gBox[2] $gBox[3]
        $diffP2vsP1Actor   = Measure-RgbRegionDiff $pP1 $pP2 $aBox[0] $aBox[1] $aBox[2] $aBox[3]
        $diffP2vsOffFull   = Measure-RgbRegionDiff $pOff $pP2 0.15 0.10 0.85 0.94

        Assert-True ($diffP1vsOffGround.maxRgbDiff -ge 6.0) "$($sp.id) Phase1 vs Off ground shadow/bounce visible (max=$($diffP1vsOffGround.maxRgbDiff), mean=$($diffP1vsOffGround.meanRgbDiff), changed=$($diffP1vsOffGround.changedPct)%)"
        Assert-True ($diffP2vsP1Actor.maxRgbDiff -ge 8.0) "$($sp.id) Phase1+2 vs Phase1 actor SH9/Rim relighting visible (max=$($diffP2vsP1Actor.maxRgbDiff), mean=$($diffP2vsP1Actor.meanRgbDiff), changed=$($diffP2vsP1Actor.changedPct)%, dRGB=($($diffP2vsP1Actor.signedDR),$($diffP2vsP1Actor.signedDG),$($diffP2vsP1Actor.signedDB)))"

        $stageMetrics.Add([ordered]@{
            stageId = $sp.id
            frame = $sp.frame
            bidirectionalShadowActive = $s2.bidirectionalShadowActive
            shadowVramBytesP1 = $s1.shadowVramBytes
            shadowVramBytesP2 = $s2.shadowVramBytes
            p1VsOffGround = $diffP1vsOffGround
            p2VsP1Actor = $diffP2vsP1Actor
            p2VsOffFull = $diffP2vsOffFull
        })
    }

    # Restore Balanced defaults cleanly
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Start-Sleep -Milliseconds 250

    $finalSt = Invoke-AutoGet "/state" 5
    Assert-True ($finalSt.renderGraphErrorCount -eq 0) "Zero URP RenderGraph errors (count=$($finalSt.renderGraphErrorCount))"
    Assert-True ($finalSt.exceptionCount -eq 0) "Zero C# exceptions (count=$($finalSt.exceptionCount))"
    Assert-True ($finalSt.errorCount -eq 0) "Zero Unity errors (count=$($finalSt.errorCount), recent=$($finalSt.recentErrors -join ' | '))"

    Invoke-AutoAction @{ action = "quit" } | Out-Null
    $proc.WaitForExit(8000) | Out-Null
}
finally {
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch { }
    }
    if (Test-Path -LiteralPath $isolatedCwd) {
        Remove-Item -Recurse -Force -LiteralPath $isolatedCwd -ErrorAction SilentlyContinue
    }
}

if (Test-Path -LiteralPath $logPath) {
    $logText = Get-Content -Raw -LiteralPath $logPath
    $hasShaderErr = $logText -match "Shader error in"
    $hasRgErr = $logText -match "render graph API|RenderGraphException"
    $hasExc = $logText -match "NullReferenceException|ArgumentException|InvalidOperationException"
    Assert-True (-not $hasShaderErr) "Player.log contains ZERO 'Shader error in' lines"
    Assert-True (-not $hasRgErr) "Player.log contains ZERO RenderGraph errors"
    Assert-True (-not $hasExc) "Player.log contains ZERO C# exceptions"
}

$metricsOut = [ordered]@{
    timestamp = (Get-Date).ToString("o")
    telemetry = $telemetrySummary
    stages = $stageMetrics
    failures = $failures
}
$metricsPath = Join-Path $OutDir "wave6b-metrics.json"
[System.IO.File]::WriteAllText($metricsPath, ($metricsOut | ConvertTo-Json -Depth 8), [System.Text.UTF8Encoding]::new($false))
Write-Host "`nMetrics saved to: $metricsPath" -ForegroundColor Cyan

Write-Host "`n=== Wave 6B PC E2E Summary ===" -ForegroundColor Cyan
Write-Host "  Failures: $($failures.Count)"
if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
Write-Host "  ALL WAVE 6B PHASE 2 FUSION ASSERTIONS PASSED!" -ForegroundColor Green
exit 0
