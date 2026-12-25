Shader "Lumina/TwilightSky"
{
    Properties
    {
        _Hue ("Aurora Hue", Color) = (1.0, 0.61, 0.19, 1.0)
        _Intensity ("Intensity", Float) = 1.0
        _Alpha ("Alpha", Range(0, 1)) = 1.0
        _ScoreTime ("Score Time", Float) = 0.0
        _HdrTex ("Stage HDR Panorama", 2D) = "black" {}
        _HdrMix ("HDR Blend", Range(0, 1)) = 0.0
        _HdrExposure ("HDR Exposure", Float) = 0.85
    }
    SubShader
    {
        Tags
        {
            "RenderPipeline" = "UniversalPipeline"
            "Queue" = "Background"
            "RenderType" = "Background"
            "PreviewType" = "Skybox"
        }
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

            TEXTURE2D(_HdrTex);
            SAMPLER(sampler_HdrTex);

            float4 _Hue;
            float _Intensity;
            float _Alpha;
            float _ScoreTime;
            float _HdrMix;
            float _HdrExposure;

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 bearing : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float RandomCell(float3 cell)
            {
                return frac(sin(dot(cell, float3(149.55, 26.88, 81.7))) * 4771.433);
            }

            Varyings vert(Attributes input)
            {
                Varyings output;
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
                output.bearing = input.positionOS.xyz;
                float3 worldPos = TransformObjectToWorld(input.positionOS.xyz);
                output.positionCS = TransformWorldToHClip(worldPos);
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float3 d = normalize(input.bearing);

                // Ported from ar/xr/premiere/spectacle.js twilight shader
                float3 ink = float3(0.0025, 0.0045, 0.012);
                float t = _ScoreTime * 0.041;
                float band = d.y + 0.13 * sin(3.0 * d.x + t) + 0.19;
                ink += float3(0.006, 0.025, 0.055) * exp(-abs(band) * 11.0);

                float3 cell = d * 63.0;
                float3 cellId = floor(cell);
                float seed = RandomCell(cellId);
                float3 shift = float3(seed, RandomCell(cellId + 137.0), RandomCell(cellId - 13.0));
                float sparkle = 1.0 - smoothstep(0.0, 0.152, length(frac(cell) - (0.16 + 0.68 * shift)));
                float power = sparkle * step(0.37, seed) * (0.65 + 0.35 * sin(2.0 * _ScoreTime + 19.0 * seed));
                ink += lerp(float3(0.33, 0.65, 0.98), _Hue.rgb, seed) * power;

                float filaments = 0.0;
                [unroll]
                for (int i = 0; i < 5; i++)
                {
                    float q = (float)i;
                    float a = 0.09 * q + t;
                    float stratum = band + 0.064 * sin((d.x + 0.34) * 5.0 + a) + 0.06 * q - 0.14;
                    float x = abs(stratum);
                    filaments += exp(-x * 237.0) * 0.014 + exp(-x * 1390.0) * 0.074;
                }
                ink += _Hue.rgb * filaments * (0.2 + 0.8 * abs(d.x));
                float3 twilightCol = ink * _Intensity;

                if (_HdrMix > 0.001)
                {
                    // StageRoot RH (+Z audience, -Z upstage) maps to Unity LH (-Z audience, +Z upstage).
                    // Negate Z so HDR equirectangular longitude aligns 1:1 with the 180-deg rotated stage.glb.
                    float u = atan2(d.x, d.z) * (0.5 / PI) + 0.5;
                    float v = asin(clamp(d.y, -1.0, 1.0)) * (1.0 / PI) + 0.5;
                    float3 hdr = SAMPLE_TEXTURE2D(_HdrTex, sampler_HdrTex, float2(u, v)).rgb * _HdrExposure;
                    // Soft ACES filmic roll-off so HDR panorama sits comfortably in SDR
                    hdr = saturate(hdr * (2.51 * hdr + 0.03) / (hdr * (2.43 * hdr + 0.59) + 0.14));
                    float3 col = lerp(hdr, twilightCol, _Alpha * (1.0 - _HdrMix));
                    return half4(col, 1.0);
                }

                return half4(twilightCol, 1.0);
            }
            ENDHLSL
        }
    }
}
