Shader "Lumina/SponzaDualUv"
{
    Properties
    {
        _BaseMap ("Albedo Map (UV0)", 2D) = "white" {}
        _NormalMap ("Normal Map (UV0)", 2D) = "bump" {}
        _Lightmap ("Cycles GI Lightmap (UV1)", 2D) = "white" {}
        _Tint ("Tint", Color) = (1, 1, 1, 1)
        _SunDir ("Sun Dir WS", Vector) = (0.135, 0.951, -0.278, 0)
        _SunColor ("Sun Color", Color) = (1.0, 0.93, 0.80, 1)
        _HazeColor ("Haze Color", Color) = (0.46, 0.62, 0.86, 1)
        _HazeStrength ("Haze Strength", Float) = 0.0
        _AlbedoGain ("Albedo Gain", Float) = 1.0
        _Roughness ("Roughness", Range(0.1, 1.0)) = 0.65
        _NormalScale ("Normal Scale", Float) = 1.0
        _LightmapScale ("Lightmap Scale", Float) = 5.0
        _Exposure ("Exposure", Float) = 0.82
        _Gain ("Stage Gain", Float) = 1.0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SponzaDualUv"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap);   SAMPLER(sampler_BaseMap);
            TEXTURE2D(_NormalMap); SAMPLER(sampler_NormalMap);
            TEXTURE2D(_Lightmap);  SAMPLER(sampler_Lightmap);

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseMap_ST;
                float4 _NormalMap_ST;
                float4 _Lightmap_ST;
                float4 _Tint;
                float4 _SunDir;
                float4 _SunColor;
                float4 _HazeColor;
                float _HazeStrength;
                float _AlbedoGain;
                float _Roughness;
                float _NormalScale;
                float _LightmapScale;
                float _Exposure;
                float _Gain;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float2 uv0        : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv0        : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                float3 posWS      : TEXCOORD2;
                float3 normalWS   : TEXCOORD3;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float3 PerturbNormalCotangent(float3 N, float3 posWS, float2 uv, float3 mapN, float scale)
            {
                float3 dp1 = ddx(posWS);
                float3 dp2 = ddy(posWS);
                float2 duv1 = ddx(uv);
                float2 duv2 = ddy(uv);
                float3 dp2perp = cross(dp2, N);
                float3 dp1perp = cross(N, dp1);
                float3 T = dp2perp * duv1.x + dp1perp * duv2.x;
                float3 B = dp2perp * duv1.y + dp1perp * duv2.y;
                float invMax = rsqrt(max(dot(T, T), dot(B, B)) + 1e-8);
                float3 n = normalize(float3(mapN.xy * scale, max(0.1, mapN.z)));
                return normalize(T * (invMax * n.x) + B * (invMax * n.y) + N * n.z);
            }

            float GgxSpec(float3 N, float3 V, float3 L, float rough)
            {
                float ndl = max(dot(N, L), 0.0);
                float ndv = max(dot(N, V), 0.001);
                if (ndl <= 0.0) return 0.0;
                float3 H = normalize(L + V);
                float ndh = max(dot(N, H), 0.0);
                float vdh = max(dot(V, H), 0.0);
                float a = rough * rough;
                float a2 = a * a;
                float denom = ndh * ndh * (a2 - 1.0) + 1.0;
                float D = a2 / (3.14159265 * denom * denom + 1e-6);
                float k = (rough + 1.0) * (rough + 1.0) * 0.125;
                float G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
                float F = 0.04 + 0.96 * pow(1.0 - vdh, 5.0);
                return (D * G * F) / (4.0 * ndv * ndl + 1e-4) * ndl;
            }

            float3 AcesToneMap(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posWS = posWS;
                OUT.normalWS = normalize(TransformObjectToWorld(IN.normalOS) - TransformObjectToWorld(float3(0.0, 0.0, 0.0)));
                OUT.uv0 = IN.uv0 * _BaseMap_ST.xy + _BaseMap_ST.zw;
                OUT.uv1 = IN.uv1 * _Lightmap_ST.xy + _Lightmap_ST.zw;
                return OUT;
            }

            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float3 albedo = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, IN.uv0).rgb * _Tint.rgb * _AlbedoGain;
                float3 irradiance = SAMPLE_TEXTURE2D(_Lightmap, sampler_Lightmap, IN.uv1).rgb * _LightmapScale;

                float3 Ng = normalize(IN.normalWS) * (isFrontFace ? 1.0 : -1.0);
                float3 mapN = SAMPLE_TEXTURE2D(_NormalMap, sampler_NormalMap, IN.uv0).xyz * 2.0 - 1.0;
                float3 N = PerturbNormalCotangent(Ng, IN.posWS, IN.uv0, mapN, _NormalScale);
                float3 V = normalize(GetCameraPositionWS() - IN.posWS);
                float3 L = normalize(_SunDir.xyz);

                float irrLum = dot(irradiance, float3(0.2126, 0.7152, 0.0722));
                float sunVis = smoothstep(0.55, 1.85, irrLum);

                float ndlGeo = max(0.20, dot(Ng, L));
                float ndlDet = max(0.0, dot(N, L));
                float sunRelief = clamp(ndlDet / ndlGeo, 0.72, 1.30);
                float skyRelief = clamp(0.90 + 0.15 * (N.y - Ng.y), 0.86, 1.15);
                float microRelief = lerp(skyRelief, sunRelief, sunVis * 0.52);

                float rough = clamp(_Roughness, 0.20, 0.95);
                float sunSpecTerm = GgxSpec(N, V, L, rough);
                float3 sunSpec = _SunColor.rgb * sunSpecTerm * sunVis * 1.45;

                float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
                float gloss = saturate(1.0 - rough);
                float3 skySpec = lerp(float3(0.78, 0.88, 1.0), float3(1.0, 0.92, 0.78), 0.45) * fresnel * gloss * gloss * (0.04 + 0.10 * min(irrLum, 1.6));

                float3 sceneLinear = (albedo * irradiance * microRelief + sunSpec + skySpec) * _Exposure;
                if (_HazeStrength > 0.001)
                {
                    float distOrigin = length(IN.posWS.xz);
                    sceneLinear = lerp(sceneLinear, _HazeColor.rgb * 0.38, smoothstep(22.0, 42.0, distOrigin) * _HazeStrength);
                }

                return half4(AcesToneMap(sceneLinear * max(0.04, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
