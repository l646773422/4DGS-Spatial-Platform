Shader "Lumina/PrismWell"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _Impact ("Pulse Impact", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry+2" }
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
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 localPos   : TEXCOORD0;
                float3 posWS      : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 q)
            {
                float3 r = frac(q.xyx * float3(0.1092, 0.1055, 0.0973));
                r += dot(r, r.yzx + 21.52);
                return frac((r.x + r.y) * r.z);
            }
            float Dust(float2 p, float seed, float clock)
            {
                float2 f = floor(p);
                float h = Hash21(f + seed);
                float2 q = frac(p) - (0.16 + 0.68 * float2(Hash21(f + 1.0), Hash21(f + 7.0)));
                float size = 0.018 + 0.022 * h;
                float d = length(q);
                float w = max(0.018, length(fwidth(p)));
                return step(0.66, h) * (1.0 - smoothstep(size, size + w, d)) * min(1.0, size / w) * (0.74 + 0.26 * sin(h * 568.0 + clock * 1.3));
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.localPos = IN.positionOS.xyz;
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/nova-gate.js concave cosmic nebula portal well
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dir = normalize(IN.posWS - GetCameraPositionWS());
                float2 uv = IN.localPos.xy / 2.238;
                float2 sampleAt = uv + dir.xy * 0.41;
                float r = length(uv);
                float a = atan2(uv.y, uv.x);
                float t = _Clock * 0.082;

                float3 pastel = lerp(float3(0.82, 0.22, 0.52), float3(0.10, 0.42, 1.0), 0.44 + 0.45 * cos(a + t));
                float3 c = float3(0.0025, 0.003, 0.014);
                float glow = exp2((r - 1.0) * 5.2);
                float strand = 0.43 + 0.23 * sin(a * 6.0 + t * 5.0 - r * 7.0) + 0.34 * cos(a * 3.0 - t * 7.0 + r * 16.0);
                c += glow * (0.34 + 0.18 * strand) * pastel;
                float band = pow(abs(sin(a * 2.5 + t + 0.44 * r)), 12.0);
                c += pastel * band * glow * 0.30;

                // Parallax cosmic dust inside portal
                c += float3(0.20, 0.32, 0.50) * Dust(sampleAt * 48.0, 1.0, _Clock);
                c += float3(0.85, 0.58, 0.38) * Dust((uv + dir.xy * 0.22) * 18.0, 4.0, _Clock);

                float fringe = exp2(-pow((r - 0.986) * 48.0, 2.0));
                c += pastel * (0.45 + _Impact * 0.35) * fringe;

                float horizon = length(sampleAt - float2(0.22, -1.23));
                c += float3(0.06, 0.09, 0.24) * exp2(-abs(horizon - 0.94) * 9.0) * min(1.0, r * 1.3);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
