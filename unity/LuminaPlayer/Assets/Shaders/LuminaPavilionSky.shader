Shader "Lumina/PavilionSky"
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

            float PavBell(float d) { return exp2(-d * d); }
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
                float v = 0.0;
                float a = 0.5;
                for (int i = 0; i < 4; i++)
                {
                    v += a * Noise2(p);
                    p = p * 2.03 + float2(17.1, 31.7);
                    a *= 0.5;
                }
                return v;
            }
            float Ridge1D(float a, float seed)
            {
                float h = 0.0;
                h += 0.065 * sin(a * 3.0 + seed) * sin(a * 3.0 + seed);
                h += 0.048 * sin(a * 7.0 - seed * 1.7 + 0.8) * sin(a * 7.0 - seed * 1.7 + 0.8);
                h += 0.028 * abs(sin(a * 13.0 + seed * 2.3));
                h += 0.015 * Noise2(float2(a * 8.0, seed));
                return h;
            }
            float3 Aces(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.dirOS = IN.positionOS.xyz;
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/pavilion-sky.js: luminous full moon + ink-wash mountains + starry night sky
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                // Convert Unity LH direction -> Web RH stage direction (z = -dir.z)
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z);

                float3 pavMoon = normalize(float3(-0.105, 0.169, -1.0));
                float horizon = PavBell(d.y * 5.1);
                float3 c = float3(0.0025, 0.006, 0.020) + float3(0.024, 0.052, 0.102) * horizon;
                c += float3(0.020, 0.046, 0.068) * PavBell((d.y - 0.032) * 13.0);

                // Crisp full moon with lunar maria craters & atmospheric halo
                float3 offset = d - pavMoon;
                float r = length(offset) / 0.072;
                c += float3(0.065, 0.088, 0.135) * exp2(-0.26 * r * r);
                c += float3(0.13, 0.145, 0.165) * exp2(-max(0.0, r - 1.0) * 3.8);
                if (r < 1.06)
                {
                    float2 muv = offset.xy * 26.0;
                    float n1 = Fbm(muv + float2(2.4, 1.6));
                    float n2 = Fbm(muv * 2.3 + n1 * 0.45);
                    float maria = smoothstep(0.36, 0.68, n1 * 0.68 + n2 * 0.32);
                    float relief = 0.68 + 0.42 * maria + 0.12 * n2;
                    float3 disc = lerp(float3(0.95, 0.88, 0.72), float3(1.55, 1.44, 1.18), n1);
                    disc *= relief * (1.0 - 0.18 * r * r);
                    disc += float3(0.45, 0.42, 0.35) * PavBell((r - 0.982) * 25.0);
                    c = lerp(c, disc, 1.0 - smoothstep(0.985, 1.014, r));
                }

                // Point stars in direction space
                float3 cell = d * 82.0;
                float3 idx = floor(cell);
                float3 seed = frac(idx * float3(0.1031, 0.103, 0.0973));
                seed += dot(seed, seed.yzx + 33.33);
                seed = frac((seed.xxy + seed.yzz) * seed.zyx);
                float3 delta = frac(cell) - (0.18 + 0.64 * seed);
                float sparkle = exp2(-dot(delta, delta) * 300.0) * smoothstep(0.42, 0.91, seed.x);
                float starVeil = smoothstep(0.09, 0.32, d.y) * smoothstep(0.09, 0.22, length(d - pavMoon));
                c += lerp(float3(0.32, 0.57, 0.91), float3(1.0, 0.82, 0.62), seed.z) * sparkle * starVeil * (0.65 + 0.16 * sin(_Clock * 1.1 + 19.0 * seed.y));

                // Drifting ink clouds
                float2 cuv = float2(d.x - d.z * 0.52 + _Clock * 0.002, d.y * 3.6);
                float cl1 = Fbm(cuv * 2.8);
                float cl2 = Fbm(cuv * 5.6 + cl1 * 0.3);
                float pigment = smoothstep(0.42, 0.76, cl1 * 0.72 + cl2 * 0.28);
                c *= 0.84 + 0.24 * cl1;
                c = lerp(c, float3(0.058, 0.092, 0.15), 0.19 * pigment * PavBell((d.y - 0.08) * 4.5) * smoothstep(0.07, 0.17, length(d - pavMoon)));

                // 3-layer ink-wash karst mountains framing the moon valley
                float az = atan2(d.x, -d.z); // 0 directly behind stage center
                float valley = 1.0 - 0.72 * exp(-pow((az + 0.08) / 0.34, 2.0));
                float wings = smoothstep(0.14, 0.55, abs(az));
                [unroll]
                for (int layer = 0; layer < 3; layer++)
                {
                    float lf = (float)layer;
                    float summit = (0.045 + 0.015 * (2.0 - lf) + Ridge1D(az, 1.4 + lf * 3.7) * (0.45 + 0.75 * wings)) * lerp(valley, 1.0, 0.15 * lf);
                    if (d.y < summit + 0.012 && d.y > -0.15)
                    {
                        float shade = Fbm(float2(az * 6.0 + lf * 2.1, d.y * 14.0));
                        float edge = 1.0 - exp2(-max(0.0, summit - d.y) * 16.0);
                        float3 ink = lerp(float3(0.022, 0.048, 0.088), float3(0.004, 0.011, 0.026), lf * 0.5);
                        float mist = (0.42 - 0.11 * lf) * edge;
                        float3 mtCol = lerp(ink * (0.75 + 0.52 * shade), float3(0.072, 0.135, 0.188), mist);
                        float mask = 1.0 - smoothstep(summit - 0.005, summit + 0.005, d.y);
                        c = lerp(c, mtCol, mask);
                    }
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
