Shader "Lumina/ActorShadowBlur"
{
    Properties
    {
        _SourceTex ("Source Shadow Texture", 2D) = "black" {}
        _BlurTexelOffset ("Texel Offset (dx, dy, 0, 0)", Vector) = (0.005, 0.005, 0, 0)
    }

    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }

        // Pass 0: RG16F 4-tap Kawase dual-channel blur/downsample (preserves tau + tau_near)
        Pass
        {
            Name "ActorShadowKawaseRG"
            Cull Off
            ZWrite Off
            ZTest Always
            Blend Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_SourceTex);
            SAMPLER(sampler_SourceTex);

            CBUFFER_START(UnityPerMaterial)
                float4 _BlurTexelOffset;
            CBUFFER_END

            struct Attributes
            {
                uint vertexID : SV_VertexID;
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                float2 uv = float2((input.vertexID << 1) & 2, input.vertexID & 2);
                float2 ndc = uv * 2.0 - 1.0;
            #if UNITY_UV_STARTS_AT_TOP
                ndc.y = -ndc.y;
            #endif
                output.positionCS = float4(ndc, 0.0, 1.0);
                output.uv = uv;
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                float2 o = _BlurTexelOffset.xy;
                float2 uv = input.uv;
                float2 s0 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2(-o.x, -o.y), 0.001, 0.999), 0.0).rg;
                float2 s1 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2( o.x, -o.y), 0.001, 0.999), 0.0).rg;
                float2 s2 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2(-o.x,  o.y), 0.001, 0.999), 0.0).rg;
                float2 s3 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2( o.x,  o.y), 0.001, 0.999), 0.0).rg;
                float2 avg = (s0 + s1 + s2 + s3) * 0.25;
                return half4(avg.x, avg.y, 0.0, 0.0);
            }
            ENDHLSL
        }

        // Pass 1: R8 4-tap Kawase single-channel blur/downsample (Nadir Contact AO)
        Pass
        {
            Name "ActorShadowKawaseR"
            Cull Off
            ZWrite Off
            ZTest Always
            Blend Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_SourceTex);
            SAMPLER(sampler_SourceTex);

            CBUFFER_START(UnityPerMaterial)
                float4 _BlurTexelOffset;
            CBUFFER_END

            struct Attributes
            {
                uint vertexID : SV_VertexID;
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                float2 uv = float2((input.vertexID << 1) & 2, input.vertexID & 2);
                float2 ndc = uv * 2.0 - 1.0;
            #if UNITY_UV_STARTS_AT_TOP
                ndc.y = -ndc.y;
            #endif
                output.positionCS = float4(ndc, 0.0, 1.0);
                output.uv = uv;
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                float2 o = _BlurTexelOffset.xy;
                float2 uv = input.uv;
                float s0 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2(-o.x, -o.y), 0.001, 0.999), 0.0).r;
                float s1 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2( o.x, -o.y), 0.001, 0.999), 0.0).r;
                float s2 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2(-o.x,  o.y), 0.001, 0.999), 0.0).r;
                float s3 = SAMPLE_TEXTURE2D_LOD(_SourceTex, sampler_SourceTex, clamp(uv + float2( o.x,  o.y), 0.001, 0.999), 0.0).r;
                float avg = (s0 + s1 + s2 + s3) * 0.25;
                return half4(avg, 0.0, 0.0, 0.0);
            }
            ENDHLSL
        }
    }
}
