Shader "Lumina/SpatialEnvUnlit"
{
    Properties
    {
        _BaseColor ("Base Color", Color) = (1, 1, 1, 1)
        _BaseMap ("Base Map", 2D) = "white" {}
        _Gain ("Stage Gain", Float) = 1.0
        _MipBias ("Mipmap Bias", Range(-1.0, 1.0)) = 0.0
        _AlphaCutoff ("Alpha Cutoff", Range(0, 1)) = 0.0
        _AlphaTest ("Alpha Test", Float) = 0.0
        _PassMode ("TwoPass Mode (0=normal, 1=pass1 core, 2=pass2 edge)", Float) = 0.0
        _PassThreshold ("TwoPass Threshold", Range(0.1, 0.99)) = 0.9
        _Additive ("Additive Blend", Float) = 0.0
        _IsTransparent ("Is Transparent", Float) = 0.0
        _UseVertexColor ("Use Vertex Color", Float) = 0.0
        _CloudClock ("Cloud Clock", Float) = 0.0
        _CloudOpacity ("Cloud Opacity", Range(0, 1)) = 0.50
        _CloudParams ("Cloud (Enabled, DriftU, DriftV, FlowStrength)", Vector) = (0, 0, 0, 0)
        _CloudFlowParams ("Cloud Flow (TimeScale, FlowOffset, FlowDirX, FlowDirY)", Vector) = (0.05, 0.5, 2.0, 1.0)
        _HasCloudFlowMap ("Has Cloud Flow Map", Float) = 0.0
        _CloudFlowMap ("Cloud Flow Map", 2D) = "gray" {}
        [Enum(Off, 0, On, 1)] _AlphaToCoverage ("Alpha To Coverage (MSAA)", Float) = 0.0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        [Enum(UnityEngine.Rendering.BlendMode)] _SrcBlend ("SrcBlend", Float) = 1
        [Enum(UnityEngine.Rendering.BlendMode)] _DstBlend ("DstBlend", Float) = 0
        _ZWrite ("ZWrite", Float) = 1
        [Enum(UnityEngine.Rendering.CompareFunction)] _ZTest ("ZTest", Float) = 4
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SpatialEnvUnlit"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            Blend [_SrcBlend] [_DstBlend]
            ZWrite [_ZWrite]
            ZTest [_ZTest]
            AlphaToMask [_AlphaToCoverage]

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #pragma multi_compile_local _ _LUMINA_ACTOR_SHADOW
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #if defined(_LUMINA_ACTOR_SHADOW)
            #include "LuminaActorShadowCommon.hlsl"
            #endif

            TEXTURE2D(_BaseMap);
            SAMPLER(sampler_BaseMap);
            TEXTURE2D(_CloudFlowMap);
            SAMPLER(sampler_CloudFlowMap);

            float _LuminaGlobalMipBiasOffset;
            float _LuminaInlineToneMap;

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseColor;
                float4 _BaseMap_ST;
                float4 _CloudFlowMap_ST;
                float _Gain;
                float _MipBias;
                float _AlphaCutoff;
                float _AlphaTest;
                float _PassMode;
                float _PassThreshold;
                float _Additive;
                float _IsTransparent;
                float _UseVertexColor;
                float _CloudClock;
                float _CloudOpacity;
                float4 _CloudParams;
                float4 _CloudFlowParams;
                float _HasCloudFlowMap;
                float _AlphaToCoverage;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float2 rawUv      : TEXCOORD1;
                #if defined(_LUMINA_ACTOR_SHADOW)
                float3 posWS      : TEXCOORD2;
                #endif
                float4 color      : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                #if defined(_LUMINA_ACTOR_SHADOW)
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posWS = posWS;
                #else
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                #endif
                OUT.uv = IN.uv * _BaseMap_ST.xy + _BaseMap_ST.zw;
                OUT.rawUv = IN.uv;
                OUT.color = IN.color;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float4 tex;
                if (_CloudParams.x > 0.5)
                {
                    // Authentic SpatialSystemEnv.apk dual-phase flowmap cloud shader (YangShuo 48.shader_origin_mtlx.data):
                    // 1. Sample static silhouette envelope at un-shifted IN.uv (mip+1.5 soft blur) so cloud polygon
                    //    boundaries ALWAYS stay 0.0 alpha (eliminating hard rectangular card edges completely!).
                    // 2. Drive continuous directional dual-phase flowmap crossfade (p0, p1 = p0+0.5) inside the cloud body.
                    // 3. Tint with luminous morning-mist cloud_color (matching MaterialX UnlitSurface color=cloud_color).
                    float cTime = _CloudClock;
                    float2 rawUv = IN.rawUv;

                    float2 flowDir = float2(1.0, 0.0);
                    float maskEdge = 1.0;
                    if (_HasCloudFlowMap > 0.5)
                    {
                        float2 fUv = rawUv * _CloudFlowMap_ST.xy + _CloudFlowMap_ST.zw;
                        float4 fm = SAMPLE_TEXTURE2D(_CloudFlowMap, sampler_CloudFlowMap, fUv);
                        float2 dir2 = fm.rg * 2.0 - 1.0;
                        float dLen = max(length(dir2), 1e-4);
                        flowDir = (dir2 / dLen) * _CloudFlowParams.zw;
                        maskEdge = saturate(fm.b);
                    }
                    else
                    {
                        flowDir = float2(_CloudFlowParams.z * 0.65, 0.0);
                    }

                    // Dual half-cycle phase loop (continuous directional motion with seamless crossfade)
                    float phaseT = cTime * max(_CloudFlowParams.x * 1.65, 0.04);
                    float p0 = frac(phaseT);
                    float p1 = frac(phaseT + 0.5);
                    float blendW = abs(2.0 * p0 - 1.0);

                    float flowAmp = max(_CloudParams.w, 0.05) * 1.55;
                    float2 flowVec = flowDir * float2(flowAmp, flowAmp * 0.14);
                    float2 uv0Raw = clamp(rawUv - flowVec * (p0 - _CloudFlowParams.y), float2(0.002, 0.002), float2(0.998, 0.998));
                    float2 uv1Raw = clamp(rawUv - flowVec * (p1 - _CloudFlowParams.y), float2(0.002, 0.002), float2(0.998, 0.998));

                    float2 uv0 = uv0Raw * _BaseMap_ST.xy + _BaseMap_ST.zw;
                    float2 uv1 = uv1Raw * _BaseMap_ST.xy + _BaseMap_ST.zw;
                    float4 s0 = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, uv0, 0.0);
                    float4 s1 = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, uv1, 0.0);
                    float4 flowTex = lerp(s1, s0, blendW);

                    // Soft static silhouette envelope + smooth UV border vignette guarantee 0.0 alpha at mesh
                    // borders (eliminating diagonal geometric creases and paper-card seams completely).
                    float staticA = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, IN.uv, 1.5).a;
                    float envMask = smoothstep(0.04, 0.42, staticA);
                    float2 edgeDist = min(rawUv, 1.0 - rawUv);
                    float uvFeather = smoothstep(0.0, 0.16, edgeDist.x) * smoothstep(0.0, 0.16, edgeDist.y);

                    // Airy wispy atmospheric mist without blown-out flat white cardboard patches
                    float3 mistRgb = lerp(flowTex.rgb, float3(0.89, 0.92, 0.96), 0.52);
                    float wispyA = pow(saturate(flowTex.a), 1.35) * maskEdge * envMask * uvFeather * saturate(_CloudOpacity);
                    tex = float4(mistRgb, wispyA);
                }
                else
                {
                    // SpatialSystemEnv.apk MaterialX MipmapBiasImage sampling with Nyquist-safe bias
                    // (plus dynamic platform offset when mobile/VR renderScale drops below 0.95x).
                    tex = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, IN.uv, _MipBias + _LuminaGlobalMipBiasOffset);
                }
                float4 vCol = (_UseVertexColor > 0.5) ? IN.color : float4(1.0, 1.0, 1.0, 1.0);
                float4 col = tex * _BaseColor * vCol;

                // Two-pass foliage parity (YangShuo sg_twopass_foliage):
                // Pass 1 (MASKED, ZWrite On, AlphaToMask On): opaque core alpha >= _PassThreshold (0.9)
                // Pass 2 (TRANSPARENT, ZWrite Off): soft feathered anti-aliased edge 0 < alpha < _PassThreshold
                if (_PassMode > 0.5 && _PassMode < 1.5)
                {
                    if (_AlphaToCoverage > 0.5)
                    {
                        // Smooth coverage ramp around threshold for hardware 4x MSAA Alpha-to-Coverage
                        float fw = max(fwidth(col.a), 0.04);
                        col.a = saturate((col.a - (_PassThreshold - 0.12)) / max(fw, 0.12) + 0.5);
                        if (col.a < 0.02) discard;
                    }
                    else
                    {
                        if (col.a < _PassThreshold) discard;
                        col.a = 1.0;
                    }
                }
                else if (_PassMode > 1.5)
                {
                    if (col.a >= _PassThreshold || col.a < 0.004) discard;
                }
                else if (_AlphaTest > 0.5)
                {
                    if (_AlphaToCoverage > 0.5)
                    {
                        float fw = max(fwidth(col.a), 0.04);
                        col.a = saturate((col.a - _AlphaCutoff) / fw + 0.5);
                        if (col.a < 0.01) discard;
                    }
                    else
                    {
                        if (col.a < _AlphaCutoff) discard;
                    }
                }
                else if (_IsTransparent > 0.5 && _Additive < 0.5)
                {
                    // Soft anti-aliased haze-floor drop instead of hard cliff discard (eliminates stair-stepped
                    // mountain/foliage silhouettes while still suppressing ETC1S alpha=1..12 background haze).
                    if (col.a < 0.004) discard;
                    if (_AlphaCutoff > 0.02)
                    {
                        float softFloor = _AlphaCutoff * 0.45;
                        float softTop = _AlphaCutoff * 1.45;
                        col.a *= smoothstep(softFloor, softTop, col.a);
                        if (col.a < 0.004) discard;
                    }
                }

                float g = max(0.0, _Gain);
                float3 rgb = col.rgb * g;
                float a = col.a;

                if (_Additive > 0.5)
                {
                    rgb *= a;
                    a = 1.0;
                }
                else
                {
                    #if defined(_LUMINA_ACTOR_SHADOW)
                    // Scene-Referred Linear dynamic 4DGS shadow strictly BEFORE Fog / Black-Level Lift & Tone Mapping.
                    // SpatialSystemEnv GLBs omit vertex NORMAL, so derive geometric normal from worldPos derivatives.
                    float3 dpdx = ddx(IN.posWS);
                    float3 dpdy = ddy(IN.posWS);
                    float3 faceN = cross(dpdy, dpdx);
                    float nLenSq = dot(faceN, faceN);
                    float3 geomNormal = nLenSq > 1e-10 ? faceN * rsqrt(nLenSq) : float3(0.0, 1.0, 0.0);
                    float3 toCam = GetCameraPositionWS() - IN.posWS;
                    if (dot(geomNormal, toCam) < 0.0) geomNormal = -geomNormal;
                    rgb = ApplyLuminaActorShadow(rgb, IN.posWS, geomNormal, 1.0);
                    #endif

                    // Lightweight inline Filmic highlight soft-shoulder (~4 ALU, zero extra RT/bandwidth).
                    // Original SpatialSystemEnv.apk YangShuo.bundle enables applyPostProcessToneMap=True
                    // on 28/28 materials; when PICO disables HDR PostProcess Volume, this C1-continuous
                    // shoulder above 0.72 prevents harsh linear highlight clipping on sunlit rock ridges.
                    const float k = 0.72;
                    const float head = 0.28;
                    float3 over = max(rgb - k, 0.0);
                    float3 shoulder = min(rgb, k) + (over * head) / (over + head);
                    rgb = lerp(rgb, shoulder, saturate(_LuminaInlineToneMap));
                }
                // Note: NEVER multiply transparent scenery alpha by saturate(g)!
                // Exact linear exposure scaling is (F*a + B*(1-a))*g = (F*g)*a + (B*g)*(1-a), which keeps
                // alpha-blended bamboo forests and karst peaks 100% solid during first-light dawn ramps.

                return half4(rgb, a);
            }
            ENDHLSL
        }
    }
}
