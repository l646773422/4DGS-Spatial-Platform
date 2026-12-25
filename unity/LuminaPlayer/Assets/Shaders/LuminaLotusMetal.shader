Shader "Lumina/LotusMetal"
{
    Properties
    {
        _Part ("Part Index (0=Gold,1=OuterJade,2=InnerCinnabar,3=Flame,4=Base)", Float) = 0
        _Spark ("Flame Spark", Float) = 0.55
        _LampTint ("Lamp Tint", Color) = (1, 1, 1, 1)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
        Pass
        {
            Cull Off
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Part;
                float _Spark;
                float4 _LampTint;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float2 uv         : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 normalVS   : TEXCOORD0;
                float3 viewVS     : TEXCOORD1;
                float2 coord      : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                float3 posVS = TransformWorldToView(posWS);
                OUT.viewVS = -posVS;
                OUT.normalVS = mul((float3x3)UNITY_MATRIX_V, TransformObjectToWorldNormal(IN.normalOS));
                OUT.coord = IN.uv;
                OUT.positionCS = TransformWorldToHClip(posWS);
                return OUT;
            }

            // 1:1 HLSL port of ar/xr/premiere/lotus.js metallic & lacquer petal shader
            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 N = normalize(IN.normalVS) * (isFrontFace ? 1.0 : -1.0);
                float3 V = normalize(IN.viewVS);
                float3 R = reflect(-V, N);
                float edge = 1.0 - abs(dot(N, V));
                float stripe = exp2(-120.0 * pow(abs(R.y - 0.41), 2.0)) + 0.38 * exp2(-44.0 * pow(abs(R.y + 0.24), 2.0));
                float x = abs(2.0 * IN.coord.x - 1.0);
                float y = IN.coord.y;

                float3 gold = float3(0.54, 0.215, 0.033) * (0.59 + 0.41 * N.y)
                            + float3(1.0, 0.59, 0.175) * stripe * 1.8
                            + float3(0.62, 0.261, 0.061) * pow(edge, 3.0);
                float3 color = gold;

                int part = (int)round(_Part);
                if (part == 1 || part == 2)
                {
                    float pulse = pow(max(0.0, 1.0 - x), 1.3);
                    float engraving = exp(-160.0 * abs(x - 0.58 * (1.0 - y * y)));
                    float goldLeaf = smoothstep(0.916, 0.959, x) + (1.0 - smoothstep(0.017, 0.047, x)) + engraving * 0.6;
                    float reed = 0.55 + 0.45 * cos(49.0 * x + 3.0 * sin(4.0 * y));
                    float3 lacquer = (part == 1) ? float3(0.013, 0.24, 0.213) : float3(0.83, 0.174, 0.04);
                    float3 inside = lerp(lacquer, float3(1.0, 0.615, 0.147), pulse * (1.0 - y) * 0.91);
                    color = inside * (0.13 + 0.48 * reed * 0.39 + (0.41 + 0.6 * _Spark) * pulse + 0.47 * edge * edge) + 0.091 * stripe;
                    color = lerp(color, gold + 0.22 * float3(1.0, 0.65, 0.28), min(goldLeaf, 1.0));
                }
                else if (part == 3)
                {
                    color = float3(1.0, 0.39, 0.067) * (1.35 + _Spark * 1.15) + float3(1.0, 0.85, 0.45) * (1.0 - edge);
                }
                else if (part == 4)
                {
                    float rib = pow(abs(cos(50.26548 * IN.coord.x)), 12.0);
                    color = lerp(float3(0.015, 0.119, 0.129) * (0.55 + stripe + 0.41 * edge), gold, rib);
                }

                return half4(color * _LampTint.rgb, 1.0);
            }
            ENDHLSL
        }
    }
}
