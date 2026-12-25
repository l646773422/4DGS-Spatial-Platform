Shader "Lumina/WormholeTunnel"
{
    Properties
    {
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Progress ("Progress", Range(0, 1)) = 0
        _Clock ("Clock", Float) = 0
        _Burst ("Impact Burst", Range(0, 1)) = 0
        _Hue ("Accent Hue", Color) = (0.96, 0.78, 0.44, 1)
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-20" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaWormholeTunnel"
            Cull Front
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            ZTest Always

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Alpha;
                float _Progress;
                float _Clock;
                float _Burst;
                float4 _Hue;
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
                float3 localPos   : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash(float2 p)
            {
                p = frac(p * float2(127.1, 311.7));
                p += dot(p, p + 34.5);
                return frac(p.x * p.y);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.localPos = IN.positionOS.xyz;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (_Alpha <= 0.002 && _Burst <= 0.002) discard;

                float3 d = normalize(IN.localPos);
                // Polar coordinates looking down the +Z tunnel bore
                float angle = atan2(d.y, d.x);
                float radial = length(d.xy);
                float depth = 1.0 / max(radial, 0.08);
                float speed = _Clock * 2.4 + _Progress * 9.0;

                // Swirling nebula silk ribs + spiral energy bands
                float spiral1 = sin(angle * 5.0 + depth * 2.6 - speed * 2.2);
                float spiral2 = cos(angle * 3.0 - depth * 1.9 - speed * 1.5);
                float nebula = saturate(0.5 + 0.5 * spiral1 * spiral2);

                // High-speed starlight warp streaks
                float2 streakGrid = float2(angle * 18.0, depth * 3.5 - speed * 4.2);
                float2 cell = floor(streakGrid);
                float2 f = frac(streakGrid) - 0.5;
                float seed = Hash(cell);
                float streak = step(0.86, seed) * exp(-f.x * f.x * 48.0) * exp(-f.y * f.y * 8.0);

                // Luminous tunnel vanishing core directly ahead (+Z)
                float forwardCone = pow(saturate(d.z), 6.0);
                float ringPulse = exp(-pow(frac(depth * 0.45 - speed * 0.55) - 0.5, 2.0) * 60.0);

                float3 voidCol = float3(0.012, 0.018, 0.048);
                float3 cyanCol = float3(0.22, 0.58, 0.95);
                float3 goldCol = _Hue.rgb;

                float3 col = voidCol;
                col += lerp(cyanCol, goldCol, nebula) * (0.28 * nebula + 0.22 * ringPulse) * smoothstep(0.05, 0.55, radial);
                col += lerp(float3(0.75, 0.90, 1.0), goldCol, frac(seed * 19.3)) * streak * 1.15;
                col += lerp(goldCol, float3(1.0, 0.96, 0.85), 0.55) * forwardCone * (0.65 + 1.8 * _Burst);

                float outAlpha = saturate(_Alpha * 0.96 + _Burst * 0.75);
                return half4(col, outAlpha);
            }
            ENDHLSL
        }
    }
}
