Shader "Lumina/Plaque"
{
    Properties
    {
        _InkTex ("Ink Texture (A=ink)", 2D) = "black" {}
        _Alpha ("Alpha", Range(0, 1)) = 1.0
        _Dissolve ("Dissolve", Range(0, 1)) = 0.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Transparent" "Queue"="Transparent+40" }
        Pass
        {
            Blend One OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_InkTex);
            SAMPLER(sampler_InkTex);

            CBUFFER_START(UnityPerMaterial)
                float _Alpha;
                float _Dissolve;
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
                float2 st         : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                p = frac(p * float2(123.34, 456.21));
                p += dot(p, p + 45.32);
                return frac(p.x * p.y);
            }

            float Noise2D(float2 p)
            {
                float2 i = floor(p);
                float2 f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                float a = Hash21(i);
                float b = Hash21(i + float2(1, 0));
                float c = Hash21(i + float2(0, 1));
                float d = Hash21(i + float2(1, 1));
                return lerp(lerp(a, b, f.x), lerp(c, d, f.x), f.y);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.st = IN.uv;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/objects/stage/intro-plaque.js borderless luminous inscription + vapor dissolve
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float2 st = IN.st;
                float2 p = st - 0.5;
                float u = smoothstep(0.0, 1.0, _Dissolve);

                float ink = SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, st).a;
                // Soft halo approximated from 4-tap neighborhood
                float2 d = float2(0.004, 0.007);
                float halo = 0.25 * (
                    SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, st + d).a +
                    SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, st - d).a +
                    SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, st + float2(d.x, -d.y)).a +
                    SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, st + float2(-d.x, d.y)).a);

                float coverage = lerp(lerp(ink, smoothstep(0.05, 0.82, ink), 0.36), halo, u * u);
                float vapor = 0.0;
                if (u > 0.001)
                {
                    float2 flow = st * float2(4.2, 2.4) - float2(0.0, u * 0.45);
                    float n1 = Noise2D(flow);
                    float n2 = Noise2D(flow * 2.1 + n1 * 0.6);
                    float front = u + 3.2 * u * (1.0 - u) * ((n1 - 0.5) * 0.72 + (n2 - 0.5) * 0.45 + 0.20 * p.y);
                    float lift = smoothstep(0.08, 0.76, front);
                    float2 src = st - (float2(0.09 * p.x, 0.22) + float2(n1 - 0.5, n2 - 0.5) * float2(0.18, 0.26)) * u * u;
                    float mist = SAMPLE_TEXTURE2D(_InkTex, sampler_InkTex, src).a;
                    vapor = mist * lift * (0.40 + 0.95 * n2);
                    coverage *= (1.0 - lift);
                    halo *= (1.0 - lift);
                }

                float edge = 1.0 - smoothstep(0.43, 0.495, max(abs(p.x), abs(p.y)));
                float breath = 0.64 + 0.36 * sin(_Clock * 1.7);
                float sweep = p.x + 0.083 * p.y + 0.85 - frac(_Clock * 0.105) * 1.7;
                float sheen = exp(-sweep * sweep * 140.0);

                // Pearl-white title band in center, antique gold header/footer/divider
                float titleBand = smoothstep(0.47, 0.52, st.y) * (1.0 - smoothstep(0.71, 0.75, st.y));
                float3 pearl = lerp(float3(0.72, 0.82, 0.90), float3(1.0, 0.99, 0.96), smoothstep(0.48, 0.68, st.y));
                float3 gold = lerp(float3(0.86, 0.68, 0.40), float3(0.72, 0.54, 0.28), smoothstep(0.70, 0.78, st.y));
                float3 pigment = lerp(gold, pearl, titleBand);
                pigment = lerp(pigment, float3(0.85, 0.73, 0.52) * (0.76 + 0.35 * breath), 1.0 - smoothstep(0.24, 0.30, st.y));
                pigment += float3(0.24, 0.21, 0.17) * sheen;

                // Subtle 4-point star glow at bottom diamond + soft cool halo behind text
                float starDist = length((p + float2(0.0, 0.235)) * float2(1.75, 1.0));
                float3 light = float3(0.62, 0.77, 1.0) * (vapor + halo * (0.06 + 0.12 * sheen));
                light += float3(1.0, 0.68, 0.30) * exp(-starDist * 75.0) * (0.14 + 0.30 * breath);

                // Soft dark atmospheric scrim ONLY immediately behind letters (no box edge!)
                float scrim = exp(-p.x * p.x * 10.0 - (p.y - 0.03) * (p.y - 0.03) * 16.0) * 0.38 * (1.0 - u) * edge * _Alpha;

                float fade = _Alpha * (1.0 - u) * edge;
                float3 rgb = (pigment * coverage + light) * fade;
                float outA = saturate(coverage * fade + scrim);
                return half4(rgb, outA);
            }
            ENDHLSL
        }
    }
}
