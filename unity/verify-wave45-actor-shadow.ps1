param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\unity-wave45-actor-shadow",
    [int]$Port = 18775,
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
$logPath = Join-Path $OutDir "Player_wave45.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

$isolatedCwd = Join-Path $env:TEMP ("lumina-wave45-e2e-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $isolatedCwd | Out-Null

$baseUrl = "http://127.0.0.1:$Port"
$failures = [System.Collections.Generic.List[string]]::new()
$summaryRows = [System.Collections.Generic.List[object]]::new()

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

function Measure-RegionDiff([string]$pathA, [string]$pathB, [double]$x0, [double]$y0, [double]$x1, [double]$y1) {
    Add-Type -AssemblyName System.Drawing
    $bmpA = [System.Drawing.Bitmap]::FromFile($pathA)
    $bmpB = [System.Drawing.Bitmap]::FromFile($pathB)
    try {
        $ix0 = [int]($bmpA.Width * $x0); $ix1 = [int]($bmpA.Width * $x1)
        $iy0 = [int]($bmpA.Height * $y0); $iy1 = [int]($bmpA.Height * $y1)
        $sumDiff = 0.0; $maxDiff = 0.0; $n = 0; $changedPx = 0
        for ($y = $iy0; $y -lt $iy1; $y += 2) {
            for ($x = $ix0; $x -lt $ix1; $x += 2) {
                $ca = $bmpA.GetPixel($x, $y)
                $cb = $bmpB.GetPixel($x, $y)
                $la = 0.299 * $ca.R + 0.587 * $ca.G + 0.114 * $ca.B
                $lb = 0.299 * $cb.R + 0.587 * $cb.G + 0.114 * $cb.B
                $d = [Math]::Abs($lb - $la)
                $sumDiff += $d
                if ($d -gt $maxDiff) { $maxDiff = $d }
                if ($d -ge 8.0) { $changedPx++ }
                $n++
            }
        }
        return @{
            meanAbsDiff = [Math]::Round($sumDiff / [Math]::Max(1, $n), 2)
            maxAbsDiff  = [Math]::Round($maxDiff, 1)
            changedPct  = [Math]::Round(100.0 * $changedPx / [Math]::Max(1, $n), 2)
        }
    } finally {
        $bmpA.Dispose()
        $bmpB.Dispose()
    }
}

Write-Host "=== Wave 4.5 Dynamic 4DGS Soft Shadow System PC E2E & Visual Audit ===" -ForegroundColor Cyan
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

try {
    # 1. Boot Lobby & verify QualitySettingsPanel with new Dynamic Shadow row
    $lobby = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8 -and $st.allCoversLoaded) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $lobby) "Offline Cinema Lobby booted cleanly"

    Write-Host "`n[1] QualitySettingsPanel Dynamic Shadow Switch + Preset Tiers" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $true } | Out-Null
    Start-Sleep -Milliseconds 350
    Save-Shot "01_quality_panel_dynamic_shadow_switch.png" | Out-Null
    Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $false } | Out-Null

    # 2. Yangshuo Karst: Airborne Leap Top-Down (Boss Screenshot Angle!) — ON (High/Balanced) vs Eco vs OFF
    Write-Host "`n[2] Yangshuo Karst: Airborne Leap (f154) Top-Down & Grounded Contact Hardening (f133)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $ysLive = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $ysLive) "Yangshuo Karst live with 4DGS actor (splats=$($ysLive.splatCount))"

    # Test Low preset -> defaults to ActorFusion=true + Eco shadow (192^2, stride=6, no Layer B)
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "low" } | Out-Null
    Start-Sleep -Milliseconds 300
    $lowSt = Invoke-AutoGet "/state" 5
    Assert-True ($lowSt.actorFusion -eq $true -and $lowSt.shadowEffectiveTier -eq "eco" -and $lowSt.shadowPassActive -eq $true -and $lowSt.shadowSunMapSize -eq 192 -and $lowSt.shadowContactAoSize -eq 0) "Low preset defaults to ActorFusion=true + Eco (192^2, no Layer B; vram=$($lowSt.shadowVramBytes) B)"

    # Switch to Balanced -> 256^2 + 128^2 Contact AO
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Start-Sleep -Milliseconds 300
    $balSt = Invoke-AutoGet "/state" 5
    Assert-True ($balSt.shadowEffectiveTier -eq "balanced" -and $balSt.shadowPassActive -eq $true -and $balSt.shadowSunMapSize -eq 256 -and $balSt.shadowContactAoSize -eq 128) "Balanced preset active (sun=256^2, ao=128^2, vram=$($balSt.shadowVramBytes) B)"

    # Switch to High (PC) -> 512^2 + 192^2 Contact AO
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $false } | Out-Null
    Start-Sleep -Milliseconds 300
    $highSt = Invoke-AutoGet "/state" 5
    Assert-True ($highSt.shadowEffectiveTier -eq "high" -and $highSt.shadowPassActive -eq $true -and $highSt.shadowSunMapSize -eq 512 -and $highSt.shadowContactAoSize -eq 192) "High PC preset active (sun=512^2, ao=192^2, vram=$($highSt.shadowVramBytes) B)"

    # Seek to EXACT peak airborne leap frame 154 and position elevated top-down camera matching boss screenshot!
    Invoke-AutoAction @{ action = "seek_frame"; frame = 154; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-1.35, 3.05, -2.55); lookAt = @(-0.25, 0.55, 0.25) } | Out-Null
    Start-Sleep -Milliseconds 400
    $shotJumpOn = Save-Shot "02a_yangshuo_jump_topdown_shadow_ON_high.png"

    # Same frame, Balanced (PICO default 256^2)
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Start-Sleep -Milliseconds 300
    $shotJumpBal = Save-Shot "02b_yangshuo_jump_topdown_shadow_ON_balanced.png"

    # Same frame, Eco (192^2)
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "eco" } | Out-Null
    Start-Sleep -Milliseconds 300
    $ecoJumpSt = Invoke-AutoGet "/state" 5
    Assert-True ($ecoJumpSt.shadowEffectiveTier -eq "eco" -and $ecoJumpSt.shadowSunMapSize -eq 192) "DynamicShadow=eco switched cleanly"
    Save-Shot "02c_yangshuo_jump_topdown_shadow_ECO.png" | Out-Null

    # Same frame, DynamicShadow=OFF (QualitySettingsPanel switch) -> verify 0 B VRAM & pass skipped!
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "off" } | Out-Null
    Start-Sleep -Milliseconds 350
    $offSt = Invoke-AutoGet "/state" 5
    Assert-True ($offSt.dynamicShadowMode -eq "off" -and $offSt.shadowPassActive -eq $false -and $offSt.shadowVramBytes -eq 0 -and $offSt.shadowSunMapSize -eq 0) "DynamicShadow=off freed all VRAM (0 B) and skipped pass (0.00 ms)"
    $shotJumpOff = Save-Shot "02d_yangshuo_jump_topdown_shadow_OFF.png"

    # Verify measurable pixel delta between Shadow ON and Shadow OFF in the ground region!
    $jumpDiff = Measure-RegionDiff $shotJumpOn $shotJumpOff 0.15 0.35 0.85 0.90
    Assert-True ($jumpDiff.maxAbsDiff -ge 12.0 -and $jumpDiff.changedPct -ge 1.0) "Yangshuo airborne shadow ON vs OFF clearly visible on ground (maxDiff=$($jumpDiff.maxAbsDiff), meanDiff=$($jumpDiff.meanAbsDiff), changed=$($jumpDiff.changedPct)%)"

    # Test Dock master switch ActorFusion=OFF -> 0 B VRAM & pass skipped
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "realistic" } | Out-Null
    Start-Sleep -Milliseconds 250
    Invoke-AutoAction @{ action = "toggle_actor_fusion"; enabled = $false } | Out-Null
    Start-Sleep -Milliseconds 300
    $fusionOffSt = Invoke-AutoGet "/state" 5
    Assert-True ($fusionOffSt.actorFusion -eq $false -and $fusionOffSt.shadowPassActive -eq $false -and $fusionOffSt.shadowVramBytes -eq 0) "Dock ActorFusion=OFF freed all VRAM (0 B) and skipped pass"

    # Restore High for crisp visual audit on remaining frames
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $false } | Out-Null
    Start-Sleep -Milliseconds 250

    # Grounded toe-contact frame 133 close-up (Contact Hardening + Nadir Contact AO)
    Invoke-AutoAction @{ action = "seek_frame"; frame = 133; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-0.95, 1.55, -2.55); lookAt = @(-0.15, 0.35, 0.15) } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "02e_yangshuo_grounded_contact_hardening.png" | Out-Null

    # 3. Dual-Actor Swap (Dunhuang Gold -> Blue) at Frame 143 Midpoint (scanProgress=0.50)
    Write-Host "`n[3] Dunhuang Gold -> Blue Frame 143 DualScan Midpoint (Optical Depth Conservation)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "seek_frame"; frame = 143; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-0.90, 1.75, -2.95); lookAt = @(-0.15, 0.55, 0.15) } | Out-Null
    Invoke-AutoAction @{ action = "freeze_swap_at"; scanProgress = 0.50 } | Out-Null
    Invoke-AutoAction @{ action = "trigger_slap_swipe" } | Out-Null
    $midSwap = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.swapPhase -eq "DualScan" -and $st.dualRendererActive -and [Math]::Abs([double]$st.swapScanProgress - 0.50) -le 0.03) { return $st }
        return $null
    } 8000 80
    Assert-True ($null -ne $midSwap -and $midSwap.shadowActiveCasters -ge 2) "DualScan midpoint active with 2 complementary shadow casters (casters=$($midSwap.shadowActiveCasters))"
    Start-Sleep -Milliseconds 250
    Save-Shot "07_dunhuang_f143_dualscan_mid50.png" | Out-Null
    Invoke-AutoAction @{ action = "freeze_swap_at"; scanProgress = -1.0 } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.isActorSwapping) { return $st }
        return $null
    } 8000 100 | Out-Null

    # 4. Palm Mode zero floor ghost shadow + 0.00ms pass skip
    Write-Host "`n[4] Palm Mode Zero Floor Ghost Shadow & Pass Skip" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-0.95, 1.55, -2.55); lookAt = @(-0.15, 0.25, 0.15) } | Out-Null
    Invoke-AutoAction @{ action = "toggle_palm"; enabled = $true } | Out-Null
    $palmSettled = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmMode -and [double]$st.shadowWeight -le 0.001 -and $st.shadowPassActive -eq $false) { return $st }
        return $null
    } 4000 100
    if ($null -eq $palmSettled) { $palmSettled = Invoke-AutoGet "/state" 5 }
    Assert-True ($palmSettled.palmMode -eq $true -and [double]$palmSettled.shadowWeight -le 0.001 -and $palmSettled.shadowPassActive -eq $false -and $palmSettled.shadowVramBytes -eq 0) "Palm Mode faded shadow to 0 and skipped pass (weight=$($palmSettled.shadowWeight), passActive=$($palmSettled.shadowPassActive), vram=$($palmSettled.shadowVramBytes))"
    Start-Sleep -Milliseconds 250
    Save-Shot "08_palm_mode_zero_floor_shadow.png" | Out-Null
    Invoke-AutoAction @{ action = "toggle_palm"; enabled = $false } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.palmMode -and [double]$st.shadowWeight -ge 0.95 -and $st.shadowPassActive -eq $true) { return $st }
        return $null
    } 4000 100 | Out-Null

    # 5. X-Ray Lens stability (shadow remains solid, zero holes)
    Write-Host "`n[5] X-Ray Lens Stability (Solid Ground Shadow)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_xray"; xrayMode = 1 } | Out-Null
    Start-Sleep -Milliseconds 350
    $xraySt = Invoke-AutoGet "/state" 5
    Assert-True ($xraySt.xrayMode -eq 1 -and $xraySt.shadowPassActive -eq $true) "X-Ray Lens active while ground shadow stays solid"
    Save-Shot "09_xray_lens_solid_shadow.png" | Out-Null
    Invoke-AutoAction @{ action = "set_xray"; xrayMode = 0 } | Out-Null

    # 6. Coastal Retreat near round coffee table (no floating quad clip)
    Write-Host "`n[6] Coastal Retreat (Carpet + Round Coffee Table, Zero Clip)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "switch_stage"; stageId = "coastal-retreat"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "coastal-retreat" -and $st.stageReady -and $st.splatCount -gt 50000) { return $st }
        return $null
    } 15000 150 | Out-Null
    Invoke-AutoAction @{ action = "seek_frame"; frame = 90; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-1.25, 1.85, -3.55); lookAt = @(0.0, 0.45, -1.15) } | Out-Null
    Start-Sleep -Milliseconds 450
    Save-Shot "03_coastal_retreat_table_no_clip.png" | Out-Null

    # 7. Seychelles Beach white sand + palm shadow (no double-black)
    Write-Host "`n[7] Seychelles Beach (Coral White Sand + Palm Flipbook, No Double-Black)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "switch_stage"; stageId = "seychelles-beach"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "seychelles-beach" -and $st.stageReady -and $st.splatCount -gt 50000) { return $st }
        return $null
    } 15000 150 | Out-Null
    Invoke-AutoAction @{ action = "seek_frame"; frame = 120; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-1.05, 1.85, -2.85); lookAt = @(-0.15, 0.45, 0.15) } | Out-Null
    Start-Sleep -Milliseconds 450
    Save-Shot "04_seychelles_sand_no_double_black.png" | Out-Null

    # 8. Snowfield Sunrise polar ice-blue long shadow
    Write-Host "`n[8] Snowfield Sunrise (Elongated Ice-Blue Shadow Cutting Gold Glint)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "switch_stage"; stageId = "snowfield-sunrise"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "snowfield-sunrise" -and $st.stageReady -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 15000 150 | Out-Null
    Invoke-AutoAction @{ action = "seek_frame"; frame = 133; pause = $true } | Out-Null
    # Frame the sunrise reflection streak across the glacier pond & snow rim along the elongated sunrise shadow
    Invoke-AutoAction @{ action = "set_camera"; pos = @(1.35, 2.15, -3.95); lookAt = @(0.25, 0.30, -0.75) } | Out-Null
    Start-Sleep -Milliseconds 500
    Save-Shot "05_snowfield_sunrise_ice_blue_shadow.png" | Out-Null

    # 9. Basketball Arena overhead soft maple floor shadow
    Write-Host "`n[9] Basketball Arena (Overhead Multi-LED Soft Shadow on Maple Floor)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "switch_stage"; stageId = "basketball-arena"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "basketball-arena" -and $st.stageReady -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 15000 150 | Out-Null
    Invoke-AutoAction @{ action = "seek_frame"; frame = 133; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-1.10, 1.75, -2.95); lookAt = @(0.0, 0.40, 0.0) } | Out-Null
    Start-Sleep -Milliseconds 500
    $bbOn = Save-Shot "06a_basketball_arena_maple_shadow_ON.png"
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "off" } | Out-Null
    Start-Sleep -Milliseconds 300
    $bbOff = Save-Shot "06b_basketball_arena_maple_shadow_OFF.png"
    $bbDiff = Measure-RegionDiff $bbOn $bbOff 0.20 0.50 0.80 0.95
    Assert-True ($bbDiff.maxAbsDiff -ge 8.0) "Basketball Arena maple floor shadow ON vs OFF measurably present (maxDiff=$($bbDiff.maxAbsDiff), changed=$($bbDiff.changedPct)%)"
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "realistic" } | Out-Null
    Start-Sleep -Milliseconds 250

    # 10. MR Passthrough independent transparent shadow catcher
    Write-Host "`n[10] MR Passthrough Independent Transparent Shadow Catcher" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "toggle_mr"; enabled = $true } | Out-Null
    Start-Sleep -Milliseconds 400
    $mrSt = Invoke-AutoGet "/state" 5
    Assert-True ($mrSt.inVrMode -eq $false -and $mrSt.shadowCatcherActive -eq $true -and $mrSt.shadowPassActive -eq $true) "MR Passthrough activated independent transparent shadow catcher (catcher=$($mrSt.shadowCatcherActive), pass=$($mrSt.shadowPassActive))"
    Save-Shot "10_mr_passthrough_shadow_catcher.png" | Out-Null

    # Restore Balanced defaults cleanly
    Invoke-AutoAction @{ action = "toggle_mr"; enabled = $false } | Out-Null
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
    Start-Sleep -Milliseconds 250

    # Final runtime log & error check
    $finalSt = Invoke-AutoGet "/state" 5
    Assert-True ($finalSt.renderGraphErrorCount -eq 0) "Zero URP RenderGraph errors across all Wave 4.5 tests (count=$($finalSt.renderGraphErrorCount))"
    Assert-True ($finalSt.exceptionCount -eq 0) "Zero C# exceptions across all Wave 4.5 tests (count=$($finalSt.exceptionCount))"
    Assert-True ($finalSt.errorCount -eq 0) "Zero Unity errors across all Wave 4.5 tests (count=$($finalSt.errorCount), recent=$($finalSt.recentErrors -join ' | '))"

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

# Inspect Player.log for any Shader/RenderGraph/Exception errors
if (Test-Path -LiteralPath $logPath) {
    $logText = Get-Content -Raw -LiteralPath $logPath
    $hasShaderErr = $logText -match "Shader error in"
    $hasRgErr = $logText -match "render graph API|RenderGraphException"
    $hasExc = $logText -match "NullReferenceException|ArgumentException|InvalidOperationException"
    Assert-True (-not $hasShaderErr) "Player.log contains ZERO 'Shader error in' lines"
    Assert-True (-not $hasRgErr) "Player.log contains ZERO RenderGraph errors"
    Assert-True (-not $hasExc) "Player.log contains ZERO C# exceptions"
}

Write-Host "`n=== Wave 4.5 PC E2E Summary ===" -ForegroundColor Cyan
Write-Host "  Failures: $($failures.Count)"
if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
Write-Host "  ALL WAVE 4.5 DYNAMIC SHADOW ASSERTIONS PASSED!" -ForegroundColor Green
exit 0
