Shader "Lumina/PanoramaMeadowSky"
{
    Properties
    {
        _LandscapeCube ("Panorama Cubemap", CUBE) = "black" {}
        _Turn ("Yaw Cos/Sin", Vector) = (1, 0, 0, 0)
        _TripodHeight ("Tripod Height", Float) = 1.55
        _Exposure ("Exposure", Float) = 1.0
        _BowlMode ("Grounded Bowl Mode (1=meadow bowl, 0=pure sky)", Float) = 1.0
        _BowlRadius ("Bowl Radius", Float) = 38.0
        _BowlBlend ("Bowl Smooth Blend", Float) = 22.0
        _HazeColor ("Horizon Haze Color", Color) = (0.62, 0.46, 0.32, 1)
        _HazeStrength ("Horizon Haze Strength", Float) = 0.20
        _ContactBody ("Dancer Contact Pos", Vector) = (0, 0, 0, 1)
        _Gain ("Stage Gain", Float) = 1.0
    }

    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "Queue"="Background+1" "RenderType"="Background" }
        Pass
        {
            Name "PanoramaMeadowSky"
            Tags { "LightMode"="UniversalForward" }
            Cull Front
            ZWrite Off
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURECUBE(_LandscapeCube); SAMPLER(sampler_LandscapeCube);

            CBUFFER_START(UnityPerMaterial)
                float4 _Turn;
                float _TripodHeight;
                float _Exposure;
                float _BowlMode;
                float _BowlRadius;
                float _BowlBlend;
                float4 _HazeColor;
                float _HazeStrength;
                float4 _ContactBody;
                float _Gain;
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

            float SMin(float a, float b, float k)
            {
                float h = saturate(0.5 + 0.5 * (b - a) / max(k, 1e-4));
                return lerp(b, a, h) - k * h * (1.0 - h);
            }

            float3 SceneLight(float3 c)
            {
                float3 cc = clamp(c, float3(0.0, 0.0, 0.0), float3(0.996, 0.996, 0.996));
                float3 a = 2.51 - 2.43 * cc;
                float3 b = 0.59 * cc - 0.03;
                return max(float3(0.0, 0.0, 0.0), (b + sqrt(max(float3(0.0, 0.0, 0.0), b * b + 0.56 * a * cc))) / (2.0 * a));
            }

            float3 AcesToneMap(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = posWS;
                OUT.positionCS = TransformWorldToHClip(posWS);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float3 camWS = GetCameraPositionWS();
                // Convert Unity LH -> Web RH (z = -z)
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);
                float3 dWS = normalize(IN.posWS - camWS);
                float3 d = normalize(float3(dWS.x, dWS.y, -dWS.z));

                float3 ray;
                float farDist = _BowlRadius;
                if (_BowlMode > 0.5)
                {
                    float3 tripod = float3(0.0, _TripodHeight, 0.0);
                    float3 oc = eye - tripod;
                    float b = dot(oc, d);
                    float cEq = dot(oc, oc) - _BowlRadius * _BowlRadius;
                    float tDome = -b + sqrt(max(0.0, b * b - cEq));
                    float tFloor = (d.y < -0.0005 && eye.y > 0.02) ? (-eye.y / d.y) : 1e5;
                    float tBowl = SMin(tFloor, tDome, _BowlBlend);
                    float3 bowlHit = eye + tBowl * d;
                    ray = normalize(bowlHit - tripod);
                    farDist = length(bowlHit.xz);
                }
                else
                {
                    ray = d;
                }

                ray.xz = float2(_Turn.x * ray.x + _Turn.y * ray.z, -_Turn.y * ray.x + _Turn.x * ray.z);
                float3 texCol = SAMPLE_TEXTURECUBE_LOD(_LandscapeCube, sampler_LandscapeCube, ray, 0.0).rgb;
                float3 c = SceneLight(texCol) * _Exposure;

                if (_BowlMode > 0.5)
                {
                    float haze = _HazeStrength * smoothstep(14.0, 38.0, farDist) * exp(-max(0.0, d.y) * 11.0);
                    c = lerp(c, _HazeColor.rgb * _Exposure, haze);

                    if (d.y < -0.002 && eye.y > 0.02)
                    {
                        float3 floorHit = eye + (-eye.y / d.y) * d;
                        float2 dDancer = floorHit.xz - float2(_ContactBody.x, -_ContactBody.z);
                        float shadow = exp(-dot(dDancer, dDancer) * 4.2) * 0.44;
                        c *= (1.0 - shadow);
                    }
                }

                return half4(AcesToneMap(c * max(0.04, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
