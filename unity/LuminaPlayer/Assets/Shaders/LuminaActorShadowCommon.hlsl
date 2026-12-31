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

// Phase 2 zero-refactor reserved slots (TranSplat 9-SH + Fresnel Rim + ESM/VSM)
float4 _LuminaIrradianceSH9[9];
float4 _LuminaFresnelRim;          // rgb = rim color, w = strength (0 in Phase 1)
float4 _LuminaPhase2Params;        // x = fresnelPower, y = esmExponent, z = volumeMode, w = bidirShadowStrength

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

float LuminaSampleSunMip(float2 uv, int mipIdx)
{
    if (mipIdx <= 0)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap0, sampler_LuminaActorShadowMap0, uv, 0.0).r;
    if (mipIdx == 1)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap1, sampler_LuminaActorShadowMap0, uv, 0.0).r;
    if (mipIdx == 2)
        return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap2, sampler_LuminaActorShadowMap0, uv, 0.0).r;
    return SAMPLE_TEXTURE2D_LOD(_LuminaActorShadowMap3, sampler_LuminaActorShadowMap0, uv, 0.0).r;
}

float LuminaSampleSunFiltered(float2 uv, float mipLevel, float3 worldPos)
{
    float maxMip = max(1.0, _LuminaShadowFilterParams.x);
    float clampedMip = clamp(mipLevel, 0.0, maxMip);
    int lo = (int)floor(clampedMip);
    int hi = min(lo + 1, (int)maxMip);
    float fracMip = clampedMip - (float)lo;

    float invTex = max(_LuminaShadowFilterParams.z, 1.0 / 512.0);
    float tauLo;
    if (_LuminaShadowFilterParams.y > 0.5)
    {
        // High tier: 6-tap spatially rotated Vogel disk on lower mip for smooth PCSS transitions
        float h = frac(sin(dot(floor(worldPos.xz * 200.0), float2(12.9898, 78.233))) * 43758.5453);
        float ang = h * 6.2831853;
        float ca = cos(ang);
        float sa = sin(ang);
        float radius = invTex * (1.1 + clampedMip * 1.15);
        float sum = 0.0;
        [unroll]
        for (int i = 0; i < 6; i++)
        {
            float2 o = LuminaVogel6[i];
            float2 rot = float2(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * radius;
            sum += LuminaSampleSunMip(clamp(uv + rot, 0.002, 0.998), lo);
        }
        tauLo = sum * (1.0 / 6.0);
    }
    else if (lo == 0)
    {
        // Eco / Balanced crisp contact tier: 4-tap tight diamond PCF removes texel stair-stepping
        float r = invTex * 0.85;
        tauLo = 0.25 * (
            LuminaSampleSunMip(clamp(uv + float2( r,  r * 0.5), 0.002, 0.998), 0) +
            LuminaSampleSunMip(clamp(uv + float2(-r, -r * 0.5), 0.002, 0.998), 0) +
            LuminaSampleSunMip(clamp(uv + float2(-r * 0.5,  r), 0.002, 0.998), 0) +
            LuminaSampleSunMip(clamp(uv + float2( r * 0.5, -r), 0.002, 0.998), 0));
    }
    else
    {
        tauLo = LuminaSampleSunMip(uv, lo);
    }

    if (hi == lo || fracMip <= 1e-3)
        return tauLo;

    float tauHi = LuminaSampleSunMip(uv, hi);
    return lerp(tauLo, tauHi, fracMip);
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

        float tauSoft = LuminaSampleSunFiltered(sunUv, mipLevel, worldPos);
        float rawOcc = 1.0 - exp(-max(0.0, tauSoft));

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

#endif
