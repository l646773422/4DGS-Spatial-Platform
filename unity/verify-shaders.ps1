$ErrorActionPreference = "Stop"

$fxc = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Filter "fxc.exe" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -like "*\x64\fxc.exe" } |
    Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
$dxc = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin" -Filter "dxc.exe" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -like "*\x64\dxc.exe" } |
    Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName

if (-not $fxc) { throw "fxc.exe not found in Windows Kits." }

$shDir = Join-Path $PSScriptRoot "LuminaPlayer\Assets\Shaders"
$tmpDir = Join-Path $env:TEMP "lumina-shader-check"
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

function Invoke-Check($name, $exe, $argsList) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $out = & $exe @argsList 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($code -ne 0) {
        Write-Host "[FAIL] $name (exit $code)" -ForegroundColor Red
        $out | ForEach-Object { Write-Host "  $_" }
        exit 1
    }
    Write-Host "[PASS] $name" -ForegroundColor Green
}

# 1. Compute shaders via FXC SM 5.0 & DXC SM 6.0
foreach ($k in @("CSResetArgs", "CSPreprocess")) {
    Invoke-Check "FXC cs_5_0 GaussianPreprocess::$k" $fxc @("/nologo", "/T", "cs_5_0", "/E", $k, "/I", $shDir, "$shDir\GaussianPreprocess.compute", "/Fo", "$tmpDir\pre_$k.cso")
    if ($dxc) {
        Invoke-Check "DXC cs_6_0 GaussianPreprocess::$k" $dxc @("-T", "cs_6_0", "-E", $k, "-I", $shDir, "$shDir\GaussianPreprocess.compute", "-Fo", "$tmpDir\pre_$k.dxil")
    }
}

foreach ($k in @("CSRadixHistogram", "CSRadixScanBlocks", "CSRadixScanDigits", "CSRadixScatter")) {
    Invoke-Check "FXC cs_5_0 GaussianRadixSort::$k" $fxc @("/nologo", "/T", "cs_5_0", "/E", $k, "/I", $shDir, "$shDir\GaussianRadixSort.compute", "/Fo", "$tmpDir\radix_$k.cso")
    if ($dxc) {
        Invoke-Check "DXC cs_6_0 GaussianRadixSort::$k" $dxc @("-T", "cs_6_0", "-E", $k, "-I", $shDir, "$shDir\GaussianRadixSort.compute", "-Fo", "$tmpDir\radix_$k.dxil")
    }
}

# 2. Extract HLSLPROGRAM from GaussianSplatRender.shader and compile vert + frag with minimal URP stub
$shaderSrc = Get-Content -Raw "$shDir\GaussianSplatRender.shader"
if ($shaderSrc -notmatch "(?s)HLSLPROGRAM(.*?)ENDHLSL") {
    throw "Could not extract HLSLPROGRAM from GaussianSplatRender.shader"
}
$hlslBody = $Matches[1] -replace '#include\s+"Packages/com\.unity\.render-pipelines\.universal/ShaderLibrary/Core\.hlsl"', ''
$stub = @"
float4x4 UNITY_MATRIX_V;
float4x4 UNITY_MATRIX_P;
float4 _ScreenParams;
float3 _WorldSpaceCameraPos;
#define UNITY_VERTEX_INPUT_INSTANCE_ID
#define UNITY_VERTEX_OUTPUT_STEREO
#define UNITY_SETUP_INSTANCE_ID(x)
#define UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(x)
#define UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(x)
"@
$extractedPath = Join-Path $tmpDir "GaussianSplatRender_extracted.hlsl"
[System.IO.File]::WriteAllText($extractedPath, ($stub + "`n" + $hlslBody), [System.Text.UTF8Encoding]::new($false))

Invoke-Check "FXC vs_5_0 GaussianSplatRender::vert" $fxc @("/nologo", "/T", "vs_5_0", "/E", "vert", "/I", $shDir, $extractedPath, "/Fo", "$tmpDir\splat_vs.cso")
Invoke-Check "FXC ps_5_0 GaussianSplatRender::frag" $fxc @("/nologo", "/T", "ps_5_0", "/E", "frag", "/I", $shDir, $extractedPath, "/Fo", "$tmpDir\splat_ps.cso")
if ($dxc) {
    Invoke-Check "DXC vs_6_0 GaussianSplatRender::vert" $dxc @("-T", "vs_6_0", "-E", "vert", "-I", $shDir, $extractedPath, "-Fo", "$tmpDir\splat_vs.dxil")
    Invoke-Check "DXC ps_6_0 GaussianSplatRender::frag" $dxc @("-T", "ps_6_0", "-E", "frag", "-I", $shDir, $extractedPath, "-Fo", "$tmpDir\splat_ps.dxil")
}

Write-Host "All HLSL shaders compiled cleanly (FXC SM 5.0 + DXC SM 6.0)." -ForegroundColor Cyan
