Shader "Lumina/PointerRaySoft"
{
    Properties
    {
        _Color ("Color", Color) = (0.76, 0.92, 1.0, 0.36)
        _FadeStart ("Fade Start U", Range(0, 1)) = 0.08
        _FadeEnd ("Fade End U", Range(0, 1)) = 0.95
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent+50" "RenderPipeline"="UniversalPipeline" "IgnoreProjector"="True" }
        Pass
        {
            Name "PointerRaySoft"
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float4 _Color;
                float _FadeStart;
                float _FadeEnd;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.uv = IN.uv;
                OUT.color = IN.color;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                // Soft longitudinal fade at hand origin & far tip + gentle across-ribbon core
                float fadeIn = smoothstep(0.0, max(0.01, _FadeStart), IN.uv.x);
                float fadeOut = 1.0 - smoothstep(min(0.99, _FadeEnd), 1.0, IN.uv.x);
                float across = 1.0 - abs(IN.uv.y * 2.0 - 1.0);
                float core = pow(saturate(across), 0.75);
                float4 col = _Color * IN.color;
                float alpha = saturate(col.a * fadeIn * (0.35 + 0.65 * fadeOut) * (0.45 + 0.55 * core));
                return half4(col.rgb, alpha);
            }
            ENDHLSL
        }
    }
}
