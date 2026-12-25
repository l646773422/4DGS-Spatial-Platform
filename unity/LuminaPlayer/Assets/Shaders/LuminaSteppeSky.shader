Shader "Lumina/SteppeSky"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _LightLevel ("Light Level", Float) = 1.0
        _HorizonMap ("Baked Horizon Panorama", 2D) = "black" {}
        _CloudMap ("Baked Cumulus Clouds", 2D) = "black" {}
        _SkyLUT ("Atmospheric Sky LUT", 2D) = "black" {}
        _Sun ("Sun Dir RH", Vector) = (-0.5063, 0.4695, -0.7235, 0)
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

            TEXTURE2D(_HorizonMap); SAMPLER(sampler_HorizonMap);
            TEXTURE2D(_CloudMap);   SAMPLER(sampler_CloudMap);
            TEXTURE2D(_SkyLUT);     SAMPLER(sampler_SkyLUT);

            CBUFFER_START(UnityPerMaterial)
                float _Gain;
                float _Clock;
                float _LightLevel;
                float4 _Sun;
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
            static const float campCentre = -0.525;
            static const float campWidth = 0.237;
            static const float extra = 2.8;
            static const float arc = 2.0 * 3.14159265359 + 2.0 * 0.237 * 2.8;

            float2 stripUV(float az, float slope)
            {
                float at = az + PI_N + extra * clamp(az - campCentre + campWidth, 0.0, 2.0 * campWidth);
                float v = slope < 0.124 ? (slope + 0.036) / 0.32 : 0.5 + (slope - 0.124) / 0.78;
                return float2(at / arc, v);
            }

            float4 panoramaSample(float2 uv, bool inStrip)
            {
                float2 dx = ddx(uv), dy = ddy(uv);
                dx.x -= round(dx.x);
                dy.x -= round(dy.x);
                if (!inStrip) return float4(0.0, 0.0, 0.0, 0.0);
                return SAMPLE_TEXTURE2D_GRAD(_HorizonMap, sampler_HorizonMap, float2(frac(uv.x), clamp(uv.y, 0.0, 1.0)), dx, dy);
            }

            float3 kite(float3 c, float3 eye, float3 d, float4 center, float tilt)
            {
                float t = (center.z - eye.z) / d.z;
                float2 q = eye.xy + d.xy * t - center.xy;
                if (max(abs(q.x), abs(q.y)) > 1.3) return c;
                float angle = tilt;
                float cs = cos(angle), sn = sin(angle);
                q = float2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
                float wing = abs(q.x);
                float feather = 0.062 * sin(wing * 46.0) * smoothstep(0.69, 1.08, wing);
                float lineV = abs(q.y - (0.22 + center.w) * wing + 0.11 * wing * wing + feather);
                float shape = min(max(wing - 1.11, lineV - 0.104 + 0.052 * wing), length(q * float2(1.0, 0.49)) - 0.112);
                return lerp(c, float3(0.039, 0.038, 0.041), 0.92 * (1.0 - smoothstep(-0.047, 0.062, shape)));
            }

            float3 dome(float3 eye, float3 d, float az)
            {
                float3 sun = _Sun.xyz;
                float elevation = asin(clamp(d.y, 0.0, 1.0)) * 0.63661977;
                float bearing = abs(frac(az + 0.5 + 35.0 / 360.0) - 0.5) * 2.0;
                float2 lut = float2(0.5 + 127.0 * bearing, 0.5 + 63.0 * sqrt(elevation)) / float2(128.0, 64.0);
                float3 air = SAMPLE_TEXTURE2D_LOD(_SkyLUT, sampler_SkyLUT, lut, 0.0).rgb * float3(0.29, 0.52, 0.83);
                float haze = 1.0 - smoothstep(0.025, 0.31, d.y);
                air = lerp(air, float3(0.39, 0.565, 0.748), haze * 0.77);

                float solarRadius = length(d - sun);
                float w = _Clock * 1.03;
                float2 driftXY = float2(sin(0.024 * w), cos(0.024 * w));
                float driftZ = frac((_Clock * 5.1) / 11938.0);
                float lift = elevation * (1.0 - elevation) * 0.05 * dot(driftXY, d.xz);
                float4 puff = SAMPLE_TEXTURE2D_LOD(_CloudMap, sampler_CloudMap, float2(frac(az + 0.5 - driftZ), clamp(elevation + lift, 0.0, 1.0)), 0.0);
                float3 clouds = 2.0 * puff.rgb * puff.rgb;
                float glow = exp2(-solarRadius * 6.0);
                float3 rim = float3(1.0, 0.91, 0.74) * (puff.a * (1.0 - puff.a)) * (0.29 + 2.86 * glow);
                float3 c = air * (1.0 - puff.a) + (clouds + rim);
                float win = 1.0 - puff.a;
                c += float3(1.0, 0.79, 0.51) * (0.53 * exp2(-solarRadius * 17.0) + 2.8 * exp2(-solarRadius * 64.0)) * win;
                c += float3(8.0, 7.0, 4.8) * (1.0 - smoothstep(0.004, 0.0057, solarRadius)) * win;
                return c;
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

            // Exact 1:1 port of ar/xr/objects/stage/steppe-sky.js + steppe-weather.js cumulusSky
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 dRaw = normalize(IN.dirOS);
                float3 d = float3(dRaw.x, dRaw.y, -dRaw.z); // Web RH direction
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float lightLevel = saturate(_LightLevel);
                float3 ground = float3(0.137, 0.165, 0.083) * (0.32 + 0.68 * lightLevel);
                float az = atan2(d.x, -d.z + 1e-8) * 0.15915494309;
                float horizontal = max(0.00001, length(d.xz));
                float2 dir = d.xz / horizontal;
                float side = dot(eye.xz, float2(-dir.y, dir.x)) / 76.0;
                float dist = sqrt(max(0.0, 1.0 - side * side)) - dot(eye.xz, dir) / 76.0;
                float slope = eye.y / 76.0 + dist * d.y / horizontal;
                float2 uv = stripUV(az * 2.0 * PI_N + side * (1.0 + side * side / 6.0), slope);
                float4 land = panoramaSample(uv, d.y >= -0.12 && d.y < 0.45);

                if (d.y < -0.12)
                {
                    return half4(Aces(ground * max(0.05, _Gain)), 1.0);
                }

                if (d.y < 0.45)
                {
                    land.rgb *= 1.25 * land.rgb / max(0.001, land.a);
                    float3 dawn = land.rgb * float3(0.26, 0.38, 0.54);
                    land.rgb = lerp(dawn, land.rgb, 0.42 * lightLevel + 0.58);
                    if (d.y < -0.055) land = lerp(land, float4(ground, 1.0), smoothstep(0.055, 0.12, -d.y));
                }

                float3 c = land.rgb;
                if (land.a < 1.0 && d.y > -0.055)
                {
                    c += (1.0 - land.a) * dome(eye, d, az);
                }

                // Two soaring steppe kites/eagles (exact steppe-horizon.js kite())
                if (d.z < -0.75 && d.y > 0.069 && d.y < 0.41 && abs(d.x) < 0.53)
                {
                    float a1 = fmod(_Clock, 30.0) * PI_N / 15.0;
                    float f1 = 0.09 * sin(11.0 * a1) * smoothstep(0.4, 0.89, sin(5.0 * a1));
                    float4 kA = float4(24.0 * cos(a1), 19.0 + 5.4 * sin(a1), -95.0 + 15.0 * sin(a1), f1);
                    float a2 = a1 + 1.472;
                    float f2 = 0.09 * sin(11.0 * a2) * smoothstep(0.4, 0.89, sin(5.0 * a2));
                    float4 kB = float4(24.0 * cos(a2) + 13.0 * sin(1.472), 19.0 + 5.4 * sin(a2) + 3.0 * 1.472, -95.0 + 15.0 * sin(a2), f2);
                    c = kite(c, eye, d, kA, 0.48 * sin(a1 + 0.45));
                    c = kite(c, eye, d, kB, 0.48 * sin(a2 + 0.45));
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
