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
        _OcclusionUvChannel ("Occlusion UV Channel", Float) = 0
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
            float _LuminaStageStyle; // 0=generic, 1=celestial-pavilion, 2=abyssal-aurora
            float _LuminaStageClock;
            float _LuminaStagePulse;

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
                float _OcclusionUvChannel;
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
                float2 uv1        : TEXCOORD1;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float3 normalWS   : TEXCOORD1;
                float2 uv         : TEXCOORD2;
                float2 uv1        : TEXCOORD3;
                float4 color      : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float LUMINA_PI = 3.14159265359;

            float3 SampleEquirectEnv(float3 dir)
            {
                float3 d = normalize(dir);
                if (_LuminaEnvHasHdr > 0.5)
                {
                    float2 uv = float2(atan2(d.x, d.z) / (2.0 * LUMINA_PI) + 0.5, asin(clamp(d.y, -1.0, 1.0)) / LUMINA_PI + 0.5);
                    float3 hdr = SAMPLE_TEXTURE2D(_LuminaEnvHdr, sampler_LuminaEnvHdr, uv).rgb;
                    return min(hdr, float3(10.0, 10.0, 10.0)) * max(0.18, _LuminaEnvIntensity);
                }
                float up = saturate(d.y * 0.5 + 0.5);
                return lerp(float3(0.05, 0.07, 0.11), float3(0.24, 0.32, 0.48), up) * max(0.22, _LuminaEnvIntensity);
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

            float PosMod(float x, float y)
            {
                return x - y * floor(x / y);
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
                OUT.uv1 = IN.uv1;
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

                float2 uvOcSrc = _OcclusionUvChannel > 0.5 ? IN.uv1 : IN.uv;
                float2 uvOc = uvOcSrc * _OcclusionTex_ST.xy + _OcclusionTex_ST.zw;
                float3 aoAtlas = SAMPLE_TEXTURE2D(_OcclusionTex, sampler_OcclusionTex, uvOc).rgb;
                float ao = lerp(1.0, 0.59 + 0.41 * aoAtlas.r, _OcclusionStrength);
                float2 bakedArea = 4.0 * aoAtlas.gb * aoAtlas.gb;

                float3 V = normalize(GetCameraPositionWS() - IN.posWS);
                float NdotV = saturate(dot(N, V));
                float grazing = 1.0 - NdotV;

                // Convert Unity LH world space -> Web RH StageRoot space (z = -posWS.z)
                float3 sitePos = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);

                // Stage-specific theatrical coat ported 1:1 from Web celestial-pavilion.js & abyssal-aurora.js
                if (_LuminaStageStyle > 0.5 && _LuminaStageStyle < 1.5)
                {
                    // Celestial Pavilion: cool moonlight roof silhouette + warm under-eave lantern pools + recessed step cove lights
                    float range = length(sitePos.xz);
                    float fog = smoothstep(7.0, 20.0, range);
                    float eave = smoothstep(2.04, 3.1, sitePos.y);
                    float up = max(N.y, 0.0);
                    float3 bank = float3(abs(sitePos.x), sitePos.y, sitePos.z);

                    float3 toLamp = bank - float3(2.17, 0.94, -1.58);
                    float pool = 0.34 / (0.27 + dot(toLamp, toLamp));
                    float bay = PosMod(sitePos.z + 1.2, 2.4) - 1.2;
                    float3 toBay = float3(bank.xy - float2(4.68, 1.74), bay);
                    float porch = 0.30 / (0.21 + dot(toBay, toBay));
                    float3 toTower = bank - float3(4.0, 2.06, -7.8);
                    porch += 0.34 / (0.26 + dot(toTower, toTower));
                    float farWalk = smoothstep(3.0, 17.0, range);
                    float warm = pool + porch * smoothstep(0.0, 0.72, 1.0 - 0.47 * farWalk);

                    float rim = grazing * grazing * grazing;
                    float3 cool = float3(0.45, 0.675, 1.0) * (0.014 + 0.055 * rim) * (0.55 + 0.45 * eave);

                    float3 fill = float3(0.15, 0.19, 0.26) * (0.73 + 0.54 * up);
                    fill += float3(bakedArea.y, lerp(bakedArea.y, bakedArea.x, 0.54), bakedArea.x) * 0.34;
                    fill *= ao;

                    float3 lMoon = normalize(float3(-0.38, 0.52, 0.76));
                    float nlMoon = max(dot(N, lMoon), 0.0);
                    float hMoon = max(dot(N, normalize(V + lMoon)), 0.0);
                    float specMoon = pow(hMoon, 28.0) * nlMoon;
                    float3 lWarm = normalize(float3(0.28, 0.48, -0.82));
                    float nlWarm = max(dot(N, lWarm), 0.0);

                    float3 direct = float3(0.76, 0.86, 1.0) * (1.25 * nlMoon) + float3(1.0, 0.78, 0.55) * (0.45 * nlWarm);
                    float3 specCol = lerp(float3(0.04, 0.04, 0.04), baseCol.rgb, metallic);
                    float3 lit = baseCol.rgb * (fill + direct * 0.35) * (1.0 - 0.62 * metallic)
                               + specCol * (float3(0.76, 0.86, 1.0) * specMoon * 1.35 + fill * (0.34 + 0.48 * rim));

                    float3 night = lit * float3(0.48, 0.55, 0.68) * (0.78 + 0.42 * grazing * grazing);
                    float walkway = smoothstep(3.5, 4.45, bank.x) * (1.0 - smoothstep(0.19, 1.35, bank.y));
                    night *= 1.0 - walkway * (0.52 + 0.20 * smoothstep(4.48, 5.35, bank.x));
                    night += cool + float3(0.010, 0.024, 0.042) * eave * up;
                    night = lerp(night, float3(0.023, 0.043, 0.074), fog * 0.83);

                    float3 outCol = night;
                    outCol += float3(1.0, 0.42, 0.12) * warm * (0.045 + baseCol.rgb * 0.82 + metallic * rim * 0.14)
                            * (0.71 + 0.29 * up) * (1.0 - 0.62 * eave);

                    // 13 cm marble steps with recessed warm cove lights
                    if (range < 3.12 && sitePos.y < 0.04)
                    {
                        float stepY = PosMod(-sitePos.y + 0.014, 0.13);
                        float apron = 1.0 - smoothstep(2.93, 3.08, range);
                        float strip = exp2(-abs(stepY - 0.084) * 26.0) * apron * (1.0 - smoothstep(0.0, 0.03, sitePos.y));
                        outCol += float3(0.85, 0.32, 0.08) * strip * (0.14 + 0.55 * baseCol.rgb);
                    }
                    outCol = (outCol + emissive) * max(0.05, _LuminaEnvIntensity);
                    return half4(AcesToneMap(outCol), baseCol.a);
                }

                // Generic & Abyssal Aurora PBR path
                Light mainLight = GetMainLight();
                float3 L = normalize(mainLight.direction);
                float3 H = normalize(V + L);

                float NdotL = max(dot(N, L), 0.0);
                float NdotH = max(dot(N, H), 0.0);
                float VdotH = max(dot(V, H), 0.0);

                float3 F0 = lerp(float3(0.04, 0.04, 0.04), baseCol.rgb, metallic);
                float3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);

                float a = roughness * roughness;
                float a2 = a * a;
                float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
                float D = a2 / (LUMINA_PI * denom * denom + 1e-6);

                float k = (roughness + 1.0);
                k = (k * k) * 0.125;
                float Gv = max(NdotV, 0.001) / (max(NdotV, 0.001) * (1.0 - k) + k);
                float Gl = NdotL / (NdotL * (1.0 - k) + k);
                float G = Gv * Gl;

                float3 spec = (D * G * F) / (4.0 * max(NdotV, 0.001) * NdotL + 1e-4);
                float3 kD = (1.0 - F) * (1.0 - metallic);
                float3 direct = (kD * baseCol.rgb / LUMINA_PI + spec) * mainLight.color * NdotL;

                float3 L2 = normalize(float3(-L.x, 0.45, -L.z));
                float fillNdotL = max(dot(N, L2), 0.0);
                float3 fillDirect = (kD * baseCol.rgb / LUMINA_PI) * (mainLight.color * 0.25) * fillNdotL;

                float3 R = reflect(-V, N);
                float3 envDiff = SampleEquirectEnv(N);
                float3 envSpec = lerp(SampleEquirectEnv(R), envDiff, roughness * roughness);
                float3 F_env = F0 + (max(float3(1.0 - roughness, 1.0 - roughness, 1.0 - roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
                float3 ibl = ((1.0 - F_env) * (1.0 - metallic) * baseCol.rgb * envDiff * 0.42 + F_env * envSpec * (1.0 - roughness * 0.55) * 0.65) * ao;
                float3 amb = unity_AmbientSky.rgb * baseCol.rgb * (1.0 - metallic) * 0.30 * ao;

                float3 color = direct + fillDirect + ibl + amb + emissive;

                if (_LuminaStageStyle > 1.5 && _LuminaStageStyle < 2.5)
                {
                    // Abyssal Aurora architectural coat (ported from abyssal-aurora.js)
                    float h = sitePos.y;
                    float dist = length(sitePos.xz);
                    float rad = length(sitePos.xz - float2(0.0, -7.15));
                    float fog = 1.0 - exp(-max(0.0, dist - 6.0) * 0.042 - max(0.0, -h - 1.8) * 0.115);
                    float edge = grazing * grazing;
                    float3 glint = float3(0.028, 0.22, 0.19) * exp2(-rad * 0.25);
                    color *= 0.52 + edge * 0.42;
                    color += float3(0.002, 0.004, 0.009);
                    color += glint * (0.16 + 0.88 * edge) * (0.98 + 0.14 * _LuminaStagePulse);
                    color += float3(0.018, 0.055, 0.078) * edge * edge;
                    color = lerp(color, float3(0.012, 0.037, 0.063), fog * 0.55);
                }
                else if (_LuminaStageStyle > 2.5 && _LuminaStageStyle < 3.5)
                {
                    // Cyber Observatory coat: warm bronze solar rim on left, cool sapphire space fill on right
                    float edge = grazing * grazing;
                    float dist = length(sitePos - float3(0.0, 1.12, 0.0));
                    float3 fill = lerp(float3(0.024, 0.048, 0.105), float3(0.12, 0.040, 0.014), 1.0 - smoothstep(-4.0, 1.0, sitePos.x));
                    color *= 0.74 + edge * 0.26;
                    color += fill * (0.04 + 0.45 * edge + 0.14 * edge * _LuminaStagePulse);
                    color = lerp(color, float3(0.010, 0.022, 0.046), 0.14 * smoothstep(6.0, 12.0, dist));
                }
                else if (_LuminaStageStyle > 3.5 && _LuminaStageStyle < 4.5)
                {
                    // Dunhuang Grotto coat: balanced warm ochre-parchment cave illumination + soft candle pools (preserving turquoise & mineral pigments)
                    float flicker = 0.95 + 0.05 * sin(_LuminaStageClock * 11.3 + sitePos.z * 1.4);
                    float3 caveWarm = float3(0.92, 0.78, 0.56) * (0.34 + 0.18 * saturate(1.0 - sitePos.y * 0.20)) * flicker;
                    float2 ax = float2(abs(sitePos.x), sitePos.z);
                    float lampGlow = 0.30 / (0.65 + dot(ax - float2(2.45, 0.15), ax - float2(2.45, 0.15)))
                                   + 0.26 / (0.65 + dot(ax - float2(3.48, -0.94), ax - float2(3.48, -0.94)))
                                   + 0.24 / (0.65 + dot(ax - float2(3.48, 1.72), ax - float2(3.48, 1.72)));
                    color = color * float3(1.02, 0.96, 0.88) + baseCol.rgb * (caveWarm * 0.44 + float3(1.0, 0.68, 0.32) * lampGlow * 0.36);
                }
                else if (_LuminaStageStyle > 4.5 && _LuminaStageStyle < 5.5)
                {
                    // Snowfield Sunrise coat: cool slate basalt columns dusted with crisp sunlit snow on upward ledges
                    float3 sunL = normalize(float3(-0.08, 0.20, 0.97));
                    float sNl = saturate(dot(N, sunL));
                    float baseLum = dot(baseCol.rgb, float3(0.299, 0.587, 0.114));
                    float isDarkRock = 1.0 - smoothstep(0.18, 0.50, baseLum);
                    float3 slateRock = lerp(baseCol.rgb, float3(0.20, 0.26, 0.34) * (0.55 + 1.15 * baseLum), isDarkRock * 0.85);
                    float snowCap = smoothstep(0.62, 0.86, N.y) * isDarkRock;
                    float3 surfaceAlb = lerp(slateRock, float3(0.86, 0.88, 0.94), snowCap * 0.82);
                    float3 rim = float3(1.05, 0.74, 0.48) * pow(grazing, 2.2) * (0.14 + 0.32 * sNl);
                    color = surfaceAlb * (float3(0.98, 0.74, 0.50) * sNl * 0.58 + float3(0.26, 0.34, 0.52) * (0.45 + 0.35 * saturate(N.y))) + rim + emissive;
                }
                else if (_LuminaStageStyle > 5.5)
                {
                    // Steppe Horizon coat: bright open Mongolian daylight + crisp sky-blue ambient
                    float up = saturate(N.y * 0.5 + 0.5);
                    color = color * 1.15 + baseCol.rgb * lerp(float3(0.18, 0.20, 0.12), float3(0.28, 0.40, 0.56), up) * 0.45;
                }

                return half4(AcesToneMap(color), baseCol.a);
            }
            ENDHLSL
        }
    }
}
