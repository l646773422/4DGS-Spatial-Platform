#ifndef LUMINA_GAUSSIAN_SPLAT_COMMON_HLSL
#define LUMINA_GAUSSIAN_SPLAT_COMMON_HLSL

struct GaussianSplatGpu
{
    float4 posOpacity;   // xyz = source-space mean, w = sigmoid opacity [0, 1]
    float4 rotation;     // (w, x, y, z) normalized quaternion in source space
    float4 scalePad;     // xyz = linear scale, w = splat index
    float4 colorFlags;   // rgb = unclamped SH DC (0.5 + C0 * f_dc), w = reserved
};

struct FtcTemporalGpu
{
    float4 velocityGate; // xyz = velocity_model, w = marginal gate [0, 1]
    float4 timeSigmaPad; // x = timeCenter, y = sigma
};

// Matches ar/gaussian-renderer.js axes(vec4 q) where q = (w, x, y, z).
float3x3 QuatToMat3(float4 q)
{
    float w = q.x;
    float x = q.y;
    float y = q.z;
    float z = q.w;
    return float3x3(
        1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z),       2.0 * (x * z + w * y),
        2.0 * (x * y + w * z),       1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x),
        2.0 * (x * z - w * y),       2.0 * (y * z + w * x),       1.0 - 2.0 * (x * x + y * y)
    );
}

uint SplatHash(uint id)
{
    id = (id ^ (id >> 16u)) * 0x7feb352du;
    id = (id ^ (id >> 15u)) * 0x846ca68bu;
    return id ^ (id >> 16u);
}

float4 EffectSeed(uint h)
{
    uint4 v = uint4(h, h >> 8u, h >> 16u, h >> 24u) & 255u;
    return float4(v) / 255.0;
}

void EvaluateTemporalSplat(
    GaussianSplatGpu s,
    FtcTemporalGpu t,
    uint isDynamicFtc,
    float timeSec,
    out float3 pos,
    out float alpha)
{
    pos = s.posOpacity.xyz;
    alpha = s.posOpacity.w;
    if (isDynamicFtc != 0u)
    {
        float dt = timeSec - t.timeSigmaPad.x;
        float sigma = t.timeSigmaPad.y;
        float pulse = sigma > 0.0 ? exp(-0.5 * (dt / sigma) * (dt / sigma)) : (dt == 0.0 ? 1.0 : 0.0);
        alpha *= lerp(pulse, 1.0, saturate(t.velocityGate.w));
        pos += t.velocityGate.xyz * dt;
    }
}

float3 LoadShCoeff(StructuredBuffer<float> shBuffer, uint splatIdx, uint shCoeffs, uint k)
{
    uint baseIdx = (splatIdx * shCoeffs + k) * 3u;
    return float3(shBuffer[baseIdx], shBuffer[baseIdx + 1u], shBuffer[baseIdx + 2u]);
}

float3 EvaluateSh(StructuredBuffer<float> shBuffer, uint splatIdx, float3 d, uint shCoeffs)
{
    if (shCoeffs == 0u) return float3(0.0, 0.0, 0.0);
    float x = d.x, y = d.y, z = d.z;
    float3 c = 0.4886025119 * (
        -LoadShCoeff(shBuffer, splatIdx, shCoeffs, 0u) * y
        + LoadShCoeff(shBuffer, splatIdx, shCoeffs, 1u) * z
        - LoadShCoeff(shBuffer, splatIdx, shCoeffs, 2u) * x);

    if (shCoeffs >= 8u)
    {
        c += 1.0925484306 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 3u) * x * y
           - 1.0925484306 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 4u) * y * z
           + 0.3153915653 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 5u) * (2.0 * z * z - x * x - y * y)
           - 1.0925484306 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 6u) * x * z
           + 0.5462742153 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 7u) * (x * x - y * y);
    }

    if (shCoeffs >= 15u)
    {
        c += -0.5900435899 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 8u) * y * (3.0 * x * x - y * y)
           + 2.8906114426 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 9u) * x * y * z
           - 0.4570457995 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 10u) * y * (4.0 * z * z - x * x - y * y)
           + 0.3731763326 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 11u) * z * (2.0 * z * z - 3.0 * x * x - 3.0 * y * y)
           - 0.4570457995 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 12u) * x * (4.0 * z * z - x * x - y * y)
           + 1.4453057213 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 13u) * z * (x * x - y * y)
           - 0.5900435899 * LoadShCoeff(shBuffer, splatIdx, shCoeffs, 14u) * x * (x * x - 3.0 * y * y);
    }
    return c;
}

// Wave 7 (Clean-Room): Exact opacity-dependent Gaussian truncation multiplier in sigma units.
// Returns 0 when effAlpha <= 1/255 (vertex-culled); otherwise min(3.0, sqrt(2 * ln(max(effAlpha * 255, 1.0001)))).
float ComputeOpacityCutoffSigma(float effAlpha)
{
    if (effAlpha <= (1.0 / 255.0)) return 0.0;
    return min(3.0, sqrt(2.0 * log(max(effAlpha * 255.0, 1.0001))));
}

float3 SrgbToLinearExact(float3 c)
{
    float3 lo = c / 12.92;
    float3 hi = pow(max((c + 0.055) / 1.055, 0.0), 2.4);
    return lerp(lo, hi, step(0.04045, c));
}

// Wave 6B (Clean-Room MIT): Branchless shortest-scale-axis world normal estimation for 3DGS/4DGS splats.
// Reuses already-decoded rotM and sc from GaussianSplatRender.shader with view-facing flip and radial smoothing.
float3 ComputeGaussianWorldNormal(
    float3x3 rotM,
    float3 sc,
    float4x4 modelToWorld,
    float3 viewDirWS,
    float3 radialWS,
    float smoothMix)
{
    float isX = step(sc.x, sc.y) * step(sc.x, sc.z);
    float isY = (1.0 - isX) * step(sc.y, sc.z);
    float isZ = 1.0 - isX - isY;
    float3 nLocal = float3(rotM[0][0], rotM[1][0], rotM[2][0]) * isX
                  + float3(rotM[0][1], rotM[1][1], rotM[2][1]) * isY
                  + float3(rotM[0][2], rotM[1][2], rotM[2][2]) * isZ;
    float3 nWS = mul((float3x3)modelToWorld, nLocal);
    float nLen = length(nWS);
    nWS = nLen > 1e-5 ? (nWS / nLen) : radialWS;
    nWS = (dot(nWS, viewDirWS) < 0.0) ? -nWS : nWS;
    float3 blended = lerp(nWS, radialWS, saturate(smoothMix));
    float bLen = length(blended);
    return bLen > 1e-5 ? (blended / bLen) : nWS;
}

// Wave 6B (Clean-Room MIT): Pre-convolved 2nd-order (9-band) spherical harmonics diffuse irradiance evaluation.
float3 EvalSH9Irradiance(float4 sh[9], float3 n)
{
    float3 e = sh[0].rgb
        + sh[1].rgb * n.y
        + sh[2].rgb * n.z
        + sh[3].rgb * n.x
        + sh[4].rgb * (n.x * n.y)
        + sh[5].rgb * (n.y * n.z)
        + sh[6].rgb * (3.0 * n.z * n.z - 1.0)
        + sh[7].rgb * (n.x * n.z)
        + sh[8].rgb * (n.x * n.x - n.y * n.y);
    return max(float3(0.02, 0.02, 0.02), e);
}

// Wave 6B (Clean-Room MIT TranSplat): BRDF-Free 9-SH irradiance transfer ratio with soft-knee highlight
// compression and double-shading guard. Zero cost when relightParams.x <= 0.001.
float3 ApplyLuminaTranSplatSH9(
    float3 linearRgb,
    float3 nWS,
    float4 targetSH9[9],
    float4 studioSH9[9],
    float4 relightParams)
{
    if (relightParams.x <= 0.001) return linearRgb;
    float3 eTarget = EvalSH9Irradiance(targetSH9, nWS);
    float3 eStudio = max(EvalSH9Irradiance(studioSH9, nWS), float3(0.08, 0.08, 0.08));
    float3 rawRatio = eTarget / eStudio;

    float cMin = max(0.15, relightParams.y);
    float cMax = max(cMin + 0.1, relightParams.z);
    float kneeStart = cMax * 0.80;
    float3 over = max(rawRatio - kneeStart, 0.0);
    float kneeSpan = max(cMax - kneeStart, 1e-3);
    float3 softHi = kneeStart + kneeSpan * (over / (over + kneeSpan));
    float3 clampedRatio = clamp(min(rawRatio, softHi), float3(cMin, cMin, cMin), float3(cMax, cMax, cMax));
    float3 ratio = lerp(float3(1.0, 1.0, 1.0), clampedRatio, saturate(relightParams.x));
    return linearRgb * ratio;
}

// Wave 6B (Clean-Room MIT): Vertex-inline view-dependent Fresnel backlight rim with head guard & highlight headroom.
// Avoids _CameraDepthTexture completely so PICO 4x MSAA memoryless NativeRenderPass stays 100% unbroken.
float3 ApplyLuminaFresnelRim(
    float3 linearRgb,
    float3 nWS,
    float3 viewDirWS,
    float localY,
    float4 fresnelRim,
    float fresnelPower,
    float3 sunDirWS)
{
    if (fresnelRim.w <= 0.001) return linearRgb;
    float ndotv = saturate(dot(nWS, viewDirWS));
    float fres = pow(max(1.0 - ndotv, 1e-4), max(1.0, fresnelPower));
    float backWrap = lerp(0.45, 1.0, saturate(dot(-viewDirWS, sunDirWS) * 0.5 + 0.5));
    float headGuard = 1.0 - 0.65 * smoothstep(0.62, 0.85, localY);
    float3 headroom = saturate(1.0 - linearRgb * 0.75);
    return linearRgb + fresnelRim.rgb * (fresnelRim.w * fres * backWrap * headGuard) * headroom;
}

float3 MarbleTone(float3 baseRgb, float y, float4 seed)
{
    float luma = saturate(dot(baseRgb, float3(0.299, 0.587, 0.114)));
    float vein = 0.5 + 0.5 * sin(14.0 * y + 6.2831853 * seed.y);
    float3 stone = lerp(float3(0.055, 0.21, 0.25), float3(0.92, 1.04, 0.94), pow(max(luma, 1e-4), 0.78));
    return stone * (0.85 + 0.21 * vein);
}

// Local actor-height coordinates: x=right, y=up [0..1], z=front
float3 SourceToActorLocal(float3 pos, float3 pivot, float3 rightA, float3 upA, float3 frontA, float height)
{
    float3 rel = (pos - pivot) / max(height, 1e-4);
    return float3(dot(rel, rightA), dot(rel, upA), dot(rel, frontA));
}

float3 ActorLocalDeltaToSource(float3 deltaLocal, float3 rightA, float3 upA, float3 frontA, float height)
{
    return (rightA * deltaLocal.x + upA * deltaLocal.y + frontA * deltaLocal.z) * height;
}

// Gentle garment hem ripple when user hand/pointer brushes near the actor
void BrushHemSource(
    inout float3 pos,
    float4 touchLocal,
    float3 pivot, float3 rightA, float3 upA, float3 frontA, float height)
{
    if (touchLocal.w <= 0.001) return;
    float3 local = SourceToActorLocal(pos, pivot, rightA, upA, frontA, height);
    float3 dist = local - touchLocal.xyz;
    float w = exp(-59.0 * dot(dist, dist)) * saturate(touchLocal.w) * (1.0 - smoothstep(0.38, 0.55, local.y));
    float3 pushLocal = normalize(dist + float3(0.001, 0.018, 0.007)) * (0.033 * w);
    pos += ActorLocalDeltaToSource(pushLocal, rightA, upA, frontA, height);
}

// Ported from ar/gaussian-effects.js applyActorEffect()
void ApplyActorEffect(
    uint splatIdx,
    uint fxMode,
    float fxProgress,
    float fxClock,
    float fxPull,
    float3 fxOriginLocal,
    float3 pivot, float3 rightA, float3 upA, float3 frontA, float height,
    float3 baseRgb,
    inout float3 pos,
    inout float3 scale,
    inout float alpha,
    out float4 tint)
{
    tint = float4(0.0, 0.0, 0.0, 0.0);
    if (fxMode == 0u) return;

    float3 local = SourceToActorLocal(pos, pivot, rightA, upA, frontA, height);
    float3 p = local;
    float3 baseScale = scale;
    float baseAlpha = alpha;
    float t = saturate(fxProgress);
    float4 seed = EffectSeed(SplatHash(splatIdx));

    if (fxMode == 1u) // Scan
    {
        float lineY = lerp(-0.14, 1.17, t);
        float edge = lineY - p.y - 0.075 * (seed.x - 0.5);
        float glow = 1.0 - smoothstep(0.012, 0.088, abs(edge));
        float bars = smoothstep(0.36, 0.91, sin(124.0 * p.y - 23.0 * t));
        float noise = lerp(0.36, 1.0, seed.z);
        alpha *= lerp(1.0, noise, glow) * saturate(smoothstep(-0.055, 0.025, edge) + 0.33 * glow);
        p.xz += 0.039 * glow * bars * (seed.yw - 0.5);
        scale *= 1.0 + 0.31 * glow * noise;
        tint = float4(float3(0.13, 0.92, 1.32) * (1.0 + 0.34 * bars), glow * (0.65 + 0.34 * bars));
    }
    else if (fxMode == 2u) // Stardust
    {
        float delay = 0.59 * saturate(0.83 * p.y + 0.17 * seed.w);
        float settled = smoothstep(delay, delay + 0.32, t);
        float angle = 6.2831853 * (seed.y + 1.36 * t) + 2.8 * p.y;
        float radius = 0.085 + 0.42 * seed.x;
        float3 spiral = float3(radius * cos(angle), 0.025 + 0.45 * t + 0.29 * seed.z + 0.12 * p.y, radius * sin(angle));
        p = lerp(spiral, p, settled);
        float size = height * lerp(0.0019, 0.0075, seed.w * seed.w);
        scale = lerp(float3(size, size, size), scale, settled);
        float sparkle = 0.52 + 0.48 * sin(6.2831853 * seed.z + 29.0 * t);
        alpha *= lerp(smoothstep(0.78, 0.91, seed.w) * (0.45 + 0.55 * sparkle), 1.0, settled);
        tint = float4(lerp(float3(0.41, 0.57, 1.22), float3(1.25, 0.63, 1.05), seed.x), 1.0 - settled);
    }
    else if (fxMode == 3u) // Portal
    {
        float radius = length(p.xz * float2(1.0, 0.77));
        float front = 1.12 * t - 0.14 - radius - 0.11 * p.y - 0.063 * (seed.y - 0.5);
        float material = smoothstep(-0.075, 0.15, front);
        float seam = 1.0 - smoothstep(0.025, 0.17, abs(front));
        float column = (1.0 - smoothstep(0.018, 0.24, radius)) * (1.0 - smoothstep(0.32, 0.61, t));
        alpha *= saturate(material + 0.34 * seam + 0.43 * column);
        p.xz *= lerp(0.38, 1.0, material);
        p.xz += 0.063 * seam * (seed.xz - 0.5);
        scale = lerp(float3(0.003, 0.018, 0.003) * height, scale, material);
        tint = float4(lerp(float3(0.54, 0.25, 1.2), float3(1.25, 0.91, 0.52), column), max(0.92 * seam, 0.88 * column));
    }
    else if (fxMode == 9u) // Statue
    {
        float3 stone = MarbleTone(baseRgb, p.y, seed);
        float shimmer = 0.5 + 0.5 * sin(2.4 * fxClock + 6.2831853 * seed.w);
        if (seed.x > 0.965)
        {
            float orbit = fxClock * (0.9 + 0.8 * seed.y) + 6.2831853 * seed.z;
            float3 drift = float3(cos(orbit), 0.42 * sin(orbit * 1.3), sin(orbit)) * (0.032 + 0.045 * seed.w);
            float3 toOrigin = fxOriginLocal - p;
            float dist = length(toOrigin);
            float3 pullDir = dist > 1e-4 ? toOrigin / dist : float3(0.0, 1.0, 0.0);
            p += drift + pullDir * (fxPull * (0.11 + 0.18 * seed.w));
            float ms = height * lerp(0.0024, 0.0062, seed.w);
            scale = min(scale, float3(ms, ms, ms));
            alpha *= lerp(0.45, 0.88, shimmer);
            float3 moteCol = lerp(float3(0.78, 0.92, 1.18), float3(1.26, 0.98, 0.46), saturate(fxPull * 1.2 + 0.25 * seed.y));
            tint = float4(moteCol, 0.95);
        }
        else
        {
            float3 charged = lerp(stone, float3(1.12, 0.92, 0.58), fxPull * 0.22 * (0.4 + 0.6 * shimmer));
            if (t < 1.0)
            {
                float trace = p.y + 0.054 * sin(p.x * 9.0 + p.z * 4.0) - lerp(-0.12, 0.93, t);
                float hem = (1.0 - smoothstep(0.68, 0.80, p.y)) * exp2(-abs(trace) * 44.0);
                charged += float3(0.59, 0.32, 0.075) * hem;
            }
            tint = float4(charged, 0.94);
        }
    }
    else if (fxMode == 10u) // Awaken shockwave
    {
        float dist = length(p - fxOriginLocal);
        float front = lerp(-0.08, 1.25, t);
        float edge = front - dist - 0.045 * (seed.x - 0.5);
        float stoneMask = 1.0 - smoothstep(-0.055, 0.065, edge);
        float ring = 1.0 - smoothstep(0.0, 0.105, abs(edge));
        float3 stone = MarbleTone(baseRgb, p.y, seed);
        if (ring > 0.01)
        {
            float3 dir = dist > 1e-4 ? (p - fxOriginLocal) / dist : float3(0.0, 1.0, 0.0);
            p += dir * (0.032 * ring * (0.45 + 0.55 * seed.y));
            scale *= 1.0 + 0.28 * ring;
        }
        float3 glow = lerp(float3(0.32, 0.96, 1.32), float3(1.36, 0.95, 0.38), seed.z);
        float totalAlpha = saturate(max(stoneMask * 0.94, ring * 0.96));
        float3 color = ring > stoneMask * 0.6 ? lerp(stone, glow, saturate(ring * 1.25)) : stone;
        tint = float4(color, totalAlpha);
    }
    else if (fxMode == 12u || fxMode == 13u) // Gather (12) / Ascend-Dissolve (13)
    {
        bool ascent = (fxMode == 13u);
        float h = saturate(p.y);
        float delay = (ascent ? 1.0 - h : h) * 0.39 + 0.29 * seed.z;
        float progress = smoothstep(delay, delay + 0.32, t);
        float dust = ascent ? progress : (1.0 - progress);
        float spin = 6.2831853 * seed.y + (ascent ? 2.8 : 4.5) * dust;
        float r = (0.16 + 0.84 * seed.w) * dust;
        float3 sweep = float3(cos(spin) * r, dust * (ascent ? (0.49 + 0.84 * seed.y) : (seed.z - h)), sin(spin) * r);
        p += sweep;
        float keep = 1.0 - smoothstep(0.55, 0.72, seed.x);
        float lum = 0.54 + 0.46 * sin(4.0 * fxClock + 17.0 * seed.w);
        alpha = lerp(alpha, (0.28 + 0.55 * lum) * keep, dust) * (ascent ? (1.0 - smoothstep(0.64, 1.0, t)) : smoothstep(0.0, 0.22, t));
        float ds = height * (0.0016 + 0.0028 * seed.y);
        scale = lerp(scale, float3(ds, ds, ds), dust);
        float3 baseCol = ascent ? baseRgb : MarbleTone(baseRgb, h, seed);
        float3 goldDust = lerp(float3(1.23, 0.57, 0.10), float3(1.28, 1.09, 0.69), seed.y);
        tint = float4(lerp(baseCol, goldDust, dust), ascent ? dust : 0.94);
    }
    else if (fxMode == 14u || fxMode == 15u) // Wave 2 Dual-Actor Bottom-to-Top Simultaneous Scan (14=Outgoing disappears, 15=Incoming appears)
    {
        float scanY = lerp(-0.08, 1.08, t);
        float normY = p.y;
        float dist = (fxMode == 14u) ? (normY - scanY) : (scanY - normY);
        float vis = smoothstep(-0.028, 0.022, dist);
        float bandFade = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.92, 1.0, t));
        float band = (1.0 - smoothstep(0.0, 0.062, abs(dist))) * bandFade;
        float coreLine = (1.0 - smoothstep(0.0, 0.018, abs(dist))) * bandFade;
        float shimmer = 0.68 + 0.32 * sin(96.0 * normY - 22.0 * t + seed.x * 6.2831853);

        alpha *= saturate(vis + 0.22 * coreLine);
        scale *= 1.0 + 0.16 * band;
        float3 energyCol = lerp(float3(0.30, 0.96, 1.45), float3(1.42, 1.08, 0.46), fxMode == 14u ? 0.58 : 0.42);
        energyCol = lerp(energyCol, float3(1.55, 1.52, 1.40), coreLine * 0.65);
        tint = float4(energyCol * shimmer, saturate(band * 0.78 + coreLine * 0.42));
    }
    else if (fxMode == 16u || fxMode == 17u) // Palm Dancer Transition: 16=Vanish (1->0), 17=Materialize (0->1)
    {
        bool vanishing = (fxMode == 16u);
        float h = saturate(p.y);
        float delay = (vanishing ? (1.0 - h) : h) * 0.30 + 0.22 * seed.z;
        float localT = smoothstep(delay, delay + 0.44, t);
        float dust = vanishing ? localT : (1.0 - localT);

        float spin = 6.2831853 * seed.y + (vanishing ? 2.4 : -2.6) * dust;
        float radialSpread = (0.06 + 0.24 * seed.w) * dust;
        float lift = dust * (vanishing ? (0.14 + 0.34 * seed.y) : (0.10 + 0.24 * (1.0 - seed.y)));
        p.xz *= lerp(1.0, 0.72, dust * 0.65);
        p += float3(cos(spin) * radialSpread, lift, sin(spin) * radialSpread);

        float shimmer = 0.60 + 0.40 * sin(7.0 * fxClock + 19.0 * seed.w);
        float keepSparkle = lerp(1.0, 0.45 + 0.55 * smoothstep(0.30, 0.85, seed.x), dust);
        float masterEnv = vanishing
            ? (1.0 - smoothstep(0.68, 0.98, t))
            : smoothstep(0.02, 0.32, t);
        alpha *= keepSparkle * lerp(1.0, 0.42 + 0.58 * shimmer, dust) * masterEnv;

        float moteScale = height * (0.0022 + 0.0038 * seed.w);
        scale = lerp(scale, min(scale, float3(moteScale, moteScale, moteScale)), dust * 0.85);

        float3 goldGlow = lerp(float3(1.28, 0.82, 0.26), float3(1.42, 1.24, 0.78), seed.y);
        tint = float4(goldGlow * shimmer, dust * 0.72);
    }

    if (fxMode < 7u)
    {
        float finish = smoothstep(0.88, 1.0, t);
        p = lerp(p, local, finish);
        scale = lerp(scale, baseScale, finish);
        alpha = smoothstep(0.0, 0.095, t) * lerp(alpha, baseAlpha, finish);
        tint.a *= 1.0 - finish;
    }

    pos += ActorLocalDeltaToSource(p - local, rightA, upA, frontA, height);
}

float3 SpectralPalette(float v)
{
    v = saturate(v);
    float3 c0 = float3(0.14, 0.16, 0.58);
    float3 c1 = float3(0.08, 0.86, 1.12);
    float3 c2 = float3(0.24, 0.96, 0.52);
    float3 c3 = float3(1.22, 0.84, 0.22);
    if (v < 0.33) return lerp(c0, c1, v / 0.33);
    if (v < 0.66) return lerp(c1, c2, (v - 0.33) / 0.33);
    return lerp(c2, c3, (v - 0.66) / 0.34);
}

// World-space X-Ray Lens with per-eye view-ray aperture projection (Single-Pass Stereo safe).
// Supports both close bare-hand ring looking through at a distant stage actor AND controller/stage-placed lens.
void ApplyXRayLensWorld(
    uint splatIdx,
    uint lensMode,
    float3 lensCenterWS,
    float3 lensNormalWS,
    float3 eyeWS,
    float lensRadius,
    float lensClock,
    float modelScale,
    inout float3 worldPos,
    inout float3 scale,
    inout float alpha,
    out float4 lensTint)
{
    lensTint = float4(0.0, 0.0, 0.0, 0.0);
    if (lensMode == 0u || lensRadius <= 1e-4) return;

    float3 n = lensNormalWS;
    float nLen = length(n);
    if (nLen < 1e-4)
    {
        float3 toEye = eyeWS - lensCenterWS;
        float teLen = length(toEye);
        n = teLen > 1e-4 ? toEye / teLen : float3(0.0, 0.0, -1.0);
    }
    else
    {
        n /= nLen;
    }

    float3 rayVec = worldPos - eyeWS;
    float denom = dot(rayVec, n);
    float rayRadial = 1e6;
    float hitT = 1.0;
    if (abs(denom) > 1e-5)
    {
        float t = dot(lensCenterWS - eyeWS, n) / denom;
        if (t > 0.0 && t <= 1.14)
        {
            float3 hitWS = eyeWS + rayVec * t;
            rayRadial = length(hitWS - lensCenterWS) / lensRadius;
            hitT = t;
        }
    }

    float directRadial = length(worldPos - lensCenterWS) / lensRadius;
    bool usedRay = rayRadial < directRadial;
    float radial = usedRay ? rayRadial : directRadial;
    if (radial > 1.09) return;

    float effRadius = usedRay ? clamp(lensRadius / max(hitT, 0.14), lensRadius, 0.65) : lensRadius;
    float inside = 1.0 - smoothstep(0.84, 0.98, radial);
    float rim = 1.0 - smoothstep(0.0, 0.09, abs(radial - 0.95));
    float4 seed = EffectSeed(SplatHash(splatIdx));

    if (inside > 0.0)
    {
        if (lensMode == 1u) // Core Dissection
        {
            float maxS = max(scale.x, max(scale.y, scale.z));
            float minS = max(1e-5, min(scale.x, min(scale.y, scale.z)));
            float aniso = saturate((maxS / minS - 1.0) * 0.24);
            float floorS = effRadius * 0.009 / max(modelScale, 1e-4);
            scale = lerp(scale, max(scale * 0.24, float3(floorS, floorS, floorS)), inside);
            alpha = min(1.0, alpha * lerp(1.0, 1.28, inside));
            float3 kernelTint = lerp(float3(0.20, 0.92, 1.24), float3(1.20, 0.52, 1.12), aniso);
            lensTint = float4(kernelTint, inside * 0.54);
        }
        else if (lensMode == 2u) // Spectral Depth
        {
            float d = saturate(radial);
            float depthFrac = saturate(length(rayVec) / max(length(lensCenterWS - eyeWS) * 1.85, effRadius * 4.5));
            float metric = lerp(d, depthFrac, 0.45);
            float contour = smoothstep(0.72, 0.96, sin(46.0 * metric - 4.5 * lensClock));
            scale = lerp(scale, scale * 0.38, inside);
            float3 thermal = SpectralPalette(1.0 - metric) + float3(0.28, 0.35, 0.42) * contour;
            lensTint = float4(thermal, inside * 0.90);
        }
        else if (lensMode == 3u) // Cyber Micro-Voxel Grid
        {
            float pitch = max(1e-4, effRadius * 0.09);
            float3 snapped = round((worldPos - lensCenterWS) / pitch) * pitch + lensCenterWS;
            worldPos = lerp(worldPos, snapped, inside * 0.72);
            float vs = effRadius * 0.016 / max(modelScale, 1e-4);
            scale = lerp(scale, float3(vs, vs, vs), inside);
            float pulse = 0.5 + 0.5 * sin(18.0 * radial - 6.5 * lensClock + seed.x * 3.14);
            float3 cyber = lerp(float3(0.12, 0.92, 1.25), float3(1.22, 0.28, 0.96), pulse);
            lensTint = float4(cyber, inside * 0.86);
        }
    }

    if (rim > 0.0)
    {
        float3 rimColor = lensMode == 2u ? float3(1.28, 0.90, 0.36)
                        : lensMode == 3u ? float3(1.22, 0.44, 1.26)
                                         : float3(0.36, 1.02, 1.38);
        lensTint = float4(lerp(lensTint.rgb, rimColor, saturate(rim * 1.25)), max(lensTint.a, rim * 0.90));
        alpha = min(1.0, alpha + rim * 0.22);
    }
}

float3 ApplyStageLighting(
    float3 rgb,
    float3 pos,
    float3 eyeSource,
    float stageLight,
    float stageClock,
    float stagePulse,
    float3 stageTint,
    float3 stageGold,
    float3 pivot, float3 rightA, float3 upA, float3 frontA, float height)
{
    if (stageLight <= 0.001) return rgb;
    float3 local = SourceToActorLocal(pos, pivot, rightA, upA, frontA, height);
    float rLen = length(local.xz);
    float3 pseudoNormal = rLen > 1e-4
        ? normalize(float3(local.x / rLen, 0.14 * (local.y - 0.45), local.z / rLen))
        : float3(0.0, 1.0, 0.0);

    float3 toEye = eyeSource - pos;
    float3 viewLocal = float3(dot(toEye, rightA), dot(toEye, upA), dot(toEye, frontA));
    float eyeLen = length(viewLocal);
    viewLocal = eyeLen > 1e-4 ? viewLocal / eyeLen : float3(0.0, 0.0, 1.0);

    float ndotv = saturate(dot(pseudoNormal, viewLocal));
    float rim = pow(max(1.0 - ndotv, 1e-4), 2.15);

    float angle = stageClock * 0.48;
    float3 dirCool = normalize(float3(-cos(angle), 0.34, -sin(angle)));
    float3 dirWarm = normalize(float3(cos(angle), 0.28, sin(angle)));
    float3 coolColor = lerp(float3(0.24, 0.84, 1.22), stageTint, 0.35);
    float3 warmColor = lerp(float3(1.22, 0.78, 0.34), stageGold, 0.65);

    float wCool = smoothstep(-0.28, 0.86, dot(pseudoNormal, dirCool));
    float wWarm = smoothstep(-0.28, 0.86, dot(pseudoNormal, dirWarm));
    float3 keyLight = wCool * coolColor + wWarm * warmColor;

    float surge = 1.0 + stagePulse * 0.65;
    float3 wash = rgb * lerp(float3(1.0, 1.0, 1.0), 0.88 + 0.20 * keyLight, stageLight * 0.38);
    float3 rimGlow = keyLight * (rim * 0.36 * surge * stageLight);
    float low = 1.0 - smoothstep(0.0, 0.46, saturate(local.y));
    float3 bounce = lerp(coolColor, warmColor, 0.5 + 0.5 * sin(angle)) * (low * 0.12 * surge * stageLight);
    return wash + rimGlow + bounce;
}

#endif
