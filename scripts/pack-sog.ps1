[CmdletBinding()]
param(
    [Parameter(Position = 0)][string]$InputDir,
    [Alias('o')][string]$Output,
    [double]$Fps = 25,
    [string]$Name,
    [int]$Concurrency = 4,
    [Nullable[int]]$MinFrame = $null,
    [Nullable[int]]$MaxFrame = $null,
    [switch]$PushToPico,
    [string]$PicoDir = '/sdcard/Download'
)

$ErrorActionPreference = 'Stop'

function Show-Usage {
    Write-Host 'Usage:'
    Write-Host '  .\pack-sog.ps1 <sog_dir> [-Output <out.gsseq>] [-Fps 25] [-Name <name>] [-MinFrame N] [-MaxFrame N] [-Concurrency 4] [-PushToPico] [-PicoDir /sdcard/Download]'
    Write-Host ''
    Write-Host 'Examples:'
    Write-Host '  .\pack-sog.ps1 D:\Projects\i3DV\4D-Editing-Results\dist\Latin_SH3_RGBMask_640_738_Windows\frames'
    Write-Host '  .\pack-sog.ps1 D:\path\to\MySogSequence_Windows -MinFrame 440 -MaxFrame 840 -PushToPico'
}

if ([string]::IsNullOrWhiteSpace($InputDir)) {
    $InputDir = Read-Host 'Enter or drag-and-drop a SOG folder path'
}

$InputDir = ($InputDir + '').Trim().Trim('"').Trim("'")
if ([string]::IsNullOrWhiteSpace($InputDir)) {
    Show-Usage
    exit 2
}

if (-not ($Fps -gt 0)) {
    throw "Invalid Fps '$Fps': must be > 0."
}
if ($Concurrency -lt 1) {
    throw "Invalid Concurrency '$Concurrency': must be >= 1."
}

if (-not (Test-Path -LiteralPath $InputDir -PathType Container)) {
    throw "Input directory does not exist: $InputDir"
}

$resolvedInput = (Resolve-Path -LiteralPath $InputDir).ProviderPath.TrimEnd('\', '/')
$directSogs = @(Get-ChildItem -LiteralPath $resolvedInput -Filter '*.sog' -File)
if ($directSogs.Count -gt 0) {
    $sogDir = $resolvedInput
    $sogCount = $directSogs.Count
} else {
    $framesCandidate = Join-Path $resolvedInput 'frames'
    if (Test-Path -LiteralPath $framesCandidate -PathType Container) {
        $subSogs = @(Get-ChildItem -LiteralPath $framesCandidate -Filter '*.sog' -File)
        if ($subSogs.Count -gt 0) {
            $sogDir = $framesCandidate
            $sogCount = $subSogs.Count
        } else {
            throw "No .sog files found in '$resolvedInput' or '$framesCandidate'."
        }
    } else {
        throw "No .sog files found in '$resolvedInput' (or a 'frames' subfolder)."
    }
}

$leaf = [System.IO.Path]::GetFileName($sogDir)
if ($leaf.ToLowerInvariant() -eq 'frames') {
    $parentDir = [System.IO.Path]::GetDirectoryName($sogDir)
    $rawBase = [System.IO.Path]::GetFileName($parentDir)
    $defaultOutDir = [System.IO.Path]::GetDirectoryName($parentDir)
} else {
    $rawBase = $leaf
    $defaultOutDir = [System.IO.Path]::GetDirectoryName($sogDir)
}

$cleanBase = $rawBase -replace '(?i)_Windows$', ''
if ([string]::IsNullOrWhiteSpace($cleanBase)) {
    $cleanBase = $rawBase
}

$rangeSuffix = ''
if ($null -ne $MinFrame -or $null -ne $MaxFrame) {
    $minTag = if ($null -ne $MinFrame) { "$MinFrame" } else { 'start' }
    $maxTag = if ($null -ne $MaxFrame) { "$MaxFrame" } else { 'end' }
    $rangeSuffix = "_${minTag}_${maxTag}"
}

$seqName = if ([string]::IsNullOrWhiteSpace($Name)) { "${cleanBase}${rangeSuffix}" } else { $Name.Trim() }

if ([string]::IsNullOrWhiteSpace($Output)) {
    $outPath = Join-Path $defaultOutDir "${cleanBase}${rangeSuffix}_v2.gsseq"
} else {
    $trimmedOut = $Output.Trim().Trim('"').Trim("'")
    if ([System.IO.Path]::IsPathRooted($trimmedOut)) {
        $outPath = [System.IO.Path]::GetFullPath($trimmedOut)
    } else {
        $outPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine((Get-Location).ProviderPath, $trimmedOut))
    }
}

$nodeCmd = Get-Command node -ErrorAction Stop
$packer = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\converters\pack-sog-gsseq-v2.cjs'
if (-not (Test-Path -LiteralPath $packer -PathType Leaf)) {
    throw "Packer script not found: $packer"
}

$defaultPw = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\object-deps\playwright\package'
if ([string]::IsNullOrWhiteSpace($env:PLAYWRIGHT_MODULE) -and (Test-Path -LiteralPath $defaultPw)) {
    $env:PLAYWRIGHT_MODULE = $defaultPw
}

if ([string]::IsNullOrWhiteSpace($env:CHROME_EXECUTABLE)) {
    $candidates = @(
        'C:\Program Files\Google\Chrome\Application\chrome.exe',
        'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
        (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
        'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
    )
    foreach ($candidate in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            $env:CHROME_EXECUTABLE = $candidate
            break
        }
    }
}

Write-Host '=== SOG -> .gsseq v2 Packer ==='
Write-Host "SOG folder  : $sogDir ($sogCount .sog files)"
Write-Host "Sequence    : $seqName @ $Fps fps"
if ($rangeSuffix) {
    Write-Host "Frame filter: $($MinFrame -as [string]) .. $($MaxFrame -as [string])"
}
Write-Host "Concurrency : $Concurrency"
Write-Host "Output file : $outPath"
Write-Host ''

$nodeArgs = @($packer, $sogDir, '-o', $outPath, '--fps', "$Fps", '--name', $seqName, '--concurrency', "$Concurrency")
if ($null -ne $MinFrame) { $nodeArgs += @('--min-frame', "$MinFrame") }
if ($null -ne $MaxFrame) { $nodeArgs += @('--max-frame', "$MaxFrame") }

& $nodeCmd.Source @nodeArgs
if ($LASTEXITCODE -ne 0) {
    throw "Packing failed with exit code $LASTEXITCODE"
}

$outFile = Get-Item -LiteralPath $outPath
$sizeMiB = [Math]::Round($outFile.Length / 1048576, 2)
Write-Host ''
Write-Host "Done: $($outFile.FullName) ($sizeMiB MiB)"

if ($PushToPico) {
    $adbCmd = Get-Command adb -ErrorAction Stop
    $devLines = @(& $adbCmd.Source devices | Where-Object { $_ -match '\tdevice$' })
    if ($devLines.Count -eq 0) {
        throw 'No connected ADB device found (device status not "device").'
    }
    $destPath = "$($PicoDir.TrimEnd('/'))/$($outFile.Name)"
    Write-Host "Pushing to PICO: $destPath ..."
    & $adbCmd.Source push $outFile.FullName $destPath
    if ($LASTEXITCODE -ne 0) {
        throw "adb push failed with exit code $LASTEXITCODE"
    }
    Write-Host "Pushed to PICO: $destPath"
}
