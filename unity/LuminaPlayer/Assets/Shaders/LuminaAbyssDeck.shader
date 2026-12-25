Shader "Lumina/AbyssDeck"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _Impact ("Pulse Impact", Float) = 0.0
        _TidePulse ("Tide Ring Pulse", Float) = 0.0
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
                float _TidePulse;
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
            float SegmentDist(float2 p, float2 a, float2 b)
            {
                float2 v = b - a;
                float2 q = p - a - v * saturate(dot(p - a, v) / max(1e-6, dot(v, v)));
                return length(q);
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
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/abyssal-aurora.js engraved brass star chart in fractured volcanic glass
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float2 x = p.xz;
                float a = atan2(x.x, -x.y);
                float r = length(x);
                float cell = (Hatch(a / LUMINA_TAU * 12.0) - 0.5) * LUMINA_TAU / 12.0;
                float rim = r * cos(cell);

                float3 ray = reflect(normalize(p - eye), float3(0.0, 1.0, 0.0));
                float2 tex = x * float2(1.26, 5.0);
                float noise = Stone(tex * 3.22) + 0.24 * Stone(tex * 28.0);
                float fres = pow(1.0 - abs(ray.y), 3.0);

                float3 c = lerp(float3(0.004, 0.010, 0.022), float3(0.016, 0.028, 0.044), 0.32 + noise * 0.57);
                c += float3(0.008, 0.016, 0.022) * Bell(r, 0.96);

                float3 mint = float3(0.095, 0.88, 0.65);
                float3 arctic = float3(0.145, 0.48, 0.86);
                float3 gilt = float3(0.76, 0.38, 0.13);

                // Fractured volcanic glass mineral veins
                float2 q = x * 4.14;
                float2 shatter = float2(Stone(q * 1.27), Stone(q * 2.0 - 9.0)) - 0.5;
                float vein = Stone(q * 0.6 + shatter * 0.24);
                c += float3(0.022, 0.046, 0.056) * Bell(vein - 0.49, 0.018);

                // Reflected emerald/arctic beam from far altar at z=-7.15
                float hit = (-7.15 - p.z) / min(ray.z, -0.04);
                float beam = p.x + ray.x * hit + (noise - 0.62) * 0.42;
                float curved = abs(beam) + 0.14 * noise;
                float3 veil = lerp(mint, arctic, 0.38 + 0.29 * noise);
                float shaft = Bell(curved, 0.79) * 0.11 + Bell(curved, 2.74) * 0.036;
                c += veil * (0.055 + 0.78 * fres) * shaft * step(ray.z, -0.07);
                c += float3(0.018, 0.055, 0.072) * fres * (0.72 + 0.28 * noise);

                // 12-sector engraved brass star constellations
                float sector = floor(a * 12.0 / LUMINA_TAU);
                float v = (frac(a * 12.0 / LUMINA_TAU) - 0.5) * LUMINA_TAU / 12.0;
                float2 m = r * float2(sin(v), cos(v));
                float2 b = float2(0.213 * sin(2.169 * sector), 1.75 + 0.104 * cos(sector * 9.0));
                float2 s = float2(-0.26, 1.51 + 0.055 * cos(3.0 * sector));
                float2 e = float2(0.346, 1.96 + 0.064 * sin(4.0 * sector));
                float major = length(m - b);
                float minor = min(length(m - s), length(m - e));
                float thread = min(SegmentDist(m, b, s), SegmentDist(m, b, e));
                float3 engraving = (LineAA(thread, 0.0025) * 0.35 + LineAA(major - 0.036, 0.003) * 0.85) * gilt;
                float sparkle = 0.55 + 0.28 * cos(_Clock * 0.8 + sector) + _Impact * 0.24;
                engraving += float3(0.55, 0.84, 0.96) * (LineAA(major, 0.014) + LineAA(minor, 0.010) * 0.82 + Bell(major, 0.065) * 0.18) * sparkle;

                float2 lattice = x * 14.0;
                float grit = Grain(floor(lattice));
                engraving += float3(0.15, 0.26, 0.33) * LineAA(length(frac(lattice) - 0.5), 0.047) * step(0.755, grit);
                c += engraving * smoothstep(0.82, 1.5, r);

                // 12 radial seams, concentric rings, golden outer bezel & vernier ticks
                float seam = LineAA(Hatch(a * 12.0 / LUMINA_TAU), 0.002) * step(1.13, r);
                c *= 1.0 - 0.72 * seam;
                c += LineAA(r - 1.33, 0.0035) * float3(0.08, 0.18, 0.22);
                c += gilt * (LineAA(rim - 2.121, 0.004) + LineAA(rim - 2.073, 0.005) + LineAA(rim - 2.306, 0.006)) * 0.85;
                c += 0.45 * FineTicks(a * 288.0 / LUMINA_TAU, 0.043) * step(2.145, rim) * step(rim, 2.181) * float3(0.42, 0.76, 0.88);
                float run = Bell(Hatch(a * 3.0 / LUMINA_TAU - _Clock * 0.037), 0.094);
                c += lerp(arctic, mint, 0.74) * (LineAA(rim - 2.276, 0.008) + Bell(rim - 2.276, 0.052) * 0.06) * (0.72 + run + _Impact);
                c += float3(0.10, 0.20, 0.34) * Bell(rim - 2.34, 0.024);

                // Post-release tide ring pulse
                if (_TidePulse > 0.005)
                {
                    float song = sin(3.0 * a + _Clock * 0.57 + sin(7.0 * a - _Clock * 0.43));
                    float voice = r - 0.86 - 0.12 * song - (1.0 - _TidePulse) * 1.1;
                    c += _TidePulse * (mint * 0.85 * Bell(voice, 0.06) + arctic * 0.35 * Bell(voice + 0.18, 0.09));
                }

                // Soft grounding shadow under dancer
                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c *= 1.0 - 0.38 * exp(-dot(dDancer, dDancer) * 5.0);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
