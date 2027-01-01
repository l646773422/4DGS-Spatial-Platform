param(
    [string]$RepoRoot = "",
    [string]$OutputDir = "",
    [switch]$Clean,
    [switch]$AutoSyncCos
)

$ErrorActionPreference = "Stop"

if (-not $RepoRoot) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
if (-not $OutputDir) {
    $OutputDir = Join-Path $PSScriptRoot "LuminaPlayer\Assets\StreamingAssets\LuminaBundle"
}

$flagshipShows = @(
    "yangshuo-karst",
    "xiata-ancient-path",
    "heidu-mountain",
    "coastal-retreat",
    "madagascar-island",
    "seychelles-beach",
    "snowfield-sunrise",
    "basketball-arena"
)

$defaultShowId = "yangshuo-karst"

$showTitleOverrides = @{
    "snowfield-sunrise" = "雪原日出"
}

$filesToSync = [System.Collections.Generic.List[string]]::new()
$fileSources = @{}
$seenPaths = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

function Resolve-OptionalAssetRepoRoot {
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot ".git"))) {
            return $null
        }
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $raw = & git -C $RepoRoot rev-parse --show-toplevel --git-common-dir 2>$null
        $ErrorActionPreference = $prevEap
        if ($LASTEXITCODE -eq 0 -and $raw) {
            $lines = @($raw | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            if ($lines.Count -lt 2) { return $null }
            $topLevel = [System.IO.Path]::GetFullPath($lines[0]).TrimEnd('\', '/')
            $repoFull = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
            if ($topLevel -ine $repoFull) { return $null }
            $trimmed = $lines[1]
            $gitCommon = if ([System.IO.Path]::IsPathRooted($trimmed)) {
                [System.IO.Path]::GetFullPath($trimmed)
            } else {
                [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $trimmed))
            }
            if ((Split-Path -Leaf $gitCommon) -ieq ".git") {
                return (Split-Path -Parent $gitCommon)
            }
        }
    } catch { }
    return $null
}

$OptionalAssetRoot = Resolve-OptionalAssetRepoRoot

if ($AutoSyncCos) {
    $cosSyncScript = Join-Path $RepoRoot "tools\assets\sync-cos-assets.py"
    if (-not (Test-Path -LiteralPath $cosSyncScript -PathType Leaf) -and $OptionalAssetRoot) {
        $cosSyncScript = Join-Path $OptionalAssetRoot "tools\assets\sync-cos-assets.py"
    }
    if (-not (Test-Path -LiteralPath $cosSyncScript -PathType Leaf)) {
        throw "COS asset sync script missing: tools/assets/sync-cos-assets.py"
    }
    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if (-not $pyCmd) { $pyCmd = Get-Command python3 -ErrorAction SilentlyContinue }
    if (-not $pyCmd) { throw "Python interpreter not found for -AutoSyncCos." }
    foreach ($cosProfile in @("flagship", "actors")) {
        $syncArgs = @($cosSyncScript, "--repo-root", $RepoRoot, "pull", "--profile", $cosProfile)
        if ($OptionalAssetRoot) { $syncArgs += "--common-repo" }
        Write-Host "[LuminaBundle] Auto-syncing COS $cosProfile assets..." -ForegroundColor Cyan
        & $pyCmd.Source @syncArgs
        if ($LASTEXITCODE -ne 0) {
            throw "COS $cosProfile asset sync failed with exit code $LASTEXITCODE"
        }
    }
}

function Resolve-BundleRelFilePath([string]$rel) {
    $norm = $rel.Replace('\', '/').TrimStart('/')
    $local = Join-Path $RepoRoot ($norm.Replace('/', '\'))
    if (Test-Path -LiteralPath $local -PathType Leaf) {
        return $local
    }
    if ($OptionalAssetRoot) {
        $fallback = Join-Path $OptionalAssetRoot ($norm.Replace('/', '\'))
        if (Test-Path -LiteralPath $fallback -PathType Leaf) {
            return $fallback
        }
    }
    return $null
}

function Add-BundleRelFile([string]$rel) {
    $norm = $rel.Replace('\', '/').TrimStart('/')
    $src = Resolve-BundleRelFilePath $norm
    if (-not $src) {
        $checked = if ($OptionalAssetRoot) { "$RepoRoot and $OptionalAssetRoot" } else { $RepoRoot }
        throw "Required offline bundle asset missing: $norm (checked: $checked). Run: python tools/assets/sync-cos-assets.py pull --profile flagship"
    }
    if ($seenPaths.Add($norm)) {
        $filesToSync.Add($norm)
        $fileSources[$norm] = $src
    }
}

function Add-OptionalBundleRelFile([string]$rel, [switch]$AllowCommonRepoFallback) {
    $norm = $rel.Replace('\', '/').TrimStart('/')
    $src = Join-Path $RepoRoot ($norm.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $src -PathType Leaf) -and $AllowCommonRepoFallback -and $OptionalAssetRoot) {
        $fallback = Join-Path $OptionalAssetRoot ($norm.Replace('/', '\'))
        if (Test-Path -LiteralPath $fallback -PathType Leaf) {
            $src = $fallback
        }
    }
    if ((Test-Path -LiteralPath $src -PathType Leaf) -and $seenPaths.Add($norm)) {
        $filesToSync.Add($norm)
        $fileSources[$norm] = $src
        return $true
    }
    return $false
}

function Add-AuthoritativeGsseqFile([string]$fileName, [string]$bundleRel) {
    $norm = $bundleRel.Replace('\', '/').TrimStart('/')
    $candidates = [System.Collections.Generic.List[string]]::new()
    if ($env:LUMINA_GSSEQ_DIST_DIR) {
        $candidates.Add((Join-Path $env:LUMINA_GSSEQ_DIST_DIR $fileName))
    }
    $candidates.Add((Join-Path (Join-Path $RepoRoot "dist") $fileName))
    if ($OptionalAssetRoot -and ([System.IO.Path]::GetFullPath($OptionalAssetRoot) -ine [System.IO.Path]::GetFullPath($RepoRoot))) {
        $candidates.Add((Join-Path (Join-Path $OptionalAssetRoot "dist") $fileName))
    }

    $src = $null
    foreach ($cand in $candidates) {
        if ($cand -and (Test-Path -LiteralPath $cand -PathType Leaf)) {
            $src = $cand
            break
        }
    }
    if (-not $src) {
        throw "Required authoritative .gsseq asset missing: $fileName (checked: $($candidates -join '; ')). Run: python tools/assets/sync-cos-assets.py pull --profile actors (or pass -AutoSyncCos)"
    }
    if ($seenPaths.Add($norm)) {
        $filesToSync.Add($norm)
        $fileSources[$norm] = $src
    }
}

# 1. Actor catalog + 3 authoritative Wave 3 .gsseq actors (120k clean v4 Latin + Dunhuang Gold/Blue v4)
Add-BundleRelFile "ar/content/catalog.json"
$bundledActors = @(
    @{ file = "LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq"; rel = "ar/content/actors/LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq" },
    @{ file = "DH_Solo_PCG_gold_SH0_v4.gsseq";                   rel = "ar/content/actors/DH_Solo_PCG_gold_SH0_v4.gsseq" },
    @{ file = "DH_Solo_PCG_blue_SH0_v4.gsseq";                   rel = "ar/content/actors/DH_Solo_PCG_blue_SH0_v4.gsseq" }
)
$bundledAltActors = [System.Collections.Generic.List[string]]::new()
foreach ($a in $bundledActors) {
    Add-AuthoritativeGsseqFile $a.file $a.rel
    $bundledAltActors.Add($a.file)
}

# 1B. 8-group animated gesture guide sprite atlas (3200x1280, 8 rows x 20 frames @ 14fps)
Add-BundleRelFile "ar/xr/premiere/gesture-sprites.png"

# 2. Static 3DGS objects catalog, display table, and 5 showcase props
Add-BundleRelFile "ar/content/objects/catalog.json"
Add-BundleRelFile "ar/content/objects/display-table.ply"
$objCatalog = Get-Content -Raw -Encoding UTF8 (Join-Path $RepoRoot "ar\content\objects\catalog.json") | ConvertFrom-Json
foreach ($item in $objCatalog.items) {
    if ($item.resources -and $item.resources.ply -and $item.resources.ply.path) {
        Add-BundleRelFile ("ar/content/objects/" + $item.resources.ply.path)
    }
}

# 3. 8 Flagship shows: show.json, premiere/stage.glb, premiere/house.hdr, cover JPG, and resolved audio stages
$audioStages = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
$showEntries = [System.Collections.Generic.List[object]]::new()

foreach ($stageId in $flagshipShows) {
    $showRel = "ar/content/stages/$stageId/show.json"
    Add-BundleRelFile $showRel

    $showPath = Join-Path $RepoRoot ($showRel.Replace('/', '\'))
    $showJson = Get-Content -Raw -Encoding UTF8 $showPath | ConvertFrom-Json

    $title = $stageId
    if ($showTitleOverrides.ContainsKey($stageId)) { $title = [string]$showTitleOverrides[$stageId] }
    elseif ($showJson.title) { $title = [string]$showJson.title }
    elseif ($showJson.programme -and $showJson.programme.title) { $title = [string]$showJson.programme.title }

    $audioSrc = $stageId
    if ($showJson.audio -and $showJson.audio.sourceStageId) {
        $audioSrc = [string]$showJson.audio.sourceStageId
    }
    elseif ($showJson.audio -and $showJson.audio.mainTrack -and $showJson.audio.mainTrack.stageId) {
        $audioSrc = [string]$showJson.audio.mainTrack.stageId
    }
    [void]$audioStages.Add($audioSrc)

    # Prefer premiere/stage.glb + premiere/house.hdr (with common-repo fallback), fall back to root stage.glb/house.hdr
    $premGlb = "ar/content/stages/$stageId/premiere/stage.glb"
    $rootGlb = "ar/content/stages/$stageId/stage.glb"
    if (Resolve-BundleRelFilePath $premGlb) {
        Add-BundleRelFile $premGlb
    } elseif (Resolve-BundleRelFilePath $rootGlb) {
        Add-BundleRelFile $rootGlb
    } else {
        Add-BundleRelFile $premGlb
    }

    $hdrStageId = switch ($stageId) {
        "basketball-arena" { "dunhuang-grotto" }
        "sponza-courtyard" { "cycles-alpine" }
        "xiata-valley"     { "cycles-alpine" }
        default            { $stageId }
    }
    $premHdr = "ar/content/stages/$hdrStageId/premiere/house.hdr"
    $rootHdr = "ar/content/stages/$hdrStageId/house.hdr"
    if (Resolve-BundleRelFilePath $premHdr) {
        Add-BundleRelFile $premHdr
    } else {
        [void](Add-OptionalBundleRelFile $rootHdr -AllowCommonRepoFallback)
    }

    # Lobby cover photo
    Add-BundleRelFile "ar/xr/review/$stageId.jpg"

    $showEntries.Add([ordered]@{
        id                 = $stageId
        title              = $title
        stageId            = $stageId
        isDefault          = ($stageId -eq $defaultShowId)
        audioSourceStageId = $audioSrc
    })
}

# 4. Audio Ogg Opus tracks (main.ogg + phrase-01..08.ogg) for every referenced audio source stage
foreach ($audStage in ($audioStages | Sort-Object)) {
    Add-BundleRelFile "ar/content/stages/$audStage/audio/main.ogg"
    for ($p = 1; $p -le 8; $p++) {
        $pName = ("phrase-{0:D2}.ogg" -f $p)
        [void](Add-OptionalBundleRelFile "ar/content/stages/$audStage/audio/$pName")
    }
}

if ($Clean -and (Test-Path -LiteralPath $OutputDir)) {
    Remove-Item -LiteralPath $OutputDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

# Ensure StreamingAssets parent exists (Unity tracks Assets/StreamingAssets.meta if needed, LuminaBundle itself is gitignored)
$expectedDestSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
$manifestFiles = [System.Collections.Generic.List[object]]::new()
$copiedCount = 0
$skippedCount = 0
[long]$totalBytes = 0

$sha256Alg = [System.Security.Cryptography.SHA256]::Create()
$manifestHashInput = [System.Text.StringBuilder]::new()

try {
    foreach ($rel in ($filesToSync | Sort-Object)) {
        $src = if ($fileSources.ContainsKey($rel)) { $fileSources[$rel] } else { Join-Path $RepoRoot ($rel.Replace('/', '\')) }
        $dst = Join-Path $OutputDir ($rel.Replace('/', '\'))
        [void]$expectedDestSet.Add([System.IO.Path]::GetFullPath($dst))

        $srcInfo = Get-Item -LiteralPath $src
        $needCopy = $true
        if (Test-Path -LiteralPath $dst -PathType Leaf) {
            $dstInfo = Get-Item -LiteralPath $dst
            if ($dstInfo.Length -eq $srcInfo.Length -and $dstInfo.LastWriteTimeUtc -eq $srcInfo.LastWriteTimeUtc) {
                $needCopy = $false
            }
        }

        if ($needCopy) {
            $dstParent = Split-Path -Parent $dst
            if (-not (Test-Path -LiteralPath $dstParent)) {
                New-Item -ItemType Directory -Force -Path $dstParent | Out-Null
            }
            Copy-Item -LiteralPath $src -Destination $dst -Force
            (Get-Item -LiteralPath $dst).LastWriteTimeUtc = $srcInfo.LastWriteTimeUtc
            $copiedCount++
        } else {
            $skippedCount++
        }

        $stream = [System.IO.File]::OpenRead($dst)
        try {
            $hashBytes = $sha256Alg.ComputeHash($stream)
        } finally {
            $stream.Dispose()
        }
        $shaHex = ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()

        $totalBytes += $srcInfo.Length
        [void]$manifestHashInput.Append($rel).Append('|').Append($srcInfo.Length).Append('|').Append($shaHex).Append("`n")

        $manifestFiles.Add([ordered]@{
            path   = $rel
            bytes  = $srcInfo.Length
            sha256 = $shaHex
        })
    }

    # Remove stale files in LuminaBundle (preserve bundle-manifest.json which we rewrite below)
    $manifestOutPath = Join-Path $OutputDir "bundle-manifest.json"
    [void]$expectedDestSet.Add([System.IO.Path]::GetFullPath($manifestOutPath))
    $removedCount = 0
    foreach ($existing in (Get-ChildItem -LiteralPath $OutputDir -Recurse -File -ErrorAction SilentlyContinue)) {
        if ($existing.Extension -eq ".meta") { continue }
        $full = [System.IO.Path]::GetFullPath($existing.FullName)
        if (-not $expectedDestSet.Contains($full)) {
            Remove-Item -LiteralPath $full -Force
            $removedCount++
        }
    }

    # Remove empty stale subdirectories left behind (e.g. removed id01 / menggu-dance folders)
    foreach ($dir in (Get-ChildItem -LiteralPath $OutputDir -Recurse -Directory -ErrorAction SilentlyContinue | Sort-Object { $_.FullName.Length } -Descending)) {
        if ((Get-ChildItem -LiteralPath $dir.FullName -Force -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0) {
            Remove-Item -LiteralPath $dir.FullName -Force -ErrorAction SilentlyContinue
        }
    }

    $hashInputBytes = [System.Text.Encoding]::UTF8.GetBytes($manifestHashInput.ToString())
    $bundleHashBytes = $sha256Alg.ComputeHash($hashInputBytes)
    $bundleHashHex = ([System.BitConverter]::ToString($bundleHashBytes)).Replace("-", "").ToLowerInvariant()

    $manifestObj = [ordered]@{
        schemaVersion = 1
        manifestHash  = $bundleHashHex
        generatedUtc  = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
        defaultShowId = $defaultShowId
        totalBytes    = $totalBytes
        shows         = $showEntries
        files         = $manifestFiles
    }

    $jsonText = $manifestObj | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText($manifestOutPath, $jsonText, [System.Text.UTF8Encoding]::new($false))

    $mib = [Math]::Round($totalBytes / 1048576.0, 2)
    $altTag = if ($bundledAltActors.Count -gt 0) { ", altActors=" + ($bundledAltActors -join ",") } else { ", altActors=none" }
    Write-Host "[LuminaBundle] Synced $($showEntries.Count) flagship shows ($($manifestFiles.Count) files, $mib MiB$altTag, copied=$copiedCount, upToDate=$skippedCount, removed=$removedCount, hash=$($bundleHashHex.Substring(0,12))) -> $OutputDir" -ForegroundColor Cyan
}
finally {
    $sha256Alg.Dispose()
}
