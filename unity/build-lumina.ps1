param(
    [ValidateSet("test", "setup", "sync-bundle", "pc", "windows", "pico", "deploy-pico")]
    [string]$Action = "setup",
    [string]$UnityPath = "",
    [switch]$SkipBundleSync
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectPath = Join-Path $PSScriptRoot "LuminaPlayer"
$TestsProj = Join-Path $PSScriptRoot "LuminaPlayer.Tests\LuminaPlayer.Tests.csproj"
$SyncBundleScript = Join-Path $PSScriptRoot "sync-lumina-bundle.ps1"

function Find-Dotnet {
    $userDotnet = Join-Path $env:LOCALAPPDATA "Microsoft\dotnet\dotnet.exe"
    if (Test-Path $userDotnet) { return $userDotnet }
    $cmd = Get-Command dotnet -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw "dotnet SDK not found."
}

function Find-UnityEditor {
    if ($UnityPath -and (Test-Path $UnityPath)) { return $UnityPath }
    if ($env:UNITY_EDITOR_PATH -and (Test-Path $env:UNITY_EDITOR_PATH)) { return $env:UNITY_EDITOR_PATH }

    $targetVersion = "6000.0.85f2"
    $verFile = Join-Path $ProjectPath "ProjectSettings\ProjectVersion.txt"
    if (Test-Path $verFile) {
        $verContent = Get-Content -Raw $verFile
        if ($verContent -match "m_EditorVersion:\s*(\S+)") {
            $targetVersion = $Matches[1].Trim()
        }
    }

    $ucli = Join-Path $env:LOCALAPPDATA "Unity\bin\unity.exe"
    if (Test-Path $ucli) {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            $lines = & $ucli editors --installed 2>$null
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $fallback = $null
        foreach ($line in $lines) {
            if ($line -match "([A-Z]:\\[^\t]+Unity\.exe)") {
                $candidate = $Matches[1]
                if (Test-Path $candidate) {
                    if ($line -match [regex]::Escape($targetVersion)) { return $candidate }
                    if (-not $fallback) { $fallback = $candidate }
                }
            }
        }
        if ($fallback) { return $fallback }
    }
    $dDrive = "D:\Unity\Editors\$targetVersion\Editor\Unity.exe"
    if (Test-Path $dDrive) { return $dDrive }
    $hubDefault = Join-Path $env:ProgramFiles "Unity\Hub\Editor\$targetVersion\Editor\Unity.exe"
    if (Test-Path $hubDefault) { return $hubDefault }
    throw "Unity $targetVersion Editor not found. Install via Unity Hub or pass -UnityPath / UNITY_EDITOR_PATH."
}

function Invoke-BundleSync {
    if ($SkipBundleSync) {
        Write-Host "[LuminaBundle] Skipping offline bundle sync (-SkipBundleSync)." -ForegroundColor Yellow
        return
    }
    if (-not (Test-Path -LiteralPath $SyncBundleScript)) {
        throw "Offline bundle sync script missing: $SyncBundleScript"
    }
    $global:LASTEXITCODE = 0
    & $SyncBundleScript -RepoRoot $RepoRoot
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "sync-lumina-bundle.ps1 failed with exit code $LASTEXITCODE"
    }
}

if ($Action -eq "test") {
    $dotnet = Find-Dotnet
    Push-Location $RepoRoot
    try {
        & $dotnet run --project $TestsProj
        exit $LASTEXITCODE
    } finally {
        Pop-Location
    }
}

if ($Action -eq "sync-bundle") {
    Invoke-BundleSync
    exit 0
}

if ($Action -in @("pc", "windows", "pico", "deploy-pico")) {
    Invoke-BundleSync
}

$unity = Find-UnityEditor
$method = switch ($Action) {
    "setup"       { "Lumina.Editor.LuminaBuildTools.SetupProjectAndScene" }
    "pc"          { "Lumina.Editor.LuminaBuildTools.BuildWindowsPlayer" }
    "windows"     { "Lumina.Editor.LuminaBuildTools.BuildWindowsPlayer" }
    "pico"        { "Lumina.Editor.LuminaBuildTools.BuildPicoApk" }
    "deploy-pico" { "Lumina.Editor.LuminaBuildTools.BuildPicoApk" }
}

$logAction = if ($Action -eq "pc") { "windows" } else { $Action }
$logFile = Join-Path $PSScriptRoot "unity-$logAction.log"
Write-Host "Running Unity batchmode: $method"
Write-Host "  Editor:  $unity"
Write-Host "  Project: $ProjectPath"
Write-Host "  Log:     $logFile"

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $unity
$psi.Arguments = "-batchmode -quit -projectPath `"$ProjectPath`" -executeMethod $method -logFile `"$logFile`""
$psi.UseShellExecute = $false
$proc = [System.Diagnostics.Process]::Start($psi)
$proc.WaitForExit()
$exitCode = $proc.ExitCode
if ($exitCode -ne 0) {
    Write-Error "Unity batchmode failed with exit code $exitCode. Inspect $logFile"
    exit $exitCode
}

if ($Action -eq "deploy-pico") {
    $apk = Join-Path $ProjectPath "Builds\LuminaPlayer-pico.apk"
    if (-not (Test-Path $apk)) { throw "APK not found at $apk" }
    adb install -r $apk
}
