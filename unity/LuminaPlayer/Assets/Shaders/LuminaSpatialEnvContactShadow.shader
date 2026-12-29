Shader "Lumina/SpatialEnvContactShadow"
{
    Properties
    {
        _ShadowTint ("Shadow Tint", Color) = (0.02, 0.025, 0.022, 1)
        _CastDir ("Cast Direction XZ (RH)", Vector) = (-0.7, -0.7, 0, 0)
        _CastStrength ("Cast Strength", Range(0, 1)) = 0.36
        _ShadowAlpha ("Shadow Alpha", Range(0, 1)) = 1.0
        _Gain ("Stage Gain", Float) = 1.0
    }

    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-20" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SpatialEnvContactShadow"
            Tags { "LightMode"="UniversalForward" }
            Cull Off
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual
            Offset -1, -1

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float4 _ShadowTint;
                float4 _CastDir;
                float _CastStrength;
                float _ShadowAlpha;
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
                float2 localXZ    : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                // Quad is 5.0m x 5.0m in local XZ (-2.5..+2.5), map uv 0..1 -> -2.5..+2.5
                OUT.localXZ = (IN.uv - 0.5) * 5.0;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float2 p = IN.localXZ;
                float r2 = dot(p, p);
                float broad = exp(-r2 * 4.4) * 0.36;
                float core = exp(-r2 * 16.5) * 0.28;

                float2 cDir = normalize(_CastDir.xy + float2(1e-5, 0.0));
                float2 cPerp = float2(-cDir.y, cDir.x);
                float2 cOff = p - cDir * 0.24;
                float2 cLobe = float2(dot(cOff, cDir) * 3.0, dot(cOff, cPerp) * 5.4);
                float castShadow = _CastStrength * 0.42 * exp2(-dot(cLobe, cLobe));

                float edgeFade = smoothstep(2.4, 1.35, length(p));
                float alpha = (broad + core + castShadow) * edgeFade * _ShadowAlpha * saturate(_Gain);
                if (alpha < 0.002) discard;

                return half4(_ShadowTint.rgb, saturate(alpha));
            }
            ENDHLSL
        }
    }
}
