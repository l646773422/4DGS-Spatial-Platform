Shader "Lumina/PrismWall"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _Impact ("Pulse Impact", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry+1" }
        Pass
        {
            Cull Off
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
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv         : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float2 panel      : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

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
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.panel = IN.uv;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/prism-nova.js LED silk filament video wall
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float a = atan2(p.x, -p.z);
                float y = p.y;
                float focus = smoothstep(0.14, 0.65, abs(a));
                float t = _Clock * 0.19;
                float w = cos(a * 4.0 - t) * 0.56 + sin(a * 7.0 + t * 0.8) * 0.24;
                float track = 1.94 + sin(a * 3.0 + t * 0.86) * 0.63 + sin(a * 9.0 - t * 1.55) * 0.137 + w;
                float q = y - track;

                float3 light = lerp(IRIS, FROST, smoothstep(-0.31, 1.0, cos(5.0 * a - t)));
                float3 c = float3(0.003, 0.005, 0.015) * (0.55 + 0.45 * focus);
                c += light * Peak(q, 0.89) * 0.065;
                c += ORCHID * Peak(q + 0.54, 0.69) * 0.038;
                c += FROST * Peak(q - 0.58, 0.33) * 0.022;
                c += Peak(q, 0.042) * light * 0.22;

                float3 accent = lerp(FROST, ORCHID, 0.5 + 0.5 * sin(6.0 * a + 0.4 * _Clock));
                float pulse = Peak(Cells(a * 0.8 - _Clock * 0.086), 0.077);
                [unroll]
                for (int i = -3; i <= 3; i++)
                {
                    float j = (float)i;
                    float d = q - j * (0.041 + 0.049 * cos(7.0 * a + t + j * 0.2)) - 0.0053 * j * j * j;
                    float vig = 1.0 / (1.0 + abs(j) * 0.65);
                    c += accent * Ink(d, 0.008) * vig * (0.36 + 0.42 * pulse) * (0.12 + 0.88 * focus);
                }

                float2 coord = float2(a * 24.0, y * 2.71 - _Clock * 0.067);
                float2 key = floor(coord);
                float h = Hash21(key);
                float2 delta = frac(coord) - (0.2 + 0.6 * float2(Hash21(key + 5.0), Hash21(key + 9.0)));
                float twinkle = smoothstep(0.62, 0.95, h) * (0.68 + 0.32 * cos(_Clock * 1.3 + h * 124.0));
                c += twinkle * (0.20 + 0.80 * focus) * lerp(FROST, AMBER, step(0.93, h)) * Peak(length(delta), 0.028);

                c *= 0.92 + 0.18 * _Impact;
                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
