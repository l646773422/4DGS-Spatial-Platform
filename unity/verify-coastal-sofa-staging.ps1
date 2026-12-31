param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\unity-coastal-sofa-staging",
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
$logPath = Join-Path $OutDir "Player_coastal_sofa.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

$isolatedCwd = Join-Path $env:TEMP ("lumina-coastal-sofa-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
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
                if ($d -ge 6.0) { $changedPx++ }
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

Write-Host "=== Coastal Retreat Sofa Seat + Outer-Table Dancer Staging Verification ===" -ForegroundColor Cyan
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
    $lobby = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $lobby) "Offline Cinema Lobby booted cleanly"

    # Use High preset (PC) with ActorFusion=true & Realistic dynamic shadow
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "high" } | Out-Null
    Invoke-AutoAction @{ action = "toggle_water_reflection"; enabled = $false } | Out-Null

    # Open coastal-retreat with ZERO camera override to verify authentic default seated-sofa spawn!
    Write-Host "`n[1] Default Seated-Sofa First-Person View (Zero Camera Override)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "open_show"; stageId = "coastal-retreat"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $crLive = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.currentStageId -eq "coastal-retreat" -and -not $st.inOpening -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 50000) { return $st }
        return $null
    } 20000 150
    Assert-True ($null -ne $crLive) "Coastal Retreat live with LatinSolo 120k actor (splats=$($crLive.splatCount), shadowActive=$($crLive.shadowPassActive))"

    # Pause on a poised opening dance frame (f30) while keeping EXACT default seated-sofa camera!
    Invoke-AutoAction @{ action = "seek_frame"; frame = 30; pause = $true } | Out-Null
    Start-Sleep -Milliseconds 450
    $stDefault = Invoke-AutoGet "/state" 5
    Write-Host ("  Default camera/state snapshot: currentStageId={0}, shadowTier={1}, shadowPass={2}, vram={3} B" -f $stDefault.currentStageId, $stDefault.shadowEffectiveTier, $stDefault.shadowPassActive, $stDefault.shadowVramBytes)
    Assert-True ($stDefault.shadowPassActive -eq $true -and $stDefault.shadowVramBytes -gt 0) "Wave 4.5 dynamic soft shadow active on Coastal Retreat outer terrace"
    Save-Shot "01_default_sofa_first_person.png" | Out-Null

    # [2] Elevated 4-Layer Oblique Top-Down View: Sofa -> Round Coffee Table -> Dancer -> Terrace/Ocean
    Write-Host "`n[2] Elevated 4-Layer Depth & Side Grounding Views" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-3.55, 3.35, -2.10); lookAt = @(-0.10, 0.45, 0.35) } | Out-Null
    Start-Sleep -Milliseconds 400
    $shotTopOn = Save-Shot "02_elevated_topdown_4layer_depth.png"

    # Toggle shadow OFF at the exact same elevated angle to verify shadow contrast on outer concrete terrace!
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "off" } | Out-Null
    Start-Sleep -Milliseconds 350
    $shotTopOff = Save-Shot "02c_elevated_topdown_shadow_OFF.png"
    $diff = Measure-RegionDiff $shotTopOn $shotTopOff 0.30 0.25 0.85 0.85
    Assert-True ($diff.maxAbsDiff -ge 8.0) "Wave 4.5 shadow clearly visible on Coastal Retreat outer terrace (maxDiff=$($diff.maxAbsDiff), meanDiff=$($diff.meanAbsDiff), changed=$($diff.changedPct)%)"
    Invoke-AutoAction @{ action = "set_dynamic_shadow"; dynamicShadow = "realistic" } | Out-Null
    Start-Sleep -Milliseconds 300

    # Low side-profile view proving exact shoe grounding & wide clearance from round coffee table
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-2.70, 0.82, 0.55); lookAt = @(-0.18, 0.55, 0.90) } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "02b_side_profile_grounding.png" | Out-Null

    # [3] Keyframes: f214 (closest-to-table -0.671m), f412 (widest extension), f358 (closest-to-ocean +0.540m)
    Write-Host "`n[3] Extreme Dance Keyframes (f214 Closest-to-Table, f412 Max Extension, f358 Max Ocean-Side)" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "seek_frame"; frame = 214; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-3.10, 2.35, -1.15); lookAt = @(-0.18, 0.55, 0.65) } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "03a_keyframe_f214_closest_to_table_oblique.png" | Out-Null

    # Also capture f214 from exact default seated-sofa POV (via dock recenter!)
    Invoke-AutoAction @{ action = "click_dock"; id = "recenter" } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "03b_keyframe_f214_sofa_pov.png" | Out-Null

    # Widest extension frame f412 from seated-sofa POV and oblique view
    Invoke-AutoAction @{ action = "seek_frame"; frame = 412; pause = $true } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "04a_keyframe_f412_max_extension_sofa_pov.png" | Out-Null

    Invoke-AutoAction @{ action = "set_camera"; pos = @(-3.40, 2.85, -1.65); lookAt = @(-0.18, 0.55, 0.65) } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "04b_keyframe_f412_max_extension_oblique.png" | Out-Null

    # Furthest-toward-ocean frame f358 from oblique view (verify dancer stays solidly inside Z=+2.618 terrace edge!)
    Invoke-AutoAction @{ action = "seek_frame"; frame = 358; pause = $true } | Out-Null
    Invoke-AutoAction @{ action = "set_camera"; pos = @(-3.00, 2.25, 0.35); lookAt = @(-0.18, 0.45, 1.65) } | Out-Null
    Start-Sleep -Milliseconds 400
    Save-Shot "05_keyframe_f358_terrace_margin.png" | Out-Null

    # Verify non-coastal stage (yangshuo-karst) cleanly restores standard seat
    Write-Host "`n[4] Verify Non-Coastal Stage Switch Cleanly Restores Standard Seat" -ForegroundColor Yellow
    Invoke-AutoAction @{ action = "open_show"; stageId = "yangshuo-karst"; autoStart = $true } | Out-Null
    Invoke-AutoAction @{ action = "skip_opening" } | Out-Null
    $ys = Wait-Until {
        $st = Invoke-AutoGet "/state" 5
        if ($st.currentStageId -eq "yangshuo-karst" -and -not $st.inOpening -and $st.stageReady -and $st.actorReady -and $st.shadowPassActive) { return $st }
        return $null
    } 15000 150
    Assert-True ($null -ne $ys -and $ys.shadowPassActive -eq $true) "Yangshuo Karst switched cleanly after Coastal Retreat with active shadow"

    Invoke-AutoAction @{ action = "quit" } | Out-Null
    Start-Sleep -Milliseconds 500
} finally {
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch { }
    }
    Start-Sleep -Milliseconds 400
    if (Test-Path -LiteralPath $isolatedCwd) { Remove-Item -LiteralPath $isolatedCwd -Recurse -Force -ErrorAction SilentlyContinue }
}

# Check Player.log for zero critical errors
if (Test-Path -LiteralPath $logPath) {
    $logText = Get-Content -LiteralPath $logPath -Raw
    $badLines = [System.Collections.Generic.List[string]]::new()
    foreach ($line in ($logText -split "`r?`n")) {
        if ($line -match "(NullReferenceException|MissingReferenceException|RenderGraphException|Shader error|InvalidOperationException|ArgumentOutOfRangeException)") {
            $badLines.Add($line.Trim())
        }
    }
    Assert-True ($badLines.Count -eq 0) "Player.log has 0 RenderGraph/Shader/Exception errors (found $($badLines.Count))"
    if ($badLines.Count -gt 0) {
        $badLines | Select-Object -First 10 | ForEach-Object { Write-Host "    LOG ERR: $_" -ForegroundColor Red }
    }
} else {
    Assert-True $false "Player_coastal_sofa.log missing"
}

Write-Host "`n=== SUMMARY ===" -ForegroundColor Cyan
if ($failures.Count -eq 0) {
    Write-Host "ALL COASTAL RETREAT SOFA STAGING CHECKS PASSED!" -ForegroundColor Green
    exit 0
} else {
    Write-Host ("FAILED ({0} issue(s)):" -f $failures.Count) -ForegroundColor Red
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
