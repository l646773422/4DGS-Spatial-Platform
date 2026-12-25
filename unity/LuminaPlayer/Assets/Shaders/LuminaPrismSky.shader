Shader "Lumina/PrismSky"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "Queue"="Background+1" "RenderType"="Background" }
        Pass
        {
            Cull Front
            ZWrite Off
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
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 dirOS      : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                p = frac(p * float2(127.1, 311.7));
                p += dot(p, p + 34.5);
                return frac(p.x * p.y);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p);
                float2 f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float Fbm(float2 p)
            {
                float v = 0.0, a = 0.5;
                for (int i = 0; i < 4; i++) { v += a * Noise2(p); p = p * 2.04 + float2(13.7, 29.3); a *= 0.5; }
                return v;
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.dirOS = IN.positionOS.xyz;
                OUT.positionCS = TransformWorldToHClip(TransformObjectToWorld(IN.positionOS.xyz));
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/nova-atmosphere.js deep galactic indigo-violet dome + overhead spotlights
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z);

                float2 q = float2(d.x + 0.53 * d.z, d.y + 0.21 * d.z - 0.17 * d.x);
                float a = Fbm(q * 2.6 + float2(1.2, 2.9)) - 0.5;
                float b = Fbm((q + a * 0.35) * 5.2 + float2(3.1, 5.4)) - 0.5;
                float lane = d.y + 0.21 * d.x + 0.11 * d.z - 0.27 + 0.20 * a + 0.08 * b;
                float arc = exp(-abs(lane) * 5.2);
                float scatter = saturate(0.48 + 0.65 * a + 0.42 * b);
                float veil = 0.18 + 0.82 * smoothstep(0.004, 0.13, abs(lane + 0.04 * b));
                float3 cloud = lerp(float3(0.018, 0.082, 0.21), float3(0.145, 0.045, 0.24), smoothstep(-0.66, 0.58, d.x + a));

                float3 c = lerp(float3(0.003, 0.007, 0.025), float3(0.001, 0.002, 0.010), smoothstep(-0.05, 0.8, d.y));
                c += cloud * arc * scatter * veil * 0.92;
                c += float3(0.042, 0.078, 0.13) * arc * smoothstep(0.52, 0.92, scatter) * veil;
                c += float3(0.008, 0.014, 0.044) * exp(-abs(d.y + 0.037) * 7.0);

                // Crisp pinpoint stars
                float3 cell = d * 94.0;
                float3 id = floor(cell);
                float3 seed = frac(id * float3(0.1031, 0.103, 0.0973));
                seed += dot(seed, seed.yzx + 33.33);
                seed = frac((seed.xxy + seed.yzz) * seed.zyx);
                float3 delta = frac(cell) - (0.18 + 0.64 * seed);
                float star = exp2(-dot(delta, delta) * 320.0) * smoothstep(0.44, 0.94, seed.x);
                c += lerp(float3(0.35, 0.62, 1.0), float3(0.98, 0.82, 1.0), seed.z) * star * smoothstep(-0.1, 0.2, d.y);

                // Twin atmospheric violet-blue diagonal stage beams framing the central portal (matching prism-nova.jpg)
                if (d.z < -0.2 && d.y > -0.05)
                {
                    float bx = d.x / max(0.3, -d.z);
                    float by = d.y / max(0.3, -d.z);
                    float b1 = exp2(-pow((bx + 0.34 - by * 0.38) / 0.075, 2.0));
                    float b2 = exp2(-pow((bx - 0.34 + by * 0.38) / 0.075, 2.0));
                    float b3 = exp2(-pow((bx + 0.72 - by * 0.24) / 0.10, 2.0));
                    float b4 = exp2(-pow((bx - 0.72 + by * 0.24) / 0.10, 2.0));
                    float vFade = smoothstep(-0.02, 0.25, by) * (1.0 - smoothstep(0.62, 1.05, by));
                    c += float3(0.48, 0.16, 0.72) * (b1 + b2) * vFade * 0.22;
                    c += float3(0.14, 0.34, 0.78) * (b3 + b4) * vFade * 0.16;
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
