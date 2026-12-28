Shader "Lumina/WormholeStreaks"
{
    Properties
    {
        _Travel ("Travel Offset", Float) = 0
        _Speed ("Warp Speed", Float) = 24
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
        _FiniteWave ("Finite Single Wave (1=Antigravity)", Float) = 1.0
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-18" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaWormholeStreaks"
            Cull Off
            Blend SrcAlpha One
            ZWrite Off
            ZTest Always

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Travel;
                float _Speed;
                float _Alpha;
                float _Gain;
                float _FiniteWave;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // x: -0.5..+0.5 across, y: -0.5..+0.5 along
                float2 uv         : TEXCOORD0;
                float4 starData   : TEXCOORD1; // x, y, z0_rh, radiusScale
                float4 tintSeed   : TEXCOORD2; // rgb tint, w = seed
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float3 color      : TEXCOORD1;
                float  alpha      : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float VIEWER_Y = 1.55;
            static const float VIEWER_Z_RH = 4.2;
            static const float STREAK_SPAN = 96.0;

            float GlslMod(float x, float y) { return x - y * floor(x / y); }

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/tunnel.js Layer 1:
            // Camera-aligned 3D hyperspace stardust ribbons rushing past both eyes in stereo!
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float4 st = IN.starData;
                float seed = IN.tintSeed.w;
                // Exact Web tunnel.js: finite single rushing stardust wave for antigravity prologue (never wraps!),
                // wrapped continuous wave for express wormhole-arrive.
                float zRh;
                if (_FiniteWave > 0.5)
                {
                    zRh = st.z + _Travel;
                }
                else
                {
                    float zMod = GlslMod(st.z + _Travel, STREAK_SPAN);
                    zRh = (VIEWER_Z_RH + 6.0) - STREAK_SPAN + zMod;
                }

                float streakLen = max(0.32, _Speed * (0.044 + 0.052 * seed));
                float3 headLocal = float3(st.x, VIEWER_Y + st.y, -zRh);
                float3 tailLocal = float3(st.x, VIEWER_Y + st.y, -(zRh - streakLen));

                float3 headW = TransformObjectToWorld(headLocal);
                float3 tailW = TransformObjectToWorld(tailLocal);
                float3 midW = 0.5 * (headW + tailW);
                float3 axis = normalize(headW - tailW);
                float3 camPos = GetCameraPositionWS();
                float3 toCam = normalize(camPos - midW);
                float3 side = cross(toCam, axis);
                float sideLen = length(side);
                side = sideLen > 1e-4 ? side / sideLen : float3(1.0, 0.0, 0.0);

                float dist = length(camPos - midW);
                float width = st.w * (0.014 + 0.00085 * dist) * (1.0 + 0.35 * min(1.0, _Speed / 50.0));
                float ribbon = max(width, 0.0032 * dist);

                float along = IN.positionOS.y + 0.5;
                float3 worldPos = lerp(tailW, headW, along) + side * (IN.positionOS.x * ribbon);

                float ahead = VIEWER_Z_RH - zRh;
                float depthFade = smoothstep(-2.5, 2.5, ahead) * (1.0 - smoothstep(42.0, 82.0, ahead));
                float peripheral = smoothstep(0.08, 0.24, length(st.xy) / max(1.0, ahead));

                OUT.positionCS = TransformWorldToHClip(worldPos);
                OUT.uv = IN.uv;
                OUT.color = IN.tintSeed.rgb * _Gain;
                OUT.alpha = _Alpha * depthFade * peripheral * (width / ribbon);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (IN.alpha < 0.002) discard;

                float across = abs(IN.uv.x - 0.5) * 2.0;
                float core = exp(-across * across * 6.8);
                float tailProfile = smoothstep(0.0, 0.88, IN.uv.y) * (1.0 - smoothstep(0.90, 1.0, IN.uv.y));
                float headHot = exp(-pow(abs(IN.uv.y - 0.90) * 9.5, 2.0)) * exp(-across * across * 4.8);
                float energy = (core * tailProfile * 0.96 + headHot * 0.95) * IN.alpha;
                if (energy < 0.003) discard;

                // HDR boost on hot starlight head so URP Bloom gives crisp cinematic stardust punch
                float3 col = IN.color * (1.15 + 1.45 * headHot);
                return half4(col, saturate(energy * 1.25));
            }
            ENDHLSL
        }
    }
}
