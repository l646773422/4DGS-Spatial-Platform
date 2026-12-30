Shader "Lumina/XiataFoliage"
{
    Properties
    {
        _BaseMap ("Foliage Map", 2D) = "white" {}
        _HazeColor ("Haze Color", Color) = (0.46, 0.62, 0.86, 1)
        _AlphaCutoff ("Alpha Cutoff", Range(0, 1)) = 0.0
        _Boost ("Linear Boost", Float) = 1.45
        _Gain ("Stage Gain", Float) = 1.0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 0
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="AlphaTest" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "XiataFoliage"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap); SAMPLER(sampler_BaseMap);

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseMap_ST;
                float4 _HazeColor;
                float _AlphaCutoff;
                float _Boost;
                float _Gain;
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
                float3 vCol       : TEXCOORD1;
                float3 posWS      : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float3 AcesToneMap(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posWS = posWS;
                OUT.uv = IN.uv * _BaseMap_ST.xy + _BaseMap_ST.zw;
                OUT.vCol = IN.color.rgb;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float4 tex = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, IN.uv);
                if (_AlphaCutoff > 0.001 && tex.a < _AlphaCutoff)
                    discard;
                float3 c = tex.rgb * IN.vCol * _Boost;
                float distOrigin = length(IN.posWS.xz);
                float haze = smoothstep(24.0, 44.0, distOrigin) * 0.055;
                c = lerp(c, _HazeColor.rgb * 0.32, haze);
                return half4(AcesToneMap(c * max(0.04, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
