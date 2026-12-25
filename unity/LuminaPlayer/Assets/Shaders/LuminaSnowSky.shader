Shader "Lumina/SnowSky"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _LightLevel ("Light Level", Float) = 1.0
        _MountainMap ("Baked Alpine Mountains", 2D) = "black" {}
        _CirrusMap ("Baked Cirrus Clouds", 2D) = "black" {}
        _SkyLUT ("Atmospheric Sky LUT 6-Alt", 2D) = "black" {}
        _Sun ("Sun Dir RH", Vector) = (-0.1732, 0.0715, -0.9823, 0)
        _SkyLayer ("Sky LUT Slice", Vector) = (4, 0.84, 0, 0)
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

            TEXTURE2D(_MountainMap); SAMPLER(sampler_MountainMap);
            TEXTURE2D(_CirrusMap);   SAMPLER(sampler_CirrusMap);
            TEXTURE2D(_SkyLUT);      SAMPLER(sampler_SkyLUT);

            CBUFFER_START(UnityPerMaterial)
                float _Gain;
                float _Clock;
                float _LightLevel;
                float4 _Sun;
                float4 _SkyLayer;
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

            static const float PI_N = 3.14159265359;
            static const float valley = 0.88;
            static const float stretch = 1.4;
            static const float arc = 2.0 * 3.14159265359 + 2.0 * 1.4 * 0.88;
            static const float3 house = float3(0.0, 1.55, 4.2);
            static const float2 slopeRange = float2(-0.06, 0.42);

            float sq(float x) { return x * x; }
            float bell(float x) { return exp2(-x * x); }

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

            float3 scattered(float3 d)
            {
                float3 sun = _Sun.xyz;
                float az = acos(clamp(dot(normalize(sun.xz), normalize(d.xz + float2(1e-7, 1e-7))), -1.0, 1.0));
                float h = sqrt(max(0.0, asin(clamp(d.y, 0.0, 1.0)) * 0.63661977));
                float2 uv = float2((0.5 + 127.0 * az / PI_N) / 128.0, (_SkyLayer.x * 64.0 + 0.5 + 63.0 * h) / 384.0);
                float3 s0 = SAMPLE_TEXTURE2D_LOD(_SkyLUT, sampler_SkyLUT, uv, 0.0).rgb;
                float3 s1 = SAMPLE_TEXTURE2D_LOD(_SkyLUT, sampler_SkyLUT, uv + float2(0.0, 1.0 / 6.0), 0.0).rgb;
                float3 sky = lerp(s0, s1, _SkyLayer.y);
                float nearSun = exp2(-5.0 * az);
                float3 zenith = float3(0.019, 0.054, 0.152);
                float over = 1.0 - exp2(-d.y * 5.0);
                float3 response = float3(0.6, 0.47, 0.56);
                float3 air = zenith * (0.44 + 0.57 * over) + sky * response / (1.0 + sky * float3(0.28, 0.15, 0.104));
                air += nearSun * exp2(-h * 6.0) * float3(0.48, 0.154, 0.029);
                return air;
            }

            float3 snowHorizon(float3 d)
            {
                float3 sun = _Sun.xyz;
                float wash = max(0.0, -d.z) * exp2(-abs(d.x - sun.x) * 6.0);
                float streak = sq(sq(sq(wash)));
                float3 snow = lerp(float3(0.012, 0.023, 0.058), float3(0.146, 0.221, 0.374), _LightLevel);
                return snow + float3(0.92, 0.44, 0.161) * wash * (0.13 + 0.47 * _LightLevel) + float3(0.59, 0.38, 0.17) * streak;
            }

            float3 snowSkyRadiance(float3 d)
            {
                float3 sun = _Sun.xyz;
                float angle = length(d - sun);
                float3 air = scattered(d);
                float solar = smoothstep(-0.04, 0.009, sun.y);
                float aureole = exp2(-angle * 38.0) * 1.92 + exp2(-angle * 9.0) * 0.29;
                return air + solar * float3(1.0, 0.44, 0.114) * aureole;
            }

            float cirrus(float3 d)
            {
                if (d.y < 0.02) return 0.0;
                float2 q = d.xz / (d.y + 0.097);
                q = float2(q.x + 0.54 * q.y, q.y - 0.54 * q.x);
                q.x += _Clock * 0.006;
                float2 cloud = SAMPLE_TEXTURE2D_LOD(_CirrusMap, sampler_CirrusMap, frac((q + 10.0) / float2(25.0, 20.0)), 0.0).rg;
                return cloud.r * smoothstep(0.02, 0.16, d.y) * (0.46 + 0.68 * cloud.g);
            }

            float3 heavens(float3 d, float g, float aa)
            {
                float3 sun = _Sun.xyz;
                float back = smoothstep(0.2, 0.93, d.z);
                float3 c = snowSkyRadiance(d);
                float cloud = cirrus(d);
                c = lerp(c, float3(0.89, 0.448, 0.199), 0.46 * cloud * lerp(0.25, 1.0, smoothstep(-0.8, 0.86, dot(sun, d))));
                float3 venus = float3(0.14, 0.055, 0.064) * bell((d.y - 0.104) / 0.064);
                c += venus * back * 0.28;
                if (d.z > 0.87)
                {
                    float3 moon = normalize(float3(0.17365, 0.030, 0.98481));
                    float2 q = float2(dot(d - moon, float3(0.98481, 0.0, -0.17365)), d.y - moon.y) / 0.0053;
                    float m = length(q);
                    float face = m < 1.12 ? 0.6 + 0.24 * rockNoise(q * 3.0) + 0.16 * rockNoise(q * 9.0) : 0.0;
                    float limb = 1.0 - smoothstep(0.86, 1.12, m);
                    c += float3(1.0, 0.81, 0.62) * (0.063 * exp2(-m * 0.86) + face * limb) * 0.26;
                }
                float disc = 1.0 - smoothstep(0.00466 - aa, 0.00466 + aa, g);
                float rim = bell((g - 0.38162) / 0.0112);
                float parhelion = bell((g - 0.389) / 0.014) * bell((d.y - sun.y) / 0.014);
                float3 opal = lerp(float3(1.0, 0.26, 0.092), float3(0.59, 0.8, 1.0), smoothstep(0.373, 0.394, g));
                c += opal * 0.72 * (0.073 * rim + 0.82 * parhelion);
                c += float3(9.0, 7.1, 3.75) * disc;
                return c;
            }

            float4 panoramaSample(float2 uv, bool inStrip)
            {
                float2 dx = ddx(uv), dy = ddy(uv);
                dx.x -= round(dx.x);
                dy.x -= round(dy.x);
                if (!inStrip) return float4(0.0, 0.0, 0.0, 0.0);
                return SAMPLE_TEXTURE2D_GRAD(_MountainMap, sampler_MountainMap, float2(frac(uv.x), clamp(uv.y, 0.0, 1.0)), dx, dy);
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

            // Exact 1:1 port of ar/xr/objects/stage/snow-sky.js landscape() + heavens()
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float g = length(d - _Sun.xyz);
                float aa = max(0.00023, fwidth(g) * 0.56);
                float3 ray = d + (eye - house) / 90.0;
                float az = atan2(ray.x, -ray.z + 1e-8);
                float slope = ray.y / max(0.00001, length(ray.xz));
                float2 uv = float2(0.5 + (az + stretch * clamp(az, -valley, valley)) / arc,
                                   (slope - slopeRange.x) / slopeRange.y);
                float4 peaks = panoramaSample(uv, ray.y > -0.06 && ray.y < 0.36);
                float3 c = 2.0 * peaks.rgb;
                c += float3(1.0, 0.383, 0.078) * exp2(-g * 14.0) * 0.992 * peaks.a;

                if (peaks.a < 1.0)
                {
                    float3 sky;
                    if (d.y < -0.028) sky = snowHorizon(d);
                    else
                    {
                        sky = heavens(d, g, aa);
                        if (d.y < 0.0) sky = lerp(sky, snowHorizon(d), smoothstep(0.0, 0.028, -d.y));
                    }
                    c += sky * (1.0 - peaks.a);
                }
                float sundog = bell((g - 0.389) / 0.015) * bell((d.y - _Sun.y) / 0.009);
                c += float3(0.137, 0.074, 0.024) * sundog;

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
