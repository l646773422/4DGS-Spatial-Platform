#ifndef LUMINA_ACTOR_SHADOW_COMMON_HLSL
#define LUMINA_ACTOR_SHADOW_COMMON_HLSL

// Unified Wave 4.5 4DGS Dynamic Soft Shadow + Ground Bounce + Phase 2 Reserve (Clean-Room MIT)
// All shadow sampling and attenuation execute in Scene-Referred Linear space strictly BEFORE
// Distance Fog, Black-Level Lift, and Tone Mapping.

TEXTURE2D(_LuminaActorShadowMap0);
SAMPLER(sampler_LuminaActorShadowMap0);
TEXTURE2D(_LuminaActorShadowMap1);
TEXTURE2D(_LuminaActorShadowMap2);
TEXTURE2D(_LuminaActorShadowMap3);
TEXTURE2D(_LuminaContactAoMap);
SAMPLER(sampler_LuminaContactAoMap);
TEXTURE2D(_LuminaStageFlipbookTex);
SAMPLER(sampler_LuminaStageFlipbookTex);

// Unified StageFusionLightingRig GPU constant layout (global shader properties set once per frame)
float4 _LuminaSunProjU;            // xyz = BasisX / spanX, w = offsetU
float4 _LuminaSunProjV;            // xyz = BasisY / spanY, w = offsetV
float4 _LuminaSunDirWS;            // xyz = normalized sun dir (Unity LH), w = groundY
float4 _LuminaShadowAmbientTint;   // rgb = Linear sky ambient shadow tint, w = master shadowStrength [0..1]
float4 _LuminaShadowParams;        // x = maxCastOpacity, y = contactAoOpacity, z = penumbraScale, w = waterCutoffY
float4 _LuminaShadowFilterParams;  // x = maxBlurMip (1/2/3), y = useRotatedVogel (0/1), z = invTexSize0, w = blackLevelLift
float4 _LuminaNadirBounds;         // xy = actorCenterXZ, z = invDiameter, w = hasContactAo (0/1)
float4 _LuminaSunFadeParams;       // xy = anchorXZ, z = invMaxFadeDist, w = actorHeightMeters
float4 _LuminaGroundBounce;        // rgb = Linear ground bounce color, w = strength [0..1]

// Wave 6B Phase 2 real-time fusion globals (TranSplat 9-SH + Fresnel Rim + Ribbon Soft Curve + VSM + Bidirectional Flipbook)
float4 _LuminaIrradianceSH9[9];
float4 _LuminaStudioBaseSH9[9];
float4 _LuminaRelightParams;        // x = relightStrength, y = clampMin, z = clampMax, w = normalSmoothMix
float4 _LuminaFresnelRim;           // rgb = rim color, w = strength (0 when OFF/Phase1/Low)
float4 _LuminaPhase2Params;         // x = fresnelPower, y = ribbonSoftCurve (0/1), z = volumeMode (0=RG16F,1=RGBA16F VSM), w = bidirShadowStrength
float4 _LuminaStageFlipbookParams;  // x = cols, y = rows, z = rate, w = clock
float4 _LuminaStageFlipbookBounds;  // x = minX, y = minZ, z = invSizeX, w = invSizeZ
float4 _LuminaStageFlipbookST;      // xy = scale, zw = offset

static const float2 LuminaVogel6[6] =
{
    float2( 0.288675,  0.000000),
    float2(-0.369398,  0.340499),
    float2( 0.056603, -0.642934),
    float2( 0.562417,  0.543284),
    float2(-0.858845, -0.107268),
    float2( 0.651205, -0.697422)
};

float2 LuminaWorldToSunUv(float3 worldPos)
{
    float u = dot(worldPos, _LuminaSunProjU.xyz) + _LuminaSunProjU.w;
    float v = dot(worldPos, _LuminaSunProjV.xyz) + _LuminaSunProjV.w;
    return float2(u, v);
}

float LuminaUvEdgeMask(float2 uv)
{
    float2 d = min(uv, 1.0 - uv);
    return smoothstep(0.0, 0.045, d.x) * smoothstep(0.0, 0.045, d.y);
}

float2 LuminaSampleSunMip0(float2 uv)
{
    return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap0, sampler_LuminaActorShadowMap0, uv, 0.0).rg;
}

float4 LuminaSampleSunMipRgba(float2 uv, int mipIdx)
{
    if (mipIdx <= 0)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap0, sampler_LuminaActorShadowMap0, uv, 0.0);
    if (mipIdx == 1)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap1, sampler_LuminaActorShadowMap0, uv, 0.0);
    if (mipIdx == 2)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap2, sampler_LuminaActorShadowMap0, uv, 0.0);
    return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap3, sampler_LuminaActorShadowMap0, uv, 0.0);
}

float LuminaSampleSunMip(float2 uv, int mipIdx)
{
    return LuminaSampleSunMipRgba(uv, mipIdx).r;
}

float LuminaComputeLightDepthNorm(float3 worldPos)
{
    float3 origin = float3(_LuminaSunFadeParams.x, _LuminaSunDirWS.w, _LuminaSunFadeParams.y);
    float lightZ = dot(worldPos - origin, _LuminaSunDirWS.xyz);
    return saturate((lightZ + 6.5) * (1.0 / 11.0));
}

float4 LuminaSampleSunFilteredRgba(float2 uv, float mipLevel, float3 worldPos)
{
    float maxMip = max(1.0, _LuminaShadowFilterParams.x);
    float clampedMip = clamp(mipLevel, 0.0, maxMip);
    int lo = (int)floor(clampedMip);
    int hi = min(lo + 1, (int)maxMip);
    float fracMip = clampedMip - (float)lo;

    float invTex = max(_LuminaShadowFilterParams.z, 1.0 / 512.0);
    float4 valLo;
    if (_LuminaShadowFilterParams.y > 0.5)
    {
        // High tier: 6-tap spatially rotated Vogel disk on lower mip for smooth PCSS transitions
        float h = frac(sin(dot(floor(worldPos.xz * 200.0), float2(12.9898, 78.233))) * 43758.5453);
        float ang = h * 6.2831853;
        float ca = cos(ang);
        float sa = sin(ang);
        float radius = invTex * (1.1 + clampedMip * 1.15);
        float4 sum = float4(0.0, 0.0, 0.0, 0.0);
        [unroll]
        for (int i = 0; i < 6; i++)
        {
            float2 o = LuminaVogel6[i];
            float2 rot = float2(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * radius;
            sum += LuminaSampleSunMipRgba(clamp(uv + rot, 0.002, 0.998), lo);
        }
        valLo = sum * (1.0 / 6.0);
    }
    else if (lo == 0)
    {
        // Eco / Balanced crisp contact tier: 4-tap tight diamond PCF removes texel stair-stepping
        float r = invTex * 0.85;
        valLo = 0.25 * (
            LuminaSampleSunMipRgba(clamp(uv + float2( r,  r * 0.5), 0.002, 0.998), 0) +
            LuminaSampleSunMipRgba(clamp(uv + float2(-r, -r * 0.5), 0.002, 0.998), 0) +
            LuminaSampleSunMipRgba(clamp(uv + float2(-r * 0.5,  r), 0.002, 0.998), 0) +
            LuminaSampleSunMipRgba(clamp(uv + float2( r * 0.5, -r), 0.002, 0.998), 0));
    }
    else
    {
        valLo = LuminaSampleSunMipRgba(uv, lo);
    }

    if (hi == lo || fracMip <= 1e-3)
        return valLo;

    float4 valHi = LuminaSampleSunMipRgba(uv, hi);
    return lerp(valLo, valHi, fracMip);
}

float LuminaSampleNadirAo(float3 worldPos, float fallbackNearTau)
{
    float groundY = _LuminaSunDirWS.w;
    float vertMask = 1.0 - smoothstep(0.08, 0.55, abs(worldPos.y - groundY));
    if (vertMask <= 1e-4) return 0.0;

    if (_LuminaNadirBounds.w < 0.5)
    {
        // Eco tier: approximate low-altitude contact occlusion from Layer A channel G at zero extra pass cost
        return saturate(1.0 - exp(-fallbackNearTau * 1.45)) * 0.55 * vertMask;
    }

    float2 aoUv = (worldPos.xz - _LuminaNadirBounds.xy) * _LuminaNadirBounds.z + 0.5;
    float edge = LuminaUvEdgeMask(aoUv);
    if (edge <= 1e-4) return 0.0;
    float raw = SAMPLE_TEXTURE2D_LOD(_LuminaContactAoMap, sampler_LuminaContactAoMap, aoUv, 0.0).r;
    return saturate(raw) * edge * vertMask;
}

void EvaluateLuminaActorShadow(
    float3 worldPos,
    float3 worldNormal,
    out float castOcc,
    out float aoOcc,
    out float planeMask)
{
    castOcc = 0.0;
    aoOcc = 0.0;
    planeMask = 0.0;

    if (_LuminaShadowAmbientTint.w <= 0.001) return;

    // Height & water surface cutoff guard (prevents river/ocean surfaces below bank from receiving ghost shadow)
    float waterCutoffY = _LuminaShadowParams.w;
    planeMask = smoothstep(waterCutoffY, waterCutoffY + 0.35, worldPos.y);
    if (planeMask <= 1e-4) return;

    // Suppress shadow above the actor's head (prevents ceiling or high overhanging branches from self-darkening)
    float groundY = _LuminaSunDirWS.w;
    float maxRecvY = groundY + max(1.2, _LuminaSunFadeParams.w * 1.10);
    planeMask *= 1.0 - smoothstep(maxRecvY - 0.35, maxRecvY + 0.25, worldPos.y);
    if (planeMask <= 1e-4) return;

    float2 sunUv = LuminaWorldToSunUv(worldPos);
    float sunEdge = LuminaUvEdgeMask(sunUv);

    float nearTauFallback = 0.0;
    if (sunEdge > 1e-4)
    {
        float2 rg0 = LuminaSampleSunMip0(sunUv);
        nearTauFallback = rg0.g;

        // Height-aware contact hardening ratio c = tau_near / tau (1.0 at grounded foot, -> 0.0 when airborne/high)
        float contactRatio = saturate(rg0.g / max(rg0.r, 1e-4));
        // Weight contact sharpness by actual near-ground optical presence so elevated penumbra spreads cleanly
        float nearPresence = saturate(rg0.g * 2.2);
        float effectiveContact = contactRatio * nearPresence;

        float maxMip = max(1.0, _LuminaShadowFilterParams.x);
        float penumbra = saturate((1.0 - effectiveContact) * _LuminaShadowParams.z);
        float mipLevel = penumbra * min(maxMip, 1.80);

        float4 rgbaSoft = LuminaSampleSunFilteredRgba(sunUv, mipLevel, worldPos);
        float tauSoft = max(0.0, rgbaSoft.r);
        float rawOcc = 1.0 - exp(-tauSoft);

        // PC High Phase 2 (RGBA16F Beer-Lambert + VSM depth moments): Chebyshev upper bound prevents
        // casters behind elevated surfaces (e.g. coastal-retreat coffee table) from bleeding upward shadow.
        if (_LuminaPhase2Params.z > 0.5 && tauSoft > 1e-4)
        {
            float invTau = 1.0 / tauSoft;
            float meanZ = rgbaSoft.b * invTau;
            float meanZ2 = rgbaSoft.a * invTau;
            float variance = max(meanZ2 - meanZ * meanZ, 0.00025);
            float zRecv = LuminaComputeLightDepthNorm(worldPos);
            float dz = zRecv - meanZ;
            if (dz > 0.0)
            {
                float pMax = variance / (variance + dz * dz);
                pMax = smoothstep(0.12, 1.0, pMax);
                rawOcc *= pMax;
            }
        }

        // Airborne altitude fade preserves crisp flying silhouette while keeping it naturally lighter than grounded contact
        float airFade = lerp(0.75, 1.0, effectiveContact);
        float nDotL = saturate(dot(normalize(worldNormal + float3(0.0, 1e-5, 0.0)), _LuminaSunDirWS.xyz) * 2.5);

        // Smooth radial far-end fade (especially critical for Snowfield's elongated 5.6m sunrise shadow)
        float radialDist = length(worldPos.xz - _LuminaSunFadeParams.xy);
        float radialNorm = radialDist * _LuminaSunFadeParams.z;
        float radialFade = 1.0 - smoothstep(0.72, 1.0, radialNorm);

        castOcc = rawOcc * _LuminaShadowParams.x * airFade * nDotL * sunEdge * radialFade;
    }

    aoOcc = LuminaSampleNadirAo(worldPos, nearTauFallback) * _LuminaShadowParams.y;
}

// Linear-space chromatic sky-ambient multiplication with brightness-adaptive double-black guard
float3 ApplyLuminaActorShadow(float3 linearRgb, float3 worldPos, float3 worldNormal, float intensityScale)
{
    if (_LuminaShadowAmbientTint.w <= 0.001) return linearRgb;

    float castOcc;
    float aoOcc;
    float planeMask;
    EvaluateLuminaActorShadow(worldPos, worldNormal, castOcc, aoOcc, planeMask);

    // Probabilistic union prevents cast + contact AO from ever double-darkening
    float totalOcc = (1.0 - (1.0 - castOcc) * (1.0 - aoOcc)) * planeMask * _LuminaShadowAmbientTint.w * intensityScale;
    if (totalOcc <= 1e-4) return linearRgb;

    // Brightness-adaptive litGuard in Scene-Referred Linear space (sRGB ~0.06..0.19 -> Linear ~0.004..0.032).
    // Prevents crushing pitch-dark crevices or overlapping palm shadows while preserving full contrast on soil/carpet.
    float luma = dot(linearRgb, float3(0.2126, 0.7152, 0.0722));
    float litGuard = smoothstep(0.004, 0.032, luma);
    totalOcc *= litGuard;

    float3 atten = lerp(float3(1.0, 1.0, 1.0), _LuminaShadowAmbientTint.rgb, saturate(totalOcc));
    float lift = _LuminaShadowFilterParams.w * saturate(totalOcc);
    return linearRgb * atten + float3(lift, lift, lift);
}

// Linear-space Ground Bounce illumination onto 4DGS actor lower garments (Phase 1 active; 0 when ActorFusion OFF)
float3 ApplyLuminaGroundBounce(float3 linearRgb, float3 worldPos)
{
    if (_LuminaGroundBounce.w <= 0.001) return linearRgb;
    float h = max(0.0, worldPos.y - _LuminaSunDirWS.w);
    float lowMask = exp(-h / 0.65);
    return linearRgb + _LuminaGroundBounce.rgb * (_LuminaGroundBounce.w * lowMask * 0.32);
}

// Wave 6B Bidirectional Stage -> 3DGS shadow (e.g. Seychelles animated 4x4 palm leaf flipbook cast onto actor).
// Vertex-shader safe via SAMPLE_TEXTURE2D_LOD; zero cost when _LuminaPhase2Params.w <= 0.001.
float3 ApplyLuminaBidirectionalStageShadow(float3 linearRgb, float3 worldPos, float maskScale)
{
    float strength = _LuminaPhase2Params.w * maskScale;
    if (strength <= 0.001 || _LuminaStageFlipbookParams.x < 0.5) return linearRgb;

    float h = max(0.0, worldPos.y - _LuminaSunDirWS.w);
    float sunY = max(_LuminaSunDirWS.y, 0.25);
    float2 projXZ = worldPos.xz - _LuminaSunDirWS.xz * (h / sunY);
    float2 uvLocal = (projXZ - _LuminaStageFlipbookBounds.xy) * _LuminaStageFlipbookBounds.zw;
    float edgeMask = LuminaUvEdgeMask(uvLocal);
    if (edgeMask <= 1e-4) return linearRgb;

    float cols = max(_LuminaStageFlipbookParams.x, 1.0);
    float rows = max(_LuminaStageFlipbookParams.y, 1.0);
    float totalF = cols * rows;
    float fPos = frac(_LuminaStageFlipbookParams.w * _LuminaStageFlipbookParams.z) * totalF;
    float f0 = floor(fPos);
    float f1 = fmod(f0 + 1.0, totalF);
    float fMix = frac(fPos);

    float2 cellUv = clamp(float2(uvLocal.x, 1.0 - uvLocal.y), float2(0.006, 0.006), float2(0.994, 0.994));
    float2 g0 = (float2(fmod(f0, cols), floor(f0 / cols)) + cellUv) / float2(cols, rows);
    float2 g1 = (float2(fmod(f1, cols), floor(f1 / cols)) + cellUv) / float2(cols, rows);

    float2 uv0 = float2(g0.x, 1.0 - g0.y) * _LuminaStageFlipbookST.xy + _LuminaStageFlipbookST.zw;
    float2 uv1 = float2(g1.x, 1.0 - g1.y) * _LuminaStageFlipbookST.xy + _LuminaStageFlipbookST.zw;

    float s0 = SAMPLE_TEXTURE2D_LOD(_LuminaStageFlipbookTex, sampler_LuminaStageFlipbookTex, uv0, 0.0).r;
    float s1 = SAMPLE_TEXTURE2D_LOD(_LuminaStageFlipbookTex, sampler_LuminaStageFlipbookTex, uv1, 0.0).r;
    float shMask = saturate(1.0 - lerp(s0, s1, fMix)) * edgeMask * strength;
    float3 tint = lerp(float3(1.0, 1.0, 1.0), max(_LuminaShadowAmbientTint.rgb, float3(0.35, 0.42, 0.50)), shMask);
    return linearRgb * tint;
}

#endif
