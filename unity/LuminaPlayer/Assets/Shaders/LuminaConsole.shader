Shader "Lumina/Console"
{
    Properties
    {
        _Accent ("Accent Color", Color) = (0.86, 0.58, 0.26, 1.0)
        _Hover ("Hover", Range(0, 1)) = 0
        _Press ("Press", Range(0, 1)) = 0
        _Pulse ("Pulse", Range(0, 1)) = 0
        _Alpha ("Alpha", Range(0, 1)) = 1
        _Clock ("Clock", Float) = 0
        _DeckNormal ("Deck Normal Local", Vector) = (0, 0.9613, 0.2756, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry+4" }
        Pass
        {
            ZWrite On
            ZTest LEqual
            Cull Back

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float4 _Accent;
                float _Hover;
                float _Press;
                float _Pulse;
                float _Alpha;
                float _Clock;
                float4 _DeckNormal;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float2 uv         : TEXCOORD0; // uv.x = part (0=housing, 1=trim, 2=button)
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 worldPos   : TEXCOORD0;
                float3 worldNorm  : TEXCOORD1;
                float part        : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 local = IN.positionOS.xyz;
                if (IN.uv.x > 1.5)
                {
                    local += _DeckNormal.xyz * (-_Press * 0.026);
                }
                float3 ws = TransformObjectToWorld(local);
                OUT.worldPos = ws;
                OUT.worldNorm = TransformObjectToWorldNormal(IN.normalOS);
                OUT.part = IN.uv.x;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // Linear-space calibrated 1:1 HLSL port of ar/xr/objects/console-renderer.js (dark brushed titanium + glowing accent)
            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 n = normalize(IN.worldNorm);
                float3 v = normalize(GetCameraPositionWS() - IN.worldPos);
                if (dot(n, v) < 0.0) n = -n;
                float ndv = saturate(dot(n, v));
                float fresnel = pow(1.0 - ndv, 2.8);
                float3 acc = _Accent.rgb;

                if (IN.part > 0.5 && IN.part < 1.5)
                {
                    // Emissive trim ribs and bezel rings
                    float scan = 0.78 + 0.22 * sin(_Clock * 3.4 + IN.worldPos.y * 9.0);
                    float3 glow = acc * (scan * (0.95 + 0.55 * _Hover + 1.1 * _Pulse));
                    return half4(glow, 1.0);
                }

                float3 lightDir = normalize(float3(0.38, 0.86, -0.42));
                float ndl = max(dot(n, lightDir), 0.0);
                float3 halfVec = normalize(lightDir + v);
                float spec = pow(max(dot(n, halfVec), 0.0), 42.0);
                float hemi = 0.5 + 0.5 * n.y;

                if (IN.part >= 1.5)
                {
                    // Luminous domed push button cap
                    float3 baseCol = lerp(acc * 0.28, acc * 0.95, 0.35 + 0.65 * hemi);
                    float3 lit = baseCol * (0.45 + 0.55 * ndl)
                               + acc * (fresnel * (0.45 + 0.45 * _Hover) + _Pulse * 0.85 + _Press * 0.38)
                               + float3(0.95, 0.95, 1.0) * (spec * 0.28);
                    return half4(lit, 1.0);
                }

                // True linear-space dark brushed obsidian-titanium pedestal housing
                float3 metal = lerp(float3(0.005, 0.008, 0.013), float3(0.024, 0.035, 0.048), hemi);
                float3 rgb = metal * (0.45 + 0.75 * ndl)
                           + float3(0.22, 0.30, 0.38) * (spec * 0.55)
                           + acc * (fresnel * (0.12 + 0.16 * _Hover + 0.28 * _Pulse));
                return half4(rgb, 1.0);
            }
            ENDHLSL
        }
    }
}
