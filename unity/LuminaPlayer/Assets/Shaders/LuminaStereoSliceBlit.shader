Shader "Lumina/StereoSliceBlit"
{
    Properties
    {
        _SourceTex ("Source Tex", 2DArray) = "" {}
        _SourceTex2D ("Source Tex 2D", 2D) = "black" {}
        _SourceTexArraySlice ("Slice", Float) = 0
        _UseArray ("Use Array", Float) = 1
        _FlipY ("Flip Y", Float) = 0
        _ScaleBias ("Scale Bias", Vector) = (1, 1, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "StereoSliceBlit"
            ZTest Always
            ZWrite Off
            Cull Off
            Blend One Zero

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D_ARRAY(_SourceTex);
            SAMPLER(sampler_SourceTex);
            TEXTURE2D(_SourceTex2D);
            SAMPLER(sampler_SourceTex2D);

            float _SourceTexArraySlice;
            float _UseArray;
            float _FlipY;
            float4 _ScaleBias;

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
            };

            Varyings vert(uint vertexID : SV_VertexID)
            {
                Varyings o;
                float2 pos = float2((vertexID << 1) & 2, vertexID & 2);
                o.positionCS = float4(pos * 2.0 - 1.0, 0.0, 1.0);
                float2 uv = pos;
                #if UNITY_UV_STARTS_AT_TOP
                uv.y = 1.0 - uv.y;
                #endif
                if (_FlipY > 0.5) uv.y = 1.0 - uv.y;
                o.uv = uv * _ScaleBias.xy + _ScaleBias.zw;
                return o;
            }

            half4 frag(Varyings i) : SV_Target
            {
                if (_UseArray > 0.5)
                {
                    return SAMPLE_TEXTURE2D_ARRAY(_SourceTex, sampler_SourceTex, i.uv, (int)_SourceTexArraySlice);
                }
                return SAMPLE_TEXTURE2D(_SourceTex2D, sampler_SourceTex2D, i.uv);
            }
            ENDHLSL
        }
    }
}
