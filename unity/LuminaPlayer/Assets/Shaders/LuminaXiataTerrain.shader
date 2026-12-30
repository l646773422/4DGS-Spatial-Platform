Shader "Lumina/XiataTerrain"
{
    Properties
    {
        _Albedo0 ("Layer 0 Albedo", 2D) = "white" {}
        _Albedo1 ("Layer 1 Albedo", 2D) = "white" {}
        _Albedo2 ("Layer 2 Albedo", 2D) = "white" {}
        _Albedo3 ("Layer 3 Albedo", 2D) = "white" {}
        _Normal0 ("Layer 0 Normal", 2D) = "bump" {}
        _Normal1 ("Layer 1 Normal", 2D) = "bump" {}
        _Normal2 ("Layer 2 Normal", 2D) = "bump" {}
        _Normal3 ("Layer 3 Normal", 2D) = "bump" {}
        _Lightmap ("Cycles GI Lightmap (UV1)", 2D) = "white" {}
        _LandscapeCube ("Alpine Cubemap", CUBE) = "black" {}
        _HasLandscapeCube ("Has Cubemap", Float) = 0.0
        _DissolveToCube ("Dissolve Outer To Cubemap", Float) = 0.0
        _Turn ("Yaw Cos/Sin", Vector) = (1, 0, 0, 0)
        _SunDir ("Sun Dir WS", Vector) = (-0.6046, 0.6896, 0.3987, 0)
        _SunColor ("Sun Color", Color) = (1.0, 0.95, 0.84, 1)
        _HazeColor ("Haze Color", Color) = (0.46, 0.62, 0.86, 1)
        _LightmapScale ("Lightmap Scale", Float) = 4.0
        _Exposure ("Exposure", Float) = 1.0
        _Gain ("Stage Gain", Float) = 1.0
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "XiataTerrain"
            Tags { "LightMode"="UniversalForward" }
            Cull Back
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_Albedo0);  SAMPLER(sampler_Albedo0);
            TEXTURE2D(_Albedo1);  SAMPLER(sampler_Albedo1);
            TEXTURE2D(_Albedo2);  SAMPLER(sampler_Albedo2);
            TEXTURE2D(_Albedo3);  SAMPLER(sampler_Albedo3);
            TEXTURE2D(_Normal0);  SAMPLER(sampler_Normal0);
            TEXTURE2D(_Normal1);  SAMPLER(sampler_Normal1);
            TEXTURE2D(_Normal2);  SAMPLER(sampler_Normal2);
            TEXTURE2D(_Normal3);  SAMPLER(sampler_Normal3);
            TEXTURE2D(_Lightmap); SAMPLER(sampler_Lightmap);
            TEXTURECUBE(_LandscapeCube); SAMPLER(sampler_LandscapeCube);

            CBUFFER_START(UnityPerMaterial)
                float4 _Albedo0_ST;
                float4 _Lightmap_ST;
                float4 _Turn;
                float4 _SunDir;
                float4 _SunColor;
                float4 _HazeColor;
                float _HasLandscapeCube;
                float _DissolveToCube;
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
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv0        : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                float4 splat      : TEXCOORD2;
                float3 posWS      : TEXCOORD3;
                float3 normalWS   : TEXCOORD4;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.1030, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }

            float VNoise(float2 p)
            {
                float2 i = floor(p);
                float2 f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1.0, 0.0)), f.x),
                            lerp(Hash21(i + float2(0.0, 1.0)), Hash21(i + 1.0), f.x), f.y);
            }

            float3 SceneLight(float3 c)
            {
                float3 cc = clamp(c, float3(0.0, 0.0, 0.0), float3(0.965, 0.965, 0.965));
                float3 a = 2.51 - 2.43 * cc;
                float3 b = 0.59 * cc - 0.03;
                return max(float3(0.0, 0.0, 0.0), (b + sqrt(max(float3(0.0, 0.0, 0.0), b * b + 0.56 * a * cc))) / (2.0 * a));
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
                OUT.uv0 = IN.uv0 * _Albedo0_ST.xy + _Albedo0_ST.zw;
                OUT.uv1 = IN.uv1 * _Lightmap_ST.xy + _Lightmap_ST.zw;
                OUT.splat = IN.color;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float2 stageXZ = float2(IN.posWS.x, -IN.posWS.z);
                float distOrigin = length(stageXZ);
                float macroA = VNoise(stageXZ * 0.15 + float2(3.1, -1.7));
                float macroB = VNoise(stageXZ * 0.048 + float2(-4.2, 2.8));
                float macroVar = lerp(0.84, 1.16, 0.58 * macroA + 0.42 * macroB);

                float2 uv0 = IN.uv0;
                float2 uv1t = uv0 * 0.89 + float2(0.17, 0.31);
                float2 uv2t = uv0 * 0.96 + float2(0.41, 0.13);
                float2 uv3t = uv0 * 1.04 + float2(0.23, 0.67);

                float3 a0 = SAMPLE_TEXTURE2D(_Albedo0, sampler_Albedo0, uv0).rgb;
                if (distOrigin > 6.5)
                {
                    float2 uvRot = float2(0.80 * uv0.x - 0.60 * uv0.y, 0.60 * uv0.x + 0.80 * uv0.y) * 0.58 + float2(0.37, 0.71);
                    float farTap = smoothstep(6.5, 20.0, distOrigin) * 0.42;
                    a0 = lerp(a0, SAMPLE_TEXTURE2D(_Albedo0, sampler_Albedo0, uvRot).rgb, farTap);
                }
                float3 a1 = SAMPLE_TEXTURE2D(_Albedo1, sampler_Albedo1, uv1t).rgb;
                float3 a2 = SAMPLE_TEXTURE2D(_Albedo2, sampler_Albedo2, uv2t).rgb;
                float3 a3 = SAMPLE_TEXTURE2D(_Albedo3, sampler_Albedo3, uv3t).rgb;

                float3 n0 = SAMPLE_TEXTURE2D(_Normal0, sampler_Normal0, uv0).rgb * 2.0 - 1.0;
                float3 n1 = SAMPLE_TEXTURE2D(_Normal1, sampler_Normal1, uv1t).rgb * 2.0 - 1.0;
                float3 n2 = SAMPLE_TEXTURE2D(_Normal2, sampler_Normal2, uv2t).rgb * 2.0 - 1.0;
                float3 n3 = SAMPLE_TEXTURE2D(_Normal3, sampler_Normal3, uv3t).rgb * 2.0 - 1.0;

                float4 w = max(IN.splat, float4(0.0, 0.0, 0.0, 0.0));
                float wSum = max(w.r + w.g + w.b + w.a, 1e-4);
                w /= wSum;

                float h0 = saturate(dot(a0, float3(0.25, 0.65, 0.10)) * 2.2 + 0.15 * macroA);
                float h1 = saturate(dot(a1, float3(0.30, 0.50, 0.20)) * 1.9 + 0.12 * (1.0 - macroA));
                float h2 = saturate(dot(a2, float3(0.45, 0.45, 0.10)) * 2.1);
                float h3 = saturate(dot(a3, float3(0.35, 0.35, 0.30)) * 2.4 + 0.12 * (1.0 - n3.z));

                float4 biased = w + float4(h0, h1, h2, h3) * 0.34 * step(0.002, w);
                float cutoff = max(max(biased.r, biased.g), max(biased.b, biased.a)) - 0.17;
                float4 bw = max(biased - cutoff, float4(0.0, 0.0, 0.0, 0.0));
                bw /= max(bw.r + bw.g + bw.b + bw.a, 1e-4);

                float3 albedo = (a0 * bw.r + a1 * bw.g + a2 * bw.b + a3 * bw.a) * macroVar;
                float3 nTS = normalize(n0 * bw.r + n1 * bw.g + n2 * bw.b + n3 * bw.a);

                float3 N = normalize(IN.normalWS);
                float3 Tvec = normalize(float3(1.0, 0.0, 0.0) - N * N.x);
                float3 Bvec = cross(N, Tvec);
                float normStrength = lerp(1.18, 0.45, smoothstep(10.0, 34.0, distOrigin));
                float3 Ndetail = normalize(Tvec * (nTS.x * normStrength) + Bvec * (-nTS.y * normStrength) + N * max(nTS.z, 0.15));

                float3 lm = SAMPLE_TEXTURE2D(_Lightmap, sampler_Lightmap, IN.uv1).rgb * _LightmapScale;
                float lmLum = dot(lm, float3(0.299, 0.587, 0.114));
                float sunMask = smoothstep(0.45, 1.25, lmLum);

                float3 L = normalize(_SunDir.xyz);
                float ndotlGeom = max(dot(N, L), 0.22);
                float ndotlDet = max(dot(Ndetail, L), 0.04);
                float relief = lerp(1.0, clamp(ndotlDet / ndotlGeom, 0.52, 1.48), sunMask * 0.62);
                float skyMicro = 0.90 + 0.10 * saturate(Ndetail.y);

                float3 eyeWS = GetCameraPositionWS();
                float3 V = normalize(eyeWS - IN.posWS);
                float3 H = normalize(L + V);
                float fresnel = pow(1.0 - max(dot(Ndetail, V), 0.0), 4.0);
                float spec = pow(max(dot(Ndetail, H), 0.0), 26.0) * (0.04 + 0.10 * fresnel) * sunMask;

                float3 terrainLin = albedo * lm * relief * skyMicro + _SunColor.rgb * spec;
                float hazeAmt = smoothstep(22.0, 41.0, distOrigin) * 0.10;
                terrainLin = lerp(terrainLin, _HazeColor.rgb * 0.44, hazeAmt);

                float3 c = terrainLin;
                if (_HasLandscapeCube > 0.5 && _DissolveToCube > 0.5)
                {
                    float3 dWS = normalize(IN.posWS - eyeWS);
                    float3 ray = float3(dWS.x, dWS.y, -dWS.z);
                    ray.xz = float2(_Turn.x * ray.x + _Turn.y * ray.z, -_Turn.y * ray.x + _Turn.x * ray.z);
                    float3 farPhoto = SceneLight(SAMPLE_TEXTURECUBE_LOD(_LandscapeCube, sampler_LandscapeCube, ray, 0.0).rgb) * _Exposure;
                    float rEdge = distOrigin + 2.4 * (macroB - 0.5);
                    float dissolve = smoothstep(22.0, 39.5, rEdge);
                    c = lerp(terrainLin, farPhoto, dissolve);
                }

                return half4(AcesToneMap(c * max(0.04, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
