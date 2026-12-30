Shader "Lumina/SpatialEnvUnlit"
{
    Properties
    {
        _BaseColor ("Base Color", Color) = (1, 1, 1, 1)
        _BaseMap ("Base Map", 2D) = "white" {}
        _Gain ("Stage Gain", Float) = 1.0
        _MipBias ("Mipmap Bias", Range(-2.0, 0.5)) = -0.35
        _AlphaCutoff ("Alpha Cutoff", Range(0, 1)) = 0.0
        _AlphaTest ("Alpha Test", Float) = 0.0
        _PassMode ("TwoPass Mode (0=normal, 1=pass1 core, 2=pass2 edge)", Float) = 0.0
        _PassThreshold ("TwoPass Threshold", Range(0.1, 0.99)) = 0.9
        _Additive ("Additive Blend", Float) = 0.0
        _IsTransparent ("Is Transparent", Float) = 0.0
        _UseVertexColor ("Use Vertex Color", Float) = 0.0
        [Enum(Off, 0, On, 1)] _AlphaToCoverage ("Alpha To Coverage (MSAA)", Float) = 0.0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        [Enum(UnityEngine.Rendering.BlendMode)] _SrcBlend ("SrcBlend", Float) = 1
        [Enum(UnityEngine.Rendering.BlendMode)] _DstBlend ("DstBlend", Float) = 0
        _ZWrite ("ZWrite", Float) = 1
        [Enum(UnityEngine.Rendering.CompareFunction)] _ZTest ("ZTest", Float) = 4
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SpatialEnvUnlit"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            Blend [_SrcBlend] [_DstBlend]
            ZWrite [_ZWrite]
            ZTest [_ZTest]
            AlphaToMask [_AlphaToCoverage]

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap);
            SAMPLER(sampler_BaseMap);

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseColor;
                float4 _BaseMap_ST;
                float _Gain;
                float _MipBias;
                float _AlphaCutoff;
                float _AlphaTest;
                float _PassMode;
                float _PassThreshold;
                float _Additive;
                float _IsTransparent;
                float _UseVertexColor;
                float _AlphaToCoverage;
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
                OUT.uv = IN.uv * _BaseMap_ST.xy + _BaseMap_ST.zw;
                OUT.color = IN.color;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                // Exact MaterialX MipmapBiasImage sampling without double ACES tonemapping
                // (SpatialSystemEnv.apk has applyPostProcessToneMap=false on all 6 hero scenes).
                float4 tex = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, IN.uv, _MipBias);
                float4 vCol = lerp(float4(1.0, 1.0, 1.0, 1.0), IN.color, _UseVertexColor);
                float4 col = tex * _BaseColor * vCol;

                // Two-pass foliage parity (YangShuo sg_twopass_foliage):
                // Pass 1 (MASKED, ZWrite On, AlphaToMask On): opaque core alpha >= _PassThreshold (0.9)
                // Pass 2 (TRANSPARENT, ZWrite Off): soft feathered anti-aliased edge 0 < alpha < _PassThreshold
                if (_PassMode > 0.5 && _PassMode < 1.5)
                {
                    if (_AlphaToCoverage > 0.5)
                    {
                        // Smooth coverage ramp around threshold for hardware 4x MSAA Alpha-to-Coverage
                        float fw = max(fwidth(col.a), 0.001);
                        col.a = saturate((col.a - (_PassThreshold - 0.12)) / max(fw, 0.12) + 0.5);
                        if (col.a < 0.02) discard;
                    }
                    else
                    {
                        if (col.a < _PassThreshold) discard;
                        col.a = 1.0;
                    }
                }
                else if (_PassMode > 1.5)
                {
                    if (col.a >= _PassThreshold || col.a < 0.004) discard;
                }
                else if (_AlphaTest > 0.5)
                {
                    if (_AlphaToCoverage > 0.5)
                    {
                        float fw = max(fwidth(col.a), 0.001);
                        col.a = saturate((col.a - _AlphaCutoff) / fw + 0.5);
                        if (col.a < 0.01) discard;
                    }
                    else
                    {
                        if (col.a < _AlphaCutoff) discard;
                    }
                }
                else if (_IsTransparent > 0.5 && _Additive < 0.5)
                {
                    float minAlpha = max(0.004, _AlphaCutoff);
                    if (col.a < minAlpha) discard;
                }

                float g = max(0.0, _Gain);
                float3 rgb = col.rgb * g;
                float a = col.a;

                if (_Additive > 0.5)
                {
                    rgb *= a;
                    a = 1.0;
                }
                else if (_IsTransparent > 0.5)
                {
                    a *= saturate(g);
                }

                return half4(rgb, a);
            }
            ENDHLSL
        }
    }
}
