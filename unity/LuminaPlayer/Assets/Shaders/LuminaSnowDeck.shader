Shader "Lumina/SnowDeck"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _ContactBody ("Dancer Contact XZ", Vector) = (0, 0, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
        Pass
        {
            Cull Back
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Gain;
                float _Clock;
                float4 _ContactBody;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float3 normalWS   : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                float3 v = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                v += dot(v, v.yzx + 33.33);
                return frac((v.x + v.y) * v.z);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float Fbm(float2 p)
            {
                float v = 0.0, a = 0.5;
                for (int i = 0; i < 3; i++) { v += a * Noise2(p); p = p * 2.13 + float2(7.3, 19.1); a *= 0.5; }
                return v;
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            // Ultra-fine organic pressure fractures inside clear alpine lake ice (matching snowfield-sunrise.jpg)
            float IceHairlineCracks(float2 p)
            {
                float cr = 0.0;
                // 4 irregular long-span stress fractures + 3 faint cross-splinters
                float2 dirs[6] = {
                    float2(0.86, 0.51), float2(-0.74, 0.67), float2(0.32, -0.95),
                    float2(-0.96, -0.28), float2(0.58, -0.81), float2(-0.22, 0.97)
                };
                float offsets[6] = { 0.18, -0.42, 0.75, -0.15, 0.53, -0.68 };
                float scales[6]  = { 0.48,  0.56, 0.62,  0.71, 0.85,  0.94 };
                float weights[6] = { 1.00,  0.85, 0.72,  0.55, 0.45,  0.38 };

                [unroll]
                for (int i = 0; i < 6; i++)
                {
                    float warp = (Noise2(p * 1.15 + (float)i * 5.7) - 0.5) * 0.34
                               + (Noise2(p * 3.60 + (float)i * 9.3) - 0.5) * 0.09;
                    float coord = dot(p, dirs[i]) * scales[i] + offsets[i] + warp;
                    float d = abs(frac(coord) - 0.5);
                    // Pixel-crisp ultra-thin hairline crack (~1-2 cm wide)
                    float lineMask = exp2(-d * d * 26000.0);
                    // Break cracks naturally so they aren't endless uniform stripes
                    float seg = smoothstep(0.28, 0.62, Noise2(p * 0.75 + (float)i * 11.4));
                    cr = max(cr, lineMask * weights[i] * (0.35 + 0.65 * seg));
                }
                return cr;
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.normalWS = TransformObjectToWorldNormal(IN.normalOS);
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // Unified Snowfield Sunrise ground: central clear cracked glacier pond + distant glazed lake sheet + crisp sunlit snow drifts
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 N = normalize(float3(IN.normalWS.x, IN.normalWS.y, -IN.normalWS.z));
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float2 x = p.xz;
                float r = length(x);
                float3 view = normalize(eye - p);
                float3 sunDir = normalize(float3(-0.08, 0.14, -1.0));

                // Clear frozen pond in center + frosted icy river sheet stretching toward horizon sun
                float3 iceN = normalize(float3((Noise2(x * 3.2) - 0.5) * 0.025, 1.0, (Noise2(x * 3.2 + 9.0) - 0.5) * 0.025));
                float3 ray = reflect(-view, iceN);
                float fres = 0.08 + 0.72 * pow(1.0 - saturate(view.y), 3.0);

                float depthNoise = Fbm(x * 1.9);
                float3 deepIce = lerp(float3(0.012, 0.044, 0.068), float3(0.042, 0.118, 0.160), depthNoise);

                // Trapped white frost bubbles near pond perimeter
                float2 bUv = x * 11.5;
                float bHash = Hash21(floor(bUv));
                float bDist = length(frac(bUv) - 0.5);
                float bubbles = step(0.76, bHash) * (1.0 - smoothstep(0.06, 0.28, bDist)) * (0.20 + 0.35 * smoothstep(0.8, 2.0, r));
                deepIce += float3(0.28, 0.48, 0.58) * bubbles;

                // Ultra-thin sunlit fracture hairlines
                float cracks = IceHairlineCracks(x);
                deepIce += float3(0.95, 0.76, 0.50) * cracks * 0.62;

                // Reflected golden low-horizon sunrise column across the ice
                float sunSpec = exp2(-pow((ray.x - sunDir.x) * 7.5, 2.0)) * max(0.0, -ray.z);
                float3 skyRef = lerp(float3(0.32, 0.38, 0.56), float3(1.05, 0.76, 0.48), exp2(-max(0.0, ray.y) * 4.5));
                float3 pondCol = lerp(deepIce, skyRef, fres * 0.54) + float3(1.55, 1.08, 0.56) * sunSpec * (0.30 + 0.85 * fres);

                // Crisp sunlit snow drifts (Drifts mesh + feathered pond rim) matching snowfield-sunrise.jpg
                float snowMicro = Fbm(x * 2.6);
                float3 snowN = normalize(N + float3((snowMicro - 0.5) * 0.12, 0.0, (Noise2(x * 3.1 + 4.0) - 0.5) * 0.12));
                float sNl = saturate(dot(snowN, sunDir));
                float up = saturate(snowN.y * 0.5 + 0.5);
                float3 snowShadow = lerp(float3(0.36, 0.46, 0.68), float3(0.54, 0.60, 0.76), up);
                float3 snowSun = float3(1.12, 0.94, 0.82);
                float3 snowCol = lerp(snowShadow, snowSun, smoothstep(0.02, 0.48, sNl) * 0.82 + 0.18 * snowMicro);
                // Soft golden glaze along frozen snow path toward sun (x near 0, z < -2.6)
                float lakeCorridor = smoothstep(3.4, 1.2, abs(x.x)) * smoothstep(-1.8, -4.5, x.y);
                snowCol = lerp(snowCol, lerp(float3(0.55, 0.58, 0.66), float3(1.25, 0.96, 0.64), sunSpec), lakeCorridor * 0.58);

                // Feathered organic edge between central glacier pond and surrounding snow drifts
                float edgeWarp = (Fbm(x * 1.45) - 0.5) * 0.52;
                float pondMask = smoothstep(1.92, 2.38, r + edgeWarp);
                float3 c = lerp(pondCol, snowCol, pondMask);

                // Atmospheric morning horizon mist at far distance
                float mist = smoothstep(14.0, 42.0, r);
                float3 mistCol = lerp(float3(0.76, 0.72, 0.78), float3(1.08, 0.88, 0.66), exp2(-pow(x.x / max(6.0, r) * 2.2, 2.0)));
                c = lerp(c, mistCol, mist * 0.72);

                // Soft cool shadow under dancer
                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c *= 1.0 - 0.30 * exp(-dot(dDancer, dDancer) * 4.5);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
