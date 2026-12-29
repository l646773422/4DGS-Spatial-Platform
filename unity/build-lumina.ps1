param(
    [ValidateSet("test", "setup", "windows", "pico", "deploy-pico")]
    [string]$Action = "setup",
    [string]$UnityPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectPath = Join-Path $PSScriptRoot "LuminaPlayer"
$TestsProj = Join-Path $PSScriptRoot "LuminaPlayer.Tests\LuminaPlayer.Tests.csproj"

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

$unity = Find-UnityEditor
$method = switch ($Action) {
    "setup"       { "Lumina.Editor.LuminaBuildTools.SetupProjectAndScene" }
    "windows"     { "Lumina.Editor.LuminaBuildTools.BuildWindowsPlayer" }
    "pico"        { "Lumina.Editor.LuminaBuildTools.BuildPicoApk" }
    "deploy-pico" { "Lumina.Editor.LuminaBuildTools.BuildPicoApk" }
}

$logFile = Join-Path $PSScriptRoot "unity-$Action.log"
Write-Host "Running Unity batchmode: $method"
Write-Host "  Editor:  $unity"
Write-Host "  Project: $ProjectPath"
Write-Host "  Log:     $logFile"

$argList = @(
    "-batchmode",
    "-quit",
    "-projectPath", "`"$ProjectPath`"",
    "-executeMethod", $method,
    "-logFile", "`"$logFile`""
)
$proc = Start-Process -FilePath $unity -ArgumentList $argList -Wait -PassThru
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
