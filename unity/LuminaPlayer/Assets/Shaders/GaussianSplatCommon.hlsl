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
// HLSL float3x3 constructor is row-major, so columns match GLSL's column-major mat3.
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

float3 SrgbToLinearExact(float3 c)
{
    float3 lo = c / 12.92;
    float3 hi = pow(max((c + 0.055) / 1.055, 0.0), 2.4);
    return lerp(lo, hi, step(0.04045, c));
}

#endif
