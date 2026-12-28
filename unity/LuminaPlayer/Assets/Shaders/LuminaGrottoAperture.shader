Shader "Lumina/GrottoAperture"
{
    Properties
    {
        _CloudTex ("Cloud Noise RGBA", 2D) = "gray" {}
        _Beam ("Beam Strength", Range(0, 1)) = 0
        _Clock ("Clock", Float) = 0
        _Gain ("Gain", Float) = 1.0
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-16" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGrottoAperture"
            Cull Off
            Blend SrcAlpha One
            ZWrite Off
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_CloudTex); SAMPLER(sampler_CloudTex);

            CBUFFER_START(UnityPerMaterial)
                float _Beam;
                float _Clock;
                float _Gain;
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
                float2 uv         : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/grotto.js skyApertureFragment
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.uv = IN.uv;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (_Beam < 0.002) discard;

                float2 q = IN.uv * 2.0 - 1.0;
                float ang = atan2(q.y, q.x);
                float jag = 0.055 * sin(ang * 2.0 + 0.6) + 0.045 * cos(ang * 3.0 - 0.9) + 0.025 * sin(ang * 5.0 + 1.7);
                float r = length(q * float2(1.05, 1.38)) - jag;
                float hole = 1.0 - smoothstep(0.18, 0.56, r);
                float rimMist = exp(-pow(max(0.0, r - 0.14) * 2.8, 2.0)) * 0.68;

                float4 n = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, IN.uv * 1.3 + float2(_Clock * 0.008, -_Clock * 0.006));
                float3 brightSky = lerp(float3(0.58, 0.78, 1.05), float3(1.18, 1.24, 1.32), pow(hole, 1.35));
                float edgeMask = (1.0 - smoothstep(0.75, 0.98, abs(q.x))) * (1.0 - smoothstep(0.75, 0.98, abs(q.y)));
                float a = (hole * 0.90 + rimMist * (0.55 + 0.45 * n.r)) * edgeMask * _Beam;
                if (a < 0.003) discard;

                return half4(brightSky * _Gain, saturate(a));
            }
            ENDHLSL
        }
    }
}
