Shader "Lumina/AmbientMote"
{
    Properties
    {
        _Clock ("Clock", Float) = 0.0
        _Gain ("Gain", Float) = 1.0
        _Pulse ("Pulse", Float) = 0.0
        _Mode ("Atmosphere Mode", Float) = 0.0
        _ColorA ("Primary HDR Color", Color) = (1.35, 0.95, 0.45, 1.0)
        _ColorB ("Secondary HDR Color", Color) = (0.55, 0.85, 1.35, 1.0)
        _Bounds ("Volume Half Extents", Vector) = (5.8, 3.8, 5.8, 0.0)
        _Drift ("Drift Velocity", Vector) = (0.08, 0.16, -0.05, 0.45)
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
                if (dist < 1.15 && dist > 1e-4)
                {
                    float push = pow(1.0 - dist / 1.15, 2.0);
                    float3 dir = d / dist;
                    float3 swirl = normalize(cross(dir, float3(0.0, 1.0, 0.0)) + float3(0.001, 0.0, 0.0));
                    pos += (dir * 0.42 + swirl * 0.28 + float3(0.0, 0.14, 0.0)) * push;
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
                p.y = frac((p.y) / (b.y)) * b.y + 0.08;
                p.z = frac((p.z + b.z) / (2.0 * b.z)) * (2.0 * b.z) - b.z;

                // Organic multi-frequency flutter
                float flutter = _Drift.w;
                p.x += sin(t * 1.15 + phase * 6.2831) * flutter * 0.42;
                p.y += sin(t * 0.83 + phase * 11.40) * flutter * 0.24;
                p.z += cos(t * 1.03 + phase * 8.71) * flutter * 0.42;

                // Real-time 6DoF VR hand turbulence swirl
                p = ApplyHandSwirl(p, _LeftHand);
                p = ApplyHandSwirl(p, _RightHand);

                float3 camRight = float3(UNITY_MATRIX_V[0][0], UNITY_MATRIX_V[0][1], UNITY_MATRIX_V[0][2]);
                float3 camUp    = float3(UNITY_MATRIX_V[1][0], UNITY_MATRIX_V[1][1], UNITY_MATRIX_V[1][2]);

                float twinkle = 0.55 + 0.45 * sin(_Clock * (1.8 + spd * 1.6) + phase * 19.3);
                float size = baseSize * (0.82 + 0.36 * twinkle + 0.18 * _Pulse);
                float3 wp = p + (camRight * i.uv.x + camUp * i.uv.y) * size;

                o.positionCS = TransformWorldToHClip(wp);
                o.uv = i.uv;

                // Soft volume boundary & floor fade
                float edgeX = smoothstep(b.x, b.x * 0.72, abs(p.x));
                float edgeZ = smoothstep(b.z, b.z * 0.72, abs(p.z));
                float edgeY = smoothstep(0.08, 0.48, p.y) * smoothstep(b.y + 0.05, b.y * 0.78, p.y);
                float alpha = edgeX * edgeZ * edgeY * twinkle * saturate(_Gain) * (0.58 + 0.35 * _Pulse);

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
                // Crisp hot core + silky bokeh halo (triggers subtle URP HDR bloom!)
                float core = exp(-r2 * 6.5);
                float halo = pow(saturate(1.0 - r), 2.2) * 0.55;
                float shape = core + halo;

                // Mode 2 (Snowfield ice crystal): add subtle 4-point frost glint
                if (_Mode > 1.5 && _Mode < 2.5)
                {
                    float glint = exp(-abs(i.uv.x) * 14.0 - abs(i.uv.y) * 2.5) + exp(-abs(i.uv.y) * 14.0 - abs(i.uv.x) * 2.5);
                    shape += glint * 0.35;
                }

                return half4(i.color.rgb * shape, i.color.a * shape);
            }
            ENDHLSL
        }
    }
}
