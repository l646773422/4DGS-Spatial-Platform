Shader "Lumina/NeonDeck"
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

            float LineAA(float d, float w)
            {
                float px = max(0.0002, fwidth(d));
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, w * 1.9 / px);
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

            // Glossy dark plum mirror floor + glowing neon magenta concentric rings + synthwave radial grid matching neon-arena.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);
                float2 x = p.xz;
                float r = length(x);
                float a = atan2(x.x, -x.y);

                float3 view = normalize(eye - p);
                float fres = pow(1.0 - saturate(view.y), 2.8);

                float3 pink = float3(1.15, 0.22, 0.78);
                float3 violet = float3(0.48, 0.12, 1.05);
                float3 hot = float3(1.55, 0.72, 1.18);

                // Glossy dark plum stage lacquer
                float3 c = float3(0.024, 0.007, 0.032) + float3(0.08, 0.015, 0.085) * exp2(-r * r * 0.22);

                // Reflected central magenta halo ring on glossy floor
                float3 ray = reflect(-view, float3(0.0, 1.0, 0.0));
                float k = (-3.6 - p.z) / min(-0.02, ray.z);
                if (k > 0.0 && ray.z < -0.05)
                {
                    float2 hp = p.xy + ray.xy * k;
                    float hr = abs(length(hp - float2(0.0, 2.35)) - 1.85);
                    c += pink * (exp2(-hr * hr * 12.0) * 0.65 + exp2(-hr * hr * 2.2) * 0.22) * (0.32 + 0.68 * fres);
                }

                // Concentric neon rings + stepped stage edge glow
                float ring1 = LineAA(r - 2.30, 0.018) + exp2(-pow((r - 2.30) / 0.10, 2.0)) * 0.55;
                float ring2 = LineAA(r - 2.95, 0.015) + exp2(-pow((r - 2.95) / 0.09, 2.0)) * 0.45;
                float ring3 = LineAA(r - 3.60, 0.015) + exp2(-pow((r - 3.60) / 0.09, 2.0)) * 0.40;
                float inner = LineAA(r - 1.72, 0.008);
                c += hot * ring1 * 0.95 + pink * (ring2 + ring3) * 0.85 + violet * inner * 0.65;

                // Outer synthwave radial grid beyond main circular dais
                if (r > 2.32)
                {
                    float radLines = LineAA(abs(frac(a * 24.0 / LUMINA_TAU + 0.5) - 0.5), 0.018);
                    float circLines = LineAA(abs(frac(r * 1.45) - 0.5), 0.025);
                    c += lerp(pink, violet, smoothstep(2.4, 7.5, r)) * (radLines * 0.55 + circLines * 0.42) * (0.65 + 0.35 * _Impact);
                }

                // Soft grounding pool under dancer
                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                c += float3(0.08, 0.16, 0.28) * exp(-dot(dDancer, dDancer) * 3.2) * 0.45;

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
