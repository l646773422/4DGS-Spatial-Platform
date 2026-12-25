Shader "Lumina/HologramRing"
{
    Properties
    {
        _Color ("Ring Color", Color) = (1.0, 0.76, 0.34, 1.0)
        _Mode ("Mode (0=Ring,1=Compass,2=PlasmaSeam,3=RadialHalo)", Float) = 0
        _Progress ("Progress", Range(0, 1)) = 0.3
        _Alpha ("Alpha", Range(0, 1)) = 1.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Transparent" "Queue"="Transparent+15" }
        Pass
        {
            Blend One One
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float4 _Color;
                float _Mode;
                float _Progress;
                float _Alpha;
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
                OUT.uv = IN.uv * 2.0 - 1.0;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float2 p = IN.uv;
                float r = length(p);
                int mode = (int)round(_Mode);

                if (mode == 3)
                {
                    // Soft radial additive contact/flame halo
                    float g = exp(-dot(p, p) * 7.5) * (1.0 - smoothstep(0.65, 1.0, r));
                    return half4(_Color.rgb * (g * _Alpha), 0.0);
                }

                if (mode == 2)
                {
                    // Crisp plasma crack seam for Reality Rip
                    float wave = 0.035 * sin(p.x * 11.0 + _Clock * 16.0) * (1.0 - p.x * p.x);
                    float d = abs(p.y - wave);
                    float horiz = 1.0 - smoothstep(0.15, 0.98, abs(p.x));
                    float core = exp(-d * 95.0) * horiz;
                    float aura = exp(-d * 18.0) * horiz * 0.45;
                    float3 col = lerp(_Color.rgb, float3(1.0, 0.98, 0.92), core);
                    return half4(col * ((core * 1.4 + aura) * _Alpha), 0.0);
                }

                if (mode == 1)
                {
                    // Delicate holographic compass with fine ticks & inner aura (no chunky flat circle!)
                    if (r > 1.0) discard;
                    float a = atan2(p.y, p.x);
                    float outerRing = exp(-pow((r - 0.88) / 0.018, 2.0));
                    float innerRing = exp(-pow((r - 0.72) / 0.012, 2.0)) * 0.55;
                    float ticks = pow(max(0.0, cos(a * 24.0 + _Clock * 0.6)), 18.0) * smoothstep(0.74, 0.77, r) * (1.0 - smoothstep(0.84, 0.87, r));
                    float sweep = 0.45 + 0.55 * pow(max(0.0, cos(a - _Clock * 2.2)), 4.0);
                    float halo = exp(-pow((r - 0.82) / 0.14, 2.0)) * 0.18;
                    float m = (outerRing * sweep + innerRing + ticks * 0.7 + halo) * _Alpha;
                    return half4(_Color.rgb * m, 0.0);
                }

                // Mode 0: Expanding Gaussian shockwave ring
                if (r > 1.0) discard;
                float target = lerp(0.18, 0.95, _Progress);
                float ring = exp(-pow((r - target) / 0.045, 2.0));
                float trail = exp(-pow((r - (target - 0.09)) / 0.09, 2.0)) * 0.35;
                float fade = (1.0 - _Progress) * (1.0 - _Progress);
                return half4(_Color.rgb * ((ring + trail) * fade * _Alpha * 1.15), 0.0);
            }
            ENDHLSL
        }
    }
}
