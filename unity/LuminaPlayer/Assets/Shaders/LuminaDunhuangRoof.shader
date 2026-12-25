Shader "Lumina/DunhuangRoof"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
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
                float _Gain;
                float _Clock;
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
                float3 posWS      : TEXCOORD0;
                float3 normalWS   : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float Hash21(float2 p)
            {
                float3 v = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                v += dot(v, v.yzx + 33.33);
                return frac((v.x + v.y) * v.z);
            }
            float Noise2(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(lerp(Hash21(i), Hash21(i + float2(1, 0)), f.x),
                            lerp(Hash21(i + float2(0, 1)), Hash21(i + float2(1, 1)), f.x), f.y);
            }
            float SoftLine(float d, float w)
            {
                float px = max(0.001, fwidth(d));
                return 1.0 - smoothstep(w, w + px * 1.4, abs(d));
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            // Ported 1:1 from Web grotto-surfaces.js `paintedSilk`:
            // Mogao Cave 220 turquoise, iron-red & gold lotus-diamond painted vault caissons
            float3 PaintedSilk(float2 uv, float2 jitter)
            {
                float2 grid = uv + jitter * 0.018;
                float2 cell = frac(grid) - 0.5;
                float2 corner = frac(grid + 0.5) - 0.5;
                float r = length(cell);
                float az = atan2(cell.y, cell.x);
                float inset = fmod(abs(dot(floor(grid), float2(1.0, 1.0))), 2.0);
                float diamond = abs(cell.x) + abs(cell.y);

                float3 sea     = float3(0.045, 0.165, 0.160);
                float3 iron    = float3(0.240, 0.058, 0.036);
                float3 cream   = float3(0.620, 0.400, 0.175);
                float3 keyline = float3(0.065, 0.038, 0.022);

                float3 baseCol = lerp(sea, iron, inset * 0.77);
                float fillet = max(SoftLine(diamond - 0.48, 0.010), SoftLine(diamond - 0.412, 0.006));
                float3 col = lerp(baseCol, float3(0.115, 0.220, 0.165), smoothstep(0.46, 0.58, diamond));
                col = lerp(col, cream, 0.66 * fillet);

                float shape = r - 0.196 - 0.076 * cos(az * 8.0) - 0.021 * sin(az * 16.0);
                col = lerp(col, lerp(iron, sea, inset), 1.0 - smoothstep(-0.004, 0.006, shape));
                col = lerp(col, keyline, SoftLine(shape, 0.014));
                col = lerp(col, cream, 0.78 * SoftLine(shape - 0.012, 0.006));

                float petal = SoftLine(r - 0.12 - 0.062 * cos(az * 8.0), 0.012) + SoftLine(r - 0.068, 0.014);
                col = lerp(col, float3(0.48, 0.18, 0.08), saturate(petal));

                float dr = length(corner);
                float angle = atan2(corner.x, corner.y);
                float petalEnd = 0.103 + 0.051 * cos(4.0 * angle);
                float quatrefoil = SoftLine(dr - petalEnd, 0.010) + SoftLine(dr - 0.032, 0.017);
                float anther = SoftLine(dr - 0.211, 0.008) * smoothstep(-0.38, 0.08, cos(angle * 16.0));
                float bead = SoftLine(r - 0.039, 0.029);
                return lerp(col, cream, saturate(bead + 0.74 * quatrefoil + 0.57 * anther));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = ws;
                OUT.normalWS = TransformObjectToWorldNormal(IN.normalOS);
                OUT.positionCS = TransformWorldToHClip(ws);
                return OUT;
            }

            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 N = normalize(IN.normalWS);
                if (!isFrontFace) N = -N;

                bool slope = abs(N.y) > 0.35 && abs(N.y) < 0.985;
                bool flank = abs(N.x) > abs(N.z);
                float u = flank ? p.z : p.x;
                float h = (p.y - 3.68) * (flank ? 1.59 : 2.73);
                float2 q = slope ? float2(u, h) : p.xz;

                float nA = Noise2(q * 2.8);
                float nB = Noise2(q * 7.4);
                float3 silk = PaintedSilk(q * (slope ? 0.985 : 2.15), float2(nA - 0.5, nB - 0.5));
                silk *= 0.80 + 0.32 * nA;

                // Warm reflected cave bounce + subtle golden uplight from lamps
                float3 light = float3(1.12, 0.94, 0.78) * (0.72 + 0.35 * exp(-dot(p.xz, p.xz) * 0.045));
                return half4(Aces(silk * light * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
