Shader "Lumina/SpatialEnvWater"
{
    Properties
    {
        _BaseColor ("Base Color", Color) = (1, 1, 1, 1)
        _BaseMap ("Base / Proxy Map", 2D) = "white" {}
        _Bump1 ("Wave Normal 1", 2D) = "bump" {}
        _Bump2 ("Wave Normal 2", 2D) = "bump" {}
        _WaterMask ("Water Mask (UV1)", 2D) = "black" {}
        _EnvPano ("Box-Projected Env Panorama", 2D) = "black" {}
        _DancerReflTex ("Dancer Reflection RT", 2D) = "black" {}
        _WaterMode ("Water Mode (0=yangshuo, 1=box-pano, 2=twilight-sea)", Float) = 0
        _Gain ("Stage Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _MainTile ("Main Tile & Speed", Vector) = (400, 200, -1, 2)
        _DetailTile ("Detail Tile & Speed", Vector) = (120, 120, -1, 1.5)
        _WaterParams ("MainScale, DetailScale, BaseNoise, Atten", Vector) = (0.7, 0.4, 0.02, 500)
        _WaterShift ("Stage Shift RH", Vector) = (0, 0, 0, 0)
        _WaveTile1 ("Wave Tile1 (xy) Speed1 (zw)", Vector) = (0.06, 0.1, 0.01, 0.1)
        _WaveTile2 ("Wave Tile2 (xy) Speed2 (zw)", Vector) = (0.08, 0.08, 0.0, -0.02)
        _WaveDist ("Dist1, Dist2, Falloff, ProxyDist", Vector) = (0.2, 0.03, 35.0, 0.4)
        _EnvIntensity ("Env Intensity", Float) = 0.8
        _ProbePos ("Reflection Probe Pos", Vector) = (0, 1.85, 0, 0)
        _BoxMin ("Probe Box Min", Vector) = (-100, -98.15, -208, 0)
        _BoxMax ("Probe Box Max", Vector) = (100, 101.85, 118, 0)
        _WaterFlags ("HasEnv, HasProxy, PanoForwardNegZ, HasBump2", Vector) = (1, 1, 1, 1)
        _WaterReflTint ("Dancer Reflection Tint", Vector) = (0.84, 0.88, 0.90, 1)
        _DancerReflGain ("Dancer Reflection Gain", Float) = 0.0
        _IsTransparent ("Is Transparent", Float) = 0.0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 0
        [Enum(UnityEngine.Rendering.BlendMode)] _SrcBlend ("SrcBlend", Float) = 1
        [Enum(UnityEngine.Rendering.BlendMode)] _DstBlend ("DstBlend", Float) = 0
        _ZWrite ("ZWrite", Float) = 1
    }

    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Name "SpatialEnvWater"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            Blend [_SrcBlend] [_DstBlend]
            ZWrite [_ZWrite]

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap);       SAMPLER(sampler_BaseMap);
            TEXTURE2D(_Bump1);         SAMPLER(sampler_Bump1);
            TEXTURE2D(_Bump2);         SAMPLER(sampler_Bump2);
            TEXTURE2D(_WaterMask);     SAMPLER(sampler_WaterMask);
            TEXTURE2D(_EnvPano);       SAMPLER(sampler_EnvPano);
            TEXTURE2D(_DancerReflTex); SAMPLER(sampler_DancerReflTex);

            CBUFFER_START(UnityPerMaterial)
                float4 _BaseColor;
                float4 _BaseMap_ST;
                float4 _Bump1_ST;
                float4 _Bump2_ST;
                float4 _WaterMask_ST;
                float4 _EnvPano_ST;
                float _WaterMode;
                float _Gain;
                float _Clock;
                float4 _MainTile;
                float4 _DetailTile;
                float4 _WaterParams;
                float4 _WaterShift;
                float4 _WaveTile1;
                float4 _WaveTile2;
                float4 _WaveDist;
                float _EnvIntensity;
                float4 _ProbePos;
                float4 _BoxMin;
                float4 _BoxMax;
                float4 _WaterFlags;
                float4 _WaterReflTint;
                float4x4 _ReflVP;
                float _DancerReflGain;
                float _IsTransparent;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv         : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv         : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                float3 posWS      : TEXCOORD2;
                float  viewDepth  : TEXCOORD3;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            bool TrySampleDancerReflection(float3 posWS, float2 rippleOffset, out float4 ghost)
            {
                ghost = float4(0.0, 0.0, 0.0, 0.0);
                float4 reflClip = mul(_ReflVP, float4(posWS, 1.0));
                if (reflClip.w <= 1e-4)
                    return false;
                float2 rUvBase = (reflClip.xy / reflClip.w) * 0.5 + 0.5;
                if (rUvBase.x < 0.001 || rUvBase.x > 0.999 || rUvBase.y < 0.001 || rUvBase.y > 0.999)
                    return false;
                float2 rUv = clamp(rUvBase + rippleOffset, float2(0.002, 0.002), float2(0.998, 0.998));
                ghost = SAMPLE_TEXTURE2D(_DancerReflTex, sampler_DancerReflTex, rUv);
                return ghost.a > 0.002;
            }

            float3 BoxProjectDir(float3 refl, float3 posOS, float3 probePos, float3 bMin, float3 bMax)
            {
                float3 bMinMax = lerp(bMin, bMax, step(float3(0.0, 0.0, 0.0), refl));
                float3 rSafe = lerp(refl, float3(1e-5, 1e-5, 1e-5), step(abs(refl), float3(1e-5, 1e-5, 1e-5)));
                float3 t = (bMinMax - posOS) / rSafe;
                float tMin = min(min(t.x, t.y), t.z);
                return refl * tMin + (posOS - probePos);
            }

            float2 DirToPanoUv(float3 d, float forwardNegZ)
            {
                float zComp = forwardNegZ > 0.5 ? -d.z : d.z;
                float u = atan2(d.x, zComp) * 0.15915494 + 0.5;
                // Unity bottom-up v = 0.5 + asin(y)/pi -> multiplied by _EnvPano_ST handles KTX2 Y-flip cleanly
                float v = 0.5 + asin(clamp(d.y, -1.0, 1.0)) * 0.31830989;
                return float2(u, v) * _EnvPano_ST.xy + _EnvPano_ST.zw;
            }

            float SeaHash(float2 p)
            {
                return frac(sin(dot(p, float2(127.1, 311.7))) * 43758.5453);
            }

            float SeaNoise(float2 p)
            {
                float2 i = floor(p);
                float2 f = frac(p);
                f = f * f * (3.0 - 2.0 * f);
                return lerp(
                    lerp(SeaHash(i), SeaHash(i + float2(1.0, 0.0)), f.x),
                    lerp(SeaHash(i + float2(0.0, 1.0)), SeaHash(i + float2(1.0, 1.0)), f.x),
                    f.y);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);
                float3 posWS = TransformObjectToWorld(IN.positionOS.xyz);
                OUT.posWS = posWS;
                OUT.positionCS = TransformWorldToHClip(posWS);
                OUT.uv = IN.uv;
                OUT.uv1 = IN.uv1;
                float3 posVS = TransformWorldToView(posWS);
                OUT.viewDepth = -posVS.z;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);

                float g = max(0.0, _Gain);
                float3 waterCol = float3(0.0, 0.0, 0.0);
                float waterAlpha = 1.0;

                if (_WaterMode < 0.5)
                {
                    // Mode 0: YangShuo 11.shader_origin_mtlx.data dual-layer masked river water
                    float atten = saturate(1.0 - (IN.viewDepth / max(_WaterParams.w, 1.0) - 0.4));
                    float2 maskUv = IN.uv1 * _WaterMask_ST.xy + _WaterMask_ST.zw;
                    float4 wMask = SAMPLE_TEXTURE2D(_WaterMask, sampler_WaterMask, maskUv);

                    // Match glTF V convention (v_gltf = 1 - v_unity) for flow scroll
                    float2 uv1Gltf = float2(IN.uv1.x, 1.0 - IN.uv1.y);
                    float tFlow = _Clock * 0.05;
                    float2 uvN1 = uv1Gltf * _MainTile.xy + frac(_MainTile.zw * tFlow);
                    float2 uvN2 = uv1Gltf * _DetailTile.xy + frac(_DetailTile.zw * tFlow);
                    float3 n1 = SAMPLE_TEXTURE2D(_Bump1, sampler_Bump1, uvN1).xyz * 2.0 - 1.0;
                    float3 n2 = SAMPLE_TEXTURE2D(_Bump2, sampler_Bump2, uvN2).xyz * 2.0 - 1.0;

                    float sc1 = _WaterParams.x * atten;
                    float sc2 = _WaterParams.y * atten * wMask.g;
                    float3 nSum = normalize(
                        float3(n1.xy * sc1, max(n1.z, 0.01)) +
                        float3(n2.xy * sc2, max(n2.z, 0.01)));

                    float2 baseGltf = float2(IN.uv.x, 1.0 - IN.uv.y);
                    float2 wUvGltf = clamp(baseGltf + nSum.xy * (_WaterParams.z * (1.0 - wMask.r)), float2(0.002, 0.002), float2(0.998, 0.998));
                    float2 wUvUnity = float2(wUvGltf.x, 1.0 - wUvGltf.y) * _BaseMap_ST.xy + _BaseMap_ST.zw;
                    float4 baseTex = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, wUvUnity, -0.25);
                    waterCol = baseTex.rgb * _BaseColor.rgb;
                    waterAlpha = baseTex.a * _BaseColor.a;

                    if (_DancerReflGain > 0.001)
                    {
                        float4 ghost;
                        if (TrySampleDancerReflection(IN.posWS, nSum.xy * float2(0.022, 0.042), ghost))
                        {
                            float3 gRgb = ghost.rgb / max(ghost.a, 0.002);
                            float rVis = (1.0 - wMask.r) * (1.0 - smoothstep(10.0, 28.0, IN.viewDepth)) * 0.72 * _DancerReflGain;
                            waterCol = lerp(waterCol, gRgb * _WaterReflTint.rgb, clamp(ghost.a * rVis, 0.0, 0.76));
                        }
                    }
                }
                else if (_WaterMode < 1.5)
                {
                    // Mode 1: Madagascar 85.mtlx & CoastalRetreat 18.mtlx box-projected reflection water
                    // Convert Unity LH world space -> Web RH StageRoot space: (x, y, -z)
                    float3 stagePosRh = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                    float3 camWS = GetCameraPositionWS();
                    float3 stageCamRh = float3(camWS.x, camWS.y, -camWS.z);
                    float3 posOS = stagePosRh - _WaterShift.xyz;
                    float3 camOS = stageCamRh - _WaterShift.xyz;
                    float distToCam = length(camOS - posOS);
                    float3 viewOS = (camOS - posOS) / max(distToCam, 1e-5);

                    float wFall = saturate(1.0 - smoothstep(0.0, max(_WaveDist.z, 0.1), distToCam));
                    float2 pXZ = posOS.xz;

                    float3 bn1 = SAMPLE_TEXTURE2D(_Bump1, sampler_Bump1, pXZ * _WaveTile1.xy + _WaveTile1.zw * _Clock).xyz * 2.0 - 1.0;
                    float3 nAcc = float3(bn1.xy * (_WaveDist.x * wFall), max(bn1.z, 0.01));
                    if (_WaterFlags.w > 0.5)
                    {
                        float3 bn2 = SAMPLE_TEXTURE2D(_Bump2, sampler_Bump2, pXZ * _WaveTile2.xy + _WaveTile2.zw * _Clock).xyz * 2.0 - 1.0;
                        nAcc += float3(bn2.xy * (_WaveDist.y * wFall), max(bn2.z, 0.01));
                    }
                    float3 nNorm = normalize(nAcc);
                    float3 nWorld = float3(nNorm.x, nNorm.z, nNorm.y);

                    float shoreMask = 0.0;
                    if (_WaterFlags.x > 0.5)
                    {
                        float3 reflDir = reflect(-viewOS, nWorld);
                        float3 boxDir = normalize(BoxProjectDir(reflDir, posOS, _ProbePos.xyz, _BoxMin.xyz, _BoxMax.xyz));
                        float2 panoUv = DirToPanoUv(boxDir, _WaterFlags.z);
                        float3 envCol = SAMPLE_TEXTURE2D_LOD(_EnvPano, sampler_EnvPano, panoUv, 0.0).rgb * _EnvIntensity;
                        waterCol += envCol;
                    }
                    if (_WaterFlags.y > 0.5)
                    {
                        float2 baseGltf = float2(IN.uv.x, 1.0 - IN.uv.y) + nWorld.xz * _WaveDist.w;
                        float2 proxyUv = float2(baseGltf.x, 1.0 - baseGltf.y) * _BaseMap_ST.xy + _BaseMap_ST.zw;
                        float4 proxyTex = SAMPLE_TEXTURE2D_BIAS(_BaseMap, sampler_BaseMap, proxyUv, -0.25);
                        shoreMask = proxyTex.a;
                        if (_WaterFlags.x > 0.5)
                        {
                            waterCol = lerp(waterCol, proxyTex.rgb, proxyTex.a);
                        }
                        else
                        {
                            waterCol = proxyTex.rgb;
                            waterAlpha = proxyTex.a;
                        }
                    }

                    if (_DancerReflGain > 0.001)
                    {
                        float4 ghost;
                        if (TrySampleDancerReflection(IN.posWS, nWorld.xz * float2(0.028, 0.052), ghost))
                        {
                            float3 gRgb = ghost.rgb / max(ghost.a, 0.002);
                            float fres = 0.28 + 0.72 * pow(1.0 - saturate(viewOS.y), 3.0);
                            float distFade = 1.0 - smoothstep(9.0, 34.0, distToCam);
                            float rVis = fres * distFade * (1.0 - shoreMask * 0.85) * _DancerReflGain;
                            waterCol = lerp(waterCol, gRgb * _WaterReflTint.rgb, clamp(ghost.a * rVis, 0.0, 0.78));
                        }
                    }
                }
                else
                {
                    // Mode 2: BeachfrontCinema seamless twilight sea
                    float3 stagePosRh = float3(IN.posWS.x, IN.posWS.y, -IN.posWS.z);
                    float3 camWS = GetCameraPositionWS();
                    float3 stageCamRh = float3(camWS.x, camWS.y, -camWS.z);
                    float3 posOS = stagePosRh - _WaterShift.xyz;
                    float3 camOS = stageCamRh - _WaterShift.xyz;
                    float3 vDir = normalize(camOS - posOS);
                    float fres = pow(1.0 - saturate(vDir.y), 3.5);
                    float2 wP = posOS.xz * 0.18;
                    float r1 = SeaNoise(wP + float2(_Clock * 0.18, -_Clock * 0.12));
                    float r2 = SeaNoise(wP * 2.4 + float2(-_Clock * 0.24, _Clock * 0.15));
                    float rip = (r1 * 0.6 + r2 * 0.4) - 0.5;
                    float3 deepCol = float3(0.014, 0.018, 0.028);
                    float3 midCol = float3(0.028, 0.033, 0.045);
                    float3 horCol = float3(0.068, 0.060, 0.058);
                    waterCol = lerp(deepCol, midCol, saturate(fres * 1.2 + rip * 0.08));
                    waterCol = lerp(waterCol, horCol, smoothstep(0.55, 1.0, fres + rip * 0.05));
                }

                if (_IsTransparent > 0.5)
                {
                    waterAlpha *= saturate(g);
                }

                return half4(waterCol * g, waterAlpha);
            }
            ENDHLSL
        }
    }
}
