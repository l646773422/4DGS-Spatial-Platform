Shader "Lumina/CinemaDome"
{
    Properties
    {
        _Clock ("Clock", Float) = 0
        _Gain ("Gain", Float) = 1
    }
    SubShader
    {
        Tags { "RenderType"="Background" "Queue"="Background" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaCinemaDome"
            Cull Front
            ZWrite Off

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Clock;
                float _Gain;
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

            float Hash21(float2 p)
            {
                p = frac(p * float2(123.34, 456.21));
                p += dot(p, p + 45.32);
                return frac(p.x * p.y);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.dirOS = normalize(IN.positionOS.xyz);
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 d = normalize(IN.dirOS);
                float y = saturate(d.y);

                // Deep velvety obsidian-indigo auditorium vault (ported from cinema-hall.js)
                float3 zenith  = float3(0.0012, 0.0024, 0.0068);
                float3 mid     = float3(0.0036, 0.0064, 0.0165);
                float3 horizon = float3(0.0095, 0.0128, 0.0245);
                float3 col = lerp(horizon, mid, smoothstep(0.0, 0.28, y));
                col = lerp(col, zenith, smoothstep(0.22, 0.82, y));

                // Warm champagne sanctuary glow behind the panoramic gallery (+Z in Unity LH)
                float screenGlow = pow(max(0.0, d.z), 2.8) * exp(-pow((d.y - 0.08) * 3.8, 2.0));
                col += float3(0.062, 0.038, 0.016) * screenGlow;

                // Subtle deep aurora silk band arching high overhead
                float az = atan2(d.x, d.z);
                float veil = sin(az * 1.8 + d.y * 2.8 + _Clock * 0.05) * cos(az * 1.2 - d.y * 2.1);
                float band = exp(-pow((d.y - 0.48 - 0.08 * sin(az * 1.5)) * 4.8, 2.0));
                col += lerp(float3(0.006, 0.014, 0.032), float3(0.022, 0.012, 0.028), 0.5 + 0.5 * veil) * band;

                // Delicate twinkling pinpoint stars, softly masked behind marquee cone
                float uiMask = 1.0 - 0.85 * exp(-pow(az * 2.8, 2.0)) * exp(-pow((y - 0.24) * 4.5, 2.0));
                if (y > 0.12)
                {
                    float2 suv = float2(az * 92.0, asin(y) * 92.0);
                    float2 cell = floor(suv);
                    float2 f = frac(suv) - 0.5;
                    float r = Hash21(cell);
                    if (r > 0.945)
                    {
                        float2 off = (float2(Hash21(cell + 11.3), Hash21(cell + 27.7)) - 0.5) * 0.46;
                        float dist = length(f - off);
                        float star = exp(-dist * dist * 260.0) * smoothstep(0.12, 0.36, y) * uiMask;
                        float twinkle = 0.78 + 0.22 * sin(_Clock * (0.9 + r * 1.8) + r * 60.0);
                        float3 starCol = lerp(float3(0.68, 0.82, 1.0), float3(1.0, 0.88, 0.66), frac(r * 31.7));
                        col += starCol * star * twinkle * 0.80;
                    }
                }

                return half4(col * _Gain, 1.0);
            }
            ENDHLSL
        }
    }
}
