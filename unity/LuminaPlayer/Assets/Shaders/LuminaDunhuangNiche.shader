Shader "Lumina/DunhuangNiche"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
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
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float3 normalWS   : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                float3 v = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                v += dot(v, v.yzx + 33.33);
                return frac((v.x + v.y) * v.z);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float SoftLine(float d, float w)
            {
                float px = max(0.001, fwidth(d));
                return 1.0 - smoothstep(w, w + px * 1.5, abs(d));
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.normalWS = TransformObjectToWorldNormal(IN.normalOS);
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // Ported 1:1 from Web grotto-surfaces.js `niche`:
            // Luminous parchment-gold circular sanctuary mandorla + scalloped sun-rays + mineral emerald-teal alcove surround
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float2 q = float2(p.x, p.y - 1.61);
                float r = length(q);
                float a = atan2(q.x, q.y);

                float plaster = Noise2(q * 3.8) * 0.65 + Noise2(q * 11.5) * 0.35;
                float fineDust = Noise2(q * 24.0);
                float feather = sin(32.0 * a + r * 7.0);
                float rays = SoftLine(r - 1.30 + 0.14 * feather, 0.019) + SoftLine(r - 1.289, 0.010);
                float field = smoothstep(1.335, 1.405, r);
                float halo = length(q - float2(0.0, 0.599));

                // Warm pale parchment-cream center -> vermilion-ochre rim -> mineral emerald-teal outer alcove wall
                float3 parchment = float3(0.68, 0.50, 0.29);
                float3 vermilion = float3(0.36, 0.11, 0.055);
                float3 emerald   = float3(0.065, 0.24, 0.20);
                float3 innerHalo = float3(0.76, 0.58, 0.35);

                float3 tint = lerp(parchment, vermilion, field);
                tint = lerp(tint, emerald, smoothstep(1.66, 1.73, r));
                tint = lerp(tint, innerHalo, 0.62 * (1.0 - smoothstep(0.54, 0.68, halo)));

                // Subtle radial plaster brush rays inside the sanctuary disc
                float sunRays = 0.04 * sin(24.0 * a) * (1.0 - field);
                tint *= 0.84 + 0.24 * plaster + 0.08 * fineDust + 0.14 * saturate(rays) + 0.035 * feather + sunRays;

                // Soft cave sunbeam & candlelight illumination hitting the central niche
                float sunWindow = 0.72 + 0.62 * exp(-dot(q * float2(0.55, 0.45), q * float2(0.55, 0.45)));
                float3 c = tint * float3(1.12, 0.96, 0.76) * sunWindow;

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
