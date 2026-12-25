Shader "Lumina/SnowBakeMountain"
{
    Properties
    {
        _Skyline ("Skyline Rings", 2D) = "black" {}
        _Relief ("Glacier Relief Map", 2D) = "gray" {}
        _CragStone ("Basalt Stone Map", 2D) = "gray" {}
        _TexSize ("Output Size", Vector) = (2048, 512, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Cull Off
            ZWrite Off
            ZTest Always

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_Skyline);   SAMPLER(sampler_Skyline);
            TEXTURE2D(_Relief);    SAMPLER(sampler_Relief);
            TEXTURE2D(_CragStone); SAMPLER(sampler_CragStone);

            CBUFFER_START(UnityPerMaterial)
                float4 _TexSize;
            CBUFFER_END

            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; };
            struct Varyings   { float4 positionCS : SV_POSITION; float2 st : TEXCOORD0; };

            static const float PI_N = 3.14159265359;
            static const float valley = 0.88;
            static const float stretch = 1.4;
            static const float arc = 2.0 * 3.14159265359 + 2.0 * 1.4 * 0.88;
            static const float3 house = float3(0.0, 1.55, 4.2);
            static const float2 slopeRange = float2(-0.06, 0.42);

            float2 GlslMod2(float2 x, float y) { return x - y * floor(x / y); }

            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }
            float rockNoise(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f *= f * (3.0 - 2.0 * f);
                return lerp(lerp(hash21(i), hash21(i + float2(1.0, 0.0)), f.x),
                            lerp(hash21(i + float2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
            }
            float spur(float u, float cells, float seed)
            {
                float x = u * cells;
                float2 knot = GlslMod2(floor(x) + float2(0.0, 1.0), cells);
                return lerp(hash21(float2(knot.x, seed)), hash21(float2(knot.y, seed)), frac(x)) - 0.5;
            }
            float arete(float u, float ring)
            {
                return spur(u, 229.0, ring + 4.0) + 0.52 * spur(u, 541.0, ring + 9.0)
                     + 0.28 * spur(u, 1153.0, ring + 15.0) + 0.13 * spur(u, 2371.0, ring + 19.0);
            }
            float2 ringHit(float2 p, float2 d, float radius)
            {
                float b = dot(p, d);
                float t = sqrt(max(0.0, b * b + radius * radius - dot(p, p))) - b;
                float2 q = p + d * t;
                return float2(atan2(q.x, -q.y), t);
            }
            float profileHeight(float ring, float az)
            {
                float u = frac(az * 0.15915494309 + 0.5);
                return SAMPLE_TEXTURE2D_LOD(_Skyline, sampler_Skyline, float2(u, (ring + 0.5) * 0.25), 0.0).r;
            }
            float2 strataUV(float az, float y, float ring)
            {
                return float2(az * 0.15915494309 * (15.0 + ring * 9.0), y * 0.099 + sin(az * 17.0) * 0.15);
            }

            float3 mountain(float az, float y, float h, float ring)
            {
                float2 bedding = strataUV(az, y, ring);
                float t = clamp(y / max(0.03, h), 0.025, 0.978);
                float2 radial = float2(sin(az), cos(az));
                float2 faceCoord = radial * 149.0 + float2(y * 1.37, y * 0.49);
                float2 erode = float2(rockNoise(faceCoord + 5.213), rockNoise(faceCoord * 1.31));
                float2 rng = float2(ring * 0.25, ring > 1.0 ? 0.5 : 0.25);
                float2 uv = float2(az * 0.15915494309 + 0.5, 1.0 - (rng.x + rng.y * t)) + (erode - 0.5) * float2(0.00076, 0.0047);
                uv.x = frac(uv.x);
                float3 detail = pow(max(0.0001, SAMPLE_TEXTURE2D_LOD(_Relief, sampler_Relief, uv, 0.0).rgb), 0.455);
                float strata = SAMPLE_TEXTURE2D_LOD(_CragStone, sampler_CragStone, bedding + erode * 0.071, 0.0).g;
                float chips = rockNoise(radial * 957.0 + float2(y * 4.6, y * 1.8) + erode);

                float u = az * 0.15915494309 + 0.5;
                float run = u + 0.007 * (1.0 - t) * sin(az * 21.0 + ring) + 0.00057 * (erode.x - 0.5);
                float fold = spur(run, 171.0, ring + 6.0) + 0.43 * spur(run, 461.0, ring + 13.0);
                float rib = 1.0 - smoothstep(0.012, 0.16, abs(fold));
                float facet = smoothstep(-0.08, 0.08, fold * sign(sin(az + 0.17453)));
                float ledge = smoothstep(0.35, 0.71, strata + 0.24 * chips);
                float grain = clamp(0.64 * sqrt(max(0.0, strata)) + 0.42 * chips, 0.0, 1.0);
                float snow = smoothstep(0.37, 0.79, detail.r + 0.43 * (grain - 0.47) + 0.19 * rib + 0.16 * (ledge - 0.5) - 0.29 * abs(fold));
                float fine = 0.18 + abs(erode.y - 0.5) * 0.77 + 0.22 * rockNoise(faceCoord * 3.21);
                float slope = clamp(0.42 + (0.5 - detail.g) * sign(sin(az + 0.17453)) * 1.55 + 0.14 * (grain - 0.36), 0.0, 1.0);
                float summit = smoothstep(0.49, 0.98, t + 0.047 * fine);
                float sc = (0.72 + 0.59 * grain) * (0.74 + 0.4 * facet + 0.24 * rib);
                float shade = (0.135 + 0.83 * detail.b + 0.34 * slope + 0.19 * fine) * sc;
                float onset = 0.58 * slope + 0.25 * summit + 0.17 * detail.b;
                float gold = (0.28 + 0.83 * snow) * (0.59 + 0.31 * detail.b + 0.26 * fine) * sc;
                float3 crag = float3(0.105, 0.175, 0.327) * lerp(float3(0.16, 0.193, 0.25), float3(1.0, 1.0, 1.0), snow) * shade;
                crag += float3(0.767, 0.285, 0.092) * smoothstep(0.51, 0.865, onset + 0.13) * gold;
                float rim = exp2(-max(0.0, 1.0 - y / max(0.03, h)) * 67.0);
                crag += float3(0.79, 0.49, 0.27) * rim * (0.16 + 0.45 * slope + 0.22 * ledge);
                float a = abs(az + 0.17453);
                float closeSun = exp2(-min(a, 2.0 * PI_N - a) * 4.1);
                float centre = 1.0 - smoothstep(0.052, 0.226, abs(az));
                float haze = clamp(0.026 + 0.113 * ring + 0.29 * (1.0 - t) + 0.23 * centre + 0.16 * closeSun, 0.06, 0.91);
                float3 veil = float3(0.176, 0.245, 0.39) + float3(1.0, 0.377, 0.127) * 0.64 * closeSun;
                return lerp(crag, veil, haze);
            }

            float4 panoramaAt(float2 st)
            {
                float a = (st.x - 0.5) * arc;
                float angle = a - stretch * clamp(a / (1.0 + stretch), -valley, valley);
                float2 dir = float2(sin(angle), -cos(angle));
                float slope = slopeRange.x + st.y * slopeRange.y;
                float4 acc = float4(0.0, 0.0, 0.0, 0.0);

                [unroll]
                for (int i = 0; i < 3; i++)
                {
                    float ring = (float)i;
                    float radius = i == 0 ? 46.0 : (i == 1 ? 90.0 : 180.0);
                    float2 hit = ringHit(house.xz, dir, radius);
                    float h = profileHeight(ring, hit.x);
                    float weight = smoothstep(0.026, 0.098, abs(angle + 0.17453)) * smoothstep(0.022, 0.085, h / radius);
                    h += radius * 0.021 * weight * arete(hit.x * 0.15915494309 + 0.5, ring);
                    float y = house.y + hit.y * slope;
                    float px = radius * 0.00032;
                    if (y > h + px || y < -0.43) continue;
                    float cover = smoothstep(-px, px, h - y) * smoothstep(-0.43, 0.26, y);
                    float3 rgb = mountain(hit.x, y, h, ring);
                    acc += float4(rgb, 1.0) * ((1.0 - acc.a) * cover);
                    if (acc.a >= 1.0) break;
                }
                return float4(0.5 * acc.rgb, acc.a);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.st = IN.uv;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                float2 pixel = 1.0 / max(float2(1.0, 1.0), _TexSize.xy);
                float2 a = float2(0.375, 0.125) * pixel;
                float2 b = float2(-0.125, 0.375) * pixel;
                return half4(0.25 * (panoramaAt(IN.st + a) + panoramaAt(IN.st - a) + panoramaAt(IN.st + b) + panoramaAt(IN.st - b)));
            }
            ENDHLSL
        }
    }
}
