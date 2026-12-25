Shader "Lumina/SteppeDeck"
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
                for (int i = 0; i < 3; i++) { v += a * Noise2(p); p = p * 2.08 + float2(9.1, 17.7); a *= 0.5; }
                return v;
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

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

            // Unified Mongolian Steppe ground (covers both Deck clearing + Steppe rolling hills) matching steppe-horizon.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 N = normalize(float3(IN.normalWS.x, IN.normalWS.y, -IN.normalWS.z));
                float2 x = p.xz;
                float r = length(x);

                // Sun direction matching steppe-horizon.js direction(-35, 28)
                float3 sunDir = normalize(float3(-0.50, 0.47, -0.72));
                float nDotL = saturate(dot(N, sunDir));
                float up = saturate(N.y * 0.5 + 0.5);

                // Central packed warm ochre earth + fine gravel pebbles
                float n1 = Fbm(x * 1.9);
                float n2 = Noise2(x * 8.5);
                float pebbles = step(0.74, Hash21(floor(x * 26.0))) * 0.22;
                float3 earth = lerp(float3(0.24, 0.135, 0.045), float3(0.46, 0.285, 0.105), n1 * 0.60 + n2 * 0.40)
                             + float3(0.18, 0.14, 0.08) * pebbles;

                // Lush wind-swept sunlit Mongolian golden-olive steppe meadow across rolling hills
                float meadowPatch = Fbm(x * 0.24 + float2(1.4, -2.1));
                float windWave = 0.5 + 0.5 * sin(x.x * 0.55 + x.y * 0.32 - _Clock * 0.9 + n1 * 2.4);
                float3 deepGrass   = float3(0.11, 0.19, 0.036);
                float3 oliveGrass  = float3(0.24, 0.30, 0.068);
                float3 goldenGrass = float3(0.36, 0.37, 0.095);
                float3 grass = lerp(deepGrass, oliveGrass, meadowPatch);
                grass = lerp(grass, goldenGrass, (0.35 * n1 + 0.35 * n2 + 0.30 * windWave) * 0.72);

                // Feathered organic blend from central earth clearing out onto the rolling meadow
                float clearingWarp = (Fbm(x * 1.35) - 0.5) * 0.65;
                float grassMix = smoothstep(1.38, 2.28, r + clearingWarp);
                float3 albedo = lerp(earth, grass, grassMix);

                // Crisp open Mongolian daylight + rolling hill slope shading + soft cloud-dapple
                float cloudDapple = 0.84 + 0.16 * Fbm(x * 0.055 + float2(_Clock * 0.04, 0.0));
                float3 direct = float3(1.22, 1.12, 0.92) * (0.38 + 0.78 * nDotL) * cloudDapple;
                float3 skyAmb = lerp(float3(0.16, 0.20, 0.12), float3(0.28, 0.44, 0.64), up) * 0.45;
                float3 c = albedo * (direct + skyAmb);

                // Distant atmospheric blue-green aerial perspective over far hills
                float haze = smoothstep(12.0, 44.0, r);
                c = lerp(c, float3(0.42, 0.56, 0.54), haze * 0.62);

                // Soft grounding shadow under dancer
                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c *= 1.0 - 0.34 * exp(-dot(dDancer, dDancer) * 4.2);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
