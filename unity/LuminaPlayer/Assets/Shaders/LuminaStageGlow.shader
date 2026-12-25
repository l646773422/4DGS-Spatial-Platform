Shader "Lumina/StageGlow"
{
    Properties
    {
        _GlowColor ("Glow Color", Color) = (1.0, 0.435, 0.124, 1.0)
        _UseVertexColor ("Use Vertex Color", Float) = 0.0
        _Clock ("Clock", Float) = 0.0
        _Pulse ("Pulse", Float) = 0.0
        _Gain ("Gain", Float) = 1.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry+5" }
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
                float4 _GlowColor;
                float _UseVertexColor;
                float _Clock;
                float _Pulse;
                float _Gain;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                float4 color      : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.color = IN.color;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 baseCol = (_UseVertexColor > 0.5 && dot(IN.color.rgb, float3(1, 1, 1)) > 0.01)
                    ? IN.color.rgb
                    : _GlowColor.rgb;
                float r = length(IN.posWS.xz);
                float nearField = 1.0 - smoothstep(2.5, 4.5, r);
                float phrase = 0.5 + 0.5 * cos(1.07 * IN.posWS.y - 0.91 * _Clock + IN.posWS.x * 0.125);
                float v = lerp(0.55 + 0.35 * phrase, 0.85, nearField) + _Pulse * 0.25;
                return half4(baseCol * (v * _Gain), 1.0);
            }
            ENDHLSL
        }
    }
}
