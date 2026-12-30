Shader "Lumina/AmbientMote"
{
    Properties
    {
        _Clock ("Clock", Float) = 0.0
        _Gain ("Gain", Float) = 1.0
        _Pulse ("Pulse", Float) = 0.0
        _Mode ("Atmosphere Mode", Float) = 0.0
        _ColorA ("Primary Color", Color) = (0.85, 0.72, 0.45, 1.0)
        _ColorB ("Secondary Color", Color) = (0.55, 0.72, 0.85, 1.0)
        _Bounds ("Volume Half Extents", Vector) = (6.2, 4.0, 6.2, 0.0)
        _Drift ("Drift Velocity", Vector) = (0.06, 0.12, -0.04, 0.32)
        _LeftHand ("Left Hand World XYZ + Active", Vector) = (0, -99, 0, 0)
        _RightHand ("Right Hand World XYZ + Active", Vector) = (0, -99, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline" = "UniversalPipeline" "RenderType" = "Transparent" "Queue" = "Transparent+20" }
        Pass
        {
            Blend One One
            ZWrite Off
            ZTest LEqual
            Cull Off

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Clock;
                float _Gain;
                float _Pulse;
                float _Mode;
                float4 _ColorA;
                float4 _ColorB;
                float4 _Bounds;
                float4 _Drift;
                float4 _LeftHand;
                float4 _RightHand;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;   // Base volume anchor (x, y, z)
                float2 uv         : TEXCOORD0;  // Corner (-1..1, -1..1)
                float4 seed       : TEXCOORD1;  // (phase, speedScale, sizeMeters, colorMix)
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float3 ApplyHandSwirl(float3 pos, float4 hand)
            {
                if (hand.w < 0.5) return pos;
                float3 d = pos - hand.xyz;
                float dist = length(d);
                if (dist < 1.05 && dist > 1e-4)
                {
                    float push = pow(1.0 - dist / 1.05, 2.0);
                    float3 dir = d / dist;
                    float3 swirl = normalize(cross(dir, float3(0.0, 1.0, 0.0)) + float3(0.001, 0.0, 0.0));
                    pos += (dir * 0.36 + swirl * 0.24 + float3(0.0, 0.10, 0.0)) * push;
                }
                return pos;
            }

            Varyings vert(Attributes i)
            {
                Varyings o;
                UNITY_SETUP_INSTANCE_ID(i);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(o);

                float phase = i.seed.x;
                float spd = i.seed.y;
                float baseSize = i.seed.z;
                float mixT = i.seed.w;
                float t = _Clock * spd;

                float3 b = max(_Bounds.xyz, float3(1.0, 1.0, 1.0));
                float3 p = i.positionOS.xyz;

                // Continuous wrap-around volume drift
                p += _Drift.xyz * t;
                p.x = frac((p.x + b.x) / (2.0 * b.x)) * (2.0 * b.x) - b.x;
                p.y = frac((p.y) / (b.y)) * b.y + 0.14;
                p.z = frac((p.z + b.z) / (2.0 * b.z)) * (2.0 * b.z) - b.z;

                // Gentle organic flutter
                float flutter = _Drift.w;
                p.x += sin(t * 1.05 + phase * 6.2831) * flutter * 0.34;
                p.y += sin(t * 0.78 + phase * 11.40) * flutter * 0.18;
                p.z += cos(t * 0.96 + phase * 8.71) * flutter * 0.34;

                // Real-time 6DoF VR hand turbulence swirl
                p = ApplyHandSwirl(p, _LeftHand);
                p = ApplyHandSwirl(p, _RightHand);

                float3 camRight = float3(unity_MatrixV[0][0], unity_MatrixV[0][1], unity_MatrixV[0][2]);
                float3 camUp    = float3(unity_MatrixV[1][0], unity_MatrixV[1][1], unity_MatrixV[1][2]);

                float twinkle = 0.52 + 0.48 * sin(_Clock * (1.4 + spd * 1.2) + phase * 19.3);
                float size = baseSize * (0.85 + 0.28 * twinkle + 0.12 * _Pulse);
                float3 wp = p + (camRight * i.uv.x + camUp * i.uv.y) * size;

                o.positionCS = TransformWorldToHClip(wp);
                o.uv = i.uv;

                // Soft volume boundary, near-camera fade (no foreground polka-dots!), and central dancer clearance
                float edgeX = smoothstep(b.x, b.x * 0.72, abs(p.x));
                float edgeZ = smoothstep(b.z, b.z * 0.72, abs(p.z));
                float edgeY = smoothstep(0.14, 0.55, p.y) * smoothstep(b.y + 0.05, b.y * 0.78, p.y);
                float camDist = length(p - GetCameraPositionWS());
                float nearCamFade = smoothstep(1.30, 2.65, camDist);
                float actorClearance = 0.22 + 0.78 * smoothstep(0.45, 1.25, length(p.xz));

                float alpha = edgeX * edgeZ * edgeY * nearCamFade * actorClearance * twinkle * saturate(_Gain) * (0.34 + 0.18 * _Pulse);

                float3 col = lerp(_ColorA.rgb, _ColorB.rgb, mixT);
                o.color = float4(col * alpha, alpha);
                return o;
            }

            half4 frag(Varyings i) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(i);
                float r2 = dot(i.uv, i.uv);
                if (r2 > 1.0) discard;

                float r = sqrt(r2);
                float core = exp(-r2 * 7.5) * 0.85;
                float halo = pow(saturate(1.0 - r), 2.5) * 0.42;
                float shape = core + halo;

                // Mode 2 (Snowfield ice crystal): subtle 4-point frost glint
                if (_Mode > 1.5 && _Mode < 2.5)
                {
                    float glint = exp(-abs(i.uv.x) * 14.0 - abs(i.uv.y) * 2.5) + exp(-abs(i.uv.y) * 14.0 - abs(i.uv.x) * 2.5);
                    shape += glint * 0.25;
                }

                return half4(i.color.rgb * shape, i.color.a * shape);
            }
            ENDHLSL
        }
    }
}
