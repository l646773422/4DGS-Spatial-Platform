Shader "Lumina/HybridGrass"
{
    Properties
    {
        _GrassMode ("Mode (0=Steppe Alpine, 1=Panorama Meadow)", Float) = 0.0
        _LandscapeCube ("Panorama Cubemap", CUBE) = "black" {}
        _HasLandscapeCube ("Has Cubemap", Float) = 0.0
        _Turn ("Yaw Cos/Sin", Vector) = (1, 0, 0, 0)
        _TripodHeight ("Tripod Height", Float) = 1.55
        _Exposure ("Exposure", Float) = 1.0
        _SunDir ("Sun Dir RH", Vector) = (-0.5063, 0.4695, -0.7235, 0)
        _SunColor ("Sun Color", Color) = (1.0, 0.92, 0.77, 1)
        _HazeColor ("Haze Color", Color) = (0.48, 0.62, 0.78, 1)
        _HazeStrength ("Haze Strength", Float) = 0.20
        _DryMix ("Dry Mix", Float) = 0.38
        _WindScale ("Wind Scale", Float) = 1.0
        _AirMotion ("Air Motion", Float) = 1.0
        _LightLevel ("Light Level", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _Gain ("Stage Gain", Float) = 1.0
        _ContactBody ("Dancer Contact Pos Unity", Vector) = (0, 0, 0, 1)
    }

    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
        Pass
        {
            Name "HybridGrass"
            Tags { "LightMode"="UniversalForward" }
            Cull Off
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "LuminaActorShadowCommon.hlsl"

            TEXTURECUBE(_LandscapeCube); SAMPLER(sampler_LandscapeCube);

            CBUFFER_START(UnityPerMaterial)
                float _GrassMode;
                float _HasLandscapeCube;
                float4 _Turn;
                float _TripodHeight;
                float _Exposure;
                float4 _SunDir;
                float4 _SunColor;
                float4 _HazeColor;
                float _HazeStrength;
                float _DryMix;
                float _WindScale;
                float _AirMotion;
                float _LightLevel;
                float _Clock;
                float _Gain;
                float4 _ContactBody;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;  // (side in [-0.5..0.5], tip in [0..1], camber)
                float2 uv0        : TEXCOORD0; // (u in [0..1], tip in [0..1])
                float4 rootHeight : TEXCOORD1; // (rootX_rh, rootY, rootZ_rh, bladeH)
                float4 shape      : TEXCOORD2; // (bladeW, yawRad, lean, phase)
                float4 style      : TEXCOORD3; // (hue, warm/dry, 0, 0)
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 posRH      : TEXCOORD0;
                float3 normalRH   : TEXCOORD1;
                float2 uv         : TEXCOORD2;
                float4 style      : TEXCOORD3; // (hue, warm, wind, dist)
                float3 groundRad  : TEXCOORD4;
                float3 skyRad     : TEXCOORD5;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            float WindWave(float2 xz, float t)
            {
                float a = sin(xz.x * 0.52 + xz.y * 0.31 - t * 2.15);
                float b = sin(xz.x * 0.27 - xz.y * 0.64 - t * 1.48);
                return 0.55 * a + 0.45 * b;
            }

            float2 PartAround(float2 xz, float2 center, float radius, float strength)
            {
                float2 delta = xz - center;
                float dist = length(delta);
                if (dist >= radius || dist < 1e-4) return float2(0.0, 0.0);
                float push = 1.0 - dist / radius;
                return (delta / dist) * push * push * strength;
            }

            float3 SceneLight(float3 c)
            {
                float3 cc = clamp(c, float3(0.0, 0.0, 0.0), float3(0.996, 0.996, 0.996));
                float3 a = 2.51 - 2.43 * cc;
                float3 b = 0.59 * cc - 0.03;
                return max(float3(0.0, 0.0, 0.0), (b + sqrt(max(float3(0.0, 0.0, 0.0), b * b + 0.56 * a * cc))) / (2.0 * a));
            }

            float3 AcesToneMap(float3 c)
            {
                return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float2 rootXZ = float2(IN.rootHeight.x, IN.rootHeight.z);
                float rootY = IN.rootHeight.y;
                float h = IN.rootHeight.w;
                float w = IN.shape.x;
                float yaw = IN.shape.y;
                float lean = IN.shape.z;
                float phase = IN.shape.w;

                float tip = IN.uv0.y;
                float bendW = tip * tip;
                float side = IN.positionOS.x; // [-0.5 .. 0.5]

                float2 fwd = float2(cos(yaw), sin(yaw));
                float2 right = float2(-fwd.y, fwd.x);

                float sway = WindWave(rootXZ, _Clock) * _WindScale;
                float flutter = sin(_Clock * 2.85 + phase * 6.2831853 + rootXZ.x * 2.1) * 0.18 * _WindScale;

                // Travelling wind gusts bow upper blades while keeping arc length natural
                float2 windDir = float2(0.86, 0.50);
                float2 perpDir = float2(-0.50, 0.86);
                float2 windXZ = (windDir * (0.18 + 0.42 * sway) + perpDir * flutter) * h * bendW * _AirMotion;

                // Gently part 3D grass around the dancer's boots (Unity LH -> Web RH Z)
                float2 dancerRH = float2(_ContactBody.x, -_ContactBody.z);
                float2 push = PartAround(rootXZ, dancerRH, 0.52, 0.18 * saturate(_ContactBody.w));

                float arch = h * lean * 0.44 * bendW;
                float2 dispXZ = fwd * arch + windXZ + push * tip;
                float dispLen = length(dispXZ);
                float droopY = min(h * 0.42, dispLen * 0.34 * tip);

                float halfW = w * pow(max(0.0, 1.0 - tip), 0.72);
                float3 posRH = float3(
                    rootXZ.x + right.x * (side * halfW) + dispXZ.x,
                    rootY + max(0.0, h * tip - droopY),
                    rootXZ.y + right.y * (side * halfW) + dispXZ.y
                );

                // Analytical curved blade normal with V-fold cross section
                float3 tangentY = normalize(float3(2.0 * dispXZ.x, max(0.08, h), 2.0 * dispXZ.y));
                float3 bladeFace = normalize(cross(float3(right.x, 0.0, right.y), tangentY));
                float3 nRH = normalize(bladeFace + float3(right.x, 0.0, right.y) * (side * 0.72) + float3(0.0, 0.28, 0.0));

                float3 groundRad = float3(0.11, 0.15, 0.045);
                float3 skyRad = float3(0.24, 0.32, 0.44);
                if (_GrassMode > 0.5 && _HasLandscapeCube > 0.5)
                {
                    float3 gRay = normalize(float3(rootXZ.x, -_TripodHeight, rootXZ.y));
                    gRay.xz = float2(_Turn.x * gRay.x + _Turn.y * gRay.z, -_Turn.y * gRay.x + _Turn.x * gRay.z);
                    float3 midRay = normalize(float3(rootXZ.x, -0.36 * _TripodHeight, rootXZ.y));
                    midRay.xz = float2(_Turn.x * midRay.x + _Turn.y * midRay.z, -_Turn.y * midRay.x + _Turn.x * midRay.z);
                    float3 localG = SceneLight(SAMPLE_TEXTURECUBE_LOD(_LandscapeCube, sampler_LandscapeCube, gRay, 4.8).rgb) * _Exposure;
                    float3 midG = SceneLight(SAMPLE_TEXTURECUBE_LOD(_LandscapeCube, sampler_LandscapeCube, midRay, 5.4).rgb) * _Exposure;
                    groundRad = lerp(localG, max(localG, midG), 0.55);
                    skyRad = SceneLight(SAMPLE_TEXTURECUBE_LOD(_LandscapeCube, sampler_LandscapeCube, float3(0.0, 1.0, 0.0), 6.0).rgb) * _Exposure;
                }

                // Convert Web RH -> Unity LH (z = -z)
                float3 posWS = TransformObjectToWorld(float3(posRH.x, posRH.y, -posRH.z));
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.posRH = posRH;
                OUT.normalRH = nRH;
                OUT.uv = IN.uv0;
                OUT.style = float4(IN.style.x, IN.style.y, sway, length(rootXZ));
                OUT.groundRad = groundRad;
                OUT.skyRad = skyRad;
                return OUT;
            }

            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float3 camWS = GetCameraPositionWS();
                float3 eyeRH = float3(camWS.x, camWS.y, -camWS.z);
                float3 toEye = eyeRH - IN.posRH;
                float dist = length(toEye);
                float3 V = toEye / max(dist, 1e-4);
                float3 N = normalize(isFrontFace ? IN.normalRH : -IN.normalRH);
                float3 L = normalize(_SunDir.xyz);

                float tip = IN.uv.y;
                float hue = IN.style.x;
                float warm = IN.style.y;
                float sway = IN.style.z;
                float r = IN.style.w;

                float3 c;
                float3 posWS = float3(IN.posRH.x, IN.posRH.y, -IN.posRH.z);
                float3 nWS = normalize(float3(N.x, N.y, -N.z));
                float grassShadowScale = lerp(0.85, 0.45, smoothstep(0.15, 0.85, tip));
                if (_GrassMode < 0.5)
                {
                    // Mode 0: Steppe Horizon sunlit alpine meadow (steppe-hybrid-grass.js 1:1)
                    float3 rootCol = lerp(float3(0.048, 0.084, 0.022), float3(0.086, 0.132, 0.038), smoothstep(2.2, 8.0, r));
                    float3 midCol  = lerp(float3(0.084, 0.138, 0.036), float3(0.126, 0.168, 0.049), hue);
                    float3 tipCol  = lerp(float3(0.172, 0.218, 0.063), float3(0.262, 0.266, 0.094), warm);
                    float3 albedo  = lerp(rootCol, midCol, smoothstep(0.0, 0.42, tip));
                    albedo = lerp(albedo, tipCol, smoothstep(0.38, 1.0, tip));
                    albedo *= 0.93 + 0.14 * sin(IN.uv.x * 3.14159265);

                    float ndl = max(0.0, dot(N, L));
                    float wrapLight = 0.34 + 0.66 * ndl;
                    float3 skyDiff = lerp(float3(0.106, 0.153, 0.229), float3(0.237, 0.312, 0.441), saturate(_LightLevel)) * (0.52 + 0.48 * tip);
                    float3 sunlit = _SunColor.rgb * (0.24 + 1.34 * wrapLight);

                    float backLight = pow(max(0.0, dot(-V, L)), 3.0);
                    float3 translucency = float3(0.38, 0.46, 0.10) * backLight * (0.25 + 0.75 * tip) * 0.66;

                    float3 H = normalize(V + L);
                    float spec = pow(max(0.0, dot(N, H)), 28.0) * smoothstep(0.35, 0.95, tip) * 0.065;

                    float baseAO = lerp(0.58, 0.90, smoothstep(2.0, 7.8, r));
                    float rootAO = lerp(baseAO, 1.0, smoothstep(0.0, 0.46, tip));
                    c = (albedo * (skyDiff + sunlit) + translucency) * rootAO + float3(1.0, 0.96, 0.84) * spec;
                    c *= 0.95 + 0.07 * sway * _AirMotion;
                    c = ApplyLuminaActorShadow(c, posWS, nWS, grassShadowScale);
                }
                else
                {
                    // Mode 1: Panorama Meadow cubemap-harmonized sunset grass (panorama-meadow.js 1:1)
                    float ao = lerp(0.66, 1.38, pow(max(tip, 1e-4), 0.62));
                    float3 dryTint = lerp(float3(1.0, 1.0, 1.0), float3(1.28, 1.08, 0.68), warm * _DryMix * smoothstep(0.18, 0.95, tip));
                    float3 baseCol = IN.groundRad * ao * dryTint;
                    baseCol *= 0.94 + 0.09 * (1.0 - abs(IN.uv.x * 2.0 - 1.0));

                    float wrap = saturate((dot(N, L) + 0.52) / 1.52);
                    float back = pow(max(0.0, dot(-V, L)), 2.6);
                    float sss = (0.28 + 0.88 * back) * smoothstep(0.20, 0.96, tip);
                    float3 H = normalize(V + L);
                    float spec = pow(max(0.0, dot(N, H)), 20.0) * 0.18 * tip;

                    c = baseCol * (0.82 + 0.34 * wrap);
                    c += baseCol * _SunColor.rgb * (0.62 * sss + spec);
                    c += IN.skyRad * 0.055 * tip * max(0.0, N.y);
                    c = ApplyLuminaActorShadow(c, posWS, nWS, grassShadowScale);

                    float blendOut = smoothstep(6.2, 9.4, r);
                    c = lerp(c, IN.groundRad, blendOut * 0.55);
                }

                return half4(AcesToneMap(c * max(0.04, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
