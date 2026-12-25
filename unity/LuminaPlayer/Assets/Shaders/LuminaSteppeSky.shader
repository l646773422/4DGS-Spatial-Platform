Shader "Lumina/SteppeSky"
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
                for (int i = 0; i < 4; i++) { v += a * Noise2(p); p = p * 2.05 + float2(13.1, 29.7); a *= 0.5; }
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

            // Vivid cerulean Mongolian sky + dramatic sunlit white cumulus clouds + distant rolling steppe ridges matching steppe-horizon.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z);

                float up = saturate(d.y);
                float3 zenith  = float3(0.045, 0.24, 0.78);
                float3 midBlue = float3(0.14,  0.46, 0.88);
                float3 horizon = float3(0.62,  0.80, 0.94);
                float3 c = lerp(horizon, midBlue, smoothstep(0.0, 0.28, up));
                c = lerp(c, zenith, smoothstep(0.24, 0.72, up));

                // Bold, crisp billowing sunlit white cumulus clouds with sculpted blue-gray undersides
                if (d.y > 0.005)
                {
                    float az = atan2(d.x, -d.z);
                    float2 skyUv = float2(az * 1.45, d.y * 4.2) + float2(_Clock * 0.006, 0.0);
                    float2 ceilUv = d.xz / (d.y + 0.26) * 0.52 + float2(_Clock * 0.007, -_Clock * 0.002);

                    float lowBank = Fbm(skyUv * float2(1.4, 1.8));
                    float hiPuff  = Fbm(ceilUv * 2.1);
                    float billow  = max(lowBank * smoothstep(0.45, 0.04, d.y), hiPuff * smoothstep(0.05, 0.28, d.y));
                    float billowHi = max(Fbm((skyUv + float2(-0.07, 0.09)) * float2(1.4, 1.8)) * smoothstep(0.45, 0.04, d.y),
                                         Fbm((ceilUv + float2(-0.06, 0.08)) * 2.1) * smoothstep(0.05, 0.28, d.y));

                    float mask = smoothstep(0.44, 0.62, billow) * smoothstep(0.01, 0.08, d.y);
                    float light = saturate(0.50 + (billow - billowHi) * 3.8 + d.y * 0.45);
                    float3 cloudShadow = float3(0.48, 0.56, 0.68);
                    float3 cloudBright = float3(1.32, 1.30, 1.24);
                    float3 cloudCol = lerp(cloudShadow, cloudBright, smoothstep(0.18, 0.82, light));
                    c = lerp(c, cloudCol, mask * 0.96);
                }

                // Distant sunlit green-blue steppe horizon hills + far Altai snow peak silhouettes
                float az = atan2(d.x, -d.z);
                float hill = 0.022 + 0.036 * Fbm(float2(az * 2.8 + 1.5, 2.0));
                if (d.y < hill + 0.004)
                {
                    float3 hillCol = lerp(float3(0.24, 0.40, 0.22), float3(0.48, 0.62, 0.58), smoothstep(-0.01, 0.05, d.y));
                    c = lerp(c, hillCol, 1.0 - smoothstep(hill - 0.003, hill + 0.003, d.y));
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
