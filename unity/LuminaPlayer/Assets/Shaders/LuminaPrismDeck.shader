Shader "Lumina/PrismDeck"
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

            static const float TURN = 6.28318530718;
            static const float3 FROST  = float3(0.19, 0.66, 1.0);
            static const float3 IRIS   = float3(0.29, 0.073, 1.0);
            static const float3 ORCHID = float3(0.86, 0.127, 0.64);
            static const float3 AMBER  = float3(1.0, 0.52, 0.231);

            float Hash21(float2 p)
            {
                float3 p3 = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                p3 += dot(p3, p3.yzx + 33.33);
                return frac((p3.x + p3.y) * p3.z);
            }
            float Ink(float d, float w)
            {
                float px = max(fwidth(d), 0.0002);
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, 2.0 * w / px);
            }
            float Peak(float d, float r) { d /= r; return exp2(-d * d); }
            float Cells(float x) { return abs(frac(x + 0.5) - 0.5); }

            float3 Lacquer(float a, float y, float blur)
            {
                float t = _Clock * 0.19;
                float w = cos(a * 4.0 - t) * 0.56 + sin(a * 7.0 + t * 0.8) * 0.24;
                float h = 1.94 + sin(a * 3.0 + t * 0.86) * 0.63 + sin(a * 9.0 - t * 1.55) * 0.137 + w;
                float f = y - h;
                float focus = smoothstep(0.12, 0.61, abs(a));
                float3 light = lerp(IRIS, FROST, smoothstep(-0.31, 1.0, cos(5.0 * a - t)));
                float3 c = float3(0.002, 0.004, 0.012) * (0.55 + 0.45 * focus);
                c += light * Peak(f, 0.89 + blur) * 0.075;
                c += ORCHID * Peak(f + 0.54, 0.69 + blur) * 0.042;
                c += FROST * Peak(f - 0.58, 0.33 + blur) * 0.028;
                c += Peak(f, 0.036 + blur) * light * 0.24 / (0.78 + blur * 8.0);
                return c * (0.20 + 0.80 * focus);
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

            // 1:1 HLSL port of ar/xr/objects/stage/prism-nova.js reflective brushed lacquer deck
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float2 x = p.xz;
                float r = length(x);
                float a = atan2(x.x, -x.y);
                float3 ray = reflect(normalize(p - eye), float3(0.0, 1.0, 0.0));
                float fres = pow(1.0 - abs(ray.y), 3.0);

                float dist = dot(p.xz, ray.xz);
                float sq = max(0.0001, dot(ray.xz, ray.xz));
                float hit = (sqrt(max(0.0, dist * dist + sq * (88.36 - dot(x, x)))) - dist) / sq;
                float3 projected = p + ray * min(45.0, hit);
                float angle = atan2(projected.x, -projected.z);
                float h = projected.y;

                float3 light = Lacquer(angle, h, 0.54);
                float rib = Cells((abs(angle) - 0.325) / 0.341);
                light += float3(0.07, 0.095, 0.22) * Peak(rib, 0.042) * smoothstep(0.28, 0.39, abs(angle));
                light += FROST * Peak(abs(angle) - 1.21, 0.13) * 0.11;

                // Reflected central portal ring on the brushed dark lacquer floor!
                float3 ring = p + ray * ((-9.13 - p.z) / min(-0.01, ray.z));
                float curve = length(ring.xy - float2(0.0, 1.96)) - 2.28;
                if (ray.z < -0.08)
                {
                    light += lerp(FROST, IRIS, 0.45) * (0.48 * Peak(curve, 0.14) + 0.16 * Peak(curve, 0.38));
                    // Portal inner glow reflection
                    float wellR = length(ring.xy - float2(0.0, 1.96)) / 2.24;
                    if (wellR < 1.0)
                        light += lerp(ORCHID, FROST, 0.5 + 0.4 * ring.x / 2.24) * exp2((wellR - 1.0) * 4.5) * 0.22;
                }

                float3 c = float3(0.010, 0.014, 0.028);
                c += light * (0.22 + 0.44 * fres) * (1.0 - smoothstep(5.1, 8.2, h));
                c += float3(0.068, 0.066, 0.082) * exp2(-1.48 * r * r);
                c += float3(0.014, 0.018, 0.045) * Peak(abs(x.x) - 1.98, 0.63);
                c += float3(0.022, 0.024, 0.044) * Peak(r - 3.05, 0.11);

                // Precision inlaid azimuth scale, concentric neon rings, brass bolts & ticks
                float sector = Cells(a * 18.0 / TURN);
                float joints = Ink(sector, 0.0018) * smoothstep(1.1, 1.54, r);
                c *= 1.0 - 0.52 * joints;
                c += float3(0.09, 0.11, 0.16) * Ink(r - 2.685, 0.0035);
                c += float3(0.06, 0.08, 0.13) * Ink(r - 1.43, 0.0035);
                c += float3(0.32, 0.56, 0.85) * Ink(r - 1.459, 0.0028) * smoothstep(0.21, 0.24, Cells(6.0 * a / TURN));
                float minor = Cells(240.0 * a / TURN);
                float major = Cells(24.0 * a / TURN);
                float ticks = Ink(minor, 0.065) * step(2.848, r) * step(r, 2.882)
                            + Ink(major, 0.014) * step(2.82, r) * step(r, 2.894);
                c += ticks * float3(0.38, 0.56, 0.72);
                float bolts = Cells(a * 36.0 / TURN);
                c += float3(0.52, 0.39, 0.24) * Ink(length(float2(r - 2.70, bolts * 0.39)) - 0.014, 0.0035);
                c += float3(0.20, 0.18, 0.26) * Ink(r - 1.382, 0.0035) * step(0.3, sector);

                float flow = Peak(Cells(a * 4.0 / TURN - _Clock * 0.041), 0.073);
                c += lerp(IRIS, ORCHID, 0.55) * (Ink(r - 2.752, 0.013) * (0.85 + flow * 1.55) + Peak(r - 2.75, 0.055) * 0.075);
                c += AMBER * 0.58 * Ink(r - 3.092, 0.005) * smoothstep(0.345, 0.39, Cells(a * 12.0 / TURN));
                c += FROST * 0.03 * _Impact * Peak(r - 2.32, 0.44);

                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c *= 1.0 - 0.38 * exp(-dot(dDancer, dDancer) * 5.0);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
