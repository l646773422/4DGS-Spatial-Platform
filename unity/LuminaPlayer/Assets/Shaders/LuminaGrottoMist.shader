Shader "Lumina/GrottoMist"
{
    Properties
    {
        _CloudTex ("Cloud Noise RGBA", 2D) = "gray" {}
        _Clock ("Clock", Float) = 0
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-12" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGrottoMist"
            Cull Off
            Blend SrcAlpha One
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
                float _Clock;
                float _Alpha;
                float _Gain;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // unit quad (-0.5..0.5, -0.5..0.5, 0)
                float2 uv         : TEXCOORD0;
                float4 puffData   : TEXCOORD1; // x, y, z_unity, radius
                float  seed       : TEXCOORD2;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float3 worldPos   : TEXCOORD1;
                float3 worldNorm  : TEXCOORD2;
                float2 seedAlpha  : TEXCOORD3;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/grotto.js mistVertex/mistFragment
            // World-anchored horizontal strata so 6DoF VR head rotation never spins the cavern floor mist.
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float s = IN.seed;
                float ang = s * 6.2831853;
                float ca = cos(ang), sa = sin(ang);
                float2 rot = float2(IN.positionOS.x * ca - IN.positionOS.y * sa,
                                    IN.positionOS.x * sa + IN.positionOS.y * ca);
                float2 span = rot * IN.puffData.w * float2(1.45, 1.25);
                float waveY = sin(_Clock * 0.14 + s * 19.0) * 0.035;
                float3 drift = float3(sin(_Clock * 0.09 + s * 17.0) * 0.18, waveY, cos(_Clock * 0.08 + s * 13.0) * 0.14);
                float3 localPos = IN.puffData.xyz + drift + float3(span.x, 0.0, span.y);

                OUT.worldPos = TransformObjectToWorld(localPos);
                OUT.worldNorm = normalize(TransformObjectToWorldNormal(float3(0.0, 1.0, 0.0)));
                OUT.positionCS = TransformWorldToHClip(OUT.worldPos);
                OUT.uv = IN.uv;
                OUT.seedAlpha = float2(s, _Alpha);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float alpha = IN.seedAlpha.y;
                if (alpha < 0.002) discard;

                float2 q = IN.uv * 2.0 - 1.0;
                float r = length(q);
                if (r > 1.0) discard;

                float3 V = normalize(GetCameraPositionWS() - IN.worldPos);
                float viewFade = smoothstep(0.03, 0.24, abs(dot(normalize(IN.worldNorm), V)));
                float mask = pow(1.0 - r * r, 2.0) * viewFade;

                float s = IN.seedAlpha.x;
                float4 n1 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, IN.uv * 1.15 + float2(s * 4.1 + _Clock * 0.012, s * 2.7 - _Clock * 0.008));
                float4 n2 = SAMPLE_TEXTURE2D(_CloudTex, sampler_CloudTex, IN.uv * 2.15 - float2(_Clock * 0.010, s * 5.3 + _Clock * 0.006));
                float smoke = smoothstep(0.24, 0.84, n1.r * 0.62 + n2.r * 0.38);

                float3 col = lerp(float3(0.11, 0.048, 0.28), float3(0.38, 0.16, 0.68), n2.g);
                float a = mask * smoke * alpha * 0.42;
                if (a < 0.002) discard;

                return half4(col * _Gain, saturate(a));
            }
            ENDHLSL
        }
    }
}
