Shader "Lumina/ObservatoryDeck"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _Impact ("Pulse Impact", Float) = 0.0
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
                float _Impact;
                float4 _ContactBody;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float LUMINA_TAU = 6.28318530718;

            float Hatch(float x) { return abs(frac(x + 0.5) - 0.5); }
            float Bell(float d, float w) { d /= w; return exp2(-d * d); }
            float LineAA(float d, float w)
            {
                float px = max(0.0001, fwidth(d));
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, w * 1.9 / px);
            }
            float FineTicks(float phase, float w)
            {
                float contrast = 1.0 - smoothstep(0.24, 0.5, fwidth(phase));
                return lerp(2.0 * w, LineAA(Hatch(phase), w), contrast);
            }
            float Grain(float2 x)
            {
                float3 v = frac(x.xyx * float3(0.1031, 0.103, 0.0973));
                v += dot(v, v.yzx + 33.33);
                return frac((v.x + v.y) * v.z);
            }
            float Stone(float2 p)
            {
                float2 v = floor(p);
                float2 q = frac(p);
                q = q * q * (3.0 - 2.0 * q);
                return lerp(lerp(Grain(v), Grain(v + float2(1, 0)), q.x),
                            lerp(Grain(v + float2(0, 1)), Grain(v + 1.0), q.x), q.y);
            }
            float2 Turn2(float2 x, float a)
            {
                float s = sin(a), c = cos(a);
                return float2(c * x.x - s * x.y, s * x.x + c * x.y);
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/cyber-observatory.js crystal planisphere & brass chapter ring
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float2 x = p.xz;
                float r = length(x);
                float a = atan2(x.x, -x.y) / LUMINA_TAU;
                float3 ray = normalize(p - eye);
                float2 q = x + ray.xz * 0.045;
                float fres = pow(1.0 - abs(ray.y), 3.0);

                float2 chart = Turn2(q, _Clock * 0.013);
                float2 uv = chart * 7.94;
                float2 cell = floor(uv);
                float spark = Grain(cell);
                float2 origin = float2(Grain(cell + 5.5), Grain(cell - 4.3)) * 0.63 + 0.185;
                float core = length(frac(uv) - origin) / 7.94;
                float stars = LineAA(core, 0.0027 + 0.006 * pow(spark, 16.0));
                float haze = Stone(q * float2(2.74, 5.93));
                float milky = Bell(q.y + 0.54 * q.x - 0.32 + haze * 0.42, 0.44);

                float3 bronze = float3(0.98, 0.48, 0.16);
                float3 chalk  = float3(0.56, 0.85, 1.0);
                float3 blue   = float3(0.06, 0.42, 0.74);

                float3 baseCol = float3(0.010, 0.020, 0.036) + float3(0.008, 0.026, 0.056) * milky * (0.41 + 0.59 * haze);
                baseCol += stars * lerp(chalk, bronze, step(0.943, spark)) * (0.07 + 0.52 * pow(spark, 3.0));
                baseCol += 0.11 * Bell(core, 0.022) * step(0.943, spark) * blue;

                // Celestial meridian/latitude grid
                float2 globe = chart + float2(-0.127, 0.381);
                float grid = length(globe);
                float axis = atan2(globe.x, globe.y) / LUMINA_TAU;
                float meridian = LineAA(Hatch(axis * 18.0) * grid, 0.0045);
                float latitude = LineAA(Hatch(atan(grid * 0.9) * 7.7), 0.0065);
                baseCol += float3(0.028, 0.082, 0.128) * max(meridian, latitude);

                // 3 rotating elliptical planetary orbits with glowing comet heads
                [unroll]
                for (int j = 0; j < 3; j++)
                {
                    float fi = (float)j;
                    float2 ell = Turn2(chart, 0.89 * fi + 0.35) + float2(0.177 * fi, -0.134);
                    ell.x *= 1.35 + 0.29 * fi;
                    float orbit = length(ell) - 1.13 - 0.375 * fi;
                    float stroke = LineAA(orbit, 0.003);
                    float path = atan2(ell.x, -ell.y) / LUMINA_TAU;
                    float tail = frac(0.15 * fi + _Clock * (0.031 - 0.005 * fi) - path);
                    float head = min(tail, 1.0 - tail);
                    float3 tint = lerp(blue, bronze, 0.237 * fi * fi);
                    baseCol += stroke * tint * (0.14 + 0.52 * exp(-tail * 28.0));
                    baseCol += tint * Bell(orbit, 0.019) * Bell(head, 0.003) * (0.95 + 0.25 * _Impact);
                }

                // Engraved outer brass chapter ring + fine vernier ticks + sweeping clock hand
                float major = LineAA(Hatch(a * 24.0), 0.012) * smoothstep(2.171, 2.18, r);
                float minor = LineAA(Hatch(a * 120.0), 0.033) * smoothstep(2.205, 2.213, r);
                float fine  = FineTicks(a * 720.0, 0.113) * smoothstep(2.245, 2.252, r);
                float dial  = max(major, max(minor * 0.65, fine * 0.72)) * step(r, 2.295);

                float3 enamel = float3(0.018, 0.032, 0.052);
                float3 c = lerp(baseCol, enamel, smoothstep(1.862, 1.878, r));
                c += chalk * (0.12 * LineAA(r - 2.17, 0.003));
                c += bronze * (dial * 1.1 + 0.72 * LineAA(r - 2.29, 0.005) + 0.58 * LineAA(r - 1.983, 0.006));
                c += 0.82 * chalk * LineAA(r - 1.88, 0.004);
                c += 0.48 * blue * FineTicks(a * 240.0, 0.09) * step(1.91, r) * step(r, 1.946);

                float clockHand = Hatch(a + _Clock / 60.0);
                float handHead = Bell(clockHand, 0.0035);
                float sweep = exp(-frac(a + _Clock / 60.0) * 52.0);
                c += bronze * ((0.60 + _Impact) * LineAA(r - 2.314, 0.010) + 0.26 * Bell(r - 2.314, 0.044)) * (0.55 + 1.8 * sweep);
                c += float3(1.0, 0.30, 0.06) * handHead * smoothstep(1.665, 1.94, r);
                c += float3(0.08, 0.128, 0.175) * fres * (0.48 + 0.18 * Stone(x * 6.0) + 0.27 * Bell(ray.x + 0.36, 0.22));

                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c *= 1.0 - 0.36 * exp(-dot(dDancer, dDancer) * 5.0);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
