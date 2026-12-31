Shader "Lumina/ActorShadowCatcher"
{
    Properties
    {
        _ShadowColor ("Catcher Shadow Color", Color) = (0.02, 0.025, 0.035, 1)
        _MaxAlpha ("Max Catcher Alpha", Range(0, 1)) = 0.48
        _EdgeFadeStart ("Edge Fade Start (m)", Float) = 1.60
        _EdgeFadeEnd ("Edge Fade End (m)", Float) = 2.30
        _Gain ("Stage Gain", Float) = 1.0
    }

    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-20" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "ActorShadowCatcher"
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
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "LuminaActorShadowCommon.hlsl"

            float _LuminaGlobalLensMode;
            float4 _LuminaGlobalLensCenterRadius; // xyz = centerWS, w = radius

            CBUFFER_START(UnityPerMaterial)
                float4 _ShadowColor;
                float _MaxAlpha;
                float _EdgeFadeStart;
                float _EdgeFadeEnd;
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
                float3 posWS      : TEXCOORD0;
                float2 localXZ    : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posWS = posWS;
                // Catcher quad is 4.6m x 4.6m -> local radial distance in meters
                OUT.localXZ = (IN.uv - 0.5) * 4.6;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (_LuminaShadowAmbientTint.w <= 0.001) discard;

                // Respect X-Ray Lens cutout so MR dissection lens never gets clouded by the shadow catcher
                if (_LuminaGlobalLensMode > 0.5 && _LuminaGlobalLensCenterRadius.w > 1e-4)
                {
                    float lensDist = length(IN.posWS - _LuminaGlobalLensCenterRadius.xyz) / _LuminaGlobalLensCenterRadius.w;
                    if (lensDist < 0.94) discard;
                }

                float castOcc;
                float aoOcc;
                float planeMask;
                EvaluateLuminaActorShadow(IN.posWS, float3(0.0, 1.0, 0.0), castOcc, aoOcc, planeMask);

                float totalOcc = (1.0 - (1.0 - castOcc) * (1.0 - aoOcc)) * planeMask * _LuminaShadowAmbientTint.w;
                float r = length(IN.localXZ);
                float edgeFade = 1.0 - smoothstep(_EdgeFadeStart, _EdgeFadeEnd, r);
                float alpha = saturate(totalOcc * _MaxAlpha * 1.45) * edgeFade * saturate(_Gain);
                if (alpha < 0.003) discard;

                return half4(_ShadowColor.rgb, alpha);
            }
            ENDHLSL
        }
    }
}
