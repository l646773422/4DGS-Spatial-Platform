Shader "Lumina/SpatialEnvFlipbook"
{
    Properties
    {
        _BaseMap ("Flipbook Atlas", 2D) = "white" {}
        _FlipTiles ("Cols, Rows", Vector) = (4, 4, 0, 0)
        _FlipRate ("Animation Rate", Float) = 0.1
        _FlipColor ("Shadow Color & Alpha", Vector) = (0.0904, 0.123, 0.1708, 0.87)
        _Gain ("Stage Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
    }

    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent+35" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SpatialEnvFlipbook"
            Tags { "LightMode"="UniversalForward" }
            Cull Off
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual
            Offset -3, -3

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap);
            SAMPLER(sampler_BaseMap);

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseMap_ST;
                float4 _FlipTiles;
                float _FlipRate;
                float4 _FlipColor;
                float _Gain;
                float _Clock;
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

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.uv = IN.uv;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                // Exact port of Seychelles 37.shader_origin_mtlx.data animated palm shadow flipbook
                float cols = max(_FlipTiles.x, 1.0);
                float rows = max(_FlipTiles.y, 1.0);
                float totalF = cols * rows;
                float fPos = frac(_Clock * _FlipRate) * totalF;
                float f0 = floor(fPos);
                float f1 = fmod(f0 + 1.0, totalF);
                float fMix = frac(fPos);

                // Work in glTF top-down cell space then map through _BaseMap_ST (handles KTX2 Y-flip)
                float2 cellUv = clamp(float2(IN.uv.x, 1.0 - IN.uv.y), float2(0.006, 0.006), float2(0.994, 0.994));
                float2 g0 = (float2(fmod(f0, cols), floor(f0 / cols)) + cellUv) / float2(cols, rows);
                float2 g1 = (float2(fmod(f1, cols), floor(f1 / cols)) + cellUv) / float2(cols, rows);

                float2 uv0 = float2(g0.x, 1.0 - g0.y) * _BaseMap_ST.xy + _BaseMap_ST.zw;
                float2 uv1 = float2(g1.x, 1.0 - g1.y) * _BaseMap_ST.xy + _BaseMap_ST.zw;

                float s0 = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, uv0, -0.12).r;
                float s1 = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, uv1, -0.12).r;
                float shMask = 1.0 - lerp(s0, s1, fMix);

                float g = max(0.0, _Gain);
                float alpha = _FlipColor.a * shMask * saturate(g);
                if (alpha < 0.003) discard;

                return half4(_FlipColor.rgb * g, alpha);
            }
            ENDHLSL
        }
    }
}
