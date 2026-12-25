Shader "Lumina/AbyssSky"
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

            float Bell(float x) { return exp2(-x * x); }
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
                    p = p * 2.05 + float2(11.3, 27.9);
                    a *= 0.5;
                }
                return v;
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

            // 1:1 HLSL inspiration of ar/xr/objects/stage/abyss-sky.js + abyss-light.js:
            // Deep starry Milky Way + emerald/blue/violet aurora curtains + slender distant emerald altar beam
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z); // Web RH direction (-Z forward behind stage)

                // Deep starry night sky + subtle Milky Way nebula band
                float2 x = float2(d.x + 0.52 * d.z, d.y - 0.27 * d.x);
                float neb = Fbm(x * 2.2) - 0.5;
                float dust = Fbm(x * 6.5 + neb * 0.45);
                float lane = d.y - 0.22 * d.x + 0.41 * d.z - 0.09 + 0.23 * neb;
                float filament = Bell(lane * 4.6) * smoothstep(0.01, 0.09, abs(lane));
                float3 c = float3(0.0012, 0.0038, 0.011) + float3(0.007, 0.024, 0.042) * Bell(d.y * 5.0);
                c += (float3(0.022, 0.052, 0.095) * filament + float3(0.075, 0.038, 0.098) * Bell((lane - 0.078) * 11.0)) * dust * smoothstep(-0.12, 0.12, d.y);

                // Crisp starfield
                float3 cell = d * 96.0;
                float3 id = floor(cell);
                float3 seed = frac(id * float3(0.1031, 0.103, 0.0973));
                seed += dot(seed, seed.yzx + 33.33);
                seed = frac((seed.xxy + seed.yzz) * seed.zyx);
                float3 delta = frac(cell) - (0.18 + 0.64 * seed);
                float star = exp2(-dot(delta, delta) * 340.0) * smoothstep(0.45, 0.94, seed.x);
                c += lerp(float3(0.28, 0.62, 1.0), float3(0.88, 0.98, 1.0), seed.z) * star * smoothstep(-0.1, 0.15, d.y) * (0.7 + 0.3 * sin(_Clock * 0.6 + 24.0 * seed.y));

                // Multi-curtain emerald-blue-violet aurora ribbons overhead
                if (d.y > -0.05)
                {
                    float3 green = float3(0.062, 1.0, 0.52);
                    float3 blue  = float3(0.066, 0.46, 0.78);
                    float3 violet = float3(0.38, 0.14, 0.86);

                    float az = atan2(d.x, -d.z);
                    float t = _Clock * 0.12;
                    [unroll]
                    for (int k = 0; k < 3; k++)
                    {
                        float fk = (float)k;
                        float fold = sin(az * (2.6 + fk * 1.1) + t * (1.0 - fk * 0.25) + fk * 2.1) * 0.11
                                   + sin(az * (5.8 - fk) - t * 1.4) * 0.045;
                        float baseY = 0.13 + fk * 0.07 + fold;
                        float h = d.y - baseY;
                        float up = max(0.0, h);

                        // Vertical magnetic field striations
                        float stria = Fbm(float2(az * 9.5 + fold * 4.0 + t * 0.35 + fk * 3.1, up * 1.6 - t * 0.15));
                        float fine  = Noise2(float2(az * 34.0 + stria * 2.5 - t * 0.4, up * 2.2));
                        float curtain = smoothstep(-0.025, 0.022, h) * exp2(-up * (5.2 + 3.2 * (1.0 - fine)));
                        float rays = (0.35 + 1.15 * smoothstep(0.28, 0.78, stria)) * (0.45 + 0.85 * fine);

                        float3 spectral = lerp(green, blue, smoothstep(0.04, 0.24, up + 0.08 * (stria - 0.5)));
                        spectral = lerp(spectral, violet, smoothstep(0.14, 0.38, up));
                        float skirt = Bell((h - 0.012) * 32.0);
                        float3 auroraCol = (spectral * curtain * rays * 0.34 + green * skirt * rays * 0.14) * (1.0 - fk * 0.22);
                        c += auroraCol;
                    }
                }

                // Slender distant volumetric emerald altar beam centered behind the stage (matching abyssal-aurora.jpg!)
                if (d.z < -0.3)
                {
                    float bx = d.x / max(0.25, -d.z);
                    float wNoise = Noise2(float2(bx * 18.0, d.y * 5.0 - _Clock * 0.35)) - 0.5;
                    float rAxis = abs(bx + wNoise * 0.012);
                    float core = exp2(-pow(rAxis / 0.011, 2.0));
                    float inner = exp2(-pow(rAxis / 0.036, 2.0));
                    float corona = exp2(-pow(rAxis / 0.125, 2.0));
                    float vertMask = smoothstep(-0.18, 0.04, d.y) * (1.0 - smoothstep(0.68, 0.96, d.y));
                    // Subtle quiet gap behind the dancer's head so she pops cleanly in silhouette
                    float quiet = 0.52 + 0.48 * smoothstep(0.01, 0.14, abs(d.y - 0.04));
                    float3 pillar = float3(0.68, 1.0, 0.98) * core * 1.45
                                  + float3(0.08, 0.98, 0.64) * inner * 0.72
                                  + float3(0.02, 0.28, 0.26) * corona * 0.32;
                    c += pillar * vertMask * quiet;
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
