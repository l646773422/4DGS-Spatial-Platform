Shader "Lumina/PavilionDeck"
{
    Properties
    {
        _Gain ("Gain", Float) = 1.0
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

            float Bell(float d, float w) { d /= w; return exp2(-d * d); }
            float LineAA(float d, float w)
            {
                float px = max(0.0001, fwidth(d));
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, w * 1.9 / px);
            }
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
            float3 Aces(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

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

            // 1:1 HLSL port of ar/xr/objects/stage/celestial-pavilion.js honed blue-grey flagstone deck + gold inlays
            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                // Convert Unity LH world space -> Web RH stage space (z = -posWS.z)
                float3 p = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);

                float2 x = p.xz;
                float r = length(x);
                float a = atan2(x.x, -x.y);
                float row = floor((x.y + 0.31) / 0.62);
                float2 tile = float2(x.x / 1.24 + 0.5 * fmod(abs(row), 2.0) + 0.25, (x.y + 0.31) / 0.62);
                float2 joint = abs(frac(tile + 0.5) - 0.5) * float2(1.24, 0.62);
                float edge = min(joint.x, joint.y);
                float variation = Grain(floor(tile));

                float2x2 rotMat = float2x2(0.79, -0.61, 0.61, 0.79);
                float2 q = mul(rotMat, x + variation * 5.0) * float2(2.0, 0.72);
                float grainy = Stone(q * 3.1);
                float cloud = Stone(q * 0.81) * 0.62 + grainy * 0.32 + 0.03;
                float vein = cloud + 0.13 * sin(q.y * 2.1 + cloud * 7.0) + 0.012 * grainy;
                float ivory = Bell(vein - 0.585, 0.014) + 0.28 * Bell(vein - 0.528, 0.028);

                // Celadon/blue-grey honed stone matching ar/xr/review/celestial-pavilion.jpg
                float3 mineral = lerp(float3(0.024, 0.044, 0.056), float3(0.088, 0.138, 0.152), cloud);
                mineral *= 0.74 + 0.205 * grainy + 0.135 * variation;
                mineral += float3(0.018, 0.022, 0.024) * ivory;
                mineral *= 1.0 - 0.38 * LineAA(edge, 0.0029) + 0.09 * LineAA(edge - 0.005, 0.002);

                float3 normal = normalize(float3((cloud - 0.5) * 0.064, 1.0, (grainy - 0.5) * 0.018));
                float3 ray = reflect(normalize(p - eye), normal);
                float sheen = pow(1.0 - abs(ray.y), 3.0);
                float skyRef = Bell(ray.x + 0.103, 0.165) * Bell(ray.y - 0.166, 0.219);

                float3 c = mineral * float3(0.62, 0.74, 0.84) + float3(0.075, 0.138, 0.185) * sheen;
                c += float3(0.115, 0.168, 0.21) * skyRef * (0.51 + 0.39 * cloud);

                // Delicate inlaid gilded concentric lotus-cloud rings matching celestial-pavilion.jpg
                float3 gilt = float3(0.76, 0.54, 0.22);
                float outerRing = LineAA(r - 2.34, 0.012) + LineAA(r - 2.26, 0.006) + LineAA(r - 1.68, 0.008) + LineAA(r - 1.58, 0.004);
                float lotusWave = LineAA(r - (1.96 + 0.16 * cos(a * 8.0)), 0.007) * smoothstep(1.62, 1.72, r) * (1.0 - smoothstep(2.22, 2.30, r));
                float innerLotus = LineAA(r - (1.08 + 0.12 * cos(a * 8.0 + 0.3927)), 0.006) * 0.55;
                c += gilt * saturate(outerRing * 0.65 + lotusWave * 0.55 + innerLotus * 0.40) * (0.65 + 0.35 * sheen);

                // Soft warm reflections of the two nearest silk lanterns
                float2 mirrored = float2(abs(x.x), x.y);
                float3 toward = normalize(float3(2.17, 0.94, -1.58) - float3(mirrored.x, 0.0, mirrored.y));
                float lamp = Bell(length(toward - float3(abs(ray.x), ray.y, ray.z)), 0.154);
                float spill = Bell(length(mirrored - float2(2.17, -1.58)), 0.85);
                c += float3(0.95, 0.428, 0.129) * (spill * 0.13 + lamp * (0.095 + 0.07 * grainy));
                c += float3(0.14, 0.07, 0.02) * Bell(r - 2.36, 0.085);

                // Subtle grounding pool under dancer
                float2 delta = x - float2(_ContactBody.x, -_ContactBody.z);
                float d2 = dot(delta, delta);
                float shadow = 1.0 - 0.42 * exp(-d2 * 5.2);
                float pool = exp(-d2 * 1.9);
                c = c * shadow + pool * float3(0.045, 0.068, 0.085);

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
