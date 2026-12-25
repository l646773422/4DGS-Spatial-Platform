Shader "Lumina/GltfPbr"
{
    Properties
    {
        _BaseColor ("Base Color", Color) = (1, 1, 1, 1)
        _BaseColorTex ("Base Color Texture", 2D) = "white" {}
        _MetallicFactor ("Metallic", Range(0, 1)) = 0
        _RoughnessFactor ("Roughness", Range(0, 1)) = 0.8
        _MetallicRoughnessTex ("Metallic Roughness (G=Rough, B=Metal)", 2D) = "white" {}
        _NormalTex ("Normal Texture", 2D) = "bump" {}
        _NormalScale ("Normal Scale", Float) = 1
        _HasNormalTex ("Has Normal Tex", Float) = 0
        _OcclusionTex ("Occlusion Texture", 2D) = "white" {}
        _OcclusionStrength ("Occlusion Strength", Range(0, 1)) = 1
        _EmissiveColor ("Emissive Color", Color) = (0, 0, 0, 1)
        _EmissiveTex ("Emissive Texture", 2D) = "white" {}
        _Unlit ("Unlit", Float) = 0
        _AlphaCutoff ("Alpha Cutoff", Float) = 0
        _AlphaTest ("Alpha Test", Float) = 0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        [Enum(UnityEngine.Rendering.BlendMode)] _SrcBlend ("SrcBlend", Float) = 1
        [Enum(UnityEngine.Rendering.BlendMode)] _DstBlend ("DstBlend", Float) = 0
        _ZWrite ("ZWrite", Float) = 1
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGltfPbr"
            Cull [_Cull]
            Blend [_SrcBlend] [_DstBlend]
            ZWrite [_ZWrite]

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"

            TEXTURE2D(_BaseColorTex);          SAMPLER(sampler_BaseColorTex);
            TEXTURE2D(_MetallicRoughnessTex);  SAMPLER(sampler_MetallicRoughnessTex);
            TEXTURE2D(_NormalTex);             SAMPLER(sampler_NormalTex);
            TEXTURE2D(_OcclusionTex);          SAMPLER(sampler_OcclusionTex);
            TEXTURE2D(_EmissiveTex);           SAMPLER(sampler_EmissiveTex);

            TEXTURE2D(_LuminaEnvHdr);          SAMPLER(sampler_LuminaEnvHdr);
            float _LuminaEnvHasHdr;
            float _LuminaEnvIntensity;

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseColor;
                float4 _BaseColorTex_ST;
                float _MetallicFactor;
                float _RoughnessFactor;
                float4 _MetallicRoughnessTex_ST;
                float4 _NormalTex_ST;
                float _NormalScale;
                float _HasNormalTex;
                float4 _OcclusionTex_ST;
                float _OcclusionStrength;
                float4 _EmissiveColor;
                float4 _EmissiveTex_ST;
                float _Unlit;
                float _AlphaCutoff;
                float _AlphaTest;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float4 tangentOS  : TANGENT;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float3 normalWS   : TEXCOORD1;
                float2 uv         : TEXCOORD2;
                float4 color      : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float LUMINA_PI = 3.14159265359;

            float3 SampleEquirectEnv(float3 dir)
            {
                float3 d = normalize(dir);
                if (_LuminaEnvHasHdr > 0.5)
                {
                    float2 uv = float2(atan2(d.z, d.x) / (2.0 * LUMINA_PI) + 0.5, asin(clamp(d.y, -1.0, 1.0)) / LUMINA_PI + 0.5);
                    float3 hdr = SAMPLE_TEXTURE2D(_LuminaEnvHdr, sampler_LuminaEnvHdr, uv).rgb;
                    return min(hdr, float3(12.0, 12.0, 12.0)) * max(0.2, _LuminaEnvIntensity);
                }
                // Procedural studio fallback when no HDR panorama is loaded
                float up = saturate(d.y * 0.5 + 0.5);
                return lerp(float3(0.06, 0.07, 0.10), float3(0.28, 0.34, 0.48), up) * max(0.25, _LuminaEnvIntensity);
            }

            float3 PerturbNormalCotangent(float3 N, float3 posWS, float2 uv, float3 mapN)
            {
                float3 dp1 = ddx(posWS);
                float3 dp2 = ddy(posWS);
                float2 duv1 = ddx(uv);
                float2 duv2 = ddy(uv);
                float3 dp2perp = cross(dp2, N);
                float3 dp1perp = cross(N, dp1);
                float3 T = dp2perp * duv1.x + dp1perp * duv2.x;
                float3 B = dp2perp * duv1.y + dp1perp * duv2.y;
                float invmax = rsqrt(max(dot(T, T), dot(B, B)) + 1e-8);
                float3x3 tbn = float3x3(T * invmax, B * invmax, N);
                return normalize(mul(mapN, tbn));
            }

            float3 AcesToneMap(float3 x)
            {
                return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posWS = posWS;
                OUT.normalWS = TransformObjectToWorldNormal(IN.normalOS);
                OUT.uv = IN.uv;
                OUT.color = IN.color;
                return OUT;
            }

            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float2 uvBase = IN.uv * _BaseColorTex_ST.xy + _BaseColorTex_ST.zw;
                float4 texBase = SAMPLE_TEXTURE2D(_BaseColorTex, sampler_BaseColorTex, uvBase);
                float4 baseCol = _BaseColor * texBase * IN.color;

                if (_AlphaTest > 0.5 && baseCol.a < _AlphaCutoff)
                    discard;

                float2 uvEm = IN.uv * _EmissiveTex_ST.xy + _EmissiveTex_ST.zw;
                float3 emissive = _EmissiveColor.rgb * SAMPLE_TEXTURE2D(_EmissiveTex, sampler_EmissiveTex, uvEm).rgb;

                if (_Unlit > 0.5)
                {
                    return half4(AcesToneMap(baseCol.rgb + emissive), baseCol.a);
                }

                float3 N = normalize(IN.normalWS);
                if (!isFrontFace) N = -N;

                if (_HasNormalTex > 0.5)
                {
                    float2 uvN = IN.uv * _NormalTex_ST.xy + _NormalTex_ST.zw;
                    float3 mapN = UnpackNormalScale(SAMPLE_TEXTURE2D(_NormalTex, sampler_NormalTex, uvN), _NormalScale);
                    N = PerturbNormalCotangent(N, IN.posWS, uvN, mapN);
                }

                float2 uvMr = IN.uv * _MetallicRoughnessTex_ST.xy + _MetallicRoughnessTex_ST.zw;
                float4 mrSample = SAMPLE_TEXTURE2D(_MetallicRoughnessTex, sampler_MetallicRoughnessTex, uvMr);
                float roughness = clamp(_RoughnessFactor * mrSample.g, 0.045, 1.0);
                float metallic  = clamp(_MetallicFactor * mrSample.b, 0.0, 1.0);

                float2 uvOc = IN.uv * _OcclusionTex_ST.xy + _OcclusionTex_ST.zw;
                float aoSample = SAMPLE_TEXTURE2D(_OcclusionTex, sampler_OcclusionTex, uvOc).r;
                float ao = lerp(1.0, aoSample, _OcclusionStrength);

                float3 V = normalize(GetCameraPositionWS() - IN.posWS);
                Light mainLight = GetMainLight();
                float3 L = normalize(mainLight.direction);
                float3 H = normalize(V + L);

                float NdotL = max(dot(N, L), 0.0);
                float NdotV = max(dot(N, V), 0.001);
                float NdotH = max(dot(N, H), 0.0);
                float VdotH = max(dot(V, H), 0.0);

                // Cook-Torrance GGX direct lighting
                float3 F0 = lerp(float3(0.04, 0.04, 0.04), baseCol.rgb, metallic);
                float3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);

                float a = roughness * roughness;
                float a2 = a * a;
                float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
                float D = a2 / (LUMINA_PI * denom * denom + 1e-6);

                float k = (roughness + 1.0);
                k = (k * k) * 0.125;
                float Gv = NdotV / (NdotV * (1.0 - k) + k);
                float Gl = NdotL / (NdotL * (1.0 - k) + k);
                float G = Gv * Gl;

                float3 spec = (D * G * F) / (4.0 * NdotV * NdotL + 1e-4);
                float3 kD = (1.0 - F) * (1.0 - metallic);
                float3 direct = (kD * baseCol.rgb / LUMINA_PI + spec) * mainLight.color * NdotL;

                // Soft rim fill light from opposite direction so dark architecture stays sculpted
                float3 L2 = normalize(float3(-L.x, 0.45, -L.z));
                float fillNdotL = max(dot(N, L2), 0.0);
                float3 fillDirect = (kD * baseCol.rgb / LUMINA_PI) * (mainLight.color * 0.25) * fillNdotL;

                // Equirectangular HDR IBL (diffuse irradiance + roughness-attenuated specular reflection)
                float3 R = reflect(-V, N);
                float3 envDiff = SampleEquirectEnv(N);
                float3 envSpec = lerp(SampleEquirectEnv(R), envDiff, roughness * roughness);
                float3 F_env = F0 + (max(float3(1.0 - roughness, 1.0 - roughness, 1.0 - roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
                float3 ibl = ((1.0 - F_env) * (1.0 - metallic) * baseCol.rgb * envDiff * 0.42 + F_env * envSpec * (1.0 - roughness * 0.55) * 0.65) * ao;

                // Subtle ambient floor from Unity RenderSettings so unlit shadows never crush to pure black
                float3 amb = unity_AmbientSky.rgb * baseCol.rgb * (1.0 - metallic) * 0.35 * ao;

                float3 color = direct + fillDirect + ibl + amb + emissive;
                return half4(AcesToneMap(color), baseCol.a);
            }
            ENDHLSL
        }
    }
}
