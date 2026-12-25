Shader "Lumina/CinemaFloor"
{
    Properties
    {
        _Clock ("Clock", Float) = 0
        _Gain ("Gain", Float) = 1
        _FocusAngle ("Hovered Poster Angle (rad)", Float) = 0
        _FocusStrength ("Hovered Poster Strength", Range(0, 1)) = 0
    }
    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaCinemaFloor"
            Cull Off
            ZWrite On

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Clock;
                float _Gain;
                float _FocusAngle;
                float _FocusStrength;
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

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 wp = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = wp;
                OUT.positionCS = TransformWorldToHClip(wp);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                // Convert Unity LH world XZ back to StageRoot RH (z_rh = -z_u, SEAT_Z_RH = 4.2)
                float2 q = float2(IN.posWS.x, -IN.posWS.z);
                float2 fromSeat = q - float2(0.0, 4.2);
                float rSeat = length(fromSeat);
                float angle = atan2(fromSeat.x, -fromSeat.y);

                // Deep mirror-black obsidian marble base (ported from cinema-hall.js)
                float vein = sin(q.x * 1.5 + sin(q.y * 1.2) * 0.85) * cos(q.y * 1.3 - q.x * 0.7);
                float3 col = float3(0.0022, 0.0032, 0.0068) + float3(0.0012, 0.0016, 0.0028) * (0.5 + 0.5 * vein);

                // Midnight sanctuary carpet runner with soft glowing champagne trim
                float aisleMask = smoothstep(4.8, 4.1, q.y) * smoothstep(1.35, 2.05, q.y);
                float aisleIn = smoothstep(0.92, 0.72, abs(q.x)) * aisleMask;
                float aisleTrim = exp(-pow((abs(q.x) - 0.82) * 26.0, 2.0)) * aisleMask;
                col = lerp(col, float3(0.0065, 0.0085, 0.0175), aisleIn * 0.85);
                col += float3(0.095, 0.064, 0.026) * aisleTrim;

                // Soft luminous screen-bounce reflection pool along the curved gallery arc (r = 2.34m)
                float forwardMask = smoothstep(0.42, -0.32, fromSeat.y / max(rSeat, 0.001));
                float arcPool = exp(-pow((rSeat - 2.34) * 1.10, 2.0)) * forwardMask;
                col += float3(0.044, 0.029, 0.014) * arcPool;

                // Curved stage edge reflection ring
                float galleryRim = exp(-pow((rSeat - 2.59) * 9.5, 2.0)) * forwardMask * smoothstep(0.75, 0.35, abs(angle));
                col += float3(0.075, 0.050, 0.022) * galleryRim;

                // Dynamic warm reflection gliding beneath whichever poster is hovered
                float focusSpot = exp(-pow((angle - _FocusAngle) * 3.2, 2.0)) * exp(-pow((rSeat - 2.34) * 1.20, 2.0)) * _FocusStrength;
                col += float3(0.18, 0.115, 0.045) * focusSpot;

                // Subtle warm bounce at wing pilasters (r = 4.95 m)
                float wingGlow = exp(-pow((rSeat - 4.95) * 1.5, 2.0)) * smoothstep(0.55, 0.85, abs(angle)) * forwardMask;
                col += float3(0.040, 0.026, 0.010) * wingGlow;

                float fade = 1.0 - smoothstep(5.5, 13.5, rSeat);
                col = lerp(float3(0.0052, 0.0070, 0.0140), col, fade);

                return half4(col * _Gain, 1.0);
            }
            ENDHLSL
        }
    }
}
