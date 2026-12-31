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
#define TEXTURE2D(name) Texture2D name
#define SAMPLER(name) SamplerState name
#define SAMPLE_TEXTURE2D(tex, samp, uv) tex.Sample(samp, uv)
#define SAMPLE_TEXTURE2D_LOD(tex, samp, uv, lod) tex.SampleLevel(samp, uv, lod)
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

# 3. Verify all 4 SpatialSystemEnv URP shaders compile cleanly under FXC SM 5.0 + DXC SM 6.0
$urpStub = @"
float4x4 unity_ObjectToWorld;
float4x4 unity_MatrixVP;
float4x4 unity_MatrixV;
float3 _WorldSpaceCameraPos;
#define TEXTURE2D(name) Texture2D name
#define TEXTURECUBE(name) TextureCube name
#define SAMPLER(name) SamplerState name
#define SAMPLE_TEXTURE2D(tex, samp, uv) tex.Sample(samp, uv)
#define SAMPLE_TEXTURE2D_BIAS(tex, samp, uv, bias) tex.SampleBias(samp, uv, bias)
#define SAMPLE_TEXTURE2D_LOD(tex, samp, uv, lod) tex.SampleLevel(samp, uv, lod)
#define SAMPLE_TEXTURE2D_GRAD(tex, samp, uv, ddxv, ddyv) tex.SampleGrad(samp, uv, ddxv, ddyv)
#define SAMPLE_TEXTURECUBE(tex, samp, dir) tex.Sample(samp, dir)
#define SAMPLE_TEXTURECUBE_LOD(tex, samp, dir, lod) tex.SampleLevel(samp, dir, lod)
#define CBUFFER_START(name) cbuffer name {
#define CBUFFER_END }
#define UNITY_VERTEX_INPUT_INSTANCE_ID
#define UNITY_VERTEX_OUTPUT_STEREO
#define UNITY_SETUP_INSTANCE_ID(x)
#define UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(x)
#define UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(x)
float3 TransformObjectToWorld(float3 p) { return mul(unity_ObjectToWorld, float4(p, 1.0)).xyz; }
float3 TransformObjectToWorldNormal(float3 n) { return normalize(mul((float3x3)unity_ObjectToWorld, n)); }
float3 TransformObjectToWorldDir(float3 d) { return normalize(mul((float3x3)unity_ObjectToWorld, d)); }
float4 TransformObjectToHClip(float3 p) { return mul(unity_MatrixVP, float4(TransformObjectToWorld(p), 1.0)); }
float4 TransformWorldToHClip(float3 p) { return mul(unity_MatrixVP, float4(p, 1.0)); }
float3 TransformWorldToView(float3 p) { return mul(unity_MatrixV, float4(p, 1.0)).xyz; }
float3 GetCameraPositionWS() { return _WorldSpaceCameraPos; }
float4 ComputeScreenPos(float4 pos) { float4 o = pos * 0.5; o.xy = float2(o.x, o.y) + o.w; o.zw = pos.zw; return o; }
"@
foreach ($shName in @("LuminaSpatialEnvUnlit", "LuminaSpatialEnvWater", "LuminaSpatialEnvFlipbook", "LuminaSpatialEnvContactShadow", "LuminaActorShadowCatcher", "LuminaSnowSurface", "LuminaSteppeSurface", "LuminaDunhuangSurface", "LuminaAmbientMote", "LuminaSponzaDualUv", "LuminaXiataTerrain", "LuminaXiataFoliage", "LuminaPanoramaMeadowSky", "LuminaHybridGrass", "LuminaPointerRaySoft")) {
    $src = Get-Content -Raw "$shDir\$shName.shader"
    if ($src -notmatch "(?s)HLSLPROGRAM(.*?)ENDHLSL") {
        throw "Could not extract HLSLPROGRAM from $shName.shader"
    }
    $body = $Matches[1] -replace '#include\s+"Packages/com\.unity\.render-pipelines\.universal/ShaderLibrary/Core\.hlsl"', ''
    $outHlsl = Join-Path $tmpDir "${shName}_extracted.hlsl"
    [System.IO.File]::WriteAllText($outHlsl, ($urpStub + "`n" + $body), [System.Text.UTF8Encoding]::new($false))
    Invoke-Check "FXC vs_5_0 ${shName}::vert" $fxc @("/nologo", "/T", "vs_5_0", "/E", "vert", "/I", $shDir, $outHlsl, "/Fo", "$tmpDir\${shName}_vs.cso")
    Invoke-Check "FXC ps_5_0 ${shName}::frag" $fxc @("/nologo", "/T", "ps_5_0", "/E", "frag", "/I", $shDir, $outHlsl, "/Fo", "$tmpDir\${shName}_ps.cso")
    if ($dxc) {
        Invoke-Check "DXC vs_6_0 ${shName}::vert" $dxc @("-T", "vs_6_0", "-E", "vert", "-I", $shDir, $outHlsl, "-Fo", "$tmpDir\${shName}_vs.dxil")
        Invoke-Check "DXC ps_6_0 ${shName}::frag" $dxc @("-T", "ps_6_0", "-E", "frag", "-I", $shDir, $outHlsl, "-Fo", "$tmpDir\${shName}_ps.dxil")
    }
}

# 3b. Verify LuminaSpatialEnvUnlit with _LUMINA_ACTOR_SHADOW local keyword enabled
$unlitSrc = Get-Content -Raw "$shDir\LuminaSpatialEnvUnlit.shader"
if ($unlitSrc -match "(?s)HLSLPROGRAM(.*?)ENDHLSL") {
    $unlitBody = $Matches[1] -replace '#include\s+"Packages/com\.unity\.render-pipelines\.universal/ShaderLibrary/Core\.hlsl"', ''
    $unlitShadowHlsl = Join-Path $tmpDir "LuminaSpatialEnvUnlit_Shadow_extracted.hlsl"
    [System.IO.File]::WriteAllText($unlitShadowHlsl, ("#define _LUMINA_ACTOR_SHADOW 1`n" + $urpStub + "`n" + $unlitBody), [System.Text.UTF8Encoding]::new($false))
    Invoke-Check "FXC vs_5_0 LuminaSpatialEnvUnlit[_LUMINA_ACTOR_SHADOW]::vert" $fxc @("/nologo", "/T", "vs_5_0", "/E", "vert", "/I", $shDir, $unlitShadowHlsl, "/Fo", "$tmpDir\unlit_sh_vs.cso")
    Invoke-Check "FXC ps_5_0 LuminaSpatialEnvUnlit[_LUMINA_ACTOR_SHADOW]::frag" $fxc @("/nologo", "/T", "ps_5_0", "/E", "frag", "/I", $shDir, $unlitShadowHlsl, "/Fo", "$tmpDir\unlit_sh_ps.cso")
    if ($dxc) {
        Invoke-Check "DXC vs_6_0 LuminaSpatialEnvUnlit[_LUMINA_ACTOR_SHADOW]::vert" $dxc @("-T", "vs_6_0", "-E", "vert", "-I", $shDir, $unlitShadowHlsl, "-Fo", "$tmpDir\unlit_sh_vs.dxil")
        Invoke-Check "DXC ps_6_0 LuminaSpatialEnvUnlit[_LUMINA_ACTOR_SHADOW]::frag" $dxc @("-T", "ps_6_0", "-E", "frag", "-I", $shDir, $unlitShadowHlsl, "-Fo", "$tmpDir\unlit_sh_ps.dxil")
    }
}

# 4. Verify multi-pass Wave 4.5 shadow caster (Sun RG16F + Nadir R8) & Kawase blur shaders
foreach ($multiSh in @("LuminaActorShadowCaster", "LuminaActorShadowBlur")) {
    $src = Get-Content -Raw "$shDir\$multiSh.shader"
    $passMatches = [regex]::Matches($src, "(?s)HLSLPROGRAM(.*?)ENDHLSL")
    if ($passMatches.Count -lt 2) { throw "Expected >=2 HLSLPROGRAM passes in $multiSh.shader" }
    for ($pi = 0; $pi -lt $passMatches.Count; $pi++) {
        $pBody = $passMatches[$pi].Groups[1].Value -replace '#include\s+"Packages/com\.unity\.render-pipelines\.universal/ShaderLibrary/Core\.hlsl"', ''
        $outHlsl = Join-Path $tmpDir "${multiSh}_pass${pi}.hlsl"
        [System.IO.File]::WriteAllText($outHlsl, ("#define UNITY_UV_STARTS_AT_TOP 1`n" + $urpStub + "`n" + $pBody), [System.Text.UTF8Encoding]::new($false))
        Invoke-Check "FXC vs_5_0 ${multiSh}[pass$pi]::vert" $fxc @("/nologo", "/T", "vs_5_0", "/E", "vert", "/I", $shDir, $outHlsl, "/Fo", "$tmpDir\${multiSh}_p${pi}_vs.cso")
        Invoke-Check "FXC ps_5_0 ${multiSh}[pass$pi]::frag" $fxc @("/nologo", "/T", "ps_5_0", "/E", "frag", "/I", $shDir, $outHlsl, "/Fo", "$tmpDir\${multiSh}_p${pi}_ps.cso")
        if ($dxc) {
            Invoke-Check "DXC vs_6_0 ${multiSh}[pass$pi]::vert" $dxc @("-T", "vs_6_0", "-E", "vert", "-I", $shDir, $outHlsl, "-Fo", "$tmpDir\${multiSh}_p${pi}_vs.dxil")
            Invoke-Check "DXC ps_6_0 ${multiSh}[pass$pi]::frag" $dxc @("-T", "ps_6_0", "-E", "frag", "-I", $shDir, $outHlsl, "-Fo", "$tmpDir\${multiSh}_p${pi}_ps.dxil")
        }
    }
}

Write-Host "All HLSL shaders compiled cleanly (FXC SM 5.0 + DXC SM 6.0)." -ForegroundColor Cyan
