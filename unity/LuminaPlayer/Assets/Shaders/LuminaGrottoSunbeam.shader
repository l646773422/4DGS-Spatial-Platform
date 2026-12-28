Shader "Lumina/GrottoSunbeam"
{
    Properties
    {
        _CloudTex ("Cloud Noise RGBA", 2D) = "gray" {}
        _Beam ("Beam Strength", Range(0, 1)) = 0
        _Clock ("Clock", Float) = 0
        _Gain ("Gain", Float) = 1.0
        _Intensity ("Shell Intensity", Float) = 0.46
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-10" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGrottoSunbeam"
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
                float _Intensity;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float2 uv         : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float3 worldNorm  : TEXCOORD1;
                float3 worldPos   : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/grotto.js beamVertex/beamFragment
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.uv = IN.uv;
                OUT.worldNorm = normalize(TransformObjectToWorldNormal(IN.normalOS));
                OUT.worldPos = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(OUT.worldPos);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (_Beam < 0.002) discard;

                float3 N = normalize(IN.worldNorm);
                float3 V = normalize(GetCameraPositionWS() - IN.worldPos);
                float edgeSoft = pow(abs(dot(N, V)), 2.15);
                float vertical = smoothstep(0.10, 0.56, IN.uv.y) * (1.0 - smoothstep(0.91, 1.0, IN.uv.y));
                float topGlow = pow(saturate(IN.uv.y), 2.1);

                float4 n1 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, float2(IN.uv.x * 3.0, IN.uv.y * 0.40 - _Clock * 0.014));
                float4 n2 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, float2(IN.uv.x * 6.0 + 0.4, IN.uv.y * 0.85 + _Clock * 0.010));
                float streaks = 0.52 + 0.48 * (n1.g * 0.62 + n2.r * 0.38);

                float3 col = lerp(float3(0.56, 0.74, 1.05), float3(1.08, 1.12, 1.18), topGlow);
                float energy = edgeSoft * vertical * streaks * _Beam * _Intensity * (0.48 + 1.05 * topGlow);
                if (energy < 0.002) discard;

                return half4(col * _Gain, saturate(energy));
            }
            ENDHLSL
        }
    }
}
