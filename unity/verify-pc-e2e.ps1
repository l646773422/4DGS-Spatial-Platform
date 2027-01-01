param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\unity-pc-e2e-wave3",
    [int]$Port = 18765,
    [int]$LanSmokePort = 18789,
    [int]$Width = 1280,
    [int]$Height = 720,
    [switch]$SkipOnlinePaginationSmoke
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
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
# and every offline step is proven to load 100% from StreamingAssets/LuminaBundle!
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

Write-Host "=== Lumina Native Player PC Wave 3 + Full Regression E2E Verification ===" -ForegroundColor Cyan
Write-Host "  Exe:     $ExePath"
Write-Host "  OutDir:  $OutDir"
Write-Host "  CWD:     $isolatedCwd (isolated outside repo)"
Write-Host "  Port:    $Port"

$argList = @(
    "--automation-port", $Port.ToString(),
    "--offline",
    "-screen-width", $Width.ToString(),
    "-screen-height", $Height.ToString(),
    "-screen-fullscreen", "0",
    "-logFile", "`"$logPath`""
)

$bootSw = [System.Diagnostics.Stopwatch]::StartNew()
$proc = Start-Process -FilePath $ExePath -ArgumentList $argList -WorkingDirectory $isolatedCwd -PassThru
$serveProc = $null

try {
    # Step 1: Pure-Offline Boot -> Cinema Lobby 8 posters uncapped & unclipped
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
        Assert-True ($readyState.windowWidth -eq $Width -and $readyState.windowHeight -eq $Height -and $readyState.isFullscreen -eq $false) "CLI window resolution respected (${Width}x${Height}, got $($readyState.windowWidth)x$($readyState.windowHeight), fs=$($readyState.isFullscreen))"
        Assert-True ($readyState.offlineBundleLoaded -eq $true) "Loaded StreamingAssets/LuminaBundle offline (shows=$($readyState.offlineBundleShowCount))"
        Assert-True ($readyState.shows.Count -eq 8 -and $readyState.lobbyTotalPages -eq 1 -and $readyState.totalShowCount -eq 8) "Offline single-page lobby ready (page=$($readyState.lobbyPage)/$($readyState.lobbyTotalPages), total=$($readyState.totalShowCount))"
        $loadedCovers = @($readyState.shows | Where-Object { $_.coverLoaded -eq $true }).Count
        Assert-True ($loadedCovers -eq 8) "All 8 lobby cover photos loaded offline ($loadedCovers/8)"
        $expectedOrder = @("yangshuo-karst", "xiata-ancient-path", "heidu-mountain", "coastal-retreat", "madagascar-island", "seychelles-beach", "snowfield-sunrise", "basketball-arena")
        $actualOrder = @($readyState.shows | ForEach-Object { $_.id })
        Assert-True (($actualOrder -join ",") -eq ($expectedOrder -join ",")) "Wave 3 Page 1 Flagship 8 order matches spec (got: $($actualOrder -join ', '))"
        Assert-True ($null -ne $readyState.buildInfo -and -not [string]::IsNullOrWhiteSpace($readyState.buildInfo.commit) -and $readyState.buildInfo.commit -ne "0000000" -and -not [string]::IsNullOrWhiteSpace($readyState.buildInfo.builtAt) -and $readyState.buildInfo.bundleSummary -match "离线8套") "Wave 3b BuildInfo stamped in lobby (banner=$($readyState.buildInfo.lobbyBanner))"
        Assert-True ($readyState.debugHudVisible -eq $false -and $readyState.worldHudActive -eq $false) "Wave 3b Debug HUD defaults to OFF on startup (debugHudVisible=$($readyState.debugHudVisible), worldHudActive=$($readyState.worldHudActive))"
        Start-Sleep -Milliseconds 350
        Save-AutoScreenshot "wave3b_lobby_version_and_debug_toggle.png" | Out-Null
        Save-AutoScreenshot "wave3_lobby_new_page1.png" | Out-Null
        Save-AutoScreenshot "01_lobby_offline.png" | Out-Null
    }

    # Step 1B: Stage 3 - Real-Time Quality Settings Panel (Presets + Per-option switches, 0 RenderGraph errors)
    Write-Host "`n[Step 1B] Stage 3: Real-Time Quality Settings Panel (Low / High / Balanced)" -ForegroundColor Yellow
    $rQOpen = Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $true }
    Assert-True ($rQOpen.ok -eq $true -and $rQOpen.qualityPanelOpen -eq $true) "Opened Real-Time Quality Settings Panel in Lobby"
    $rLow = Invoke-AutoAction @{ action = "set_quality_preset"; preset = "low" }
    Assert-True ($rLow.ok -eq $true -and $rLow.qualityPreset -eq "low" -and $rLow.renderScale -eq 0.85 -and $rLow.msaa -eq 2 -and $rLow.foveation -eq "high" -and $rLow.atmosphereEnabled -eq $false) "Switched preset -> Low (scale=$($rLow.renderScale), msaa=$($rLow.msaa), ffr=$($rLow.foveation), atmo=$($rLow.atmosphereEnabled))"
    Start-Sleep -Milliseconds 250
    $rHigh = Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" }
    Assert-True ($rHigh.ok -eq $true -and $rHigh.qualityPreset -eq "high" -and $rHigh.renderScale -eq 1.1 -and $rHigh.msaa -eq 4 -and $rHigh.foveation -eq "low" -and $rHigh.waterReflection -eq $true -and $rHigh.atmosphereEnabled -eq $true) "Switched preset -> High (scale=$($rHigh.renderScale), msaa=$($rHigh.msaa), ffr=$($rHigh.foveation), refl=$($rHigh.waterReflection), atmo=$($rHigh.atmosphereEnabled))"
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "01b_quality_settings_panel.png" | Out-Null
    $rBal = Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" }
    Assert-True ($rBal.ok -eq $true -and $rBal.qualityPreset -eq "balanced" -and $rBal.renderScale -eq 1.0 -and $rBal.msaa -eq 4 -and $rBal.foveation -eq "low" -and $rBal.atmosphereEnabled -eq $true) "Restored Wave 4 Balanced preset (scale=$($rBal.renderScale), msaa=$($rBal.msaa), ffr=$($rBal.foveation), atmo=$($rBal.atmosphereEnabled))"
    $rQClose = Invoke-AutoAction @{ action = "toggle_quality_panel"; enabled = $false }
    Assert-True ($rQClose.ok -eq $true -and $rQClose.qualityPanelOpen -eq $false) "Closed Quality Settings Panel cleanly"
    $qCheckState = Invoke-AutoGet "/state" 5
    Assert-True ($qCheckState.renderGraphErrorCount -eq 0) "Zero URP RenderGraph errors after live RenderScale/MSAA switches"
    $validFusionModes = @("off", "phase1", "phase2")
    $validShadowModes = @("off", "eco", "realistic")
    Assert-True (($qCheckState.fusionMode -in $validFusionModes) -and ($qCheckState.dynamicShadowMode -in $validShadowModes) -and ($qCheckState.sh9Active -is [bool]) -and ($qCheckState.rimActive -is [bool])) "Wave 6B /state fusion telemetry valid (fusionMode=$($qCheckState.fusionMode), sh9Active=$($qCheckState.sh9Active), rimActive=$($qCheckState.rimActive), dynamicShadowMode=$($qCheckState.dynamicShadowMode))"

    # Step 2A: Stage 3 - Standby Plaque 6DoF Follow Convergence
    Write-Host "`n[Step 2A] Stage 3: Standby Plaque 6DoF Smooth Follow" -ForegroundColor Yellow
    $rOpen = Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $false }
    Assert-True ($rOpen.ok -eq $true) "Opened yangshuo-karst into standby"
    Start-Sleep -Milliseconds 400
    $preTurn = Invoke-AutoGet "/state" 5
    Assert-True ($preTurn.standby -eq $true) "In standby plaque mode (yawErr=$($preTurn.plaqueYawErrorDeg) deg, dist=$($preTurn.plaqueDistanceMeters)m)"
    # Rotate viewer head pose by +42 deg (beyond 22 deg deadzone) and wait for smooth follow convergence
    Invoke-AutoAction @{ action = "set_head_pose"; pos = @(0.0, 1.55, -4.2); yaw = 42.0; pitch = 0.0 } | Out-Null
    $followSettled = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.standby -and [Math]::Abs([double]$st.plaqueYawErrorDeg) -le 6.0 -and -not $st.plaqueFollowing) { return $st }
        return $null
    } 4500 120
    if ($null -eq $followSettled) { $followSettled = Invoke-AutoGet "/state" 5 }
    Assert-True ([Math]::Abs([double]$followSettled.plaqueYawErrorDeg) -le 6.0 -and $followSettled.plaqueDistanceMeters -ge 1.8 -and $followSettled.plaqueDistanceMeters -le 3.0) "Standby plaque smoothly followed +42 deg turn (yawErr=$($followSettled.plaqueYawErrorDeg) deg, dist=$($followSettled.plaqueDistanceMeters)m)"
    Save-AutoScreenshot "02a_standby_plaque_6dof_follow.png" | Out-Null
    # Recenter camera for opening captures
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 200

    # Step 2B: Stage 3 - 20s Default Opening Variant (Star Vault Dome + Double-Sided Real Flipbook + Flip + Skip Button)
    Write-Host "`n[Step 2B] Stage 3: 20s Default Opening (Star Vault Dome + Double-Sided Flipbook)" -ForegroundColor Yellow
    $rDef20 = Invoke-AutoAction @{ action = "set_opening_variant"; variant = "default"; timeSec = 7.4 }
    Assert-True ($rDef20.ok -eq $true -and $rDef20.openingVariant -eq "default") "Activated 20s default opening variant"
    Start-Sleep -Milliseconds 450
    $def20State = Invoke-AutoGet "/state" 5
    Assert-True ($def20State.inOpening -eq $true -and $def20State.openingVariant -eq "default" -and [Math]::Abs([double]$def20State.openingDurationSec - 20.0) -lt 0.2) "20s default opening active (dur=$($def20State.openingDurationSec)s)"
    Assert-True ($def20State.starVaultVisible -eq $true -and $def20State.folioBookVisible -eq $true -and $def20State.skipOpeningVisible -eq $true) "Star Vault Dome + Double-Sided Folio + Skip Button all visible"
    Save-AutoScreenshot "02b_opening_20s_default_folio.png" | Out-Null

    # Flip double-sided book page interactively
    $rFlip = Invoke-AutoAction @{ action = "flip_book_page"; direction = "next" }
    Assert-True ($rFlip.ok -eq $true) "Triggered flip_book_page (targetPage=$($rFlip.targetPage))"
    $flippedState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.folioBookVisible -and $st.bookPage -ge 1 -and -not $st.bookIsFlipping) { return $st }
        return $null
    } 3000 100
    if ($null -eq $flippedState) { $flippedState = Invoke-AutoGet "/state" 5 }
    Assert-True ($flippedState.bookPage -ge 1) "Double-sided folio turned cleanly (bookPage=$($flippedState.bookPage)/$($flippedState.bookTotalPages))"
    Save-AutoScreenshot "02c_opening_20s_folio_flipped.png" | Out-Null

    # Step 2C: Stage 3 - 24s Opening Variant (codex)
    Write-Host "`n[Step 2C] Stage 3: 24s Opening Variant (codex)" -ForegroundColor Yellow
    $rCod24 = Invoke-AutoAction @{ action = "set_opening_variant"; variant = "codex"; timeSec = 13.5 }
    Assert-True ($rCod24.ok -eq $true -and $rCod24.openingVariant -eq "codex") "Activated 24s codex opening variant"
    Start-Sleep -Milliseconds 400
    $cod24State = Invoke-AutoGet "/state" 5
    Assert-True ($cod24State.inOpening -eq $true -and $cod24State.openingVariant -eq "codex" -and [Math]::Abs([double]$cod24State.openingDurationSec - 24.0) -lt 0.2) "24s codex opening active (dur=$($cod24State.openingDurationSec)s)"
    Assert-True ($cod24State.folioBookVisible -eq $true -and $cod24State.skipOpeningVisible -eq $true) "24s codex folio & prominent Skip Opening button visible"
    Save-AutoScreenshot "02d_opening_24s_codex.png" | Out-Null

    # Step 2D: 18s Antigravity Opening + Prominent Skip Button -> Natural Post-Intro Reveal (Wave 1 Boss Fig 1 & Fig 5 Check!)
    Write-Host "`n[Step 2D] Wave 1: 18s Antigravity Opening -> Natural Post-Intro Reveal (0:18..0:19 Zero Ghost Wall Check)" -ForegroundColor Yellow
    $rAnti = Invoke-AutoAction @{ action = "set_opening_variant"; variant = "antigravity"; timeSec = 3.2 }
    Assert-True ($rAnti.ok -eq $true -and $rAnti.openingVariant -eq "antigravity") "Activated 18s antigravity opening"
    Start-Sleep -Milliseconds 450
    $openingState = Invoke-AutoGet "/state" 5
    Assert-True ($openingState.inOpening -eq $true -and $openingState.skipOpeningVisible -eq $true) "Inside 18s wormhole prologue with Skip button visible"
    Save-AutoScreenshot "02_yangshuo_opening_skip_btn.png" | Out-Null

    # Fast-forward to 17.55s and let prologue naturally cross 18.0s into live Yangshuo (exact boss Fig 1 / Fig 5 window!)
    Invoke-AutoAction @{ action = "seek"; timeSec = 17.55 } | Out-Null
    $postIntroState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.stageReady -and $st.actorReady -and [double]$st.playbackClock -ge 18.25) { return $st }
        return $null
    } 6000 120
    if ($null -eq $postIntroState) { $postIntroState = Invoke-AutoGet "/state" 5 }
    Assert-True ($postIntroState.inOpening -eq $false -and $postIntroState.stageReady -eq $true -and $postIntroState.actorReady -eq $true -and $postIntroState.openingReadinessHeld -eq $false) "Natural post-intro reveal landed 100% ready (clock=$($postIntroState.playbackClock)s, stageReady=$($postIntroState.stageReady), actorReady=$($postIntroState.actorReady))"
    Save-AutoScreenshot "wave1_yangshuo_post_intro_ready.png" | Out-Null

    # Also inspect back view right at ~0:19 (exact boss Fig 5 angle behind dancer!) to prove zero pale-white translucent curtain
    Invoke-AutoAction @{ action = "set_camera"; yaw = 150; pitch = 5; distance = 4.2 } | Out-Null
    Start-Sleep -Milliseconds 250
    Save-AutoScreenshot "wave1_yangshuo_post_intro_back_t19.png" | Out-Null
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 250

    # Step 3: Live Yangshuo Stage + Dunhuang Gold Dancer + Audio + NativeStageAtmosphere + Wave 1 Bottom Live Animated Gesture Strip
    Write-Host "`n[Step 3] Live Yangshuo Stage + Dunhuang Gold Actor + Audio + NativeStageAtmosphere + Live Gesture Strip" -ForegroundColor Yellow
    $liveState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.splatCount -gt 20000 -and $st.audioLoaded -and $st.liveGestureStripVisible -and $st.liveGestureStripAtlasReady) { return $st }
        return $null
    } 8000 200
    if ($null -eq $liveState) { $liveState = Invoke-AutoGet "/state" 5 }
    Assert-True ($liveState.inOpening -eq $false -and $liveState.skipOpeningVisible -eq $false -and $liveState.starVaultVisible -eq $false -and $liveState.folioBookVisible -eq $false) "Exited opening cleanly and hid all opening objects (vault/folio/skip)"
    Assert-True ($liveState.splatCount -gt 20000 -and $liveState.actorId -eq "dh-solo-gold" -and $liveState.actorTotalFrames -eq 250) "Yangshuo 4DGS dancer rendered as DH_Solo_PCG_gold_SH0_v4 (actorId=$($liveState.actorId), splats=$($liveState.splatCount), frames=$($liveState.actorTotalFrames))"
    Assert-True ($liveState.audioLoaded -eq $true -and $liveState.audioSourceStageId -eq "steppe-horizon" -and [string]::IsNullOrEmpty($liveState.audioError)) "Audio loaded via sourceStageId=steppe-horizon (playing=$($liveState.audioPlaying))"
    Assert-True ($liveState.atmosphereEnabled -eq $true -and $liveState.atmosphereActive -eq $true) "Restored NativeStageAtmosphere active in Balanced preset"
    $stripF0 = [int]$liveState.liveGestureStripFrameIndex
    Assert-True ($liveState.liveGestureStripVisible -eq $true -and $liveState.liveGestureStripAtlasReady -eq $true -and $liveState.liveGestureStripItemCount -ge 4) "Bottom live animated gesture strip active (items=$($liveState.liveGestureStripItemCount), atlas=$($liveState.liveGestureStripAtlasReady), frame=$stripF0)"
    Save-AutoScreenshot "wave1_bottom_live_gesture_strip.png" | Out-Null
    Start-Sleep -Milliseconds 420
    $stripLater = Invoke-AutoGet "/state" 5
    Assert-True ([int]$stripLater.liveGestureStripFrameIndex -ne $stripF0) "Bottom live gesture strip sprite animation actively looping (frame $stripF0 -> $($stripLater.liveGestureStripFrameIndex))"

    # Verify atmosphere toggle OFF -> ON cleanly
    Invoke-AutoAction @{ action = "set_quality_option"; stageAtmosphere = $false } | Out-Null
    Start-Sleep -Milliseconds 200
    $atmoOff = Invoke-AutoGet "/state" 5
    Assert-True ($atmoOff.atmosphereEnabled -eq $false -and $atmoOff.atmosphereActive -eq $false) "NativeStageAtmosphere cleanly toggled OFF"
    Invoke-AutoAction @{ action = "set_quality_option"; stageAtmosphere = $true } | Out-Null
    Start-Sleep -Milliseconds 300
    $atmoOn = Invoke-AutoGet "/state" 5
    Assert-True ($atmoOn.atmosphereEnabled -eq $true -and $atmoOn.atmosphereActive -eq $true) "NativeStageAtmosphere cleanly toggled ON"
    Assert-True ($atmoOn.debugHudVisible -eq $false -and $atmoOn.worldHudActive -eq $false -and $atmoOn.activeActorIsFallback -eq $false -and $atmoOn.activeActorSource -match "DH_Solo_PCG_gold_SH0_v4\.gsseq") "Wave 3b clean stage: Debug HUD hidden & real Gold GSSEQ loaded ($($atmoOn.activeActorSource))"
    Assert-True ([double]$atmoOn.spatialEnvRockMipBias -ge 0.0 -and [Math]::Abs([double]$atmoOn.cameraNearClipPlane - 0.1) -lt 0.01) "Wave 4 anti-shimmer active on Yangshuo (rockMipBias=$($atmoOn.spatialEnvRockMipBias), nearClip=$($atmoOn.cameraNearClipPlane)m, inlineToneMap=$($atmoOn.inlineToneMap))"
    Assert-True (($atmoOn.fusionMode -in @("phase1", "phase2")) -and ($atmoOn.dynamicShadowMode -in @("eco", "realistic")) -and ($atmoOn.sh9Active -eq $true) -and ($atmoOn.rimActive -is [bool])) "Wave 6B fusion active on live Yangshuo (fusionMode=$($atmoOn.fusionMode), sh9Active=$($atmoOn.sh9Active), rimActive=$($atmoOn.rimActive), dynamicShadowMode=$($atmoOn.dynamicShadowMode))"
    Save-AutoScreenshot "wave3b_stage_clean_hud_hidden.png" | Out-Null
    Save-AutoScreenshot "03_yangshuo_live.png" | Out-Null

    # Wave 4: Close-up of the sunlit karst rock cliff (shan_07 / shan_06, right-side azimuth ~+50 deg)
    Invoke-AutoAction @{ action = "set_camera"; pos = @(0.0, 1.55, -4.2); lookAt = @(28.0, 10.5, 22.0) } | Out-Null
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "wave4_yangshuo_sunlit_cliff.png" | Out-Null
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 200

    # Wave 3b: Toggle Debug HUD ON -> verify floating panel with version + real .gsseq source -> toggle back OFF
    $rHudOn = Invoke-AutoAction @{ action = "set_debug_hud"; enabled = $true }
    Assert-True ($rHudOn.ok -eq $true -and $rHudOn.debugHudVisible -eq $true) "Wave 3b toggled Debug HUD ON"
    Start-Sleep -Milliseconds 450
    $hudOnSt = Invoke-AutoGet "/state" 5
    Assert-True ($hudOnSt.debugHudVisible -eq $true -and $hudOnSt.worldHudActive -eq $true) "Wave 3b floating WorldSpaceHud active with build stamp & actor source (worldHudActive=$($hudOnSt.worldHudActive), actor=$($hudOnSt.activeActorSource))"
    Save-AutoScreenshot "wave3b_stage_debug_hud_shown_with_version.png" | Out-Null
    $rHudOff = Invoke-AutoAction @{ action = "set_debug_hud"; enabled = $false }
    Start-Sleep -Milliseconds 250
    $hudOffSt = Invoke-AutoGet "/state" 5
    Assert-True ($rHudOff.ok -eq $true -and $hudOffSt.debugHudVisible -eq $false -and $hudOffSt.worldHudActive -eq $false) "Wave 3b toggled Debug HUD back OFF cleanly"

    # Step 3A-Wave1: Yangshuo Boat + Cormorant Bird Close-Up (Boss Fig 2) & Drifting Clouds t0 -> t4 (4s delta)
    Write-Host "`n[Step 3A] Wave 1: Yangshuo Boat/Duck Close-Up (Boss Fig 2) & Drifting Clouds (t0 -> t4)" -ForegroundColor Yellow
    # Close-up camera aimed directly at grounded bamboo raft (Unity X=[-12.1,-6.0], Y=[-1.34,-0.68], Z=[17.7,24.4]) & cormorant bird (X=-9.9, Y=0.3, Z=20.1)
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-5.0, 0.85, 11.2); lookAt = @(-9.6, -0.55, 20.4) } | Out-Null
    Start-Sleep -Milliseconds 450
    Save-AutoScreenshot "wave1_yangshuo_boat_duck_closeup.png" | Out-Null

    # Sky / karst peak framing for drifting clouds check (4s apart)
    Invoke-AutoAction @{ action = "set_camera"; pos = @(0.0, 1.55, -4.2); lookAt = @(-4.5, 4.6, 12.0) } | Out-Null
    Start-Sleep -Milliseconds 400
    $cloudSt0 = Invoke-AutoGet "/state" 5
    Save-AutoScreenshot "wave1_yangshuo_clouds_t0.png" | Out-Null
    Start-Sleep -Milliseconds 4000
    $cloudSt4 = Invoke-AutoGet "/state" 5
    Save-AutoScreenshot "wave1_yangshuo_clouds_t4.png" | Out-Null
    $cloudPhaseDelta = [double]$cloudSt4.cloudAnimationPhase - [double]$cloudSt0.cloudAnimationPhase
    Assert-True ($cloudSt0.cloudMaterialCount -ge 1 -and $cloudPhaseDelta -ge 3.0) "Yangshuo drifting clouds active (mats=$($cloudSt0.cloudMaterialCount), phase $($cloudSt0.cloudAnimationPhase) -> $($cloudSt4.cloudAnimationPhase), delta=$([Math]::Round($cloudPhaseDelta,2))s)"
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 250

    # Step 3A-UI: Wave 3 — 20-Frame Continuous Camera Sweep UI Follow Smoothness & Anti-Jitter Verification
    Write-Host "`n[Step 3A-UI] Wave 3: 20-Frame Continuous Camera Sweep UI Follow Smoothness Probe" -ForegroundColor Yellow
    $probeRes = Invoke-AutoGet "/ui-follow-probe" 25
    $probeJsonPath = Join-Path $OutDir "wave3_ui_follow_smoothness.json"
    ($probeRes | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $probeJsonPath -Encoding UTF8
    Assert-True ($probeRes.ok -eq $true -and $probeRes.passed -eq $true -and $probeRes.reverseBounceCount -eq 0 -and $probeRes.monotonicSettle -eq $true) "UI follow 20-frame sweep smooth & jitter-free (reverseBounces=$($probeRes.reverseBounceCount), monotonicSettle=$($probeRes.monotonicSettle), maxErr=$($probeRes.maxAngularErrorDeg) deg, finalErr=$($probeRes.finalAngularErrorDeg) deg, maxScreenJump=$($probeRes.maxScreenXJump))"

    # Step 3B: Stage 2 Regression - 8-Group Animated Gesture Guide Tray
    Write-Host "`n[Step 3B] Regression: 8-Group Animated Gesture Guide Tray" -ForegroundColor Yellow
    $rGuideOpen = Invoke-AutoAction @{ action = "toggle_gesture_guide"; enabled = $true }
    $guideState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.gestureGuideOpen -and $st.gestureGuideAtlasLoaded -and $st.gestureGuideCardCount -eq 8) { return $st }
        return $null
    } 5000 150
    if ($null -eq $guideState) { $guideState = Invoke-AutoGet "/state" 5 }
    Assert-True ($guideState.gestureGuideOpen -eq $true -and $guideState.gestureGuideAtlasLoaded -eq $true -and $guideState.gestureGuideCardCount -eq 8) "Gesture Guide loaded offline atlas (8/8 animated cards)"
    Start-Sleep -Milliseconds 350
    Save-AutoScreenshot "03b_gesture_guide_tray.png" | Out-Null
    Invoke-AutoAction @{ action = "toggle_gesture_guide"; enabled = $false } | Out-Null

    # Step 3C: Wave 2 Core — Exact Frame 143 Sync + 3-Phase Bottom-to-Top Dual-Actor Simultaneous Scan (Gold -> Blue)
    Write-Host "`n[Step 3C] Wave 2 Core: Frame 143 Sync + Bottom-to-Top Dual-Scan (DH Gold -> DH Blue)" -ForegroundColor Yellow
    # Frame closer so both upper-gold and lower-blue costume details + scan band are crystal clear
    Invoke-AutoAction @{ action = "set_camera"; pos = @(0.0, 1.35, -3.25); lookAt = @(0.0, 0.98, 0.0) } | Out-Null
    $rSeek143 = Invoke-AutoAction @{ action = "seek_frame"; frame = 143; pause = $true }
    Assert-True ($rSeek143.ok -eq $true -and $rSeek143.actorId -eq "dh-solo-gold" -and $rSeek143.actorFrameIndex -eq 143) "Seeked DH Gold to exact frame 143 (got $($rSeek143.actorFrameIndex)/$($rSeek143.actorTotalFrames))"
    Start-Sleep -Milliseconds 250
    Save-AutoScreenshot "wave2_yangshuo_dh_gold_f143.png" | Out-Null

    # Hold DualScan precisely at 0.50 to inspect upper-gold + lower-blue simultaneous split
    $rHold = Invoke-AutoAction @{ action = "freeze_swap_at"; scanProgress = 0.50 }
    Assert-True ($rHold.ok -eq $true) "Armed deterministic DualScan hold at scanProgress=0.50"

    $rSwap = Invoke-AutoAction @{ action = "trigger_slap_swipe" }
    Assert-True ($rSwap.ok -eq $true -and $rSwap.triggered -eq $true -and $rSwap.swapPhase -eq "PreHold" -and $rSwap.swapLockedFrame -eq 143) "Triggered slap swipe at frame 143 -> PreHold (lockedFrame=$($rSwap.swapLockedFrame))"

    # Verify re-entrancy guard safely ignores duplicate swipe while swapping
    $rReenter = Invoke-AutoAction @{ action = "trigger_slap_swipe" }
    Assert-True ($rReenter.ok -eq $true -and $rReenter.triggered -eq $false) "Re-entrant swipe during active swap safely ignored"

    $mid50State = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.swapPhase -eq "DualScan" -and $st.dualRendererActive -and [Math]::Abs([double]$st.swapScanProgress - 0.50) -le 0.03) { return $st }
        return $null
    } 8000 80
    if ($null -eq $mid50State) { $mid50State = Invoke-AutoGet "/state" 5 }
    Assert-True ($mid50State.swapPhase -eq "DualScan" -and $mid50State.dualRendererActive -eq $true -and $mid50State.swapLockedFrame -eq 143 -and [Math]::Abs([double]$mid50State.swapScanProgress - 0.50) -le 0.03) "DualScan reached mid-50% with dual renderers active at frame 143 (phase=$($mid50State.swapPhase), progress=$($mid50State.swapScanProgress), dual=$($mid50State.dualRendererActive))"
    Start-Sleep -Milliseconds 150
    Save-AutoScreenshot "wave2_swap_mid50_gold_to_blue_f143.png" | Out-Null

    # Release hold -> DualScan finishes -> PostHold -> resumes DH Blue directly from frame 143 -> 144 -> 145...
    Invoke-AutoAction @{ action = "freeze_swap_at"; scanProgress = -1.0 } | Out-Null
    $postSwapState = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.isActorSwapping -and $st.swapPhase -eq "Idle" -and $st.completedSwapCount -ge 1 -and $st.actorId -eq "dh-solo-blue" -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 10000 80
    if ($null -eq $postSwapState) { $postSwapState = Invoke-AutoGet "/state" 5 }
    $frameAfterSwap0 = [int]$postSwapState.actorFrameIndex
    Assert-True (-not $postSwapState.isActorSwapping -and $postSwapState.dualRendererActive -eq $false -and $postSwapState.actorId -eq "dh-solo-blue" -and $postSwapState.swapLockedFrame -eq 143 -and $frameAfterSwap0 -ge 143 -and $frameAfterSwap0 -le 180) "Dual-scan swap completed -> dh-solo-blue lockedFrame=143 and resumed at frame $frameAfterSwap0 (splats=$($postSwapState.splatCount))"
    Save-AutoScreenshot "wave2_swap_done_dh_blue_f143.png" | Out-Null

    Start-Sleep -Milliseconds 400
    $resumeLater = Invoke-AutoGet "/state" 5
    $frameAfterSwap1 = [int]$resumeLater.actorFrameIndex
    Assert-True ($frameAfterSwap1 -gt $frameAfterSwap0) "Post-swap playback advancing sequentially from 143+ (frame $frameAfterSwap0 -> $frameAfterSwap1, never reset to 0)"
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 200

    # Step 3D: Wave 3 — Xiata Soft Clouds + 3 Latin Stages (120k Clean v4 + Coastal Retreat Anti-Clip) + New Page 1 Flagship Offline Stages
    Write-Host "`n[Step 3D] Wave 3: Xiata Soft Clouds + 120k Clean Latin (Coastal No-Clip) + Snowfield & Basketball Offline" -ForegroundColor Yellow
    # 1. Xiata Ancient Path (Boss Fig 1 comparison — soft natural ridge clouds, zero harsh diagonal white crease)
    $rXiata = Invoke-AutoAction @{ action = "switch_stage"; stageId = "xiata-ancient-path"; autoStart = $true }
    Assert-True ($rXiata.ok -eq $true) "Switched offline to xiata-ancient-path"
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $xiataSt = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "xiata-ancient-path" -and $st.splatCount -gt 20000 -and $st.audioLoaded) { return $st }
        return $null
    } 15000 200
    if ($null -eq $xiataSt) { $xiataSt = Invoke-AutoGet "/state" 5 }
    Assert-True ($xiataSt.currentStageId -eq "xiata-ancient-path" -and $xiataSt.splatCount -gt 20000 -and $xiataSt.audioLoaded -eq $true) "Xiata Ancient Path live offline (splats=$($xiataSt.splatCount), clouds=$($xiataSt.cloudMaterialCount))"
    # Frame the green mountain ridge from Boss Fig 1 (yaw=68, pitch=-5) to verify soft natural mist with zero diagonal white crease
    Invoke-AutoAction @{ action = "set_camera"; yaw = 68; pitch = -5; distance = 4.2 } | Out-Null
    Start-Sleep -Milliseconds 500
    Save-AutoScreenshot "wave3_xiata_soft_clouds.png" | Out-Null

    # 2. 3 Latin Stages -> LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq (550f, <=120k pts, single-actor swap protection)
    $latinStages = @(
        @{ id = "coastal-retreat";   png = "wave3_coastal_retreat_no_clip.png" },
        @{ id = "madagascar-island"; png = "wave3_madagascar_latin120k.png" },
        @{ id = "seychelles-beach";  png = "wave3_seychelles_latin120k.png" }
    )
    foreach ($ls in $latinStages) {
        $rL = Invoke-AutoAction @{ action = "switch_stage"; stageId = $ls.id; autoStart = $true }
        Assert-True ($rL.ok -eq $true) "Switched offline to Latin stage $($ls.id)"
        Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
        $lState = Wait-Until {
            $st = Invoke-AutoGet "/state" 5
            if (-not $st.inOpening -and $st.currentStageId -eq $ls.id -and $st.actorId -eq "latin-solo-merge120k-clean" -and $st.splatCount -gt 80000 -and $st.splatCount -le 120000) { return $st }
            return $null
        } 15000 200
        if ($null -eq $lState) { $lState = Invoke-AutoGet "/state" 5 }
        Assert-True ($lState.actorId -eq "latin-solo-merge120k-clean" -and $lState.actorTotalFrames -eq 550 -and $lState.splatCount -gt 80000 -and $lState.splatCount -le 120000 -and $lState.hasSwapRoster -eq $false) "Stage $($ls.id) cast LatinSolo 120k clean v4 (splats=$($lState.splatCount), frames=$($lState.actorTotalFrames), swapRoster=$($lState.hasSwapRoster))"
        $rNoSwap = Invoke-AutoAction @{ action = "trigger_slap_swipe" }
        Assert-True ($rNoSwap.ok -eq $true -and $rNoSwap.triggered -eq $false -and $rNoSwap.isActorSwapping -eq $false) "Single-actor $($ls.id) safely ignored slap swipe"
        Start-Sleep -Milliseconds 500
        Save-AutoScreenshot $ls.png | Out-Null
    }

    # 3. New Page 1 Flagships #7 (snowfield-sunrise) & #8 (basketball-arena) Pure-Offline Verification
    foreach ($np in @(
        @{ id = "snowfield-sunrise"; png = "wave3_snowfield_sunrise.png" },
        @{ id = "basketball-arena";  png = "wave3_basketball_arena.png" }
    )) {
        $rNp = Invoke-AutoAction @{ action = "switch_stage"; stageId = $np.id; autoStart = $true }
        Assert-True ($rNp.ok -eq $true) "Switched offline to new Page 1 flagship $($np.id)"
        Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
        $npSt = Wait-Until {
            $st = Invoke-AutoGet "/state" 5
            if (-not $st.inOpening -and $st.currentStageId -eq $np.id -and $st.splatCount -gt 20000 -and $st.audioLoaded) { return $st }
            return $null
        } 15000 200
        if ($null -eq $npSt) { $npSt = Invoke-AutoGet "/state" 5 }
        Assert-True ($npSt.currentStageId -eq $np.id -and $npSt.actorId -eq "dh-solo-gold" -and $npSt.splatCount -gt 20000 -and $npSt.audioLoaded -eq $true -and [string]::IsNullOrEmpty($npSt.audioError)) "Offline flagship $($np.id) live with audio (splats=$($npSt.splatCount), audio=$($npSt.audioSourceStageId))"
        Start-Sleep -Milliseconds 550
        Save-AutoScreenshot $np.png | Out-Null
    }

    # Return to Yangshuo for Step 4 water reflection + props regression (and test water reflection during active DualScan too!)
    Invoke-AutoAction @{ action = "switch_stage"; stageId = "yangshuo-karst"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.currentStageId -eq "yangshuo-karst" -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 10000 200 | Out-Null

    # Step 4: Regression - Water Reflection + Upright Showcase Props Table
    Write-Host "`n[Step 4] Regression: Yangshuo Water Reflection + Upright 3DGS Props Table" -ForegroundColor Yellow
    $rRefl = Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $true }
    $rProps = Invoke-AutoAction @{ action = "toggle_props"; enabled = $true }
    Assert-True ($rRefl.ok -eq $true -and $rRefl.waterReflection -eq $true) "Enabled planar water reflection"
    Assert-True ($rProps.ok -eq $true -and $rProps.propsVisible -eq $true -and $rProps.activePropCount -ge 6) "Spawned upright display table + 5 3DGS props (count=$($rProps.activePropCount))"
    Invoke-AutoAction @{ action = "set_camera"; yaw = 0; pitch = 7; distance = 4.4 } | Out-Null
    Start-Sleep -Milliseconds 800
    $reflState = Invoke-AutoGet "/state" 5
    Assert-True ($reflState.hasWaterPlane -eq $true -and $reflState.renderGraphErrorCount -eq 0) "Yangshuo water reflection active with 0 RenderGraph errors"
    Save-AutoScreenshot "04_yangshuo_water_refl_props.png" | Out-Null

    # Step 5: Regression - Offline Snowfield Stage + Timed Props + Quick/Charged Snap + MR Hint
    Write-Host "`n[Step 5] Regression: Offline Snowfield Stage + Timed Props + Snap + MR Hint" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "toggle_props"; enabled = $false } | Out-Null
    $rCel = Invoke-AutoAction @{ action = "switch_stage"; stageId = "snowfield-sunrise"; autoStart = $true }
    Assert-True ($rCel.ok -eq $true) "Switched to snowfield-sunrise"
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null
    Start-Sleep -Milliseconds 700
    $celState = Invoke-AutoGet "/state" 5
    Assert-True ($celState.currentStageId -eq "snowfield-sunrise" -and $celState.audioLoaded -eq $true -and $celState.atmosphereActive -eq $true) "Snowfield Sunrise live offline with audio & snow atmosphere"
    Save-AutoScreenshot "06_traditional_stage.png" | Out-Null

    $rTimed = Invoke-AutoAction @{ action = "load_timed_props_demo"; appearSec = 12.0; dissolveSec = 19.0 }
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null; Start-Sleep -Milliseconds 200
    $tpBefore = Invoke-AutoGet "/state" 5
    Invoke-AutoAction @{ action = "seek"; timeSec = 15.0 } | Out-Null; Start-Sleep -Milliseconds 250
    $tpDuring = Invoke-AutoGet "/state" 5
    Invoke-AutoAction @{ action = "seek"; timeSec = 22.0 } | Out-Null; Start-Sleep -Milliseconds 250
    $tpAfter = Invoke-AutoGet "/state" 5
    Assert-True ($tpBefore.activePropCount -eq 0 -and $tpDuring.activePropCount -ge 6 -and $tpAfter.activePropCount -eq 0) "Timed props window [12,19]s verified (before=$($tpBefore.activePropCount), during=$($tpDuring.activePropCount), after=$($tpAfter.activePropCount))"
    Invoke-AutoAction @{ action = "toggle_props"; enabled = $false } | Out-Null

    $rQuick = Invoke-AutoAction @{ action = "trigger_snap"; mode = "quick" }
    $rCharged = Invoke-AutoAction @{ action = "trigger_snap"; mode = "charged" }
    Assert-True ($rQuick.snapAction -eq "LiveQuickCue" -and $rCharged.snapAction -eq "ReturnToStandby" -and $rCharged.standby -eq $true) "Quick vs Charged snap verified"
    Invoke-AutoAction @{ action = "trigger_snap"; mode = "quick" } | Out-Null
    Invoke-AutoAction @{ action = "seek"; timeSec = 8.0 } | Out-Null

    $rMr = Invoke-AutoAction @{ action = "toggle_mr"; enabled = $true }
    Start-Sleep -Milliseconds 400
    $mrState = Invoke-AutoGet "/state" 5
    Assert-True ($rMr.inVrMode -eq $false -and $mrState.mrDesktopHintVisible -eq $true) "MR mode + desktop fallback hint verified"
    Save-AutoScreenshot "07_pc_mr_hint.png" | Out-Null

    # Step 6: Back to Lobby -> verify instant cached covers
    Write-Host "`n[Step 6] Back to Lobby (Instant Cached Covers)" -ForegroundColor Yellow
    $backSw = [System.Diagnostics.Stopwatch]::StartNew()
    $rBack = Invoke-AutoAction @{ action = "back_to_lobby" }
    $backState = Invoke-AutoGet "/state" 5
    $backMs = $backSw.ElapsedMilliseconds
    Assert-True ($rBack.ok -eq $true -and $backState.inCinemaLobby -eq $true) "Returned to Cinema Lobby in ${backMs}ms"
    $backCovers = @($backState.shows | Where-Object { $_.coverLoaded -eq $true }).Count
    Assert-True ($backCovers -eq 8) "All 8 offline covers immediately available from cache ($backCovers/8)"
    Start-Sleep -Milliseconds 300
    Save-AutoScreenshot "08_back_to_lobby.png" | Out-Null

    # Step 7: Stage 4A - Online serve.py Remote Director E2E + Pagination + 6 Stages Visual Acceptance
    if (-not $SkipOnlinePaginationSmoke) {
        Write-Host "`n[Step 7] Stage 4A: Online serve.py Remote Director E2E + 6 Stages (temporary serve.py :$LanSmokePort)" -ForegroundColor Yellow
        $servePy = Join-Path $RepoRoot "serve.py"
        Assert-True (Test-Path -LiteralPath $servePy) "Found repo serve.py at $servePy"
        $pyCmd = Get-Command python -ErrorAction SilentlyContinue
        Assert-True ($null -ne $pyCmd) "Python executable available for temporary serve.py"

        if ($null -ne $pyCmd -and (Test-Path -LiteralPath $servePy)) {
            $serveOutLog = Join-Path $OutDir "serve_smoke_stdout.log"
            $serveErrLog = Join-Path $OutDir "serve_smoke_stderr.log"
            $serveProc = Start-Process -FilePath $pyCmd.Source `
                -ArgumentList @("`"$servePy`"", "--host", "127.0.0.1", "--port", $LanSmokePort.ToString()) `
                -WorkingDirectory $RepoRoot `
                -RedirectStandardOutput $serveOutLog `
                -RedirectStandardError $serveErrLog `
                -PassThru -WindowStyle Hidden

            $lanUrl = "http://127.0.0.1:$LanSmokePort"
            $serveUp = Wait-Until {
                $r = Invoke-RestMethod -Uri "$lanUrl/api/shows" -Method Get -TimeoutSec 3
                if ($r.items -and $r.items.Count -ge 20) { return $r }
                return $null
            } 12000 250
            Assert-True ($null -ne $serveUp) "Temporary serve.py responded on $lanUrl/api/shows (items=$($serveUp.items.Count))"

            if ($null -ne $serveUp) {
                $rConn = Invoke-AutoAction @{ action = "connect_lan"; url = $lanUrl }
                Assert-True ($rConn.ok -eq $true -and $rConn.connected -eq $true -and $rConn.totalShowCount -ge 28 -and $rConn.lobbyTotalPages -ge 4) "Connected to temporary serve.py (totalShows=$($rConn.totalShowCount), pages=$($rConn.lobbyTotalPages))"

                # Wait for Unity RemoteDirectorClient to register & open SSE stream with serve.py DirectorHub
                $dirReady = Wait-Until {
                    $st = Invoke-AutoGet "/state" 5
                    if ($st.directorConnected -and -not [string]::IsNullOrWhiteSpace($st.directorClientId)) { return $st }
                    return $null
                } 10000 200
                if ($null -eq $dirReady) { $dirReady = Invoke-AutoGet "/state" 5 }
                Assert-True ($dirReady.directorConnected -eq $true -and -not [string]::IsNullOrWhiteSpace($dirReady.directorClientId)) "Unity RemoteDirectorClient connected to serve.py (clientId=$($dirReady.directorClientId), name=$($dirReady.directorDeviceName))"

                $hubDevices = Wait-Until {
                    $d = Invoke-RestMethod -Uri "$lanUrl/ar/api/director/devices" -Method Get -TimeoutSec 5
                    $match = @($d.devices | Where-Object { $_.deviceId -eq $dirReady.directorClientId -and $_.online -eq $true })
                    if ($match.Count -ge 1) { return $match[0] }
                    return $null
                } 8000 200
                Assert-True ($null -ne $hubDevices) "serve.py /ar/api/director/devices lists Unity client online (deviceId=$($dirReady.directorClientId))"

                # Pagination regression check (Page 2 / Page 3 / Page 1 instant cache)
                $rP2 = Invoke-AutoAction @{ action = "lobby_page"; direction = "next" }
                Assert-True ($rP2.ok -eq $true -and $rP2.changed -eq $true -and $rP2.lobbyPage -eq 2) "Flipped lobby to Page 2 ($($rP2.lobbyPage)/$($rP2.lobbyTotalPages), cards=$($rP2.cardCount))"
                $p2Ready = Wait-Until {
                    $st = Invoke-AutoGet "/state" 5
                    if ($st.lobbyPage -eq 2 -and $st.allCoversLoaded) { return $st }
                    return $null
                } 8000 150
                if ($null -eq $p2Ready) { $p2Ready = Invoke-AutoGet "/state" 5 }
                $p2Loaded = @($p2Ready.shows | Where-Object { $_.coverLoaded -eq $true }).Count
                Assert-True ($p2Ready.lobbyPage -eq 2 -and $p2Loaded -ge 6) "Lobby Page 2 covers loaded ($p2Loaded/$($p2Ready.shows.Count))"
                Start-Sleep -Milliseconds 350
                Save-AutoScreenshot "lobby_online_page2.png" | Out-Null

                $rP3 = Invoke-AutoAction @{ action = "lobby_page"; direction = "next" }
                Assert-True ($rP3.ok -eq $true -and $rP3.changed -eq $true -and $rP3.lobbyPage -eq 3) "Flipped lobby to Page 3 ($($rP3.lobbyPage)/$($rP3.lobbyTotalPages), cards=$($rP3.cardCount))"
                $p3Ready = Wait-Until {
                    $st = Invoke-AutoGet "/state" 5
                    if ($st.lobbyPage -eq 3 -and $st.allCoversLoaded) { return $st }
                    return $null
                } 8000 150
                if ($null -eq $p3Ready) { $p3Ready = Invoke-AutoGet "/state" 5 }
                $p3Loaded = @($p3Ready.shows | Where-Object { $_.coverLoaded -eq $true }).Count
                Assert-True ($p3Ready.lobbyPage -eq 3 -and $p3Loaded -ge 6) "Lobby Page 3 covers loaded ($p3Loaded/$($p3Ready.shows.Count))"
                Start-Sleep -Milliseconds 350
                Save-AutoScreenshot "lobby_online_page3.png" | Out-Null

                $rP1 = Invoke-AutoAction @{ action = "lobby_page"; page = 1 }
                $p1Back = Invoke-AutoGet "/state" 5
                Assert-True ($rP1.lobbyPage -eq 1 -and $p1Back.allCoversLoaded -eq $true) "Returned to Page 1 with instant cached covers (0 re-download)"

                # Helper to dispatch a REAL Director command through serve.py HTTP API
                $directorTargetId = $dirReady.directorClientId
                function Send-DirectorCmd([string]$actionName, [hashtable]$payloadObj) {
                    $bodyHash = @{
                        targets = @($directorTargetId)
                        action = $actionName
                        payload = $payloadObj
                    }
                    $json = $bodyHash | ConvertTo-Json -Compress -Depth 6
                    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
                    return Invoke-RestMethod -Uri "$lanUrl/ar/api/director/command" -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 10
                }

                # Drive all 6 Stage 4A stages via REAL serve.py Remote Director commands!
                $stage4Targets = @(
                    @{ id = "basketball-arena"; png = "stage4_basketball_arena.png"; expectGrass = $false; minBlades = 0; sendSeparateSkip = $true },
                    @{ id = "sponza-courtyard"; png = "stage4_sponza_courtyard.png"; expectGrass = $false; minBlades = 0; sendSeparateSkip = $false },
                    @{ id = "xiata-valley";     png = "stage4_xiata_valley.png";     expectGrass = $false; minBlades = 0; sendSeparateSkip = $false },
                    @{ id = "bistro-plaza";     png = "stage4_bistro_plaza.png";     expectGrass = $false; minBlades = 0; sendSeparateSkip = $false },
                    @{ id = "panorama-meadow";  png = "stage4_panorama_meadow.png";  expectGrass = $true;  minBlades = 6000; sendSeparateSkip = $false },
                    @{ id = "steppe-horizon";   png = "stage4_steppe_horizon_grass.png"; expectGrass = $true; minBlades = 9000; sendSeparateSkip = $false }
                )

                foreach ($t in $stage4Targets) {
                    Write-Host "`n  [Director -> $($t.id)] Dispatching remote command via serve.py..." -ForegroundColor Cyan
                    $skipFlag = -not $t.sendSeparateSkip
                    $cmdRes = Send-DirectorCmd "selectShow" @{ showId = $t.id; autoStart = $true; skipIntro = $skipFlag }
                    Assert-True ($cmdRes.delivered -contains $directorTargetId) "Director hub delivered selectShow($($t.id)) (cmdId=$($cmdRes.cmdId))"

                    if ($t.sendSeparateSkip) {
                        $inShow = Wait-Until {
                            $st = Invoke-AutoGet "/state" 5
                            if (-not $st.inCinemaLobby -and $st.currentStageId -eq $t.id -and $st.splatCount -gt 20000) { return $st }
                            return $null
                        } 25000 250
                        Assert-True ($null -ne $inShow) "Loaded $($t.id) via Director command"
                        $skipRes = Send-DirectorCmd "skipIntro" @{}
                        Assert-True ($skipRes.delivered -contains $directorTargetId) "Director hub delivered skipIntro for $($t.id) (cmdId=$($skipRes.cmdId))"
                    }

                    $stLive = Wait-Until {
                        $st = Invoke-AutoGet "/state" 5
                        if (-not $st.inCinemaLobby -and -not $st.standby -and -not $st.inOpening -and
                            $st.currentStageId -eq $t.id -and $st.splatCount -gt 20000 -and $st.audioLoaded) {
                            return $st
                        }
                        return $null
                    } 25000 250
                    if ($null -eq $stLive) { $stLive = Invoke-AutoGet "/state" 5 }

                    Assert-True ($stLive.currentStageId -eq $t.id -and -not $stLive.inCinemaLobby -and -not $stLive.inOpening -and $stLive.splatCount -gt 20000) "Stage $($t.id) live via Director (actor=$($stLive.actorId), splats=$($stLive.splatCount), audio=$($stLive.audioSourceStageId), lastCmd=$($stLive.lastDirectorCommand))"
                    Assert-True ($stLive.audioLoaded -eq $true -and [string]::IsNullOrEmpty($stLive.audioError)) "Stage $($t.id) audio loaded cleanly (source=$($stLive.audioSourceStageId))"
                    if ($t.expectGrass) {
                        Assert-True ($stLive.hasHybridGrass -eq $true -and $stLive.hybridGrassBladeCount -ge $t.minBlades) "Stage $($t.id) hybrid grass active (mode=$($stLive.hybridGrassMode), blades=$($stLive.hybridGrassBladeCount))"
                    }
                    # Settle 800ms so stage meshes, cubemaps, hybrid grass & dancer settle crisply
                    Start-Sleep -Milliseconds 800
                    Save-AutoScreenshot $t.png | Out-Null
                }

                # Remote Director command: returnToCinema -> verify Unity returns to lobby & telemetry syncs back to serve.py
                Write-Host "`n  [Director -> returnToCinema] Returning to lobby via serve.py..." -ForegroundColor Cyan
                $retCmd = Send-DirectorCmd "returnToCinema" @{}
                Assert-True ($retCmd.delivered -contains $directorTargetId) "Director hub delivered returnToCinema (cmdId=$($retCmd.cmdId))"
                $lobbySynced = Wait-Until {
                    $st = Invoke-AutoGet "/state" 5
                    if ($st.inCinemaLobby -and $st.lastDirectorCommand -eq "returnToCinema") { return $st }
                    return $null
                } 10000 200
                Assert-True ($null -ne $lobbySynced) "Unity returned to Cinema Lobby via Director command (cmdCount=$($lobbySynced.directorCommandCount))"

                $hubSynced = Wait-Until {
                    $d = Invoke-RestMethod -Uri "$lanUrl/ar/api/director/devices" -Method Get -TimeoutSec 5
                    $m = @($d.devices | Where-Object { $_.deviceId -eq $directorTargetId -and $_.telemetry -and $_.telemetry.phase -eq "cinema" })
                    if ($m.Count -ge 1) { return $m[0] }
                    return $null
                } 8000 200
                Assert-True ($null -ne $hubSynced) "serve.py Director telemetry synced back to phase=cinema after returnToCinema"
            }
        }
    }

    # Verify runtime error counters before quitting
    $finalState = Invoke-AutoGet "/state" 5
    Assert-True ($finalState.exceptionCount -eq 0) "Runtime exceptionCount == 0 (got $($finalState.exceptionCount))"
    Assert-True ($finalState.renderGraphErrorCount -eq 0) "Runtime renderGraphErrorCount == 0 (got $($finalState.renderGraphErrorCount))"
    Assert-True ($finalState.kinematicWarningCount -eq 0) "Runtime kinematicWarningCount == 0 (got $($finalState.kinematicWarningCount))"
    Assert-True ($finalState.errorCount -eq 0) "Runtime errorCount == 0 (got $($finalState.errorCount))"

    # Restore default Balanced preset in PlayerPrefs so user starts clean next launch
    Invoke-AutoAction @{ action = "reset_quality_defaults" } | Out-Null

    # Graceful quit
    Invoke-AutoAction @{ action = "quit" } | Out-Null
    $exited = $proc.WaitForExit(10000)
    Assert-True $exited "LuminaPlayer.exe exited gracefully within 10s (exitCode=$($proc.ExitCode))"
}
finally {
    if ($serveProc -and -not $serveProc.HasExited) {
        try { $serveProc.Kill() } catch { }
        $serveProc.WaitForExit(3000) | Out-Null
        Write-Host "  [CLEANUP] Stopped temporary serve.py (PID $($serveProc.Id))" -ForegroundColor DarkGray
    }
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch { }
        $proc.WaitForExit(3000) | Out-Null
    }
    Remove-Item -LiteralPath $isolatedCwd -Recurse -Force -ErrorAction SilentlyContinue
}

# Step 8: Parse Player_e2e.log + verify every PNG screenshot is valid and non-blank
Write-Host "`n[Step 8] Log & Screenshot Integrity Assertions" -ForegroundColor Yellow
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

$serveErrLogPath = Join-Path $OutDir "serve_smoke_stderr.log"
if (-not $SkipOnlinePaginationSmoke -and (Test-Path -LiteralPath $serveErrLogPath)) {
    $serveErrText = Get-Content -Raw -LiteralPath $serveErrLogPath
    $httpBad = [regex]::Matches($serveErrText, '" (404|500) ', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    Assert-True ($httpBad.Count -eq 0) "serve.py backend log has 0 unexpected 404/500 responses (found $($httpBad.Count))"
    if ($httpBad.Count -gt 0) {
        $serveErrText -split "`n" | Where-Object { $_ -match '" (404|500) ' } | ForEach-Object { Write-Host "    [HTTP ERR] $_" -ForegroundColor Red }
    }
}

foreach ($png in $capturedFiles) {
    $fi = Get-Item -LiteralPath $png
    $chk = Test-PngNotSolid $png
    Assert-True ($fi.Length -gt 10240 -and $chk.ok) "PNG $(Split-Path -Leaf $png): $($fi.Length) B, avgLuma=$($chk.avgLuma), span=$($chk.lumaSpan), colors=$($chk.distinctColors)"
}

Write-Host "`n=== PC Wave 3 E2E Verification Summary ===" -ForegroundColor Cyan
if ($failures.Count -gt 0) {
    Write-Host "FAILED ($($failures.Count) assertion(s)):" -ForegroundColor Red
    foreach ($f in $failures) { Write-Host "  - $f" -ForegroundColor Red }
    exit 1
} else {
    Write-Host "ALL PC WAVE 3 E2E ASSERTIONS PASSED! Screenshots saved in $OutDir" -ForegroundColor Green
    exit 0
}
