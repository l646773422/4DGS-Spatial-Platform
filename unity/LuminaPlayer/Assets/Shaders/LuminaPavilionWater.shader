Shader "Lumina/PavilionWater"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
    }
    SubShader
    {
        // Opaque Geometry+2 so the lake writes Z-buffer BEFORE BeforeRenderingTransparents (4DGS dancer),
        // ensuring the Gaussian dancer always renders cleanly in front of the water with zero torso clipping.
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry+2" }
        Pass
        {
            ZWrite On
            ZTest LEqual
            Cull Off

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
                float3 posWS      : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Narrow(float d, float w) { return exp2(-abs(d) / w); }
            float Hash21(float2 p)
            {
                p = frac(p * float2(127.1, 311.7));
                p += dot(p, p + 34.5);
                return frac(p.x * p.y);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p);
                float2 f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float Wet(float cosine)
            {
                float rim = 1.0 - cosine;
                return 0.065 + 0.56 * rim * rim * rim;
            }
            float3 Aces(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // Deep mirror-ink moonlit lake matching ar/xr/review/celestial-pavilion.jpg
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eyePos = float3(camWS.x, camWS.y, -camWS.z);

                float r = length(p.xz);
                float t = _Clock;

                // Subtle nocturnal ripples (kept calm so the golden moon reflection path stays crisp & slender)
                float2 uv1 = p.xz * float2(0.75, 1.8) + float2(0.04, 0.12) * t;
                float2 uv2 = p.xz * float2(1.9, 4.4) - float2(0.08, 0.18) * t;
                float n1 = Noise2(uv1) - 0.5;
                float n2 = Noise2(uv2 + n1 * 0.35) - 0.5;
                float n3 = Noise2(p.xz * float2(3.2, 8.8) + float2(0.11, -0.24) * t) - 0.5;
                float3 n = normalize(float3(n1 * 0.032 + n2 * 0.028, 1.0, n2 * 0.048 + n3 * 0.042));

                float3 viewDir = normalize(eyePos - p);
                float3 ray = reflect(-viewDir, n);
                ray.y = max(0.005, ray.y);
                float fresnel = Wet(saturate(dot(viewDir, n)));

                // Deep nocturnal ink water
                float3 c = lerp(float3(0.0012, 0.0035, 0.0095), float3(0.0045, 0.011, 0.022), saturate(0.5 + n1));

                // Narrow shimmering golden moon path across the dark water
                float3 pavMoon = normalize(float3(-0.105, 0.169, -1.0));
                float3 skyCol = float3(0.008, 0.020, 0.044) + float3(0.016, 0.032, 0.056) * exp2(-ray.y * ray.y * 22.0);
                float2 mOff = (ray - pavMoon).xy * float2(15.5, 3.0);
                float moonStreak = exp2(-dot(mOff, mOff)) * max(0.0, -ray.z);
                float glints = smoothstep(0.12, 0.58, n3 * 0.8 + n2 * 0.5 + 0.38);
                c += fresnel * (skyCol * 0.62 + float3(1.05, 0.82, 0.44) * moonStreak * (0.14 + 0.88 * glints));

                // Warm amber-gold lantern reflections under both shores
                float3 amber = float3(1.0, 0.42, 0.10);
                float2 lampXZ[6];
                lampXZ[0] = float2(-2.17, -1.58); lampXZ[1] = float2(2.17, -1.58);
                lampXZ[2] = float2(-4.4, -4.8);   lampXZ[3] = float2(4.4, -4.8);
                lampXZ[4] = float2(-4.0, -7.8);   lampXZ[5] = float2(4.0, -7.8);
                [unroll]
                for (int i = 0; i < 6; i++)
                {
                    float2 dL = p.xz - lampXZ[i];
                    float sx = (dL.x + n1 * 0.24) * 2.5;
                    float sz = (dL.y + 0.45 + n2 * 0.40) * 0.48;
                    float streak = exp2(-(sx * sx + sz * sz));
                    c += amber * streak * fresnel * (0.48 + 0.72 * glints) * 0.62;
                }

                // Reflected warm marble step cove around the pavilion dais (r = 2.46..2.91)
                float2 slope = ray.xz / max(0.024, ray.y);
                float under = length(p.xz + 0.12 * slope) - 2.91;
                float rim = length(p.xz + 0.37 * slope) - 2.46;
                float occ = 1.0 - smoothstep(-0.03, 0.03, min(under, rim));
                c = lerp(c, float3(0.002, 0.005, 0.010), occ * 0.92);
                c += amber * (0.055 * Narrow(rim, 0.068) + 0.12 * Narrow(under, 0.088)) * (0.85 + 0.28 * n1);

                // Seamless dark-mist fade into night horizon
                c = lerp(c, float3(0.015, 0.032, 0.062), smoothstep(18.0, 44.0, r));
                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
