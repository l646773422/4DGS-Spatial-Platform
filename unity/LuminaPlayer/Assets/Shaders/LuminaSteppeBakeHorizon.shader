Shader "Lumina/SteppeBakeHorizon"
{
    Properties
    {
        _Altai ("Altai Panorama", 2D) = "black" {}
        _Aerial ("Aerial Pasture", 2D) = "black" {}
        _Skyline ("Skyline Rings", 2D) = "black" {}
        _Sun ("Sun Dir RH", Vector) = (-0.5063, 0.4695, -0.7235, 0)
        _TexSize ("Output Size", Vector) = (2048, 384, 0, 0)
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

            TEXTURE2D(_Altai);   SAMPLER(sampler_Altai);
            TEXTURE2D(_Aerial);  SAMPLER(sampler_Aerial);
            TEXTURE2D(_Skyline); SAMPLER(sampler_Skyline);

            CBUFFER_START(UnityPerMaterial)
                float4 _Sun;
                float4 _TexSize;
            CBUFFER_END

            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; };
            struct Varyings   { float4 positionCS : SV_POSITION; float2 st : TEXCOORD0; };

            static const float PI_N = 3.14159265359;
            static const float campCentre = -0.525;
            static const float campWidth = 0.237;
            static const float extra = 2.8;
            static const float arc = 2.0 * 3.14159265359 + 2.0 * 0.237 * 2.8;

            float GlslMod(float x, float y) { return x - y * floor(x / y); }
            float2 GlslMod2(float2 x, float y) { return x - y * floor(x / y); }
            float bell(float x) { return exp2(-x * x); }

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
            float profileHeight(float ring, float az)
            {
                float u = frac(az * 0.15915494309 + 0.5);
                return SAMPLE_TEXTURE2D_LOD(_Skyline, sampler_Skyline, float2(u, (ring + 0.5) * 0.25), 0.0).r;
            }
            float4 layerCol(float4 c, float3 colour, float coverage)
            {
                return lerp(c, float4(colour, 1.0), coverage);
            }
            float3 pasture(float2 spot, float high, float depth)
            {
                float field = SAMPLE_TEXTURE2D_LOD(_Aerial, sampler_Aerial, spot * 0.035, 1.8).g;
                float swath = rockNoise(spot * float2(0.064, 0.125) + field);
                float dry = smoothstep(0.26, 0.92, 0.61 * swath + 0.46 * field + 0.26 * high);
                float3 hue = lerp(float3(0.062, 0.104, 0.049), float3(0.244, 0.228, 0.103), dry);
                hue *= 0.72 + 0.27 * high + 0.29 * rockNoise(spot * 0.48 + high * float2(2.6, 8.0)) + 0.12 * rockNoise(spot * 3.0);
                return lerp(hue, float3(0.353, 0.446, 0.48), clamp(depth * 0.0033 + 0.07 - 0.07 * high, 0.0, 0.79));
            }
            float4 hill(float4 c, float2 dir, float az, float slope, float radius, float row)
            {
                float h = profileHeight(row, az) + 0.065 * (0.65 + profileHeight(3.0, az));
                float y = radius * slope, edge = max(0.04, 0.00085 * radius);
                if (y > h + edge) return c;
                float high = clamp((y + 1.0) / max(0.1, h + 1.0), 0.0, 1.0);
                float2 spot = dir * radius * (0.57 + 0.43 * high);
                float3 field = pasture(spot, high, radius);
                return layerCol(c, field, 1.0 - smoothstep(-edge, edge, y - h));
            }
            float campHeight(float az)
            {
                return 1.44 + 2.7 * bell((az + 0.52) / 0.24) + 0.25 * sin(az * 16.0) + 0.15 * sin(az * 34.0);
            }
            float4 ger(float4 c, float3 d, float angle, float radius, float seed)
            {
                float3 sun = _Sun.xyz;
                float3 floorAt = float3(76.0 * sin(angle), campHeight(angle) - 0.13, -76.0 * cos(angle));
                float2 ahead = normalize(floorAt.xz), right = float2(-ahead.y, ahead.x);
                float t = 76.0 / max(0.01, dot(ahead, d.xz));
                float3 q = d * t - floorAt;
                float x = dot(q.xz, right) / radius, y = q.y / radius;
                if (abs(x - 0.43) > 5.48 || y < -0.31 || y > 2.65) return c;
                float aa = max(0.013, t * 0.00068 / radius);
                float smokeHeight = y - 0.85;
                float phase = seed;
                float smokeX = x - 0.52 * smokeHeight - 0.08 * sin(5.0 * y - phase) - 0.04 * sin(19.0 * y - 2.0 * phase);
                float swirl = rockNoise(float2(7.0 * x, smokeHeight * 4.0 - phase));
                float smoke = bell(smokeX / max(0.04, 0.047 + 0.19 * smokeHeight)) * (0.34 + 0.71 * swirl);
                smoke *= smoothstep(-0.04, 0.2, smokeHeight) * (1.0 - smoothstep(0.24, 1.8, smokeHeight));
                float plume = smoke * 0.31;
                float side = abs(x);
                float curve = sqrt(max(0.0, 1.0 - x * x));
                float skirt = 0.55 - 0.063 * curve + 0.014 * cos(4.0 * seed);
                float top = 0.55 + 0.35 * (1.0 - min(1.0, side)) - 0.027 * sin(side * 3.14);
                float chimney = max(side - 0.133, abs(y - 0.87) - 0.061);
                float baseY = -0.037 * curve;
                float dist = max(max(side - 1.0, y - top), baseY - y);
                float coverage = 1.0 - smoothstep(-aa, aa, min(chimney, dist));
                float seam = smoothstep(skirt - aa, skirt + aa, y);
                float edge = abs(y - skirt);
                float tie = 1.0 - smoothstep(0.017, 0.041, min(edge, abs(y - 0.23 + 0.039 * curve)));
                tie = max(tie, 0.69 * (1.0 - smoothstep(0.007, 0.025, abs(y - 0.071 + 0.026 * curve))));
                tie = max(tie, 0.49 * step(0.55, y) * (1.0 - smoothstep(0.004, 0.037, abs(x * 0.5 - y + 0.918))));
                float ribs = pow(max(0.0, cos(17.0 * asin(clamp(x, -1.0, 1.0)))), 19.0);
                float3 n = normalize(float3(right.x * x - ahead.x * curve, 1.76 * seam, right.y * x - ahead.y * curve));
                float key = 0.83;
                float amount = max(0.0, dot(n, sun));
                float rough = rockNoise(float2(x * 14.0, y * 44.0) + seed);
                float3 felt = lerp(float3(0.836, 0.76, 0.674), float3(0.68, 0.63, 0.521), 0.68 * step(2.0, seed)) * (0.81 + 0.26 * rough - 0.176 * ribs);
                felt *= 1.0 - 0.69 * tie;
                felt = lerp(felt, float3(0.117, 0.126, 0.124), 0.82 * (1.0 - smoothstep(0.03, 0.086, y)));
                float dx = abs(x + 0.085 + 0.38 * cos(3.13 * seed));
                float door = (1.0 - smoothstep(0.151, 0.192, dx)) * (1.0 - smoothstep(0.435, 0.477, y));
                float3 wood = lerp(float3(0.378, 0.093, 0.022), float3(0.13, 0.037, 0.019), 0.72 * step(0.0, sin(dx * 51.0)));
                felt = lerp(felt, wood, door);
                float3 border = lerp(float3(0.036, 0.075, 0.124), float3(0.261, 0.054, 0.021), step(2.0, seed));
                float trim = 1.0 - smoothstep(0.04, 0.069, abs(y - skirt + 0.046));
                float fret = abs(frac(asin(clamp(x, -1.0, 1.0)) * 5.0) - 0.5) * 0.105;
                felt = lerp(felt, border, trim * (0.82 - 0.33 * bell((y - skirt + 0.069 - fret) * 97.0)));
                felt = lerp(felt, float3(0.074, 0.131, 0.196), step(0.79, y));
                float3 tent = felt * (float3(0.237, 0.312, 0.441) + key * float3(1.0, 0.78, 0.48) * (0.43 + 1.07 * amount)) * (0.48 + 0.52 * smoothstep(0.0, 0.136, y));
                tent *= 0.69 + 0.31 * curve + 0.21 * seam;
                float2 shd = float2((x - 0.43) / 1.37, (y + 0.025) / 0.069);
                float shadowMul = 1.0 - 0.71 * bell(length(shd));
                float3 body = lerp(tent, float3(0.222, 0.311, 0.375), 0.18);
                c = layerCol(c, float3(0.768, 0.789, 0.748), plume);
                c.rgb *= shadowMul;
                return layerCol(c, body, coverage);
            }

            float4 panoramaAt(float2 st)
            {
                float3 sun = _Sun.xyz;
                float at = st.x * arc - PI_N;
                float az = at - extra * clamp((at - campCentre + campWidth) / (1.0 + extra), 0.0, 2.0 * campWidth);
                float slope = st.y < 0.5 ? st.y * 0.32 - 0.036 : 0.124 + (st.y - 0.5) * 0.78;
                float2 dir = float2(sin(az), -cos(az));
                float h = profileHeight(2.0, az) * 1.27;
                float u = az * 0.15915494309 + 0.5;
                float highland = smoothstep(21.0, 58.0, h);
                h += highland * 10.4 * arete(u, 5.0);
                float y = slope * 400.0;
                float t = clamp(y / max(0.01, h), 0.019, 0.981);
                float edge = 0.24;
                float2 uv = float2(frac(az * 0.15915494 + 0.5), 1.0 - t);
                float3 data = pow(max(0.0001, SAMPLE_TEXTURE2D_LOD(_Altai, sampler_Altai, uv, 0.0).rgb), 0.4545);
                float flow = u + 0.012 * (1.0 - t) * sin(az * 19.0) + 0.0016 * (data.r - 0.5);
                float fold = spur(flow, 147.0, 17.0) + 0.47 * spur(flow, 391.0, 29.0) + 0.21 * spur(flow, 937.0, 31.0);
                float facet = smoothstep(-0.08, 0.08, fold);
                float snow = smoothstep(0.49, 0.81, t + 0.32 * data.r - 0.1 - highland * 0.58 * abs(fold));
                float3 rock = float3(0.067, 0.121, 0.209) * (0.48 + 0.69 * data.b);
                float3 crest = rock + lerp(float3(0.305, 0.41, 0.52), float3(0.85, 0.723, 0.55), data.g) * snow;
                crest *= 1.0 + highland * (0.54 * (facet - 0.57) - 0.24 * abs(fold));
                crest += highland * float3(0.24, 0.19, 0.13) * exp2(-65.0 * (1.0 - t));
                float fog = clamp(0.69 - 0.42 * t + 0.05 * smoothstep(0.04, 0.39, dot(sun.xz, dir)), 0.24, 0.82);
                float3 peaks = lerp(crest, float3(0.242, 0.347, 0.497), fog);
                float4 c = layerCol(float4(0.0, 0.0, 0.0, 0.0), peaks, 1.0 - smoothstep(-edge, edge, y - h));
                c = hill(c, dir, az, slope, 150.0, 1.0);
                float baseH = campHeight(az), level = slope * 76.0;
                if (level < baseH + 0.08)
                {
                    float high = clamp(level / baseH, 0.0, 1.0);
                    float3 grass = pasture(dir * 76.0 * (0.31 + 0.69 * high), high, 76.0);
                    grass *= 0.85 + 0.21 * rockNoise(float2(az * 91.0, level * 4.52));
                    c = layerCol(c, grass, 1.0 - smoothstep(-0.08, 0.08, level - baseH));
                }
                if (abs(az - campCentre) < 0.4 && slope < 0.19)
                {
                    float3 d = float3(dir.x, slope, dir.y);
                    c = ger(c, d, -0.637, 2.76, 0.7);
                    c = ger(c, d, -0.409, 3.07, 3.1);
                    c = ger(c, d, -0.516, 3.62, 1.345);
                }
                c = hill(c, dir, az, slope, 46.0, 0.0);
                return float4(sqrt(max(0.0, c.rgb * (0.8 * c.a))), c.a);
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
