Shader "Lumina/SnowBakeCirrus"
{
    Properties { }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Cull Off
            ZWrite Off
            ZTest Always

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; };
            struct Varyings   { float4 positionCS : SV_POSITION; float2 st : TEXCOORD0; };

            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }
            float rockNoise(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f *= f * (3.0 - 2.0 * f);
                return lerp(lerp(hash21(i), hash21(i + float2(1.0, 0.0)), f.x),
                            lerp(hash21(i + float2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
            }
            float ridgeNoise(float2 p)
            {
                float f = 0.0;
                [unroll]
                for (int i = 0; i < 4; i++)
                {
                    f += abs(rockNoise(p) - 0.5) * exp2(-(float)i);
                    p = float2(1.71 * p.x - 1.19 * p.y, 1.19 * p.x + 1.71 * p.y);
                }
                return f;
            }
            float billow(float2 q)
            {
                q += 0.67 * float2(rockNoise(q * 1.18), rockNoise(q * 0.84 - 0.53));
                float a = rockNoise(q * 0.82);
                float b = rockNoise(q * float2(1.31, 4.25) + a * 2.7);
                float c = rockNoise(q * float2(7.1, 18.0) + b * 1.29);
                return smoothstep(0.54, 0.87, 0.49 * a + 0.32 * b + 0.19 * c);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.st = IN.uv;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                float2 q = IN.st * float2(25.0, 20.0) - 10.0;
                float body = billow(q);
                if (q.x > 13.5) body = lerp(body, billow(q - float2(25.0, 0.0)), smoothstep(13.5, 15.0, q.x));
                float needles = ridgeNoise(float2(q.x - 0.54 * q.y, q.y + 0.54 * q.x) * float2(16.0, 52.0));
                return half4(body, needles, 0.0, 1.0);
            }
            ENDHLSL
        }
    }
}
