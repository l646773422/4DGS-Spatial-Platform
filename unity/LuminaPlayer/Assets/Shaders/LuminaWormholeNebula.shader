Shader "Lumina/WormholeNebula"
{
    Properties
    {
        _CloudTex ("Volumetric Cloud Noise RGBA", 2D) = "gray" {}
        _Travel ("Travel Distance", Float) = 0
        _SpeedNorm ("Speed Norm", Range(0, 1)) = 0
        _Clock ("Clock", Float) = 0
        _NebulaAlpha ("Nebula Alpha", Range(0, 1)) = 0
        _OpenProgress ("Portal Open Progress", Range(0, 1)) = 0.5
        _PartProgress ("Exit Part Progress", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
        _Hue ("Accent Hue", Color) = (0.76, 0.58, 0.94, 1)
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-25" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaWormholeNebula"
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

            TEXTURE2D(_CloudTex); SAMPLER(sampler_CloudTex);

            CBUFFER_START(UnityPerMaterial)
                float _Travel;
                float _SpeedNorm;
                float _Clock;
                float _NebulaAlpha;
                float _OpenProgress;
                float _PartProgress;
                float _Gain;
                float4 _Hue;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // local quad xy (-9.25..+9.25), z=0
                float2 uv         : TEXCOORD0;
                float4 sliceData  : TEXCOORD1; // x: zOffset, y: rotOffset, z: scaleJitter, w: seed
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS  : SV_POSITION;
                float2 uv          : TEXCOORD0;
                float4 params      : TEXCOORD1; // x: depthFade, y: viewDepth, z: seed, w: layerPhase
                float  openRadius  : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float NEBULA_SPAN = 168.0;
            static const float VIEWER_Y = 1.55;
            static const float VIEWER_Z_RH = 4.2;

            float GlslMod(float x, float y) { return x - y * floor(x / y); }

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/tunnel.js Layer 2:
            // 48-slice true 3D volumetric smoky nebula tunnel curving ahead of the viewer in stereo!
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float4 sl = IN.sliceData;
                float zMod = GlslMod(sl.x + _Travel * 0.68, NEBULA_SPAN);
                // Web RH z runs from (VIEWER_Z + 4.5 - SPAN) toward (VIEWER_Z + 4.5); convert to Unity LH z = -z_rh
                float zRh = (VIEWER_Z_RH + 4.5) - NEBULA_SPAN + zMod;

                float angle = sl.y + _Clock * (0.045 + 0.06 * sl.w) * (sl.w > 0.5 ? 1.0 : -1.0);
                float ca = cos(angle), sa = sin(angle);
                float2 p = float2(IN.positionOS.x * ca - IN.positionOS.y * sa,
                                  IN.positionOS.x * sa + IN.positionOS.y * ca);

                float portalScale = lerp(0.42, 1.28, _OpenProgress) * sl.z;
                float partExpand = 1.0 + _PartProgress * 1.55;
                p *= portalScale * partExpand;

                float distAhead = max(0.0, VIEWER_Z_RH - zRh);
                float bendX = sin(distAhead * 0.022 + _Clock * 0.14) * 0.009 * distAhead;
                float bendY = cos(distAhead * 0.018 - _Clock * 0.11) * 0.006 * distAhead;

                float3 posUnity = float3(p.x + bendX, VIEWER_Y + p.y + bendY, -zRh);
                float3 ws = TransformObjectToWorld(posUnity);
                float3 vs = TransformWorldToView(ws);

                float farIn = smoothstep(VIEWER_Z_RH + 4.5 - NEBULA_SPAN + 4.0, VIEWER_Z_RH + 4.5 - NEBULA_SPAN + 56.0, zRh);
                float nearOut = 1.0 - smoothstep(VIEWER_Z_RH - 7.5, VIEWER_Z_RH - 0.6, zRh);
                float earlyMask = lerp(1.0 - smoothstep(-34.0, -8.0, zRh), 1.0, _OpenProgress);

                OUT.positionCS = TransformWorldToHClip(ws);
                OUT.uv = IN.uv;
                OUT.params = float4(farIn * nearOut * earlyMask * _NebulaAlpha, -vs.z, sl.w, zMod / NEBULA_SPAN);
                OUT.openRadius = lerp(0.11, 0.20, _OpenProgress) + _PartProgress * 0.42;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float depthFade = IN.params.x;
                float viewDepth = IN.params.y;
                float seed = IN.params.z;
                float layerPhase = IN.params.w;

                float eyeFade = smoothstep(2.2, 6.2, viewDepth) * (1.0 - smoothstep(175.0, 208.0, viewDepth));
                if (depthFade * eyeFade < 0.003) discard;

                float2 q = IN.uv * 2.0 - 1.0;
                float r = length(q);
                if (r > 0.99) discard;

                float2 driftA = float2(seed * 3.7 + _Clock * 0.018, seed * 5.3 - _Clock * 0.014);
                float2 driftB = float2(-seed * 4.1 - _Clock * 0.022, seed * 2.9 + _Clock * 0.019);

                float4 n1 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, q * 0.52 + 0.5 + driftA);
                float2 warp = (n1.rg - 0.5) * 0.24;
                float4 n2 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, q * 1.08 + 0.5 + warp + driftB);
                float4 n3 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, q * 2.15 + 0.5 - warp * 0.65 + float2(seed * 7.1, layerPhase * 2.3));

                float rPerturbed = r + (n1.r - 0.5) * 0.16 + (n2.g - 0.5) * 0.08;
                float innerHole = smoothstep(IN.openRadius * 0.55, IN.openRadius * 1.48, rPerturbed);
                float outerSkirt = (1.0 - smoothstep(0.42, 0.96, rPerturbed)) * (1.0 - smoothstep(0.84, 0.98, r));

                float smoke = smoothstep(0.22, 0.84, n1.r * 0.62 + n2.r * 0.38);
                float wisps = pow(max(0.0001, n2.g * 0.65 + n3.a * 0.35), 1.35);
                float density = innerHole * outerSkirt * (smoke * 0.68 + wisps * 0.42);
                if (density < 0.004) discard;

                float innerRim = exp(-pow(abs(rPerturbed - IN.openRadius * 1.42) * 5.6, 2.0));
                float iridPhase = n1.b * 6.28318 + n2.r * 3.8 + seed * 6.28;
                float3 irid = 0.5 + 0.5 * cos(iridPhase + float3(0.0, 2.1, 4.2));
                irid = lerp(float3(0.28, 0.68, 0.72), irid, 0.74);

                // Exact Web tunnel.js SDR display-weighted foreground glow so nebula walls have true high-impact depth & punch!
                float3 violet = lerp(float3(0.18, 0.12, 0.58), float3(0.62, 0.30, 0.94), smoke);
                float3 lavender = lerp(float3(0.76, 0.58, 0.96), _Hue.rgb, 0.18) + (irid - 0.5) * 0.18;
                float3 outCol = lerp(violet, lavender, innerRim * (0.48 + 0.48 * wisps));
                outCol += irid * innerRim * (0.24 + 0.24 * n2.g);
                outCol += float3(0.32, 0.24, 0.58) * innerRim * wisps * 0.28;

                float fgWeight = lerp(2.55, 0.96, smoothstep(6.0, 65.0, viewDepth));
                float alpha = density * depthFade * eyeFade * (0.072 + 0.026 * _SpeedNorm) * fgWeight;
                return half4(outCol * _Gain, saturate(alpha));
            }
            ENDHLSL
        }
    }
}
