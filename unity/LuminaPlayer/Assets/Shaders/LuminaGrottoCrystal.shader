Shader "Lumina/GrottoCrystal"
{
    Properties
    {
        _Clock ("Clock", Float) = 0
        _Alpha ("Alpha", Range(0, 1)) = 0
        _Beam ("Beam Strength", Range(0, 1)) = 0
        _Gain ("Gain", Float) = 1.0
        _SkylightWorld ("Skylight World Pos", Vector) = (-0.10, 2.92, 0.30, 0)
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-8" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaGrottoCrystal"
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

            CBUFFER_START(UnityPerMaterial)
                float _Clock;
                float _Alpha;
                float _Beam;
                float _Gain;
                float4 _SkylightWorld;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // local crystal vertex
                float3 normalOS   : NORMAL;
                float4 anchor     : TEXCOORD1; // x, y, z_unity, scale
                float4 spin       : TEXCOORD2; // seed, rotSpeedX, rotSpeedY, bobAmp
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 worldNorm  : TEXCOORD0;
                float3 worldPos   : TEXCOORD1;
                float3 localDir   : TEXCOORD2;
                float2 seedAlpha  : TEXCOORD3;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float3x3 RotY(float a) { float c = cos(a), s = sin(a); return float3x3(c,0,s, 0,1,0, -s,0,c); }
            float3x3 RotX(float a) { float c = cos(a), s = sin(a); return float3x3(1,0,0, 0,c,-s, 0,s,c); }

            // 1:1 port of ar/xr/objects/stage/openings/antigravity/grotto.js shardVertex/shardFragment
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float s = IN.spin.x;
                float3x3 R = mul(RotY(s * 6.28318 + _Clock * IN.spin.z), RotX(s * 3.7 + _Clock * IN.spin.y));
                float3 lp = mul(R, IN.positionOS.xyz * IN.anchor.w);
                float3 bob = float3(
                    sin(_Clock * 0.42 + s * 17.0) * 0.045,
                    cos(_Clock * 0.56 + s * 23.0) * IN.spin.w,
                    sin(_Clock * 0.35 + s * 11.0) * 0.035);
                float3 localPos = IN.anchor.xyz + bob + lp;

                OUT.localDir = normalize(IN.positionOS.xyz);
                OUT.worldPos = TransformObjectToWorld(localPos);
                OUT.worldNorm = normalize(TransformObjectToWorldNormal(mul(R, IN.normalOS)));
                OUT.positionCS = TransformWorldToHClip(OUT.worldPos);
                OUT.seedAlpha = float2(s, _Alpha);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float alpha = IN.seedAlpha.y;
                if (alpha < 0.002) discard;

                float3 N = normalize(IN.worldNorm);
                float3 V = normalize(GetCameraPositionWS() - IN.worldPos);
                float3 L = normalize(_SkylightWorld.xyz - IN.worldPos);
                float3 H = normalize(L + V);

                float ndv = abs(dot(N, V));
                float fresnel = pow(1.0 - ndv, 2.4);
                float diff = max(0.0, dot(N, L));
                float specSharp = pow(max(0.0, dot(N, H)), 64.0);
                float specBroad = pow(max(0.0, dot(N, H)), 14.0);

                float facetId = dot(N, float3(0.42, 0.79, 0.44)) * 4.5 + IN.localDir.y * 2.2 + IN.seedAlpha.x * 6.28318;
                float3 fire = 0.5 + 0.5 * cos(facetId + _Clock * 0.35 + float3(0.0, 1.9, 3.9));
                float3 deepCore = float3(0.09, 0.14, 0.36);
                float3 iceHighlight = float3(0.74, 0.90, 1.0);

                float3 col = lerp(deepCore, iceHighlight, pow(diff, 1.4) * 0.72 + specBroad * 0.48);
                col += fire * (0.52 * fresnel + 0.38 * specBroad);
                col += float3(1.2, 1.18, 1.25) * specSharp * 1.9;
                col *= (0.55 + 0.78 * _Beam) * _Gain;

                float a = saturate((0.68 + 0.32 * fresnel + specSharp * 0.4) * alpha);
                return half4(col, a);
            }
            ENDHLSL
        }
    }
}
