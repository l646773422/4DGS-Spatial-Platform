Shader "Lumina/VirtualHand"
{
    Properties
    {
        _SkinMode ("Skin Mode (0=Titanium, 1=Frosted, 2=Ghost)", Float) = 0
        _KeyDir ("Key Light Dir", Vector) = (-0.38, 0.82, -0.56, 0)
        _KeyColor ("Key Color", Color) = (1.02, 0.96, 0.90, 1)
        _SkyColor ("Sky Color", Color) = (0.50, 0.54, 0.60, 1)
        _GroundColor ("Ground Color", Color) = (0.28, 0.25, 0.22, 1)
    }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent+5" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "LuminaVirtualHand"
            Cull Back
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            StructuredBuffer<float4x4> _Bones;

            CBUFFER_START(UnityPerMaterial)
                float _SkinMode;
                float4 _KeyDir;
                float4 _KeyColor;
                float4 _SkyColor;
                float4 _GroundColor;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // glTF RH local vertex position
                float3 normalOS   : NORMAL;    // glTF RH local vertex normal
                float4 joints     : TEXCOORD1; // 4 bone indices (0..24)
                float4 weights    : TEXCOORD2; // 4 bone weights
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 worldPos   : TEXCOORD0;
                float3 worldNorm  : TEXCOORD1;
                float4 meta       : TEXCOORD2; // x=wristFade, y=tipGlow, z=palm.x, w=palm.y
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float3 SoftHighlight(float3 c)
            {
                float3 over = max(c - float3(0.90, 0.90, 0.90), float3(0.0, 0.0, 0.0));
                return min(c, float3(0.90, 0.90, 0.90)) + over / (float3(1.0, 1.0, 1.0) + over * 2.5);
            }

            // 1:1 HLSL port of ar/xr/objects/virtual-hand.js (left.glb / right.glb 25-joint skinned hand!)
            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                uint j0 = (uint)round(IN.joints.x);
                uint j1 = (uint)round(IN.joints.y);
                uint j2 = (uint)round(IN.joints.z);
                uint j3 = (uint)round(IN.joints.w);
                float4 w = IN.weights;

                float4x4 skin = _Bones[j0] * w.x + _Bones[j1] * w.y + _Bones[j2] * w.z + _Bones[j3] * w.w;
                float4 world = mul(skin, float4(IN.positionOS.xyz, 1.0));
                float3 wNorm = normalize(mul((float3x3)skin, IN.normalOS));

                float wristFade = 1.0 - smoothstep(0.0565, 0.0788, IN.positionOS.y);
                float tipWeight = 0.0;
                uint jArr[4] = { j0, j1, j2, j3 };
                float wArr[4] = { w.x, w.y, w.z, w.w };
                [unroll]
                for (int i = 0; i < 4; i++)
                {
                    uint j = jArr[i];
                    if (j == 3u || j == 4u || j == 8u || j == 9u || j == 13u || j == 14u || j == 18u || j == 19u || j == 23u || j == 24u)
                    {
                        float boost = (j == 3u || j == 4u || j == 8u || j == 9u || j == 13u || j == 14u) ? 1.15 : 0.75;
                        tipWeight += wArr[i] * boost;
                    }
                }
                float tipGlow = smoothstep(0.28, 0.92, tipWeight);
                float2 palm = IN.positionOS.yz - float2(0.009, 0.009);

                OUT.worldPos = world.xyz;
                OUT.worldNorm = wNorm;
                OUT.meta = float4(wristFade, tipGlow, palm.x, palm.y);
                OUT.positionCS = TransformWorldToHClip(world.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float vWristFade = IN.meta.x;
                float vTipGlow = IN.meta.y;
                float2 palm = IN.meta.zw;
                if (vWristFade <= 0.004) discard;

                float3 N = normalize(IN.worldNorm);
                float3 V = normalize(GetCameraPositionWS() - IN.worldPos);
                float ndv = saturate(dot(N, V));

                if (_SkinMode > 1.5)
                {
                    // Skin 2: Ghost hologram silhouette + palm ring
                    float edge = pow(1.0 - ndv, 3.2);
                    float d = abs(length(palm) - 0.0125);
                    float ring = 1.0 - smoothstep(0.00048, 0.00048 + max(0.00035, fwidth(d)), d);
                    float alpha = saturate(0.047 + 0.79 * edge + 0.73 * ring + 0.075 * vTipGlow);
                    float3 gc = lerp(float3(0.68, 0.90, 1.0), float3(1.0, 1.0, 1.0), ring);
                    return half4(gc, alpha * vWristFade);
                }

                float fresnel = pow(1.0 - ndv, 2.35);
                float3 L1 = normalize(_KeyDir.xyz);
                float3 L2 = normalize(float3(-L1.x * 0.85 + 0.18, 0.28, -L1.z * 0.85));
                float3 H = normalize(L1 + V);
                float3 reflDir = reflect(-V, N);
                float3 refl = lerp(_GroundColor.rgb, _SkyColor.rgb, saturate(reflDir.y * 0.5 + 0.5)) * 1.15;

                float ndl1 = dot(N, L1);
                float spec = pow(max(dot(N, H), 0.0), _SkinMode > 0.5 ? 46.0 : 36.0);
                float3 keyTint = lerp(float3(1.0, 1.0, 1.0), _KeyColor.rgb, 0.38);

                float3 col;
                float alpha;
                if (_SkinMode > 0.5)
                {
                    // Skin 1: Frosted pearl crystal translucency with silver-ice Fresnel silhouette
                    float wrap1 = saturate((ndl1 + 0.36) / 1.36);
                    float wrap2 = saturate((dot(N, L2) + 0.36) / 1.36);
                    float3 coreShadow = float3(0.40, 0.50, 0.63) * lerp(float3(1.0, 1.0, 1.0), _GroundColor.rgb * 1.9, 0.22);
                    float3 coreLit = float3(0.84, 0.91, 0.98) * keyTint;
                    float3 core = lerp(coreShadow, coreLit, wrap1 * 0.78 + wrap2 * 0.22);
                    core = lerp(core, refl * 0.74 + float3(0.14, 0.18, 0.24), 0.24);
                    float3 rimCol = lerp(float3(0.88, 0.95, 1.0), _SkyColor.rgb + 0.45, 0.18) * 1.12;
                    float3 tipCol = float3(0.52, 0.84, 1.0) * vTipGlow * (0.14 + 0.28 * fresnel);
                    col = lerp(core, rimCol, fresnel * 0.82) + float3(0.34, 0.34, 0.34) * spec * keyTint + tipCol;
                    alpha = saturate(0.42 + 0.54 * fresnel + 0.16 * spec) * vWristFade;
                }
                else
                {
                    // Skin 0 (Default): Anodized space-gray titanium with crisp ice-blue rim glow
                    float diff = saturate((ndl1 + 0.28) / 1.28);
                    float fill = max(dot(N, L2) * 0.5 + 0.5, 0.0) * 0.18;
                    float3 baseDark = float3(0.12, 0.14, 0.19);
                    float3 baseLit = float3(0.32, 0.36, 0.43) * keyTint;
                    float3 baseCol = lerp(baseDark, baseLit, diff) + _SkyColor.rgb * (fill * 0.18);
                    float3 titaniumRefl = refl * 0.48 + float3(0.15, 0.19, 0.25);
                    col = lerp(baseCol, titaniumRefl, 0.14 + 0.24 * fresnel);
                    col += float3(0.30, 0.30, 0.30) * spec * keyTint;
                    col += float3(0.48, 0.82, 1.0) * fresnel * 0.76;
                    col += float3(0.44, 0.78, 1.0) * vTipGlow * (0.06 + 0.14 * fresnel);
                    alpha = vWristFade;
                }

                return half4(SoftHighlight(col), alpha);
            }
            ENDHLSL
        }
    }
}
