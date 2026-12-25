Shader "Lumina/SnowSky"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "Queue"="Background+1" "RenderType"="Background" }
        Pass
        {
            Cull Front
            ZWrite Off
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Gain;
                float _Clock;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 dirOS      : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                p = frac(p * float2(127.1, 311.7));
                p += dot(p, p + 34.5);
                return frac(p.x * p.y);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float Fbm(float2 p)
            {
                float v = 0.0, a = 0.5;
                for (int i = 0; i < 4; i++) { v += a * Noise2(p); p = p * 2.06 + float2(11.1, 23.7); a *= 0.5; }
                return v;
            }
            float RidgeFbm(float2 p)
            {
                float v = 0.0, a = 0.55;
                for (int i = 0; i < 4; i++)
                {
                    float n = 1.0 - abs(Noise2(p) * 2.0 - 1.0);
                    v += a * n * n;
                    p = p * 2.18 + float2(17.3, 9.1);
                    a *= 0.48;
                }
                return v;
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.dirOS = IN.positionOS.xyz;
                OUT.positionCS = TransformWorldToHClip(TransformObjectToWorld(IN.positionOS.xyz));
                return OUT;
            }

            // Pastel lavender-peach sunrise sky + crisp golden sun + 22-deg ice halo + jagged snow-covered alpine peaks matching snowfield-sunrise.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z); // Web RH direction

                float3 sun = normalize(float3(-0.08, 0.125, -1.0));
                float sunAngle = length(d - sun);

                // Pastel lavender-periwinkle zenith -> soft dusty rose mid -> warm peach-amber horizon
                float up = saturate(d.y);
                float3 zenith = float3(0.28, 0.34, 0.58);
                float3 midSky = float3(0.68, 0.56, 0.66);
                float3 horizonCol = float3(1.06, 0.84, 0.58);
                float3 c = lerp(horizonCol, midSky, smoothstep(0.0, 0.24, up));
                c = lerp(c, zenith, smoothstep(0.20, 0.68, up));

                // Clean low-horizon sunrise glow (tighter so it doesn't wash out the sky into a white cone)
                c += float3(1.10, 0.72, 0.36) * (exp2(-sunAngle * 16.0) * 0.85 + exp2(-sunAngle * 5.2) * 0.24);
                float disc = 1.0 - smoothstep(0.0085, 0.0125, sunAngle);
                c += float3(3.6, 3.1, 2.2) * disc * smoothstep(-0.01, 0.01, d.y);

                // Delicate 22-degree ice-crystal solar halo rainbow arc
                float haloR = abs(sunAngle - 0.38);
                float haloMask = exp2(-pow(haloR / 0.022, 2.0)) * smoothstep(0.03, 0.16, d.y) * 0.18;
                float3 haloTint = lerp(float3(1.0, 0.56, 0.42), float3(0.54, 0.78, 1.0), smoothstep(0.358, 0.402, sunAngle));
                c += haloTint * haloMask;

                // Soft sunlit rosy-lavender morning clouds
                if (d.y > 0.03)
                {
                    float2 cuv = d.xz / (d.y + 0.16) * 0.34 + float2(_Clock * 0.003, 0.0);
                    float cl = smoothstep(0.46, 0.80, Fbm(cuv * 2.4));
                    float3 clCol = lerp(float3(0.56, 0.48, 0.62), float3(1.08, 0.78, 0.56), exp2(-sunAngle * 2.4));
                    c = lerp(c, clCol, cl * 0.38 * smoothstep(0.03, 0.20, d.y));
                }

                // Crisp jagged snow-covered alpine mountain ranges flanking the golden sunrise pass
                float az = atan2(d.x, -d.z);
                float passOpen = 1.0 - 0.90 * exp(-pow((az + 0.08) / 0.22, 2.0));
                float ridge = (0.028 + 0.22 * RidgeFbm(float2(az * 3.4 + 1.9, 0.7)) + 0.05 * Fbm(float2(az * 9.5, 2.1))) * passOpen;

                if (d.y < ridge + 0.006)
                {
                    // Sculpted facets: sunlit rose-white snow on faces toward the sun, cool alpine blue-violet in shadow
                    float facet = RidgeFbm(float2(az * 16.0, d.y * 28.0));
                    float slopeDir = sin(az * 24.0 + facet * 5.0) * sign(az + 0.08);
                    float sunlit = smoothstep(-0.25, 0.65, slopeDir * 0.55 + facet * 0.65);
                    float3 mtShadow = float3(0.28, 0.34, 0.54);
                    float3 mtSnow   = float3(1.02, 0.84, 0.78);
                    float3 mt = lerp(mtShadow, mtSnow, sunlit);
                    // Gentle pink-gold atmospheric haze at the foot of the peaks
                    float baseMist = 1.0 - smoothstep(0.0, 0.11, d.y);
                    mt = lerp(mt, float3(0.92, 0.78, 0.72), baseMist * 0.62);
                    float mask = 1.0 - smoothstep(ridge - 0.003, ridge + 0.003, d.y);
                    c = lerp(c, mt, mask);
                }

                if (d.y < 0.0)
                {
                    float3 ground = lerp(float3(0.68, 0.72, 0.84), float3(1.04, 0.84, 0.60), exp2(-abs(az + 0.08) * 3.2));
                    c = lerp(c, ground, smoothstep(0.0, -0.04, d.y));
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
