param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\unity-pc-e2e-stage2",
    [int]$Port = 18765,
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
$logPath = Join-Path $OutDir "Player_e2e.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

# Use an isolated temp working directory outside the repo so _localRepoRoot is guaranteed null
# and every single asset is proven to load 100% from StreamingAssets/LuminaBundle offline!
$isolatedCwd = Join-Path $env:TEMP ("lumina-offline-e2e-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $isolatedCwd | Out-Null

$baseUrl = "http://127.0.0.1:$Port"
$failures = [System.Collections.Generic.List[string]]::new()
$capturedFiles = [System.Collections.Generic.List[string]]::new()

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

function Save-AutoScreenshot([string]$fileName) {
    $full = Join-Path $OutDir $fileName
    $encoded = [Uri]::EscapeDataString($full)
    $res = Invoke-AutoGet ("/screenshot?format=json&path=" + $encoded) 20
    Assert-True ($res.ok -eq $true -and (Test-Path -LiteralPath $full)) "Screenshot $fileName captured ($($res.width)x$($res.height), $($res.bytes) B)"
    $capturedFiles.Add($full)
    return $res
}

function Wait-Until([scriptblock]$predicate, [int]$timeoutMs = 10000, [int]$pollMs = 200) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $last = $null
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        try {
            $last = & $predicate
            if ($last) { return $last }
        } catch { }
        Start-Sleep -Milliseconds $pollMs
    }
    return $null
}

function Test-PngNotSolid([string]$pngPath) {
    Add-Type -AssemblyName System.Drawing
    $bmp = [System.Drawing.Bitmap]::FromFile($pngPath)
    try {
        $w = $bmp.Width
        $h = $bmp.Height
        if ($w -lt 320 -or $h -lt 180) { return @{ ok = $false; reason = "dimensions too small (${w}x${h})" } }
        $stepX = [Math]::Max(1, [int]($w / 32))
        $stepY = [Math]::Max(1, [int]($h / 18))
        $minLuma = 255.0
        $maxLuma = 0.0
        $sumLuma = 0.0
        $count = 0
        $colors = [System.Collections.Generic.HashSet[int]]::new()
        for ($y = 0; $y -lt $h; $y += $stepY) {
            for ($x = 0; $x -lt $w; $x += $stepX) {
                $c = $bmp.GetPixel($x, $y)
                $luma = 0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B
                if ($luma -lt $minLuma) { $minLuma = $luma }
                if ($luma -gt $maxLuma) { $maxLuma = $luma }
                $sumLuma += $luma
                $count++
                $quant = (([int]($c.R / 8)) -shl 10) -bor (([int]($c.G / 8)) -shl 5) -bor ([int]($c.B / 8))
                [void]$colors.Add($quant)
            }
        }
        $avg = $sumLuma / [Math]::Max(1, $count)
        $span = $maxLuma - $minLuma
        $ok = ($colors.Count -ge 12) -and ($span -ge 18.0) -and ($maxLuma -ge 20.0)
        return @{ ok = $ok; avgLuma = [Math]::Round($avg, 1); lumaSpan = [Math]::Round($span, 1); distinctColors = $colors.Count }
    } finally {
        $bmp.Dispose()
    }
}

Write-Host "=== Lumina Native Player PC Pure-Offline E2E Verification ===" -ForegroundColor Cyan
Write-Host "  Exe:     $ExePath"
Write-Host "  OutDir:  $OutDir"
Write-Host "  CWD:     $isolatedCwd (isolated outside repo)"
Write-Host "  Port:    $Port"

$argList = @(
    "--automation-port", $Port.ToString(),
    "-screen-width", $Width.ToString(),
    "-screen-height", $Height.ToString(),
    "-screen-fullscreen", "0",
    "-logFile", "`"$logPath`""
)

$bootSw = [System.Diagnostics.Stopwatch]::StartNew()
$proc = Start-Process -FilePath $ExePath -ArgumentList $argList -WorkingDirectory $isolatedCwd -PassThru

try {
    # Wait for automation server readiness + Cinema Lobby + 8 covers loaded (target <= 3s after server boot)
    $readyState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8 -and $st.allCoversLoaded) { return $st }
        return $null
    } 15000 150
    $bootMs = $bootSw.ElapsedMilliseconds

    if ($null -eq $readyState) {
        try { $readyState = Invoke-AutoGet "/state" 5 } catch { }
    }

    Write-Host "`n[Step 1] Pure-Offline Boot -> Cinema Lobby (${bootMs} ms)" -ForegroundColor Yellow
    Assert-True ($null -ne $readyState) "Automation server responded to GET /state"
    if ($null -ne $readyState) {
        Assert-True ($readyState.inCinemaLobby -eq $true) "Booted straight into Cinema Lobby (inCinemaLobby=true)"
        Assert-True ($readyState.offlineBundleLoaded -eq $true) "Loaded StreamingAssets/LuminaBundle offline (offlineBundleLoaded=true, shows=$($readyState.offlineBundleShowCount))"
        Assert-True ($readyState.shows.Count -eq 8) "All 8 flagship shows present (count=$($readyState.shows.Count))"
        $loadedCovers = @($readyState.shows | Where-Object { $_.coverLoaded -eq $true }).Count
        Assert-True ($loadedCovers -eq 8) "All 8 lobby cover photos loaded offline ($loadedCovers/8)"
        Start-Sleep -Milliseconds 350
        Save-AutoScreenshot "01_lobby_offline.png" | Out-Null
    }

    # Step 2: Open Yangshuo Karst -> start show -> verify 18s wormhole prologue + prominent Skip Opening button
    Write-Host "`n[Step 2] Open Yangshuo Karst -> Opening Prologue & Skip Button" -ForegroundColor Yellow
    $rOpen = Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $false }
    Assert-True ($rOpen.ok -eq $true) "Opened yangshuo-karst into standby"
    Start-Sleep -Milliseconds 400
    $rStart = Invoke-AutoAction @{ action = "start_show" }
    Assert-True ($rStart.ok -eq $true) "Started yangshuo-karst prologue from standby"

    $openingState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.inOpening -and $st.skipOpeningVisible -and $st.playbackClock -ge 2.2) { return $st }
        return $null
    } 8000 150
    if ($null -eq $openingState) { $openingState = Invoke-AutoGet "/state" 5 }
    Assert-True ($openingState.inOpening -eq $true) "Inside 18s wormhole prologue (remaining=$($openingState.openingRemainingSec)s)"
    Assert-True ($openingState.skipOpeningVisible -eq $true) "Prominent one-click '跳过序章' button visible (skipOpeningVisible=true)"
    Save-AutoScreenshot "02_yangshuo_opening_skip_btn.png" | Out-Null

    # Step 3: Trigger skip_opening -> verify live stage, dancer visible, audio loaded with sourceStageId=steppe-horizon
    Write-Host "`n[Step 3] Skip Opening -> Live Yangshuo Stage + Dancer + Audio" -ForegroundColor Yellow
    $rSkip = Invoke-AutoAction @{ action = "skip_opening" }
    Assert-True ($rSkip.ok -eq $true -and $rSkip.skipped -eq $true) "Triggered skip_opening (clock=$($rSkip.playbackClock)s)"
    $liveState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.splatCount -gt 50000 -and $st.audioLoaded) { return $st }
        return $null
    } 8000 200
    if ($null -eq $liveState) { $liveState = Invoke-AutoGet "/state" 5 }
    Assert-True ($liveState.inOpening -eq $false -and $liveState.skipOpeningVisible -eq $false) "Exited opening cleanly and hid Skip button"
    Assert-True ($liveState.splatCount -gt 50000) "4DGS dancer rendered (splatCount=$($liveState.splatCount))"
    Assert-True ($liveState.audioLoaded -eq $true -and $liveState.audioSourceStageId -eq "steppe-horizon" -and [string]::IsNullOrEmpty($liveState.audioError)) "Audio loaded via sourceStageId=steppe-horizon (playing=$($liveState.audioPlaying), err='$($liveState.audioError)')"
    Start-Sleep -Milliseconds 600
    Save-AutoScreenshot "03_yangshuo_live.png" | Out-Null

    # Step 3B: Stage 2 - 8-Group Animated Gesture Guide Tray (offline gesture-sprites.png)
    Write-Host "`n[Step 3B] Stage 2: 8-Group Animated Gesture Guide Tray" -ForegroundColor Yellow
    $rGuideOpen = Invoke-AutoAction @{ action = "toggle_gesture_guide"; enabled = $true }
    Assert-True ($rGuideOpen.ok -eq $true -and $rGuideOpen.gestureGuideOpen -eq $true) "Opened 8-group Gesture Guide Tray"
    $guideState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.gestureGuideOpen -and $st.gestureGuideAtlasLoaded -and $st.gestureGuideCardCount -eq 8) { return $st }
        return $null
    } 5000 150
    if ($null -eq $guideState) { $guideState = Invoke-AutoGet "/state" 5 }
    Assert-True ($guideState.gestureGuideOpen -eq $true -and $guideState.gestureGuideAtlasLoaded -eq $true -and $guideState.gestureGuideCardCount -eq 8) "Gesture Guide loaded offline atlas (8/8 animated cards)"
    Start-Sleep -Milliseconds 400
    Save-AutoScreenshot "03b_gesture_guide_tray.png" | Out-Null
    $rGuideClose = Invoke-AutoAction @{ action = "toggle_gesture_guide"; enabled = $false }
    Assert-True ($rGuideClose.ok -eq $true -and $rGuideClose.gestureGuideOpen -eq $false) "Closed Gesture Guide Tray cleanly"

    # Step 3C: Stage 2 - Horizontal Slap Swipe & x-swap-cast Dual-Actor Scan Transition (id01 -> menggu-dance)
    Write-Host "`n[Step 3C] Stage 2: Slap Swipe & x-swap-cast Dual-Actor Scan Transition" -ForegroundColor Yellow
    $preSwapState = Invoke-AutoGet "/state" 5
    Assert-True ($preSwapState.hasSwapRoster -eq $true -and $preSwapState.swapRosterCount -ge 2 -and $preSwapState.activeActorId -eq "id01") "Offline dual-actor swap roster ready (count=$($preSwapState.swapRosterCount), active=$($preSwapState.activeActorId))"
    $rSwap = Invoke-AutoAction @{ action = "trigger_slap_swipe" }
    Assert-True ($rSwap.ok -eq $true -and $rSwap.triggered -eq $true -and $rSwap.isActorSwapping -eq $true) "Triggered slap swipe -> x-swap-cast scan transition (phase=$($rSwap.actorSwapPhase))"
    # Re-entrant guard: triggering again mid-swap must be rejected cleanly without error
    $rSwapDup = Invoke-AutoAction @{ action = "trigger_slap_swipe" }
    Assert-True ($rSwapDup.ok -eq $true -and $rSwapDup.triggered -eq $false) "Rapid consecutive slap swipe rejected while transition in flight"
    # Capture mid-scan transition frame (ScanOut / ScanIn holographic scanline)
    $midSwapState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.isActorSwapping -and ($st.actorSwapPhase -eq "ScanOut" -or $st.actorSwapPhase -eq "ScanIn") -and $st.actorSwapScanProgress -gt 0.12 -and $st.actorSwapScanProgress -lt 0.88) { return $st }
        return $null
    } 4000 60
    if ($null -eq $midSwapState) { $midSwapState = Invoke-AutoGet "/state" 5 }
    Write-Host "  [INFO] Mid-swap state: phase=$($midSwapState.actorSwapPhase) scan=$($midSwapState.actorSwapScanProgress) active=$($midSwapState.activeActorId)"
    Save-AutoScreenshot "03c_actor_swap_scan.png" | Out-Null
    # Wait for swap completion -> menggu-dance rendered live
    $postSwapState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.isActorSwapping -and $st.completedSwapCount -ge 1 -and $st.activeActorId -eq "menggu-dance" -and $st.splatCount -gt 30000) { return $st }
        return $null
    } 10000 150
    if ($null -eq $postSwapState) { $postSwapState = Invoke-AutoGet "/state" 5 }
    Assert-True (-not $postSwapState.isActorSwapping -and $postSwapState.completedSwapCount -ge 1 -and $postSwapState.activeActorId -eq "menggu-dance" -and $postSwapState.splatCount -gt 30000) "Dual-actor swap completed offline -> active=$($postSwapState.activeActorId) ($($postSwapState.activeActorName), splats=$($postSwapState.splatCount))"
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "03d_actor_swap_menggu.png" | Out-Null

    # Step 4: Enable Water Reflection + 3DGS Showcase Props Table -> verify reflection, upright table, 0 RenderGraph errors
    Write-Host "`n[Step 4] Yangshuo Water Reflection + 3DGS Props Table" -ForegroundColor Yellow
    $rRefl = Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $true }
    $rProps = Invoke-AutoAction @{ action = "toggle_props"; enabled = $true }
    Assert-True ($rRefl.ok -eq $true -and $rRefl.waterReflection -eq $true) "Enabled planar water reflection"
    Assert-True ($rProps.ok -eq $true -and $rProps.propsVisible -eq $true -and $rProps.activePropCount -ge 6) "Spawned calibrated display table + 5 3DGS props (count=$($rProps.activePropCount))"
    # Frame dancer and upright showcase table side-by-side cleanly
    Invoke-AutoAction @{ action = "set_camera"; yaw = 0; pitch = 7; distance = 4.4 } | Out-Null
    Start-Sleep -Milliseconds 1000
    $reflState = Invoke-AutoGet "/state" 5
    Assert-True ($reflState.hasWaterPlane -eq $true) "Yangshuo water plane detected"
    Assert-True ($reflState.renderGraphErrorCount -eq 0) "Zero URP RenderGraph errors with water reflection ON (count=$($reflState.renderGraphErrorCount))"
    Save-AutoScreenshot "04_yangshuo_water_refl_props.png" | Out-Null

    # Step 5: Switch to Madagascar Island (with water reflection still ON)
    Write-Host "`n[Step 5] Switch to Madagascar Island" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "toggle_props"; enabled = $false } | Out-Null
    $rMad = Invoke-AutoAction @{ action = "switch_stage"; stageId = "madagascar-island"; autoStart = $true }
    Assert-True ($rMad.ok -eq $true) "Switched to madagascar-island"
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Start-Sleep -Milliseconds 1200
    $madState = Invoke-AutoGet "/state" 5
    Assert-True ($madState.currentStageId -eq "madagascar-island" -and $madState.audioLoaded -eq $true) "Madagascar live with audio (source=$($madState.audioSourceStageId))"
    Assert-True ($madState.renderGraphErrorCount -eq 0) "Zero RenderGraph errors on Madagascar water reflection"
    Save-AutoScreenshot "05_madagascar.png" | Out-Null
    # Across-lagoon view proving physical upside-down 4DGS dancer reflection directly on the rippling water surface
    Invoke-AutoAction @{ action = "set_camera"; pos = @(0.2, 1.2, 24.0); lookAt = @(0.23, 0.0, 0.0) } | Out-Null
    Start-Sleep -Milliseconds 600
    Save-AutoScreenshot "05b_madagascar_water_reflection.png" | Out-Null

    # Step 6: Switch to Traditional Stage (Celestial Pavilion)
    Write-Host "`n[Step 6] Switch to Traditional Stage (celestial-pavilion)" -ForegroundColor Yellow
    $rCel = Invoke-AutoAction @{ action = "switch_stage"; stageId = "celestial-pavilion"; autoStart = $true }
    Assert-True ($rCel.ok -eq $true) "Switched to celestial-pavilion"
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null
    Start-Sleep -Milliseconds 1000
    $celState = Invoke-AutoGet "/state" 5
    Assert-True ($celState.currentStageId -eq "celestial-pavilion" -and $celState.audioLoaded -eq $true -and $celState.audioSourceStageId -eq "celestial-pavilion") "Celestial Pavilion live with own audio"
    Save-AutoScreenshot "06_traditional_stage.png" | Out-Null

    # Step 6B: Stage 2 - 3DGS Props AppearSec/DissolveSec Time Window (before / inside / after / scrub-back)
    Write-Host "`n[Step 6B] Stage 2: 3DGS Props AppearSec/DissolveSec Time Window" -ForegroundColor Yellow
    $rTimed = Invoke-AutoAction @{ action = "load_timed_props_demo"; appearSec = 12.0; dissolveSec = 19.0 }
    Assert-True ($rTimed.ok -eq $true -and $rTimed.spawnedPropCount -ge 6) "Loaded timed showcase table + 5 props [12.0s, 19.0s] (spawned=$($rTimed.spawnedPropCount))"
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null
    Start-Sleep -Milliseconds 300
    $tpBefore = Invoke-AutoGet "/state" 5
    Assert-True ($tpBefore.activePropCount -eq 0) "Before AppearSec (t=$($tpBefore.playbackClock)s < 12s): activePropCount == 0 (got $($tpBefore.activePropCount))"

    Invoke-AutoAction @{ action = "seek"; timeSec = 15.0 } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; yaw = 0; pitch = 7; distance = 4.4 } | Out-Null
    Start-Sleep -Milliseconds 400
    $tpDuring = Invoke-AutoGet "/state" 5
    Assert-True ($tpDuring.activePropCount -ge 6) "Inside [AppearSec, DissolveSec] (t=$($tpDuring.playbackClock)s): activePropCount == 6 (got $($tpDuring.activePropCount))"
    Save-AutoScreenshot "06b_timed_props_visible.png" | Out-Null

    Invoke-AutoAction @{ action = "seek"; timeSec = 22.0 } | Out-Null
    Start-Sleep -Milliseconds 350
    $tpAfter = Invoke-AutoGet "/state" 5
    Assert-True ($tpAfter.activePropCount -eq 0) "After DissolveSec (t=$($tpAfter.playbackClock)s > 19s): activePropCount == 0 (got $($tpAfter.activePropCount))"
    Save-AutoScreenshot "06c_timed_props_dissolved.png" | Out-Null

    # Scrub backward into window to verify deterministic seek consistency
    Invoke-AutoAction @{ action = "seek"; timeSec = 15.0 } | Out-Null
    Start-Sleep -Milliseconds 250
    $tpScrubBack = Invoke-AutoGet "/state" 5
    Assert-True ($tpScrubBack.activePropCount -ge 6) "Scrub backward to t=15s restores timed props cleanly (activePropCount=$($tpScrubBack.activePropCount))"
    Invoke-AutoAction @{ action = "toggle_props"; enabled = $false } | Out-Null

    # Step 6C: Stage 2 - Quick vs Charged Snap Distinction
    Write-Host "`n[Step 6C] Stage 2: Quick vs Charged Snap Distinction" -ForegroundColor Yellow
    $rQuick = Invoke-AutoAction @{ action = "trigger_snap"; mode = "quick" }
    Assert-True ($rQuick.ok -eq $true -and $rQuick.snapKind -eq "quick" -and $rQuick.snapAction -eq "LiveQuickCue" -and $rQuick.standby -eq $false) "Quick snap during live show fires LiveQuickCue without returning to standby (strength=$($rQuick.strength))"
    Start-Sleep -Milliseconds 250
    $rCharged = Invoke-AutoAction @{ action = "trigger_snap"; mode = "charged" }
    Assert-True ($rCharged.ok -eq $true -and $rCharged.snapKind -eq "charged" -and $rCharged.snapAction -eq "ReturnToStandby" -and $rCharged.standby -eq $true) "Charged snap during live show returns cleanly to Standby Plaque (strength=$($rCharged.strength))"
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "06d_charged_snap_standby.png" | Out-Null
    $rReignite = Invoke-AutoAction @{ action = "trigger_snap"; mode = "quick" }
    Assert-True ($rReignite.ok -eq $true -and $rReignite.snapAction -eq "IgniteFromStandby" -and $rReignite.standby -eq $false) "Quick snap in standby raises curtain (IgniteFromStandby)"
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null

    # Step 7: Toggle MR Mode on PC -> verify desktop fallback hint visible
    Write-Host "`n[Step 7] Toggle MR Mode -> Desktop Fallback Hint" -ForegroundColor Yellow
    $rMr = Invoke-AutoAction @{ action = "toggle_mr"; enabled = $true }
    Assert-True ($rMr.ok -eq $true -and $rMr.inVrMode -eq $false) "Switched to MR mode"
    Start-Sleep -Milliseconds 600
    $mrState = Invoke-AutoGet "/state" 5
    Assert-True ($mrState.mrDesktopHintVisible -eq $true) "Desktop MR fallback hint visible (mrDesktopHintVisible=true)"
    Save-AutoScreenshot "07_pc_mr_hint.png" | Out-Null

    # Step 8: Back to Lobby -> verify instant cached covers, then Quit cleanly
    Write-Host "`n[Step 8] Back to Lobby (Instant Cached Covers) -> Graceful Quit" -ForegroundColor Yellow
    $backSw = [System.Diagnostics.Stopwatch]::StartNew()
    $rBack = Invoke-AutoAction @{ action = "back_to_lobby" }
    $backState = Invoke-AutoGet "/state" 5
    $backMs = $backSw.ElapsedMilliseconds
    Assert-True ($rBack.ok -eq $true -and $backState.inCinemaLobby -eq $true) "Returned to Cinema Lobby in ${backMs}ms"
    $backCovers = @($backState.shows | Where-Object { $_.coverLoaded -eq $true }).Count
    Assert-True ($backCovers -eq 8) "All 8 covers immediately available from cache ($backCovers/8)"
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "08_back_to_lobby.png" | Out-Null

    # Verify runtime error counters before quitting
    $finalState = Invoke-AutoGet "/state" 5
    Assert-True ($finalState.exceptionCount -eq 0) "Runtime exceptionCount == 0 (got $($finalState.exceptionCount))"
    Assert-True ($finalState.renderGraphErrorCount -eq 0) "Runtime renderGraphErrorCount == 0 (got $($finalState.renderGraphErrorCount))"
    Assert-True ($finalState.kinematicWarningCount -eq 0) "Runtime kinematicWarningCount == 0 (got $($finalState.kinematicWarningCount))"
    Assert-True ($finalState.errorCount -eq 0) "Runtime errorCount == 0 (got $($finalState.errorCount))"

    # Graceful quit
    Invoke-AutoAction @{ action = "quit" } | Out-Null
    $exited = $proc.WaitForExit(10000)
    Assert-True $exited "LuminaPlayer.exe exited gracefully within 10s (exitCode=$($proc.ExitCode))"
}
finally {
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch { }
        $proc.WaitForExit(3000) | Out-Null
    }
    Remove-Item -LiteralPath $isolatedCwd -Recurse -Force -ErrorAction SilentlyContinue
}

# Step 9: Parse Player_e2e.log + verify every PNG screenshot is valid and non-blank
Write-Host "`n[Step 9] Log & Screenshot Integrity Assertions" -ForegroundColor Yellow
Assert-True (Test-Path -LiteralPath $logPath) "Player_e2e.log written"
if (Test-Path -LiteralPath $logPath) {
    $logText = Get-Content -Raw -LiteralPath $logPath
    $badPatterns = @(
        @{ Name = "NullReferenceException"; Pattern = "NullReferenceException" },
        @{ Name = "Unhandled Exception";    Pattern = "(?m)^\s*[A-Za-z0-9_.]+Exception:" },
        @{ Name = "URP RenderGraph API error"; Pattern = "In the render graph API" },
        @{ Name = "Kinematic body velocity warning"; Pattern = "kinematic body is not supported" },
        @{ Name = "Audio load failure";     Pattern = "\[Lumina\.Audio\].*(not found|failed|404)" },
        @{ Name = "Thread abort warning";   Pattern = "abort_threads: Failed aborting" }
    )
    foreach ($bp in $badPatterns) {
        $m = [regex]::Matches($logText, $bp.Pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
        Assert-True ($m.Count -eq 0) "Player_e2e.log has 0 '$($bp.Name)' matches (found $($m.Count))"
    }
}

foreach ($png in $capturedFiles) {
    $fi = Get-Item -LiteralPath $png
    $chk = Test-PngNotSolid $png
    Assert-True ($fi.Length -gt 10240 -and $chk.ok) "PNG $(Split-Path -Leaf $png): $($fi.Length) B, avgLuma=$($chk.avgLuma), span=$($chk.lumaSpan), colors=$($chk.distinctColors)"
}

Write-Host "`n=== PC E2E Verification Summary ===" -ForegroundColor Cyan
if ($failures.Count -gt 0) {
    Write-Host "FAILED ($($failures.Count) assertion(s)):" -ForegroundColor Red
    foreach ($f in $failures) { Write-Host "  - $f" -ForegroundColor Red }
    exit 1
} else {
    Write-Host "ALL PC OFFLINE E2E ASSERTIONS PASSED! Screenshots saved in $OutDir" -ForegroundColor Green
    exit 0
}
