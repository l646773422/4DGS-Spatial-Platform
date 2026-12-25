Shader "Lumina/FollowShaft"
{
    Properties
    {
        _Hue ("Shaft Color", Color) = (1.0, 0.61, 0.19, 1.0)
        _Intensity ("Intensity", Float) = 0.45
        _ScoreTime ("Score Time", Float) = 0.0
        _Climax ("Climax", Range(0, 1)) = 0.0
        _Overhead ("Overhead Mode", Float) = 0.0
    }
    SubShader
    {
        Tags
        {
            "RenderPipeline" = "UniversalPipeline"
            "Queue" = "Transparent-10"
            "RenderType" = "Transparent"
        }
        Pass
        {
            Blend One One
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            float4 _Hue;
            float _Intensity;
            float _ScoreTime;
            float _Climax;
            float _Overhead;

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 ray : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
                output.ray = input.uv;
                output.positionCS = TransformObjectToHClip(input.positionOS.xyz);
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float y = input.ray.y;
                float edgeMask = smoothstep(0.0, 0.16, input.ray.x) * (1.0 - smoothstep(0.84, 1.0, input.ray.x));
                float att = saturate(_Intensity) * 0.42 * edgeMask;

                if (_Overhead > 0.5)
                {
                    float x = (input.ray.x - 0.5) / max(0.055, 0.238 - 0.20 * y);
                    float cone = exp(-2.2 * x * x) * 0.45 + exp(-0.95 * x * x) * 0.16;
                    float gobo = 0.966 + 0.021 * sin(21.0 * x + 2.0 * sin(13.0 * x)) + 0.012 * cos(47.0 * x);
                    float scatter = smoothstep(0.0, 0.12, y) * (0.14 + 0.12 * y) * gobo;
                    float haze = exp(-2.0 * x * x - 54.0 * (y - 0.12) * (y - 0.12)) * 0.05 * smoothstep(0.0, 0.06, y);
                    float3 beam = lerp(float3(0.84, 0.86, 0.89), float3(0.65, 0.78, 1.0), smoothstep(0.03, 0.56, y));
                    float flux = att * (cone * scatter + haze) * (1.0 - smoothstep(0.74, 1.0, y));
                    return half4(beam * flux, 0.0);
                }

                float x2 = (input.ray.x - 0.5) / max(0.05, 0.19 - 0.105 * y);
                float feather = exp(-x2 * x2 * 1.35);
                float grain = sin(x2 * 26.0 + sin(x2 * 15.0) + _ScoreTime * 0.23) * 0.02;
                float halo = exp(-(x2 * x2 * 1.8 + pow(abs(y - 0.18) * 4.8, 2.0)));
                float fall = smoothstep(0.0, 0.10, y) * (1.0 - smoothstep(0.65, 1.0, y));
                float amount = feather * fall * (0.10 + grain) + (0.14 + _Climax * 0.22) * halo * smoothstep(0.01, 0.14, y);
                float3 moon = lerp(float3(0.225, 0.435, 0.68), _Hue.rgb, 0.12 + 0.55 * _Climax);
                return half4(moon * (amount * att), 0.0);
            }
            ENDHLSL
        }
    }
}
