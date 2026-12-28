Shader "Lumina/GrottoRock"
{
    Properties
    {
        _CloudTex ("Cloud Noise RGBA", 2D) = "gray" {}
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Beam ("Beam Strength", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
        _SkylightWorld ("Skylight World Pos", Vector) = (-0.10, 2.92, 0.30, 0)
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-20" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGrottoRock"
            Cull Back
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_CloudTex); SAMPLER(sampler_CloudTex);

            CBUFFER_START(UnityPerMaterial)
                float _Alpha;
                float _Beam;
                float _Gain;
                float4 _SkylightWorld;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 localPos   : TEXCOORD0;
                float3 worldNorm  : TEXCOORD1;
                float3 worldPos   : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/grotto.js archVertex/archFragment
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                OUT.localPos = IN.positionOS.xyz;
                OUT.worldNorm = normalize(TransformObjectToWorldNormal(IN.normalOS));
                OUT.worldPos = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.positionCS = TransformWorldToHClip(OUT.worldPos);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                if (_Alpha < 0.002) discard;

                float3 N = normalize(IN.worldNorm);
                float3 V = normalize(GetCameraPositionWS() - IN.worldPos);
                float3 toSky = _SkylightWorld.xyz - IN.worldPos;
                float skyDist = length(toSky);
                float3 L = toSky / max(0.15, skyDist);

                float4 rockA = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, IN.localPos.xy * 0.55 + float2(0.12, 0.27));
                float4 rockB = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, IN.localPos.zy * 0.92 + float2(0.41, 0.63));
                float grain = rockA.r * 0.6 + rockB.g * 0.4;
                float3 bumpN = normalize(N + (float3(rockA.r, rockB.r, rockA.g) - 0.5) * 0.65);

                float ndl = max(0.0, dot(bumpN, L));
                float rim = pow(1.0 - abs(dot(bumpN, V)), 2.6);

                float nearHole = exp(-skyDist * 1.45);
                float edgeGlow = nearHole * (0.16 + 0.82 * pow(ndl, 2.2) + 0.52 * rim);

                float3 col = float3(0.002, 0.0025, 0.006) * (0.4 + 0.85 * grain);
                col += float3(0.68, 0.82, 1.0) * edgeGlow * 0.30 * _Beam;

                // Soft dissolve along outer edges into dark cavern void (SKYLIGHT_POS_UNITY xz = (-0.10, +0.30))
                float outerFade = 1.0 - smoothstep(2.4, 4.6, length(IN.localPos.xz - float2(-0.10, 0.30)));
                return half4(col * _Gain, saturate(_Alpha * outerFade));
            }
            ENDHLSL
        }
    }
}
