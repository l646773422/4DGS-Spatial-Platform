Shader "Lumina/DunhuangDeck"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _ContactBody ("Dancer Contact XZ", Vector) = (0, 0, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
        Pass
        {
            Cull Back
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
                float _Gain;
                float _Clock;
                float4 _ContactBody;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posWS      : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Grain(float2 x)
            {
                float3 v = frac(x.xyx * float3(0.1031, 0.103, 0.0973));
                v += dot(v, v.yzx + 33.33);
                return frac((v.x + v.y) * v.z);
            }
            float Stone(float2 p)
            {
                float2 v = floor(p);
                float2 q = frac(p);
                q = q * q * (3.0 - 2.0 * q);
                return lerp(lerp(Grain(v), Grain(v + float2(1, 0)), q.x),
                            lerp(Grain(v + float2(0, 1)), Grain(v + 1.0), q.x), q.y);
            }
            float LineAA(float d, float w)
            {
                float px = max(0.0005, fwidth(d));
                return (1.0 - smoothstep(w, w + px * 1.4, abs(d))) * min(1.0, w * 1.9 / px);
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            // Seamless warm Dunhuang sandstone floor (covers both Deck + Pavement) with 32-petal carved lotus ring & central sunbeam shaft
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float2 x = p.xz;
                float r = length(x);

                // Weathered square sandstone pavers
                float2 slab = x / 0.68;
                float2 tileId = floor(slab);
                float2 joint = abs(frac(slab + 0.5) - 0.5) * 0.68;
                float edge = min(joint.x, joint.y);
                float tv = Grain(tileId);

                float n1 = Stone(x * 2.2 + tv * 3.1);
                float n2 = Stone(x * 8.4);
                float3 sand = lerp(float3(0.28, 0.155, 0.068), float3(0.46, 0.285, 0.130), n1 * 0.62 + n2 * 0.38);
                sand *= 0.86 + 0.16 * tv;
                sand *= 1.0 - 0.28 * LineAA(edge, 0.005);

                // Subtle sand drift along walls
                float wallDrift = smoothstep(3.2, 4.1, abs(x.x));
                sand = lerp(sand, float3(0.42, 0.26, 0.12), wallDrift * 0.45);

                // Carved 32-petal lotus sanctuary ring from grotto-surfaces.js (r = 1.895, width = 0.188)
                float theta = atan2(x.y, x.x);
                float pxL = abs(frac(theta * (16.0 / 3.14159265) + 0.5) - 0.5) * 0.374;
                float pyL = abs(r - 1.895);
                float pWidth = 0.115 * (1.0 - smoothstep(0.025, 0.182, pyL));
                float petalSd = max(pxL - pWidth, pyL - 0.18);
                float chiselled = max(LineAA(petalSd, 0.009), LineAA(abs(r - 1.895) - 0.188, 0.011));
                sand = lerp(sand, float3(0.18, 0.08, 0.028), chiselled * 0.62);

                // Bright sunlit shaft streaming through cave doorway onto center floor (exact dunhuang-grotto.jpg look)
                float2 sunDelta = (x - float2(0.0, -0.45)) * float2(0.68, 0.36);
                float sunPool = exp(-dot(sunDelta, sunDelta) * 1.15);
                float3 ambient = float3(0.30, 0.19, 0.11);
                float3 sunCol = float3(1.55, 1.18, 0.74) * sunPool;
                float3 lit = sand * (ambient + sunCol) + float3(0.18, 0.12, 0.055) * sunPool * (0.35 + 0.45 * n2);

                // Warm flickering candle pools from the flanking bronze offering lamps
                float flicker = 0.94 + 0.06 * sin(_Clock * 11.3 + x.x * 2.1);
                float2 ax = float2(abs(x.x), x.y);
                float lp = 0.38 / (0.48 + dot(ax - float2(2.45, 0.15), ax - float2(2.45, 0.15)))
                         + 0.34 / (0.48 + dot(ax - float2(3.48, -0.94), ax - float2(3.48, -0.94)))
                         + 0.32 / (0.48 + dot(ax - float2(3.48, 1.72), ax - float2(3.48, 1.72)))
                         + 0.30 / (0.48 + dot(ax - float2(3.46, -3.08), ax - float2(3.46, -3.08)));
                lit += sand * float3(1.0, 0.58, 0.22) * (lp * 0.46 * flicker);

                // Dancer grounding shadow
                float2 dDancer = x - float2(_ContactBody.x, -_ContactBody.z);
                lit *= 1.0 - 0.36 * exp(-dot(dDancer, dDancer) * 4.5);

                return half4(Aces(lit * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
