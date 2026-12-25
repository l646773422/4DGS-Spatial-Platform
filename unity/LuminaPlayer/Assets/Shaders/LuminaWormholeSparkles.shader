Shader "Lumina/WormholeSparkles"
{
    Properties
    {
        _SparkleTex ("4-Point Diffraction Star", 2D) = "white" {}
        _Travel ("Travel Distance", Float) = 0
        _Clock ("Clock", Float) = 0
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Burst ("Vanishing Core Burst", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-15" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaWormholeSparkles"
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

            TEXTURE2D(_SparkleTex); SAMPLER(sampler_SparkleTex);

            CBUFFER_START(UnityPerMaterial)
                float _Travel;
                float _Clock;
                float _Alpha;
                float _Burst;
                float _Gain;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // quad xy (-0.5..+0.5)
                float2 uv         : TEXCOORD0;
                float4 posSize    : TEXCOORD1; // x, y, z0_rh, size
                float4 tintKind   : TEXCOORD2; // rgb tint, w = seed (w >= 0.99 = vanishing beacon, w >= 0.5 = 4-pt sparkle, < 0.5 = pinpoint star)
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float3 color      : TEXCOORD1;
                float2 alphaKind  : TEXCOORD2; // x: alpha, y: kind (0=pinpoint, 1=sparkle, 2=beacon)
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float VIEWER_Y = 1.55;
            static const float VIEWER_Z_RH = 4.2;

            float GlslMod(float x, float y) { return x - y * floor(x / y); }

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/tunnel.js Layers 3 & 4:
            // 4-point diamond diffraction sparkles + pinpoint starlight dust + central vanishing-point beacon!
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float4 ps = IN.posSize;
                float seed = IN.tintKind.w;
                float kind = seed >= 0.99 ? 2.0 : (seed >= 0.5 ? 1.0 : 0.0);

                float zRh;
                float fade = 1.0;
                float sz = ps.w;

                if (kind > 1.5)
                {
                    // Central luminous vanishing-point beacon star directly ahead down the wormhole
                    zRh = -74.0;
                    sz = ps.w * (1.0 + 2.8 * _Burst);
                }
                else if (kind > 0.5)
                {
                    // 4-point diffraction hero sparkle
                    float zMod = GlslMod(ps.z + _Travel * 0.12, 130.0);
                    zRh = (VIEWER_Z_RH + 2.0) - 130.0 + zMod;
                    float twinkle = 0.52 + 0.48 * sin(_Clock * (0.75 + seed * 0.9) + seed * 51.0);
                    sz = ps.w * (0.74 + 0.42 * twinkle);
                    fade = smoothstep(VIEWER_Z_RH + 2.0 - 130.0 + 4.0, VIEWER_Z_RH + 2.0 - 130.0 + 36.0, zRh)
                         * (1.0 - smoothstep(VIEWER_Z_RH - 3.0, VIEWER_Z_RH + 0.5, zRh))
                         * (0.65 + 0.35 * twinkle);
                }
                else
                {
                    // Crisp pinpoint starlight dust drifting gently past
                    float zMod = GlslMod(ps.z + _Travel * 0.26, 68.0);
                    zRh = (VIEWER_Z_RH - 1.5) - 68.0 + zMod;
                    float twinkle = 0.45 + 0.55 * sin(_Clock * (1.3 + seed * 2.6) + seed * 43.0);
                    fade = smoothstep(-64.0, -44.0, zRh) * (1.0 - smoothstep(-3.5, 1.0, zRh)) * twinkle;
                }

                float3 centerW = TransformObjectToWorld(float3(ps.x, VIEWER_Y + ps.y, -zRh));
                float3 camRight = UNITY_MATRIX_I_V._m00_m10_m20;
                float3 camUp    = UNITY_MATRIX_I_V._m01_m11_m21;
                float3 worldPos = centerW + (camRight * IN.positionOS.x + camUp * IN.positionOS.y) * sz;

                OUT.positionCS = TransformWorldToHClip(worldPos);
                OUT.uv = IN.uv;
                OUT.color = IN.tintKind.rgb * _Gain * (kind > 1.5 ? (1.85 + 3.2 * _Burst) : 1.35);
                OUT.alphaKind = float2(_Alpha * fade * (kind > 1.5 ? (0.88 + 0.4 * _Burst) : (kind > 0.5 ? 0.72 : 0.85)), kind);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float alpha = IN.alphaKind.x;
                float kind = IN.alphaKind.y;
                if (alpha < 0.004) discard;

                if (kind > 0.5)
                {
                    float4 s = SAMPLE_TEXTURE2D(_SparkleTex, sampler_SparkleTex, IN.uv);
                    float a = s.a * alpha;
                    if (a < 0.004) discard;
                    return half4(IN.color * s.rgb, saturate(a));
                }
                else
                {
                    float2 q = IN.uv * 2.0 - 1.0;
                    float r2 = dot(q, q);
                    if (r2 > 1.0) discard;
                    float core = exp(-r2 * 11.5);
                    float halo = exp(-r2 * 3.8) * 0.28;
                    float e = (core + halo) * alpha;
                    if (e < 0.004) discard;
                    return half4(IN.color * (0.95 + 0.55 * core), saturate(e));
                }
            }
            ENDHLSL
        }
    }
}
