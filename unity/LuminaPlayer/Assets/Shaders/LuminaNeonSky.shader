Shader "Lumina/NeonSky"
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

            // Neon Arena curved 360-deg magenta/violet laser-grid arena wall & overhead spotlight beams matching neon-arena.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z);

                float az = atan2(d.x, -d.z);
                float el = d.y;

                // Deep dark plum-violet dome fading to black overhead roof
                float3 c = lerp(float3(0.06, 0.008, 0.065), float3(0.002, 0.001, 0.005), smoothstep(0.18, 0.58, el));
                c *= smoothstep(-0.22, 0.02, el);

                // Glowing diagonal diamond laser grid across the arena wall (el in -0.05..0.46)
                float wallMask = smoothstep(-0.08, 0.02, el) * (1.0 - smoothstep(0.36, 0.48, el));
                if (wallMask > 0.001)
                {
                    float g1 = abs(frac((az * 3.8 + el * 8.5) * 0.5 + 0.5) - 0.5);
                    float g2 = abs(frac((az * 3.8 - el * 8.5) * 0.5 + 0.5) - 0.5);
                    float diag = exp2(-g1 * g1 * 1800.0) + exp2(-g2 * g2 * 1800.0);

                    float vBar = exp2(-pow(abs(frac(az * 7.5 + 0.5) - 0.5), 2.0) * 2600.0) * 0.45;
                    float hBar = exp2(-pow(abs(frac(el * 12.0 + 0.5) - 0.5), 2.0) * 2600.0) * 0.45;
                    float stringLight = exp2(-pow((el - 0.34) / 0.012, 2.0)) * (0.45 + 0.55 * pow(max(0.0, cos(az * 36.0)), 6.0));
                    float waistGlow = exp2(-pow((el - 0.09) / 0.024, 2.0)) * (0.4 + 0.6 * pow(max(0.0, cos(az * 14.0 + _Clock * 0.8)), 8.0));

                    float3 magenta = float3(1.25, 0.14, 0.62);
                    float3 electric = float3(0.52, 0.16, 1.25);
                    c += (magenta * (diag * 0.72 + waistGlow * 0.85) + electric * (vBar + hBar) * 0.55 + float3(1.3, 0.68, 1.1) * stringLight * 0.9) * wallMask;
                }

                // Soft volumetric spotlight fans sweeping from top light rig
                if (d.z < -0.1 && el > -0.05 && el < 0.52)
                {
                    float fan = pow(max(0.0, sin(az * 9.0 + el * 3.2 + sin(_Clock * 0.7) * 0.6)), 6.0);
                    c += float3(0.92, 0.32, 0.78) * fan * 0.14 * (1.0 - smoothstep(0.32, 0.52, el));
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
