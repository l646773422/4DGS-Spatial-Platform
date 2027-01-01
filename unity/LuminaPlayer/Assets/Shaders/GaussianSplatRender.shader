Shader "Lumina/GaussianSplatRender"
{
    Properties
    {
        _Opacity ("Global Opacity", Range(0, 1)) = 1.0
    }
    SubShader
    {
        Tags
        {
            "RenderPipeline" = "UniversalPipeline"
            "RenderType" = "Transparent"
            "Queue" = "Transparent"
        }

        Pass
        {
            Name "GaussianSplatForward"
            Tags { "LightMode" = "UniversalForward" }

            Blend One OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "GaussianSplatCommon.hlsl"
            #include "LuminaActorShadowCommon.hlsl"

            StructuredBuffer<GaussianSplatGpu> _Splats;
            StructuredBuffer<FtcTemporalGpu> _Temporal;
            StructuredBuffer<float> _ShBuffer;
            StructuredBuffer<uint> _SortedIndices;

            float4x4 _ModelToWorld;
            float4x4 _WorldToModel;
            float _TimeSec;
            float _Opacity;
            float _NearClamp;
            float _RevealProgress;
            float _RevealHeight;
            float3 _RevealUp;
            float3 _RevealRight;
            float3 _RevealFront;
            float3 _RevealPivot;
            uint _IsDynamicFtc;
            uint _ShCoeffs;
            uint _Antialiased;
            uint _ConvertSrgbToLinear;
            uint _TightOpacityCutoff;

            // Actor FX, Stage Lighting & X-Ray Lens uniforms
            uint _FxMode;
            float _FxProgress;
            float _FxClock;
            float _FxPull;
            float3 _FxOriginLocal;
            float4 _TouchLocal;

            float _StageLight;
            float _StageClock;
            float _StagePulse;
            float3 _StageTint;
            float3 _StageGold;

            uint _LensMode;
            float3 _LensCenterWS;
            float3 _LensNormalWS;
            float _LensRadius;
            float _LensClock;

            struct Attributes
            {
                uint vertexID : SV_VertexID;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            #if !defined(UNITY_INSTANCING_ENABLED) && !defined(UNITY_PROCEDURAL_INSTANCING_ENABLED) && !defined(UNITY_STEREO_INSTANCING_ENABLED)
                uint rawInstanceID : SV_InstanceID;
            #endif
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 uvCutoff : TEXCOORD0; // xy = sigma-space offset, z = cutoffSigma^2
                float4 color : COLOR0;       // rgb = linear color, a = effective alpha (alpha * _Opacity)
                UNITY_VERTEX_OUTPUT_STEREO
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
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);

                output.positionCS = float4(2.0, 2.0, 2.0, 1.0);
                output.uvCutoff = float3(0.0, 0.0, 0.0);
                output.color = float4(0.0, 0.0, 0.0, 0.0);

            #if defined(UNITY_INSTANCING_ENABLED) || defined(UNITY_PROCEDURAL_INSTANCING_ENABLED) || defined(UNITY_STEREO_INSTANCING_ENABLED)
                uint splatOrderIdx = unity_InstanceID;
            #else
                uint splatOrderIdx = input.rawInstanceID;
            #endif
                uint splatIdx = _SortedIndices[splatOrderIdx];
                GaussianSplatGpu s = _Splats[splatIdx];
                FtcTemporalGpu t = (FtcTemporalGpu)0;
                if (_IsDynamicFtc != 0u)
                {
                    t = _Temporal[splatIdx];
                }

                float3 pos;
                float alpha;
                EvaluateTemporalSplat(s, t, _IsDynamicFtc, _TimeSec, pos, alpha);

                if (_RevealProgress < 1.0 && _RevealHeight > 1e-4)
                {
                    float h = saturate(dot(pos - _RevealPivot, _RevealUp) / _RevealHeight);
                    alpha *= smoothstep(h, h + 0.12, _RevealProgress * 1.12);
                }

                if (alpha < (1.0 / 255.0)) return output;

                float3 sc = s.scalePad.xyz;
                float4 effectTint = float4(0.0, 0.0, 0.0, 0.0);

                BrushHemSource(pos, _TouchLocal, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);

                if (_FxMode != 0u)
                {
                    ApplyActorEffect(
                        splatIdx, _FxMode, _FxProgress, _FxClock, _FxPull, _FxOriginLocal,
                        _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight,
                        s.colorFlags.rgb, pos, sc, alpha, effectTint);
                    if (alpha < (1.0 / 255.0)) return output;
                }

                float3 worldPos = mul(_ModelToWorld, float4(pos, 1.0)).xyz;
                float4 lensTint = float4(0.0, 0.0, 0.0, 0.0);
                if (_LensMode != 0u)
                {
                    float modelScale = max(1e-4, length(float3(_ModelToWorld[0][0], _ModelToWorld[1][0], _ModelToWorld[2][0])));
                    ApplyXRayLensWorld(
                        splatIdx, _LensMode, _LensCenterWS, _LensNormalWS, _WorldSpaceCameraPos, _LensRadius, _LensClock, modelScale,
                        worldPos, sc, alpha, lensTint);
                    if (alpha < (1.0 / 255.0)) return output;
                }

                float4 p = mul(UNITY_MATRIX_V, float4(worldPos, 1.0));
                if (p.z >= -0.01) return output;

                float4 clip = mul(UNITY_MATRIX_P, p);
                if (!(clip.w > 0.0)) return output;

                float2 center = clip.xy / clip.w;
                float4x4 mv = mul(UNITY_MATRIX_V, _ModelToWorld);

                float3x3 rotM = QuatToMat3(s.rotation);
                float3x3 rotScaled = float3x3(
                    rotM[0] * sc,
                    rotM[1] * sc,
                    rotM[2] * sc
                );
                float3x3 covAxes = mul((float3x3)mv, rotScaled);

                float2 screenSize = _ScreenParams.xy;
                float3 rowX = UNITY_MATRIX_P[0].xyz;
                float3 rowY = UNITY_MATRIX_P[1].xyz;
                float3 rowW = UNITY_MATRIX_P[3].xyz;

                float2 jacobianCenter = clamp(center, float2(-1.3, -1.3), float2(1.3, 1.3));
                float3 jx = (rowX - jacobianCenter.x * rowW) * (0.5 * screenSize.x / clip.w);
                float3 jy = (rowY - jacobianCenter.y * rowW) * (0.5 * screenSize.y / clip.w);

                float3 col0 = float3(covAxes[0][0], covAxes[1][0], covAxes[2][0]);
                float3 col1 = float3(covAxes[0][1], covAxes[1][1], covAxes[2][1]);
                float3 col2 = float3(covAxes[0][2], covAxes[1][2], covAxes[2][2]);

                float3 px = float3(dot(jx, col0), dot(jx, col1), dot(jx, col2));
                float3 py = float3(dot(jy, col0), dot(jy, col1), dot(jy, col2));

                float px2 = dot(px, px);
                float py2 = dot(py, py);
                float a = px2 + 0.3;
                float b = dot(px, py);
                float c = py2 + 0.3;

                float mid = (a + c) * 0.5;
                float gap = length(float2((a - c) * 0.5, b));
                float l1 = mid + gap;
                float3 area = cross(px, py);
                float detRaw = dot(area, area);
                float determinant = detRaw + 0.3 * (px2 + py2) + 0.09;
                float l2 = max(0.3, determinant / max(l1, 1e-6));

                if (_Antialiased != 0u)
                {
                    alpha *= sqrt(max(0.0, detRaw / max(determinant, 1e-8)));
                    if (alpha < (1.0 / 255.0)) return output;
                }

                float effAlpha = alpha * _Opacity;
                if (effAlpha <= (1.0 / 255.0)) return output;

                float2 basis = abs(b) > 1e-6 ? normalize(float2(b, l1 - a)) : (a >= c ? float2(1.0, 0.0) : float2(0.0, 1.0));
                float2 perp = float2(-basis.y, basis.x);
                float sigma1 = sqrt(l1);
                float sigma2 = sqrt(l2);

                float cutoffSigma = (_TightOpacityCutoff != 0u)
                    ? ComputeOpacityCutoffSigma(effAlpha)
                    : 3.0;
                if (cutoffSigma <= 1e-4) return output;
                if ((_TightOpacityCutoff != 0u) && (cutoffSigma * sigma1 < 0.05)) return output;

                if (_NearClamp > 0.0)
                {
                    float splatRadPx = max(sigma1, sigma2) * cutoffSigma;
                    float maxRadPx = _NearClamp * max(screenSize.x, screenSize.y);
                    if (splatRadPx > maxRadPx)
                    {
                        float over = splatRadPx / maxRadPx;
                        if (alpha < 0.35)
                        {
                            if (over > 2.2) return output;
                            alpha *= smoothstep(2.2, 1.0, over);
                            effAlpha = alpha * _Opacity;
                            if (effAlpha <= (1.0 / 255.0)) return output;
                            if (_TightOpacityCutoff != 0u)
                            {
                                cutoffSigma = ComputeOpacityCutoffSigma(effAlpha);
                                if (cutoffSigma <= 1e-4) return output;
                            }
                        }
                        else if (over > 3.0)
                        {
                            return output;
                        }
                        float shrink = maxRadPx / splatRadPx;
                        sigma1 *= shrink;
                        sigma2 *= shrink;
                    }
                }

                float2 pixelOffset;
                float2 sigmaCoord;
                if (_TightOpacityCutoff != 0u)
                {
                    // Wave 7 Tight Oriented Bounding Quad: covers only +/-cutoffSigma * sqrt(lambda) along principal axes
                    sigmaCoord = QuadCorners[input.vertexID] * cutoffSigma;
                    pixelOffset = sigmaCoord.x * (basis * sigma1) + sigmaCoord.y * (perp * sigma2);
                }
                else
                {
                    // Legacy fixed 3.0-sigma axis-aligned square AABB (baseline for A/B overdraw & PSNR comparison)
                    float legacyRadPx = max(sigma1, sigma2) * 3.0;
                    pixelOffset = QuadCorners[input.vertexID] * legacyRadPx;
                    sigmaCoord = float2(
                        dot(pixelOffset, basis) / max(sigma1, 1e-5),
                        dot(pixelOffset, perp) / max(sigma2, 1e-5));
                }

                float2 ndcOffset = (pixelOffset / screenSize) * 2.0;

                output.positionCS = float4(clip.xy + ndcOffset * clip.w, clip.z, clip.w);
                output.uvCutoff = float3(sigmaCoord, cutoffSigma * cutoffSigma);

                float3 rgb = s.colorFlags.rgb;
                float3 eyeSource = mul(_WorldToModel, float4(_WorldSpaceCameraPos, 1.0)).xyz;
                if (_ShCoeffs > 0u && effectTint.a < 1.0 && lensTint.a < 1.0)
                {
                    float3 viewDir = normalize(pos - eyeSource);
                    rgb += EvaluateSh(_ShBuffer, splatIdx, viewDir, _ShCoeffs);
                }

                if (_StageLight > 0.001)
                {
                    rgb = ApplyStageLighting(
                        rgb, pos, eyeSource,
                        _StageLight, _StageClock, _StagePulse, _StageTint, _StageGold,
                        _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);
                }

                rgb = lerp(rgb, effectTint.rgb, effectTint.a);
                rgb = lerp(rgb, lensTint.rgb, lensTint.a);
                rgb = max(rgb, float3(0.0, 0.0, 0.0));
                if (_ConvertSrgbToLinear != 0u)
                {
                    rgb = SrgbToLinearExact(rgb);
                }

                // Wave 6B Phase 2 Vertex-Inline Fusion Chain (0 extra passes, 0 _CameraDepthTexture):
                // 1) MIT TranSplat 9-SH Relighting -> 2) Wave 4.5 Ground Bounce -> 3) Fresnel Rim -> 4) Bidirectional Stage Shadow
                float vfxMask = 1.0 - saturate(max(effectTint.a, lensTint.a));
                bool needPhase2Normal = (_LuminaRelightParams.x > 0.001 || _LuminaFresnelRim.w > 0.001) && (vfxMask > 0.01);
                float3 nWS = float3(0.0, 1.0, 0.0);
                float3 viewDirWS = float3(0.0, 0.0, -1.0);
                float actorLocalY = 0.5;
                if (needPhase2Normal)
                {
                    float3 toEyeWS = _WorldSpaceCameraPos - worldPos;
                    float eyeLenWS = length(toEyeWS);
                    viewDirWS = eyeLenWS > 1e-4 ? (toEyeWS / eyeLenWS) : float3(0.0, 0.0, -1.0);

                    float3 actorLocal = SourceToActorLocal(pos, _RevealPivot, _RevealRight, _RevealUp, _RevealFront, _RevealHeight);
                    actorLocalY = saturate(actorLocal.y);
                    float rLen = length(actorLocal.xz);
                    float3 radialLocal = rLen > 1e-4
                        ? normalize(float3(actorLocal.x / rLen, 0.14 * (actorLocalY - 0.45), actorLocal.z / rLen))
                        : float3(0.0, 1.0, 0.0);
                    float3 radialSrc = _RevealRight * radialLocal.x + _RevealUp * radialLocal.y + _RevealFront * radialLocal.z;
                    float3 radialWS = mul((float3x3)_ModelToWorld, radialSrc);
                    float rWsLen = length(radialWS);
                    radialWS = rWsLen > 1e-4 ? (radialWS / rWsLen) : viewDirWS;

                    nWS = ComputeGaussianWorldNormal(rotM, sc, _ModelToWorld, viewDirWS, radialWS, _LuminaRelightParams.w);

                    float4 effRelight = float4(_LuminaRelightParams.x * vfxMask, _LuminaRelightParams.yzw);
                    rgb = ApplyLuminaTranSplatSH9(rgb, nWS, _LuminaIrradianceSH9, _LuminaStudioBaseSH9, effRelight);
                }

                // Phase 1 Ground Bounce in Scene-Referred Linear space (zero cost when ActorFusion OFF)
                rgb = ApplyLuminaGroundBounce(rgb, worldPos);

                if (needPhase2Normal && _LuminaFresnelRim.w > 0.001)
                {
                    float4 effRim = float4(_LuminaFresnelRim.rgb, _LuminaFresnelRim.w * vfxMask);
                    rgb = ApplyLuminaFresnelRim(rgb, nWS, viewDirWS, actorLocalY, effRim, _LuminaPhase2Params.x, _LuminaSunDirWS.xyz);
                }

                if (_LuminaPhase2Params.w > 0.001 && vfxMask > 0.01)
                {
                    rgb = ApplyLuminaBidirectionalStageShadow(rgb, worldPos, vfxMask);
                }

                output.color = float4(rgb, effAlpha);
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float r2 = dot(input.uvCutoff.xy, input.uvCutoff.xy);
                if (r2 > input.uvCutoff.z) discard;
                float a = exp(-0.5 * r2) * input.color.a;
                if (a < (1.0 / 255.0)) discard;
                return half4(input.color.rgb * a, a);
            }
            ENDHLSL
        }
    }
}
