param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\unity-vfx-lens-palm-polish",
    [int]$Port = 18771,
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
$logPath = Join-Path $OutDir "Player_vfx_e2e.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

$isolatedCwd = Join-Path $env:TEMP ("lumina-vfx-e2e-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $isolatedCwd | Out-Null

$baseUrl = "http://127.0.0.1:$Port"
$failures = [System.Collections.Generic.List[string]]::new()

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
    return $full
}

function Wait-Until([scriptblock]$predicate, [int]$timeoutMs = 10000, [int]$pollMs = 100) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        try {
            $res = & $predicate
            if ($res) { return $res }
        } catch { }
        Start-Sleep -Milliseconds $pollMs
    }
    return $null
}

function Vec3Dist($a, $b) {
    $dx = [double]$a[0] - [double]$b[0]
    $dy = [double]$a[1] - [double]$b[1]
    $dz = [double]$a[2] - [double]$b[2]
    return [Math]::Sqrt($dx * $dx + $dy * $dy + $dz * $dz)
}

Write-Host "=== Lumina VFX Polish E2E (X-Ray Lens + Palm Dancer Vanish->Gap->Appear) ===" -ForegroundColor Cyan
Write-Host "  Exe:    $ExePath"
Write-Host "  OutDir: $OutDir"
Write-Host "  Port:   $Port"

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
    # 1. Offline boot -> Cinema Lobby
    $lobby = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8 -and $st.allCoversLoaded) { return $st }
        return $null
    } 20000 150
    Assert-True ($null -ne $lobby) "Offline boot to Cinema Lobby (8/8 covers)"

    # 2. Enter Yangshuo Karst live theatre
    Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $live = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if (-not $st.inOpening -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 20000) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $live) "Entered yangshuo-karst live (splats=$($live.splatCount))"

    # Frame full dancer cleanly so both stage position and foreground palm zone are clearly visible
    Invoke-AutoAction @{ action = "set_camera"; pos = @(0.0, 1.38, -3.55); lookAt = @(0.0, 0.94, 0.0) } | Out-Null
    Start-Sleep -Milliseconds 350
    $baseSt = Invoke-AutoGet "/state" 5
    $stagePos0 = $baseSt.actorPos
    $stageH0 = [double]$baseSt.actorTargetHeight
    Assert-True ($stageH0 -ge 1.4 -and $baseSt.palmPhase -eq "StageIdle" -and $baseSt.xrayMode -eq 0) "Baseline clean (stageH=$stageH0, pos=$($stagePos0 -join ','))"
    Save-AutoScreenshot "00_stage_baseline.png" | Out-Null

    # 3A. X-Ray Lens: Bare-hand Eye-Aperture View-Ray Projection (0.52m in front of camera looking at dancer 3.55m away!)
    Write-Host "`n[Step 3A] X-Ray Lens: Bare-Hand View-Ray Aperture Projection (Core Dissection)" -ForegroundColor Yellow
    $rHandLens = Invoke-AutoAction @{ action = "set_xray_lens"; lensMode = 1; source = "hand"; radius = 0.095 }
    Assert-True ($rHandLens.ok -eq $true -and $rHandLens.xrayMode -eq 1 -and $rHandLens.xraySource -eq "hand") "Activated hand-aperture X-Ray Lens Mode 1"
    $handLensSt = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.xrayMode -eq 1 -and $st.xrayRingVisible -and [double]$st.xrayLensRadius -ge 0.085) { return $st }
        return $null
    } 4000 80
    if ($null -eq $handLensSt) { $handLensSt = Invoke-AutoGet "/state" 5 }
    Assert-True ($handLensSt.xrayMode -eq 1 -and $handLensSt.xrayRingVisible -eq $true -and [double]$handLensSt.xrayLensRadius -ge 0.085) "Hand-aperture reticle & iris opened cleanly (r=$($handLensSt.xrayLensRadius)m, ring=$($handLensSt.xrayRingVisible))"
    Start-Sleep -Milliseconds 200
    Save-AutoScreenshot "01_xray_lens_hand_aperture_core.png" | Out-Null

    # 3B. X-Ray Lens: Controller Spectral Depth (Mode 2) & Dock button instant activation
    Write-Host "`n[Step 3B] X-Ray Lens: Controller Spectral Depth + Dock Button Toggle" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_xray_lens"; lensMode = 2; source = "controller"; radius = 0.44 } | Out-Null
    Start-Sleep -Milliseconds 350
    $specSt = Invoke-AutoGet "/state" 5
    Assert-True ($specSt.xrayMode -eq 2 -and $specSt.xrayRingVisible -eq $true) "Controller Spectral Depth lens active (r=$($specSt.xrayLensRadius)m)"
    Save-AutoScreenshot "02_xray_lens_spectral.png" | Out-Null

    Invoke-AutoAction @{ action = "set_xray_lens"; lensMode = 0 } | Out-Null
    $lensOff = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.xrayMode -eq 0 -and -not $st.xrayRingVisible) { return $st }
        return $null
    } 3000 80
    Assert-True ($null -ne $lensOff) "X-Ray Lens iris closed & reticle hidden cleanly"

    # Dock button click immediately enables lens & reticle
    Invoke-AutoAction @{ action = "click_dock"; id = "lens" } | Out-Null
    $dockLens = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.xrayMode -eq 1 -and $st.xrayRingVisible) { return $st }
        return $null
    } 3000 80
    Assert-True ($null -ne $dockLens) "Dock 'lens' button immediately activated X-Ray Lens & reticle"
    Invoke-AutoAction @{ action = "set_xray_lens"; lensMode = 0 } | Out-Null
    Start-Sleep -Milliseconds 300

    # 4. Palm Dancer: Stage 1 (Stage Vanish) -> Stage 2 (Invisible Gap) -> Stage 3 (Palm Appear & Active) -> Symmetric Exit
    Write-Host "`n[Step 4] Palm Dancer: Vanish on Stage -> Invisible Gap -> Materialize on Palm -> Symmetric Exit" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "freeze_palm_at"; phase = "EnteringVanish"; holdProgress = 0.55 } | Out-Null
    Invoke-AutoAction @{ action = "set_palm_mode"; enabled = $true } | Out-Null
    $stVanish = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmPhase -eq "EnteringVanish" -and [double]$st.palmPhaseProgress -ge 0.52) { return $st }
        return $null
    } 4000 60
    if ($null -eq $stVanish) { $stVanish = Invoke-AutoGet "/state" 5 }
    $distStageVanish = Vec3Dist $stVanish.actorPos $stagePos0
    Assert-True ($stVanish.palmPhase -eq "EnteringVanish" -and $stVanish.palmAtHand -eq $false -and $distStageVanish -lt 0.05 -and [double]$stVanish.actorTargetHeight -ge 1.4 -and [double]$stVanish.palmOpacity -gt 0.05 -and [double]$stVanish.palmOpacity -lt 0.85) "Stage 1 EnteringVanish stays rooted on stage (dist=$([Math]::Round($distStageVanish,3))m, h=$($stVanish.actorTargetHeight)m, op=$($stVanish.palmOpacity))"
    Start-Sleep -Milliseconds 120
    Save-AutoScreenshot "03_palm_stage1_vanishing_on_stage.png" | Out-Null

    # Stage 2: Invisible Gap
    Invoke-AutoAction @{ action = "freeze_palm_at"; phase = "EnteringGap"; holdProgress = 0.50 } | Out-Null
    $stGap = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmPhase -eq "EnteringGap") { return $st }
        return $null
    } 4000 60
    if ($null -eq $stGap) { $stGap = Invoke-AutoGet "/state" 5 }
    Assert-True ($stGap.palmPhase -eq "EnteringGap" -and $stGap.palmVisible -eq $false -and [double]$stGap.palmOpacity -eq 0.0 -and $stGap.palmAtHand -eq $true -and [double]$stGap.actorTargetHeight -le 0.30) "Stage 2 EnteringGap 100% invisible while relocated to palm (op=$($stGap.palmOpacity), vis=$($stGap.palmVisible), h=$($stGap.actorTargetHeight)m)"
    Start-Sleep -Milliseconds 120
    Save-AutoScreenshot "04_palm_stage2_invisible_gap.png" | Out-Null

    # Stage 3A: Materializing on Palm
    Invoke-AutoAction @{ action = "freeze_palm_at"; phase = "EnteringAppear"; holdProgress = 0.48 } | Out-Null
    $stAppear = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmPhase -eq "EnteringAppear" -and [double]$st.palmPhaseProgress -ge 0.45) { return $st }
        return $null
    } 4000 60
    if ($null -eq $stAppear) { $stAppear = Invoke-AutoGet "/state" 5 }
    Assert-True ($stAppear.palmPhase -eq "EnteringAppear" -and $stAppear.palmAtHand -eq $true -and $stAppear.palmVisible -eq $true -and [double]$stAppear.palmOpacity -gt 0.1 -and [double]$stAppear.palmOpacity -lt 0.95) "Stage 3A EnteringAppear coalescing on palm (op=$($stAppear.palmOpacity), h=$($stAppear.actorTargetHeight)m)"
    Start-Sleep -Milliseconds 120
    Save-AutoScreenshot "05_palm_stage3a_palm_appearing.png" | Out-Null

    # Stage 3B: Settled PalmActive
    Invoke-AutoAction @{ action = "freeze_palm_at"; phase = "clear" } | Out-Null
    $stActive = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmPhase -eq "PalmActive" -and [double]$st.palmOpacity -ge 0.99) { return $st }
        return $null
    } 4000 60
    if ($null -eq $stActive) { $stActive = Invoke-AutoGet "/state" 5 }
    $distFromStageAtPalm = Vec3Dist $stActive.actorPos $stagePos0
    Assert-True ($stActive.palmPhase -eq "PalmActive" -and $stActive.palmAtHand -eq $true -and $stActive.palmModeActive -eq $true -and $distFromStageAtPalm -gt 1.5 -and [double]$stActive.actorTargetHeight -le 0.30) "Stage 3B PalmActive settled on palm (distFromStage=$([Math]::Round($distFromStageAtPalm,2))m, h=$($stActive.actorTargetHeight)m)"
    Start-Sleep -Milliseconds 150
    Save-AutoScreenshot "06_palm_stage3b_palm_active.png" | Out-Null

    # Symmetric Exit back to Stage
    Invoke-AutoAction @{ action = "set_palm_mode"; enabled = $false } | Out-Null
    $stExited = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.palmPhase -eq "StageIdle" -and -not $st.palmAtHand -and [double]$st.palmOpacity -ge 0.99) { return $st }
        return $null
    } 5000 80
    if ($null -eq $stExited) { $stExited = Invoke-AutoGet "/state" 5 }
    $distRestored = Vec3Dist $stExited.actorPos $stagePos0
    Assert-True ($stExited.palmPhase -eq "StageIdle" -and $stExited.palmModeActive -eq $false -and $distRestored -lt 0.05 -and [Math]::Abs([double]$stExited.actorTargetHeight - $stageH0) -lt 0.02) "Symmetric exit returned dancer cleanly to original stage pose (dist=$([Math]::Round($distRestored,3))m, h=$($stExited.actorTargetHeight)m)"
    Start-Sleep -Milliseconds 150
    Save-AutoScreenshot "07_palm_exited_back_to_stage.png" | Out-Null

    # 5. Hygiene check: enter Palm + Lens then back_to_lobby -> zero state leakage
    Write-Host "`n[Step 5] Back-to-Lobby Clean Reset & Log Hygiene" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_xray_lens"; lensMode = 1; source = "hand" } | Out-Null
    Invoke-AutoAction @{ action = "set_palm_mode"; enabled = $true } | Out-Null
    Start-Sleep -Milliseconds 250
    Invoke-AutoAction @{ action = "back_to_lobby" } | Out-Null
    Start-Sleep -Milliseconds 300
    $lobbyAfter = Invoke-AutoGet "/state" 5
    Assert-True ($lobbyAfter.inCinemaLobby -eq $true -and $lobbyAfter.xrayMode -eq 0 -and $lobbyAfter.xrayRingVisible -eq $false -and $lobbyAfter.palmModeActive -eq $false -and $lobbyAfter.palmPhase -eq "StageIdle") "Back-to-lobby cleanly reset X-Ray Lens & Palm state with zero leakage"
    Assert-True ($lobbyAfter.errorCount -eq 0 -and $lobbyAfter.renderGraphErrorCount -eq 0 -and $lobbyAfter.exceptionCount -eq 0) "Zero runtime Unity errors/exceptions/RenderGraph errors (err=$($lobbyAfter.errorCount), rg=$($lobbyAfter.renderGraphErrorCount), exc=$($lobbyAfter.exceptionCount))"

    Invoke-AutoAction @{ action = "quit" } | Out-Null
    $proc.WaitForExit(8000) | Out-Null
} finally {
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch { }
    }
    if (Test-Path -LiteralPath $isolatedCwd) {
        Remove-Item -LiteralPath $isolatedCwd -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# Verify Player.log has zero errors / exceptions
if (Test-Path -LiteralPath $logPath) {
    $errLines = @(Select-String -Path $logPath -Pattern "NullReferenceException|ArgumentException|InvalidOperationException|MissingReferenceException|\[Error\]|Shader error|RenderGraphException" -ErrorAction SilentlyContinue)
    Assert-True ($errLines.Count -eq 0) "Player_vfx_e2e.log zero errors/exceptions (found $($errLines.Count))"
    if ($errLines.Count -gt 0) {
        $errLines | Select-Object -First 10 | ForEach-Object { Write-Host "    LOG: $($_.Line)" -ForegroundColor Red }
    }
} else {
    Assert-True $false "Player_vfx_e2e.log missing at $logPath"
}

Write-Host "`n=== VFX Polish E2E Summary: failures=$($failures.Count) ===" -ForegroundColor Cyan
if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
exit 0
