Shader "Lumina/ObservatorySky"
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
                float v = 0.0, a = 0.5;
                for (int i = 0; i < 4; i++) { v += a * Noise2(p); p = p * 2.04 + float2(17.3, 31.1); a *= 0.5; }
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

            // 1:1 HLSL port of ar/xr/objects/stage/observatory-sky.js:
            // Ray-traced sunlit icy crescent planet + deep Milky Way + blue planetary horizon limb + orbital tracks
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z); // Web RH direction

                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                // 1. Deep starry Milky Way sky + glowing planetary horizon below observatory
                float h = dot(d, float3(-0.054, 0.996, 0.072)) + 0.261;
                float2 q = float2(d.x + 0.72 * d.z, d.y - 0.25 * d.z + 0.12 * d.x);
                float fog = Fbm(q * 2.4) - 0.5;
                float smoke = Fbm(q * 5.2 + fog * 0.4) - 0.5;
                float lane = d.y - 0.45 * d.x + 0.34 * d.z - 0.07 + 0.18 * fog + 0.08 * smoke;
                float width = Bell(lane * 4.5);
                float split = 1.0 - 0.85 * Bell((lane + 0.04 * smoke) * 19.0);
                float dens = smoothstep(-0.55, 0.45, fog * 0.7 + smoke * 0.6);

                float3 sky = float3(0.001, 0.0025, 0.009) + float3(0.0025, 0.006, 0.018) * Bell(d.y * 1.9);
                float3 galaxy = lerp(float3(0.03, 0.062, 0.13), float3(0.075, 0.045, 0.105), smoothstep(-0.71, 0.44, d.z));
                sky += width * split * dens * galaxy;
                sky += float3(0.062, 0.036, 0.020) * Bell((lane - 0.06) * 14.0) * dens * dens;

                // Point stars above planetary horizon
                float3 cell = d * 96.0;
                float3 id = floor(cell);
                float3 seed = frac(id * float3(0.1031, 0.103, 0.0973));
                seed += dot(seed, seed.yzx + 33.33);
                seed = frac((seed.xxy + seed.yzz) * seed.zyx);
                float3 delta = frac(cell) - (0.18 + 0.64 * seed);
                float star = exp2(-dot(delta, delta) * 340.0) * smoothstep(0.42, 0.94, seed.x);
                float3 starTint = lerp(float3(0.34, 0.58, 1.0), float3(0.90, 0.97, 1.0), seed.z);
                if (seed.y > 0.92) starTint = float3(1.0, 0.64, 0.30);
                sky += starTint * star * smoothstep(0.005, 0.14, h);

                // Blue planetary limb & warm sunrise terminator arc below observatory
                float key = smoothstep(-0.55, 0.72, 0.61 * d.x - 0.36 * d.z);
                float3 dawn = lerp(float3(0.012, 0.075, 0.25), float3(0.11, 0.34, 0.85), key);
                float3 below = float3(0.0014, 0.004, 0.010) * (0.82 + dens * 0.6);
                below += float3(0.016, 0.048, 0.115) * smoothstep(-0.18, 0.01, h) * dens;
                sky = lerp(below, sky, smoothstep(-0.003, 0.006, h));
                sky += dawn * (0.42 * exp2(-abs(h) * 48.0) + 0.08 * exp2(-abs(h) * 16.0));
                sky += float3(0.72, 0.36, 0.10) * key * Bell(h * 240.0) * 0.34;

                // Subtle inclined orbital light-stream arcs crossing the sky
                float orbit1 = abs(d.y + 0.18 * d.x - 0.08 * d.z + 0.03);
                float orbit2 = abs(d.y - 0.14 * d.x + 0.12 * d.z - 0.14);
                sky += float3(0.98, 0.48, 0.16) * exp2(-orbit1 * 210.0) * (0.18 + 0.35 * pow(max(0.0, sin(atan2(d.x, -d.z) * 4.0 - _Clock * 0.45)), 8.0));
                sky += float3(0.12, 0.46, 1.0) * exp2(-orbit2 * 190.0) * (0.15 + 0.30 * pow(max(0.0, sin(atan2(d.x, -d.z) * 5.0 + _Clock * 0.35)), 8.0));

                // 2. Ray-traced Crescent World at exact Web position (-10, 6.4, -24.8), radius 4.51
                float4 planet = float4(-10.0, 6.4, -24.8, 4.51);
                float3 offset = (planet.xyz - eye) / planet.w;
                float tHit = dot(offset, d);
                float3 pDelta = tHit * d - offset;
                float r2 = dot(pDelta, pDelta);
                if (tHit > 0.0 && r2 < 2.15)
                {
                    float r = sqrt(r2);
                    float3 sun = normalize(float3(0.69, 0.37, -0.624));
                    float lit = saturate(dot(sun, pDelta));
                    lit = lit * lit;
                    float glow = max(0.0, r - 1.0);
                    float3 air = float3(0.068, 0.196, 0.48) * (0.28 + 0.68 * lit) * exp2(-glow * 68.0);
                    air += float3(1.0, 0.414, 0.074) * lit * (1.65 * exp2(-glow * 46.0) + 0.19 * exp2(-glow * 12.0));
                    sky += air * (1.0 - smoothstep(1.3, 1.48, r));

                    float px = clamp(0.55 * fwidth(r2), 0.002, 0.04);
                    if (r2 < 1.0 + px)
                    {
                        float mu = sqrt(max(0.0, 1.0 - r2));
                        float3 n = normalize(pDelta - d * mu);
                        float ndl = dot(n, sun);
                        float ph = 0.0042 * _Clock;
                        float cs = cos(ph), sn = sin(ph);
                        float3 w = n;
                        w.xy = float2(0.926 * w.x - 0.377 * w.y, 0.377 * w.x + 0.926 * w.y);
                        w.xz = float2(cs * w.x + sn * w.z, -sn * w.x + cs * w.z);

                        float2 puv = float2(w.x - 0.44 * w.z, w.y + 0.17 * w.z);
                        float ice = Fbm(puv * 3.8) - 0.5;
                        float storm = Fbm(puv * float2(6.5, 11.0) + ice * 0.8);
                        float land = smoothstep(-0.04, 0.06, ice + (storm - 0.5) * 0.3);
                        float vapor = smoothstep(0.44, 0.76, storm + ice * 0.5);
                        float polar = smoothstep(0.70, 0.96, abs(w.y) + ice * 0.25);

                        float3 rock = lerp(float3(0.007, 0.040, 0.095), float3(0.145, 0.27, 0.34), land);
                        float3 snow = float3(0.56, 0.72, 0.88);
                        rock = lerp(rock, snow, max(vapor, polar) * 0.75);

                        float dawnF = smoothstep(-0.12, 0.38, ndl);
                        float3 daylight = rock * (float3(0.48, 0.76, 1.0) * dawnF + float3(0.82, 0.72, 0.64) * max(0.0, ndl));
                        float3 nightCol = float3(0.002, 0.005, 0.014) + rock * float3(0.015, 0.032, 0.058) * (0.28 + 0.42 * mu);
                        float3 shade = nightCol + daylight;
                        float graze = exp2(-mu * 4.0);
                        shade += float3(0.012, 0.085, 0.21) * graze * (0.47 + 0.93 * dawnF);
                        shade = lerp(shade, float3(1.92, 0.81, 0.24), lit * graze * 0.79);
                        sky = lerp(shade, sky, smoothstep(1.0 - px, 1.0 + px, r2));
                    }
                }

                return half4(Aces(sky * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
