Shader "Lumina/ActorShadowCaster"
{
    Properties
    {
        _ShadowStride ("Splat Stride", Float) = 3.0
        _ShadowOpticalScale ("Sun Optical Depth Scale", Float) = 0.42
        _ShadowAoScale ("Nadir AO Optical Scale", Float) = 0.18
    }

    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Transparent" "Queue"="Transparent" }

        // Pass 0: Layer A — Sun-direction order-independent Beer-Lambert optical depth (RG16F: R=tau, G=tau_near)
        Pass
        {
            Name "ActorShadowSunRG16F"
            Cull Off
            ZWrite Off
            ZTest Always
            Blend One One

            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex vert
            #pragma fragment frag

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "GaussianSplatCommon.hlsl"

            StructuredBuffer<GaussianSplatGpu> _Splats;
            StructuredBuffer<FtcTemporalGpu> _Temporal;

            float4x4 _ModelToWorld;
            uint _SplatCount;
            uint _IsDynamicFtc;
            uint _ShadowStride;
            float _TimeSec;
            float _Opacity;
            float _RevealProgress;
            float _RevealHeight;
            float3 _RevealUp;
            float3 _RevealRight;
            float3 _RevealFront;
            float3 _RevealPivot;
            uint _FxMode;
            float _FxProgress;
            float _FxClock;
            float _FxPull;
            float3 _FxOriginLocal;
            float4 _TouchLocal;
            float _ShadowOpticalScale;
            float _ShadowInvTexSize;

            // Global projection rows & Phase 2 flags set by LuminaActorShadowFeature
            float4 _LuminaSunProjU;
            float4 _LuminaSunProjV;
            float4 _LuminaSunDirWS;
            float4 _LuminaSunFadeParams;
            float4 _LuminaPhase2Params;

            struct Attributes
            {
                uint vertexID   : SV_VertexID;
                uint instanceID : SV_InstanceID;
            };

            struct Varyings
            {
                float4 positionCS  : SV_POSITION;
                float2 uv          : TEXCOORD0;
                float3 weightNearZ : TEXCOORD1; // x = optical weight, y = exp(-h / h0), z = normalized light depth [0,1]
            };

            static const float2 QuadCorners[6] =
            {
                float2(-1.0, -1.0),
                float2( 1.0, -1.0),
                float2( 1.0,  1.0),
                float2(-1.0, -1.0),
                float2( 1.0,  1.0),
                float2(-1.0,  1.0)
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                output.positionCS = float4(2.0, 2.0, 2.0, 1.0);
                output.uv = float2(0.0, 0.0);
                output.weightNearZ = float3(0.0, 0.0, 0.0);

                uint stride = max(1u, _ShadowStride);
                uint splatIdx = input.instanceID * stride;
                if (splatIdx >= _SplatCount) return output;

                GaussianSplatGpu s = _Splats[splatIdx];
                FtcTemporalGpu t = (FtcTemporalGpu)0;
                if (_IsDynamicFtc != 0u) t = _Temporal[splatIdx];

                float3 pos;
                float alpha;
                EvaluateTemporalSplat(s, t, _IsDynamicFtc, _TimeSec, pos, alpha);

                if (_RevealProgress < 1.0 && _RevealHeight > 1e-4)
                {
                    float hNorm = saturate(dot(pos - _RevealPivot, _RevealUp) / _RevealHeight);
                    alpha *= smoothstep(hNorm, hNorm + 0.12, _RevealProgress * 1.12);
                }

                alpha *= _Opacity;
                if (alpha < (1.0 / 255.0)) return output;

                float3 sc = s.scalePad.xyz;
                BrushHemSource(pos, _TouchLocal, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);

                // Dual-actor swap (fxMode 14/15): symmetric complementary geometric clip ONLY (no glow inflation!)
                // Guarantees tau_out + tau_in == tau_total across the scan boundary (zero flash, zero double-black).
                if (_FxMode == 14u || _FxMode == 15u)
                {
                    float3 local = SourceToActorLocal(pos, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);
                    float scanY = lerp(-0.08, 1.08, saturate(_FxProgress));
                    float dist = (_FxMode == 14u) ? (local.y - scanY) : (scanY - local.y);
                    float vis = smoothstep(-0.025, 0.025, dist);
                    alpha *= vis;
                    if (alpha < (1.0 / 255.0)) return output;
                }
                else if (_FxMode != 0u)
                {
                    float4 unusedTint;
                    ApplyActorEffect(
                        splatIdx, _FxMode, _FxProgress, _FxClock, _FxPull, _FxOriginLocal,
                        _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight,
                        s.colorFlags.rgb, pos, sc, alpha, unusedTint);
                    if (alpha < (1.0 / 255.0)) return output;
                }

                // Intentionally ignore GlobalLensMode (X-Ray lens) so ground shadow stays solid during dissection.
                float3 worldPos = mul(_ModelToWorld, float4(pos, 1.0)).xyz;
                float2 centerUv = float2(
                    dot(worldPos, _LuminaSunProjU.xyz) + _LuminaSunProjU.w,
                    dot(worldPos, _LuminaSunProjV.xyz) + _LuminaSunProjV.w);

                if (centerUv.x < -0.15 || centerUv.x > 1.15 || centerUv.y < -0.15 || centerUv.y > 1.15)
                    return output;

                // Project 3D Gaussian covariance into orthographic sun UV plane
                float3x3 rotM = QuatToMat3(s.rotation);
                float3x3 rotScaled = float3x3(
                    rotM[0] * sc,
                    rotM[1] * sc,
                    rotM[2] * sc);
                float3x3 worldAxes = mul((float3x3)_ModelToWorld, rotScaled);

                float3 col0 = float3(worldAxes[0][0], worldAxes[1][0], worldAxes[2][0]);
                float3 col1 = float3(worldAxes[0][1], worldAxes[1][1], worldAxes[2][1]);
                float3 col2 = float3(worldAxes[0][2], worldAxes[1][2], worldAxes[2][2]);

                float3 pu = float3(dot(_LuminaSunProjU.xyz, col0), dot(_LuminaSunProjU.xyz, col1), dot(_LuminaSunProjU.xyz, col2));
                float3 pv = float3(dot(_LuminaSunProjV.xyz, col0), dot(_LuminaSunProjV.xyz, col1), dot(_LuminaSunProjV.xyz, col2));

                // Compensate subsampling stride with sqrt(stride) * 1.15 radius inflation so silhouette stays watertight
                float strideRadiusMul = sqrt((float)stride) * 1.15;
                pu *= strideRadiusMul;
                pv *= strideRadiusMul;

                float minVar = (_ShadowInvTexSize * 1.05) * (_ShadowInvTexSize * 1.05);
                float a = dot(pu, pu) + minVar;
                float b = dot(pu, pv);
                float c = dot(pv, pv) + minVar;

                float mid = (a + c) * 0.5;
                float gap = length(float2((a - c) * 0.5, b));
                float l1 = min(mid + gap, 0.0081); // cap radius <= 0.09 UV
                float l2 = min(max(minVar, mid - gap), 0.0081);

                float2 basis = abs(b) > 1e-8 ? normalize(float2(b, l1 - a)) : (a >= c ? float2(1.0, 0.0) : float2(0.0, 1.0));
                float2 axis1 = basis * sqrt(2.0 * l1);
                float2 axis2 = float2(-basis.y, basis.x) * sqrt(2.0 * l2);

                float support = clamp(sqrt(max(0.0, log(128.0 * alpha))), 1.15, 2.45);
                float2 corner = QuadCorners[input.vertexID] * support;
                float2 uvPos = centerUv + corner.x * axis1 + corner.y * axis2;

                float2 ndc = uvPos * 2.0 - 1.0;
            #if UNITY_UV_STARTS_AT_TOP
                ndc.y = -ndc.y;
            #endif

                float heightAboveGround = max(0.0, worldPos.y - _LuminaSunDirWS.w);
                float nearWeight = exp(-heightAboveGround / 0.45);

                // Wave 6B: Anisotropic ribbon/hair soft-transmission curve (attenuates elongated semi-transparent splats)
                float ribbonWeight = 1.0;
                if (_LuminaPhase2Params.y > 0.5)
                {
                    float maxS = max(sc.x, max(sc.y, sc.z));
                    float minS = max(1e-5, min(sc.x, min(sc.y, sc.z)));
                    float aniso = maxS / minS;
                    float thinMask = smoothstep(3.2, 11.0, aniso);
                    float semiAlphaMask = 1.0 - smoothstep(0.35, 0.88, alpha);
                    float softFactor = lerp(1.0, 0.42, thinMask * (0.45 + 0.55 * semiAlphaMask));
                    ribbonWeight = softFactor * lerp(0.82, 1.0, smoothstep(0.08, 0.45, alpha));
                }

                // Normalized light-space depth along sun ray for PC High RGBA16F VSM moments (ignored by RG16F hardware)
                float3 lightOrigin = float3(_LuminaSunFadeParams.x, _LuminaSunDirWS.w, _LuminaSunFadeParams.y);
                float lightZ = dot(worldPos - lightOrigin, _LuminaSunDirWS.xyz);
                float zNorm = saturate((lightZ + 6.5) * (1.0 / 11.0));

                output.positionCS = float4(ndc, 0.0, 1.0);
                output.uv = corner;
                output.weightNearZ = float3(alpha * _ShadowOpticalScale * ribbonWeight, nearWeight, zNorm);
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                float g = exp(-dot(input.uv, input.uv));
                float w = g * input.weightNearZ.x;
                if (w < 1e-4) discard;
                float z = input.weightNearZ.z;
                return half4(w, w * input.weightNearZ.y, w * z, w * z * z);
            }
            ENDHLSL
        }

        // Pass 1: Layer B — Nadir low-altitude Contact AO (R8: only splats with 0 <= h < 0.55m)
        Pass
        {
            Name "ActorShadowNadirR8"
            Cull Off
            ZWrite Off
            ZTest Always
            Blend One One

            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex vert
            #pragma fragment frag

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "GaussianSplatCommon.hlsl"

            StructuredBuffer<GaussianSplatGpu> _Splats;
            StructuredBuffer<FtcTemporalGpu> _Temporal;

            float4x4 _ModelToWorld;
            uint _SplatCount;
            uint _IsDynamicFtc;
            uint _ShadowStride;
            float _TimeSec;
            float _Opacity;
            float _RevealProgress;
            float _RevealHeight;
            float3 _RevealUp;
            float3 _RevealRight;
            float3 _RevealFront;
            float3 _RevealPivot;
            uint _FxMode;
            float _FxProgress;
            float _FxClock;
            float _FxPull;
            float3 _FxOriginLocal;
            float4 _TouchLocal;
            float _ShadowAoScale;
            float _ShadowInvTexSize;

            float4 _LuminaSunDirWS;
            float4 _LuminaNadirBounds; // xy = centerXZ, z = invDiameter

            struct Attributes
            {
                uint vertexID   : SV_VertexID;
                uint instanceID : SV_InstanceID;
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float  aoWeight   : TEXCOORD1;
            };

            static const float2 QuadCorners[6] =
            {
                float2(-1.0, -1.0),
                float2( 1.0, -1.0),
                float2( 1.0,  1.0),
                float2(-1.0, -1.0),
                float2( 1.0,  1.0),
                float2(-1.0,  1.0)
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                output.positionCS = float4(2.0, 2.0, 2.0, 1.0);
                output.uv = float2(0.0, 0.0);
                output.aoWeight = 0.0;

                uint stride = max(1u, _ShadowStride);
                uint splatIdx = input.instanceID * stride;
                if (splatIdx >= _SplatCount) return output;

                GaussianSplatGpu s = _Splats[splatIdx];
                FtcTemporalGpu t = (FtcTemporalGpu)0;
                if (_IsDynamicFtc != 0u) t = _Temporal[splatIdx];

                float3 pos;
                float alpha;
                EvaluateTemporalSplat(s, t, _IsDynamicFtc, _TimeSec, pos, alpha);

                if (_RevealProgress < 1.0 && _RevealHeight > 1e-4)
                {
                    float hNorm = saturate(dot(pos - _RevealPivot, _RevealUp) / _RevealHeight);
                    alpha *= smoothstep(hNorm, hNorm + 0.12, _RevealProgress * 1.12);
                }

                alpha *= _Opacity;
                if (alpha < (1.0 / 255.0)) return output;

                float3 sc = s.scalePad.xyz;
                BrushHemSource(pos, _TouchLocal, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);

                if (_FxMode == 14u || _FxMode == 15u)
                {
                    float3 local = SourceToActorLocal(pos, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);
                    float scanY = lerp(-0.08, 1.08, saturate(_FxProgress));
                    float dist = (_FxMode == 14u) ? (local.y - scanY) : (scanY - local.y);
                    alpha *= smoothstep(-0.025, 0.025, dist);
                    if (alpha < (1.0 / 255.0)) return output;
                }
                else if (_FxMode != 0u)
                {
                    float4 unusedTint;
                    ApplyActorEffect(
                        splatIdx, _FxMode, _FxProgress, _FxClock, _FxPull, _FxOriginLocal,
                        _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight,
                        s.colorFlags.rgb, pos, sc, alpha, unusedTint);
                    if (alpha < (1.0 / 255.0)) return output;
                }

                float3 worldPos = mul(_ModelToWorld, float4(pos, 1.0)).xyz;
                float h = worldPos.y - _LuminaSunDirWS.w;
                // Early vertex cull: >70% of splats sit above 0.55m -> zero fragment cost + airborne jump auto-zeros!
                if (h >= 0.55 || h < -0.15) return output;

                float invDia = _LuminaNadirBounds.z;
                float2 centerUv = (worldPos.xz - _LuminaNadirBounds.xy) * invDia + 0.5;
                if (centerUv.x < -0.15 || centerUv.x > 1.15 || centerUv.y < -0.15 || centerUv.y > 1.15)
                    return output;

                float3x3 rotM = QuatToMat3(s.rotation);
                float3x3 rotScaled = float3x3(
                    rotM[0] * sc,
                    rotM[1] * sc,
                    rotM[2] * sc);
                float3x3 worldAxes = mul((float3x3)_ModelToWorld, rotScaled);

                float strideRadiusMul = sqrt((float)stride) * 1.45 * invDia;
                float3 px = float3(worldAxes[0][0], worldAxes[0][1], worldAxes[0][2]) * strideRadiusMul;
                float3 pz = float3(worldAxes[2][0], worldAxes[2][1], worldAxes[2][2]) * strideRadiusMul;

                float minVar = (_ShadowInvTexSize * 1.65) * (_ShadowInvTexSize * 1.65);
                float a = dot(px, px) + minVar;
                float b = dot(px, pz);
                float c = dot(pz, pz) + minVar;

                float mid = (a + c) * 0.5;
                float gap = length(float2((a - c) * 0.5, b));
                float l1 = min(mid + gap, 0.0144);
                float l2 = min(max(minVar, mid - gap), 0.0144);

                float2 basis = abs(b) > 1e-8 ? normalize(float2(b, l1 - a)) : (a >= c ? float2(1.0, 0.0) : float2(0.0, 1.0));
                float2 axis1 = basis * sqrt(2.0 * l1);
                float2 axis2 = float2(-basis.y, basis.x) * sqrt(2.0 * l2);

                float2 corner = QuadCorners[input.vertexID] * 2.15;
                float2 uvPos = centerUv + corner.x * axis1 + corner.y * axis2;

                float2 ndc = uvPos * 2.0 - 1.0;
            #if UNITY_UV_STARTS_AT_TOP
                ndc.y = -ndc.y;
            #endif

                float hT = saturate(1.0 - max(0.0, h) / 0.55);
                output.positionCS = float4(ndc, 0.0, 1.0);
                output.uv = corner;
                output.aoWeight = alpha * (hT * hT) * _ShadowAoScale;
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                float g = exp(-dot(input.uv, input.uv));
                float w = g * input.aoWeight;
                if (w < 1e-4) discard;
                return half4(w, 0.0, 0.0, 0.0);
            }
            ENDHLSL
        }
    }
}
