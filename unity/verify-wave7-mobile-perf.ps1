param(
    [string]$ExePath = "",
    [string]$OutDir = "D:\Projects\i3DV\4D-Editing-Results\test-results\wave7-unity-mobile-perf",
    [int]$Port = 18777,
    [int]$Width = 1280,
    [int]$Height = 720,
    [int]$BenchRounds = 5,
    [int]$SamplesPerHalfRound = 6,
    [double]$MinPsnrDb = 42.0
)

$ErrorActionPreference = "Stop"

if (-not $ExePath) {
    $ExePath = Join-Path $PSScriptRoot "LuminaPlayer\Builds\Windows\LuminaPlayer.exe"
}
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "LuminaPlayer.exe not found at $ExePath. Run .\unity\build-lumina.ps1 -Action pc first."
}

$shotsDir = Join-Path $OutDir "pc-screenshots"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
New-Item -ItemType Directory -Force -Path $shotsDir | Out-Null

$logPath = Join-Path $OutDir "Player_wave7.log"
if (Test-Path -LiteralPath $logPath) { Remove-Item -LiteralPath $logPath -Force }

$isolatedCwd = Join-Path $env:TEMP ("lumina-wave7-e2e-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $isolatedCwd | Out-Null

$baseUrl = "http://127.0.0.1:$Port"
$failures = [System.Collections.Generic.List[string]]::new()
$stageResults = [System.Collections.Generic.List[object]]::new()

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
    $full = Join-Path $shotsDir $fileName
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

function Get-Stats([double[]]$vals) {
    $clean = @($vals | Where-Object { $_ -gt 0.0 } | Sort-Object)
    if ($clean.Count -eq 0) {
        return [ordered]@{ count = 0; median = 0.0; min = 0.0; max = 0.0; mean = 0.0 }
    }
    $mid = [int][Math]::Floor($clean.Count / 2)
    $median = if (($clean.Count % 2) -eq 1) { $clean[$mid] } else { 0.5 * ($clean[$mid - 1] + $clean[$mid]) }
    $sum = 0.0
    foreach ($v in $clean) { $sum += $v }
    return [ordered]@{
        count  = $clean.Count
        median = [Math]::Round($median, 3)
        min    = [Math]::Round($clean[0], 3)
        max    = [Math]::Round($clean[$clean.Count - 1], 3)
        mean   = [Math]::Round($sum / $clean.Count, 3)
    }
}

function Measure-PsnrPython([string]$pathA, [string]$pathB, [double[]]$roiBox) {
    $pyCode = @"
import json, math, struct, sys, zlib

def read_png_rgb(path):
    with open(path, 'rb') as f:
        data = f.read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'Not a PNG: {path}'
    pos = 8
    w = h = bit_depth = color_type = 0
    idat = bytearray()
    while pos < len(data):
        length, ctype = struct.unpack('>I4s', data[pos:pos+8])
        chunk = data[pos+8:pos+8+length]
        pos += 12 + length
        if ctype == b'IHDR':
            w, h, bit_depth, color_type, comp, filt, interlace = struct.unpack('>IIBBBBB', chunk)
            assert bit_depth == 8 and interlace == 0 and color_type in (2, 6), f'Unsupported PNG mode: {bit_depth}/{color_type}/{interlace}'
        elif ctype == b'IDAT':
            idat.extend(chunk)
        elif ctype == b'IEND':
            break
    bpp = 3 if color_type == 2 else 4
    stride = w * bpp
    raw = zlib.decompress(bytes(idat))
    out = bytearray(h * stride)
    prev = bytes(stride)
    for y in range(h):
        row_start = y * (stride + 1)
        ft = raw[row_start]
        src = raw[row_start + 1 : row_start + 1 + stride]
        cur = bytearray(stride)
        if ft == 0:
            cur[:] = src
        elif ft == 1:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (src[i] + left) & 0xFF
        elif ft == 2:
            for i in range(stride):
                cur[i] = (src[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (src[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                cur[i] = (src[i] + pr) & 0xFF
        else:
            raise ValueError(f'Unknown PNG filter {ft}')
        out[y * stride : (y + 1) * stride] = cur
        prev = cur
    return w, h, bpp, out

w1, h1, bpp1, buf1 = read_png_rgb(sys.argv[1])
w2, h2, bpp2, buf2 = read_png_rgb(sys.argv[2])
assert (w1, h1) == (w2, h2), f'shape mismatch: {(w1, h1)} vs {(w2, h2)}'
x0, y0, x1, y1 = [float(v) for v in sys.argv[3:7]]
ix0, ix1 = int(w1 * x0), int(w1 * x1)
iy0, iy1 = int(h1 * y0), int(h1 * y1)

def compute_region(rx0, ry0, rx1, ry1):
    sse = 0.0
    sae = 0.0
    max_diff = 0
    changed_gt2 = 0
    px_count = (rx1 - rx0) * (ry1 - ry0)
    for y in range(ry0, ry1):
        off1 = (y * w1 + rx0) * bpp1
        off2 = (y * w2 + rx0) * bpp2
        for _ in range(rx0, rx1):
            dr = abs(buf1[off1] - buf2[off2])
            dg = abs(buf1[off1 + 1] - buf2[off2 + 1])
            db = abs(buf1[off1 + 2] - buf2[off2 + 2])
            sse += dr * dr + dg * dg + db * db
            sae += dr + dg + db
            md = dr if dr >= dg else dg
            if db > md:
                md = db
            if md > max_diff:
                max_diff = md
            if md > 2:
                changed_gt2 += 1
            off1 += bpp1
            off2 += bpp2
    mse = sse / max(1, px_count * 3)
    mae = sae / max(1, px_count * 3)
    psnr = 99.99 if mse <= 1e-12 else 10.0 * math.log10((255.0 * 255.0) / mse)
    return {
        'psnrDb': round(psnr, 2),
        'mse': round(mse, 4),
        'mae': round(mae, 4),
        'maxDiff': int(max_diff),
        'changedGt2Pct': round(100.0 * changed_gt2 / max(1, px_count), 4),
    }

print(json.dumps({
    'full': compute_region(0, 0, w1, h1),
    'sceneExclHud': compute_region(0, 0, w1, min(h1, int(h1 * 0.805))),
    'roi': compute_region(ix0, iy0, ix1, iy1)
}))
"@
    $raw = & python -c $pyCode $pathA $pathB $roiBox[0] $roiBox[1] $roiBox[2] $roiBox[3]
    if ($LASTEXITCODE -ne 0) { throw "Python PSNR calculation failed for $pathA vs $pathB" }
    return ($raw | ConvertFrom-Json)
}

Write-Host "=== Wave 7 Mobile Vulkan 4DGS Perf & A/B PSNR Verification ===" -ForegroundColor Cyan
Write-Host "  Exe:    $ExePath"
Write-Host "  OutDir: $OutDir"
Write-Host "  Rounds: $BenchRounds alternating A/B rounds x $SamplesPerHalfRound samples/stage"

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
        if ($st.ok -and $st.inCinemaLobby -and $st.shows.Count -eq 8 -and $st.allCoversLoaded) { return $st }
        return $null
    } 20000 150
    Assert-True ($null -ne $lobby) "Offline Cinema Lobby booted cleanly (shows=$($lobby.shows.Count))"

    Write-Host "`n[1] Default Wave 7 Telemetry & Build 0.6.0 Verification" -ForegroundColor Yellow
    Assert-True ($lobby.buildInfo.version -eq "0.6.0") "Build version stamped as 0.6.0 (got $($lobby.buildInfo.version), banner=$($lobby.buildInfo.lobbyBanner))"
    Assert-True ($lobby.sortBitMode -eq "16bit" -and $lobby.sortPasses -eq 2) "Default sortBitMode=16bit, sortPasses=2 (got $($lobby.sortBitMode), passes=$($lobby.sortPasses))"
    Assert-True ($lobby.tightOpacityCutoff -eq $true) "Default tightOpacityCutoff=true (got $($lobby.tightOpacityCutoff))"
    Start-Sleep -Milliseconds 300
    Save-Shot "00_lobby_v060.png" | Out-Null

    # Smoke-test automation switches round-trip
    $r32 = Invoke-AutoAction @{ action = "set_sort_mode"; mode = "32bit" }
    $rCutOff = Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "off" }
    $stBaseCheck = Invoke-AutoGet "/state" 5
    Assert-True ($r32.ok -and $stBaseCheck.sortBitMode -eq "32bit" -and $stBaseCheck.sortPasses -eq 4) "set_sort_mode 32bit -> sortBitMode=32bit, sortPasses=4"
    Assert-True ($rCutOff.ok -and $stBaseCheck.tightOpacityCutoff -eq $false) "set_tight_cutoff off -> tightOpacityCutoff=false"

    $r16 = Invoke-AutoAction @{ action = "set_sort_mode"; mode = "16bit" }
    $rCutOn = Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "on" }
    $stOptCheck = Invoke-AutoGet "/state" 5
    Assert-True ($r16.ok -and $stOptCheck.sortBitMode -eq "16bit" -and $stOptCheck.sortPasses -eq 2) "set_sort_mode 16bit -> sortBitMode=16bit, sortPasses=2"
    Assert-True ($rCutOn.ok -and $stOptCheck.tightOpacityCutoff -eq $true) "set_tight_cutoff on -> tightOpacityCutoff=true"

    # 3 Representative Stages: Yangshuo (Dunhuang), Snowfield Sunrise (9-SH), Coastal Retreat (120k Latin)
    $stageSpecs = @(
        @{
            id = "yangshuo-karst"; label = "Yangshuo Karst (Dunhuang)"; prefix = "01_yangshuo_karst"; frame = 143
            camPos = @(-1.05, 1.65, -2.85); lookAt = @(-0.10, 0.78, 0.10)
            actorRoi = @(0.32, 0.14, 0.68, 0.80)
        },
        @{
            id = "snowfield-sunrise"; label = "Snowfield Sunrise (9-SH Fusion)"; prefix = "02_snowfield_sunrise"; frame = 133
            camPos = @(0.95, 1.55, -2.95); lookAt = @(0.0, 0.78, 0.0)
            actorRoi = @(0.32, 0.14, 0.68, 0.80)
        },
        @{
            id = "coastal-retreat"; label = "Coastal Retreat (120k Latin)"; prefix = "03_coastal_retreat"; frame = 90
            camPos = @(-1.15, 1.72, -3.45); lookAt = @(0.0, 0.65, -1.15)
            actorRoi = @(0.32, 0.14, 0.68, 0.78)
        }
    )

    foreach ($sp in $stageSpecs) {
        Write-Host "`n[Stage] $($sp.label) — A/B Baseline (32bit + Cutoff OFF) vs Optimized (16bit + Cutoff ON)" -ForegroundColor Yellow
        if ($sp.id -eq "yangshuo-karst") {
            Invoke-AutoAction @{ action = "open_show"; stageId = $sp.id; autoStart = $true } | Out-Null
        } else {
            Invoke-AutoAction @{ action = "switch_stage"; stageId = $sp.id; autoStart = $true } | Out-Null
        }
        Invoke-AutoAction @{ action = "skip_opening" } | Out-Null

        $ready = Wait-Until {
            $st = Invoke-AutoGet "/state" 5
            if (-not $st.inOpening -and $st.currentStageId -eq $sp.id -and $st.stageReady -and $st.actorReady -and $st.splatCount -gt 20000) { return $st }
            return $null
        } 20000 150
        Assert-True ($null -ne $ready) "Stage '$($sp.id)' live & ready (splats=$($ready.splatCount), fusion=$($ready.fusionMode), sh9=$($ready.sh9Active))"

        # Use Balanced preset (production default with 9-SH fusion), freeze exact actor frame & camera
        Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null
        Invoke-AutoAction @{ action = "seek_frame"; frame = $sp.frame; pause = $true } | Out-Null
        Invoke-AutoAction @{ action = "set_camera"; pos = $sp.camPos; lookAt = $sp.lookAt } | Out-Null
        # Temporarily zero camera breathing (reducedMotion=true -> 7 FPS gesture strip) and drifting particles
        # so consecutive Baseline vs Optimized captures isolate ONLY the 4DGS sort + cutoff renderer diff
        Invoke-AutoAction @{ action = "set_quality_option"; stageAtmosphere = $false; reducedMotion = $true } | Out-Null
        Start-Sleep -Milliseconds 300

        # Capture Baseline (32-bit 4-pass + tight cutoff OFF) and Optimized (16-bit 2-pass + tight cutoff ON)
        # synchronized within the same bottom gesture-strip animation frame (max 3 attempts if a tick boundary splits them)
        $pBase = $null
        $pOpt = $null
        $psnr = $null
        for ($attempt = 0; $attempt -lt 3; $attempt++) {
            Invoke-AutoAction @{ action = "set_sort_mode"; mode = "32bit" } | Out-Null
            Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "off" } | Out-Null
            # Wait for a fresh gesture-strip frame boundary so we get a clean ~135ms static window
            $fStart = [int](Invoke-AutoGet "/state" 5).liveGestureStripFrameIndex
            $swSync = [System.Diagnostics.Stopwatch]::StartNew()
            while ($swSync.ElapsedMilliseconds -lt 220) {
                $curF = [int](Invoke-AutoGet "/state" 5).liveGestureStripFrameIndex
                if ($curF -ne $fStart) { $fStart = $curF; break }
                Start-Sleep -Milliseconds 12
            }
            $stBase = Invoke-AutoGet "/state" 5
            $pBase = Save-Shot "$($sp.prefix)_baseline_32bit_cutoff_off.png"

            Invoke-AutoAction @{ action = "set_sort_mode"; mode = "16bit" } | Out-Null
            Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "on" } | Out-Null
            Start-Sleep -Milliseconds 35
            $stOpt = Invoke-AutoGet "/state" 5
            $pOpt = Save-Shot "$($sp.prefix)_optimized_16bit_cutoff_on.png"
            $stAfter = Invoke-AutoGet "/state" 5

            $psnr = Measure-PsnrPython $pBase $pOpt $sp.actorRoi
            if ([int]$stAfter.liveGestureStripFrameIndex -eq $fStart -or [double]$psnr.sceneExclHud.psnrDb -ge $MinPsnrDb) {
                break
            }
        }
        Assert-True ($stBase.sortBitMode -eq "32bit" -and $stBase.sortPasses -eq 4 -and $stBase.tightOpacityCutoff -eq $false) "$($sp.id) Baseline state confirmed (32bit/4-pass, cutoff=OFF)"
        Assert-True ($stOpt.sortBitMode -eq "16bit" -and $stOpt.sortPasses -eq 2 -and $stOpt.tightOpacityCutoff -eq $true) "$($sp.id) Optimized state confirmed (16bit/2-pass, cutoff=ON)"
        Assert-True ([double]$psnr.sceneExclHud.psnrDb -ge $MinPsnrDb) "$($sp.id) Scene PSNR (excl. animated HUD strip) = $($psnr.sceneExclHud.psnrDb) dB (>= $MinPsnrDb dB, MAE=$($psnr.sceneExclHud.mae), maxDiff=$($psnr.sceneExclHud.maxDiff), rawFull=$($psnr.full.psnrDb) dB)"
        Assert-True ([double]$psnr.roi.psnrDb -ge $MinPsnrDb) "$($sp.id) Actor-ROI PSNR = $($psnr.roi.psnrDb) dB (>= $MinPsnrDb dB, MAE=$($psnr.roi.mae), maxDiff=$($psnr.roi.maxDiff))"

        # Restore full Balanced atmosphere & motion for production visual shot & interleaved CPU/GPU frame timing bench
        Invoke-AutoAction @{ action = "set_quality_option"; stageAtmosphere = $true; reducedMotion = $false } | Out-Null
        Start-Sleep -Milliseconds 250
        $pProd = Save-Shot "$($sp.prefix)_production_v060.png"

        # Interleaved A/B CPU/GPU frame timing benchmark (alternating Baseline <-> Optimized to cancel drift)
        $baseCpu = [System.Collections.Generic.List[double]]::new()
        $baseGpu = [System.Collections.Generic.List[double]]::new()
        $baseInt = [System.Collections.Generic.List[double]]::new()
        $optCpu  = [System.Collections.Generic.List[double]]::new()
        $optGpu  = [System.Collections.Generic.List[double]]::new()
        $optInt  = [System.Collections.Generic.List[double]]::new()

        for ($round = 0; $round -lt $BenchRounds; $round++) {
            # Half A: Baseline
            Invoke-AutoAction @{ action = "set_sort_mode"; mode = "32bit" } | Out-Null
            Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "off" } | Out-Null
            Start-Sleep -Milliseconds 140
            for ($k = 0; $k -lt $SamplesPerHalfRound; $k++) {
                Start-Sleep -Milliseconds 45
                $s = Invoke-AutoGet "/state" 5
                $baseCpu.Add([double]$s.cpuFrameMs)
                $baseGpu.Add([double]$s.gpuFrameMs)
                $baseInt.Add([double]$s.frameIntervalMs)
            }

            # Half B: Optimized
            Invoke-AutoAction @{ action = "set_sort_mode"; mode = "16bit" } | Out-Null
            Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "on" } | Out-Null
            Start-Sleep -Milliseconds 140
            for ($k = 0; $k -lt $SamplesPerHalfRound; $k++) {
                Start-Sleep -Milliseconds 45
                $s = Invoke-AutoGet "/state" 5
                $optCpu.Add([double]$s.cpuFrameMs)
                $optGpu.Add([double]$s.gpuFrameMs)
                $optInt.Add([double]$s.frameIntervalMs)
            }
        }

        $bCpuStats = Get-Stats $baseCpu.ToArray()
        $bGpuStats = Get-Stats $baseGpu.ToArray()
        $bIntStats = Get-Stats $baseInt.ToArray()
        $oCpuStats = Get-Stats $optCpu.ToArray()
        $oGpuStats = Get-Stats $optGpu.ToArray()
        $oIntStats = Get-Stats $optInt.ToArray()

        Write-Host ("  [BENCH] {0}: CPU median {1} -> {2} ms | GPU median {3} -> {4} ms | FrameInt {5} -> {6} ms" -f `
            $sp.id, $bCpuStats.median, $oCpuStats.median, $bGpuStats.median, $oGpuStats.median, $bIntStats.median, $oIntStats.median) -ForegroundColor Cyan

        $stageResults.Add([ordered]@{
            stageId = $sp.id
            label = $sp.label
            frame = $sp.frame
            splatCount = $ready.splatCount
            sh9Active = $ready.sh9Active
            fusionMode = $ready.fusionMode
            screenshots = [ordered]@{
                baseline = $pBase
                optimized = $pOpt
                production = $pProd
            }
            psnr = $psnr
            timing = [ordered]@{
                rounds = $BenchRounds
                samplesPerSide = $BenchRounds * $SamplesPerHalfRound
                baseline = [ordered]@{ cpuMs = $bCpuStats; gpuMs = $bGpuStats; frameIntervalMs = $bIntStats }
                optimized = [ordered]@{ cpuMs = $oCpuStats; gpuMs = $oGpuStats; frameIntervalMs = $oIntStats }
            }
        })
    }

    # Ensure Wave 7 optimized defaults are active at exit
    Invoke-AutoAction @{ action = "set_sort_mode"; mode = "16bit" } | Out-Null
    Invoke-AutoAction @{ action = "set_tight_cutoff"; mode = "on" } | Out-Null
    Invoke-AutoAction @{ action = "set_quality_preset"; preset = "balanced" } | Out-Null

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
    Assert-True (-not $hasShaderErr) "Player_wave7.log contains ZERO 'Shader error in' lines"
    Assert-True (-not $hasRgErr) "Player_wave7.log contains ZERO RenderGraph errors"
    Assert-True (-not $hasExc) "Player_wave7.log contains ZERO C# exceptions"
}

$metricsOut = [ordered]@{
    timestamp = (Get-Date).ToString("o")
    exePath = $ExePath
    resolution = "${Width}x${Height}"
    minPsnrDb = $MinPsnrDb
    buildInfo = $lobby.buildInfo
    stages = $stageResults
    failures = $failures
}
$metricsPath = Join-Path $OutDir "wave7-metrics.json"
[System.IO.File]::WriteAllText($metricsPath, ($metricsOut | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
Write-Host "`nMetrics written to: $metricsPath" -ForegroundColor Cyan

Write-Host "`n=== Wave 7 Mobile Perf Verification Summary ===" -ForegroundColor Cyan
Write-Host "  Failures: $($failures.Count)"
if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
Write-Host "  ALL WAVE 7 A/B PSNR & TELEMETRY ASSERTIONS PASSED!" -ForegroundColor Green
exit 0
