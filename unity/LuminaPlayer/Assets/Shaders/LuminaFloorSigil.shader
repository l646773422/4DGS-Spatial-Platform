Shader "Lumina/FloorSigil"
{
    Properties
    {
        _Hue ("Sigil Color", Color) = (1.0, 0.68, 0.28, 1.0)
        _Intensity ("Intensity", Float) = 0.85
        _Clock ("Clock", Float) = 0.0
        _RippleOrigin ("Ripple Origin XZ", Vector) = (0, 0, 0, 0)
        _RippleAge ("Ripple Age", Float) = 99.0
    }
    SubShader
    {
        Tags
        {
            "RenderPipeline" = "UniversalPipeline"
            "Queue" = "Transparent-5"
            "RenderType" = "Transparent"
        }
        Pass
        {
            Blend SrcAlpha One
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            float4 _Hue;
            float _Intensity;
            float _Clock;
            float4 _RippleOrigin;
            float _RippleAge;

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 localXZ : TEXCOORD0;
                float3 worldPos : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
                output.localXZ = (input.uv - 0.5) * 2.0;
                output.worldPos = TransformObjectToWorld(input.positionOS.xyz);
                output.positionCS = TransformWorldToHClip(output.worldPos);
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float2 p = input.localXZ;
                float r = length(p);
                float angle = atan2(p.y, p.x);

                // Concentric sacred geometry sigil rings
                float outerRing = exp(-pow((r - 0.86) * 28.0, 2.0));
                float midRing = exp(-pow((r - 0.58) * 34.0, 2.0)) * (0.55 + 0.45 * sin(angle * 12.0 + _Clock * 0.8));
                float innerRing = exp(-pow((r - 0.30) * 38.0, 2.0)) * (0.65 + 0.35 * cos(angle * 6.0 - _Clock * 1.1));
                float spokes = exp(-pow(sin(angle * 6.0 + _Clock * 0.35) * r * 24.0, 2.0)) * smoothstep(0.28, 0.32, r) * (1.0 - smoothstep(0.84, 0.88, r)) * 0.35;
                float centerGlow = exp(-r * r * 14.0) * 0.22;

                float sigil = (outerRing + midRing * 0.75 + innerRing * 0.65 + spokes + centerGlow) * _Intensity * (1.0 - smoothstep(0.92, 1.0, r));

                // Interactive radial wave ripple triggered by floor tap / Star Core ignition
                float ripple = 0.0;
                if (_RippleAge >= 0.0 && _RippleAge < 1.8)
                {
                    float dist = length(input.worldPos.xz - _RippleOrigin.xz);
                    float radius = _RippleAge * 2.4;
                    float wave = exp(-pow((dist - radius) * 6.5, 2.0));
                    float fade = (1.0 - _RippleAge / 1.8) * smoothstep(0.0, 0.08, _RippleAge);
                    ripple = wave * fade * 1.25;
                }

                float alpha = saturate(sigil + ripple);
                if (alpha < 0.004) discard;
                float3 col = lerp(_Hue.rgb, float3(1.0, 0.94, 0.76), saturate(ripple * 0.65 + outerRing * 0.35));
                return half4(col, alpha);
            }
            ENDHLSL
        }
    }
}
