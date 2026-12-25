Shader "Lumina/SteppeSurface"
{
    Properties
    {
        _SurfaceMode ("Mode 0=Deck 1=Earth 2=Grass 3=Stone 4=Timber 5=Cotton 6=Wheel", Float) = 0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        _BaseMap ("Base Map", 2D) = "white" {}
        _BumpMap ("Bump Map", 2D) = "bump" {}
        _DataMap ("Data Map (Roughness)", 2D) = "white" {}
        _LightMap ("LightMap (UV1 AO/Sky/Horizon)", 2D) = "white" {}
        _ClayMap ("Clay Map", 2D) = "white" {}
        _ClayNMap ("Clay Normal", 2D) = "bump" {}
        _PrairieMap ("Prairie Map", 2D) = "white" {}
        _PrairieNMap ("Prairie Normal", 2D) = "bump" {}
        _AerialMap ("Aerial Map", 2D) = "white" {}
        _CumulusMap ("Cumulus Map", 2D) = "black" {}
        _RootsMap ("Grass Roots Shade", 2D) = "black" {}
        _Sun ("Sun Dir RH", Vector) = (-0.5063, 0.4695, -0.7235, 0)
        _Gain ("Gain", Float) = 1.0
        _Clock ("Clock", Float) = 0.0
        _LightLevel ("Light Level", Float) = 1.0
        _ContactBody ("Dancer Contact XZ", Vector) = (0, 0, 0, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "RenderType"="Opaque" "Queue"="Geometry" }
        Pass
        {
            Cull [_Cull]
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ UNITY_SINGLE_PASS_STEREO STEREO_INSTANCING_ON STEREO_MULTIVIEW_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_BaseMap);     SAMPLER(sampler_BaseMap);
            TEXTURE2D(_BumpMap);     SAMPLER(sampler_BumpMap);
            TEXTURE2D(_DataMap);     SAMPLER(sampler_DataMap);
            TEXTURE2D(_LightMap);    SAMPLER(sampler_LightMap);
            TEXTURE2D(_ClayMap);     SAMPLER(sampler_ClayMap);
            TEXTURE2D(_ClayNMap);    SAMPLER(sampler_ClayNMap);
            TEXTURE2D(_PrairieMap);  SAMPLER(sampler_PrairieMap);
            TEXTURE2D(_PrairieNMap); SAMPLER(sampler_PrairieNMap);
            TEXTURE2D(_AerialMap);   SAMPLER(sampler_AerialMap);
            TEXTURE2D(_CumulusMap);  SAMPLER(sampler_CumulusMap);
            TEXTURE2D(_RootsMap);    SAMPLER(sampler_RootsMap);

            TEXTURE2D(_LuminaEnvHdr); SAMPLER(sampler_LuminaEnvHdr);
            float _LuminaEnvHasHdr;

            CBUFFER_START(UnityPerMaterial)
                float _SurfaceMode;
                float4 _Sun;
                float _Gain;
                float _Clock;
                float _LightLevel;
                float4 _ContactBody;
            CBUFFER_END

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float4 tangentOS  : TANGENT;
                float2 uv0        : TEXCOORD0;
                float2 uv1        : TEXCOORD1;
                float4 color      : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 p          : TEXCOORD0; // Web RH stage-local pos
                float3 n0         : TEXCOORD1; // Web RH normal
                float4 tan0       : TEXCOORD2; // Web RH tangent
                float2 tile       : TEXCOORD3; // Original glTF UV0
                float2 lightUV    : TEXCOORD4; // Original glTF UV1
                float3 paint      : TEXCOORD5; // Vertex color (or pre-lit grass blade color)
                float2 flow       : TEXCOORD6; // (wind, groundWindow)
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float PI_N = 3.14159265359;
            static const float3 amber = float3(1.0, 0.731, 0.395);

            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }
            float rockNoise(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f *= f * (3.0 - 2.0 * f);
                return lerp(lerp(hash21(i), hash21(i + float2(1.0, 0.0)), f.x),
                            lerp(hash21(i + float2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
            }
            float softLine(float d, float w)
            {
                float px = max(1e-5, fwidth(d));
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, 1.8 * w / px);
            }
            float wave(float2 xz, float t)
            {
                float a = sin(xz.x * 0.52 + xz.y * 0.31 - t * 2.15);
                float b = sin(xz.x * 0.27 - xz.y * 0.64 - t * 1.48);
                return 0.55 * a + 0.45 * b;
            }
            float gust(float t)
            {
                return 0.5 + 0.5 * sin(t * 0.72) * cos(t * 0.31);
            }
            float3 steppeDiffuse(float lightLevel)
            {
                return lerp(float3(0.106, 0.153, 0.229), float3(0.237, 0.312, 0.441), lightLevel);
            }
            float groundWindow(float3 p, float t)
            {
                float3 sun = _Sun.xyz;
                float2 q = p.xz - p.y * sun.xz / sun.y;
                float2 passZW = float2(t * 5.1, t * 1.03);
                float2 uv = (q - passZW) * float2(1.0, -1.0) / 3030.0 + 0.5;
                float cover = SAMPLE_TEXTURE2D_LOD(_CumulusMap, sampler_CumulusMap, uv, 1.6).r;
                float2 r = (q - passZW - float2(626.0, -14.0)) / float2(118.0, 267.0);
                cover *= 1.0 - 0.71 * exp2(-dot(r, r));
                return 0.971 - 0.26 * cover;
            }
            float3 bumpNormal(float3 n0, float4 tan0, float3 texel, float strength)
            {
                float3 n = normalize(n0);
                float3 t = normalize(tan0.xyz - n * dot(n, tan0.xyz));
                float3 b = cross(n, t) * tan0.w;
                return normalize(n + strength * (t * (texel.r * 2.0 - 1.0) + b * (texel.g * 2.0 - 1.0)));
            }
            float normalVariance(float3 n)
            {
                float3 dx = ddx(n), dy = ddy(n);
                return dot(dx, dx) + dot(dy, dy);
            }
            float ggx(float3 n, float3 v, float3 l, float a, float varN)
            {
                float3 h = normalize(v + l);
                float nh = max(0.0, dot(n, h));
                float nv = max(0.025, dot(n, v));
                float nl = max(0.0, dot(n, l));
                float a2 = min(1.0, a * a + min(0.16, 0.5 * varN));
                float d = nh * nh * (a2 - 1.0) + 1.0;
                float k = sqrt(a2) * 0.5;
                return min(30.0, nl * a2 / (12.56637 * d * d * lerp(nv, 1.0, k) * lerp(nl, 1.0, k)));
            }
            float3 reflectionProbe(float3 v, float3 n)
            {
                float3 r = reflect(-v, n);
                if (_LuminaEnvHasHdr > 0.5)
                {
                    float2 uv = float2(atan2(r.x, -r.z) / (2.0 * PI_N) + 0.5, asin(clamp(r.y, -1.0, 1.0)) / PI_N + 0.5);
                    return min(float3(2.0, 2.0, 2.0), SAMPLE_TEXTURE2D(_LuminaEnvHdr, sampler_LuminaEnvHdr, uv).rgb);
                }
                return lerp(float3(0.12, 0.16, 0.10), float3(0.32, 0.52, 0.78), saturate(r.y * 0.5 + 0.5));
            }
            float3 fieldLight(float3 n, float3 atlas, float cloud)
            {
                float light = max(0.03, dot(n, _Sun.xyz));
                float3 sky = steppeDiffuse(_LightLevel) * (0.24 + 0.76 * atlas.g);
                return (sky + amber * cloud * (0.072 + 1.71 * light)) * (0.46 + 0.54 * atlas.r);
            }
            float3 Aces(float3 c) { return saturate((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)); }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                float3 ws = TransformObjectToWorld(IN.positionOS.xyz);
                float3 nWS = TransformObjectToWorldNormal(IN.normalOS);
                float3 tWS = TransformObjectToWorldDir(IN.tangentOS.xyz);

                float3 p = float3(ws.x, ws.y, -ws.z);
                float3 n0 = normalize(float3(nWS.x, nWS.y, -nWS.z));
                float4 tan0 = float4(normalize(float3(tWS.x, tWS.y, -tWS.z)), IN.tangentOS.w);
                // Recover exact glTF top-down UV0 & UV1 (undoing glTFast Mesh V-flip)
                float2 tile = float2(IN.uv0.x, 1.0 - IN.uv0.y);
                float2 lightUV = float2(IN.uv1.x, 1.0 - IN.uv1.y);
                float3 paint = IN.color.rgb;
                float2 flow = float2(0.0, 1.0);
                float3 delta = float3(0.0, 0.0, 0.0);

                if (_SurfaceMode < 1.5)
                {
                    // Deck & Earth pasture
                    flow = float2(wave(p.xz, _Clock), groundWindow(p, _Clock));
                }
                else if (_SurfaceMode < 2.5)
                {
                    // Feather grass blades (exact steppe-grass.js blades.bend)
                    float strength = wave(p.xz, _Clock);
                    float tip = tile.y;
                    float dry = smoothstep(-0.07, 0.21, paint.r - paint.g);
                    float3 root = float3(0.022, 0.051, 0.031);
                    float3 seed = lerp(float3(0.154, 0.211, 0.096), float3(0.412, 0.314, 0.14), dry);
                    float exposed = 0.23 + 0.77 * abs(dot(n0, _Sun.xyz));
                    float light = groundWindow(p, _Clock) * (0.5 + 0.62 * exposed + 0.22 * tip);
                    float3 leaf = lerp(root, seed, tip * (1.32 - 0.32 * tip));
                    paint = leaf * (steppeDiffuse(_LightLevel) + float3(1.0, 0.87, 0.66) * light) * (0.94 + 0.07 * strength);
                    delta = tip * tip * float3(0.055 * strength, -0.019 * abs(strength), 0.021 * strength);
                }
                else if (_SurfaceMode > 4.5 && _SurfaceMode < 5.5)
                {
                    // Wind prayers cotton banners (exact steppe-grass.js banners.bend)
                    float f = tile.y;
                    float wnd = wave(p.xz, _Clock);
                    float flap = sin(6.1 * _Clock - 10.0 * f + p.x * 3.61);
                    float fold = sin(4.72 * _Clock + 9.5 * tile.x - 7.0 * tile.y);
                    float lift = gust(_Clock) * 0.093;
                    delta = f * float3(lift + 0.034 * wnd, lift * 0.48 + 0.013 * fold, 0.031 * flap + 0.022 * fold + 0.12 * wnd);
                }

                p += delta;
                float3 wsDisplaced = float3(p.x, p.y, -p.z);
                OUT.positionCS = TransformWorldToHClip(wsDisplaced);
                OUT.p = p;
                OUT.n0 = n0;
                OUT.tan0 = tan0;
                OUT.tile = tile;
                OUT.lightUV = lightUV;
                OUT.paint = paint;
                OUT.flow = flow;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(IN);
                float3 p = IN.p;
                float3 camWS = GetCameraPositionWS();
                float3 eye = float3(camWS.x, camWS.y, -camWS.z);
                float3 v = normalize(eye - p);
                float3 sun = _Sun.xyz;
                float2 tile = IN.tile;
                float3 atlas = SAMPLE_TEXTURE2D(_LightMap, sampler_LightMap, IN.lightUV).rgb;
                float3 c = float3(0.0, 0.0, 0.0);

                if (_SurfaceMode < 1.5)
                {
                    // 0 = Deck (packed clay clearing blending seamlessly into prairie), 1 = Earth (rolling steppe pasture)
                    float r = length(p.xz);
                    float wnd = IN.flow.x;
                    float3 field = SAMPLE_TEXTURE2D_BIAS(_AerialMap, sampler_AerialMap, p.xz * 0.036, 2.4).rgb;
                    float2 tuft = tile * 1.72 + 0.025 * field.rg;
                    float3 turf = SAMPLE_TEXTURE2D(_PrairieMap, sampler_PrairieMap, tuft).rgb;
                    float3 relief = SAMPLE_TEXTURE2D(_PrairieNMap, sampler_PrairieNMap, tuft).rgb;
                    float patchiness = field.r + 0.016 * wnd + 0.24 * (turf.r - 0.08);
                    float dry = smoothstep(0.091, 0.288, patchiness);
                    float3 leaves = lerp(float3(0.072, 0.114, 0.051), float3(0.197, 0.189, 0.091), dry);
                    leaves += float3(0.063, 0.04, 0.017) * smoothstep(0.098, 0.164, turf.r);
                    leaves *= 0.64 + 0.58 * smoothstep(0.03, 0.14, turf.r) + 0.126 * wnd;

                    float3 baseColour = leaves;
                    float bump = 0.31;
                    float cover = 1.0;
                    float3 grain = float3(0.5, 0.5, 0.5);

                    if (_SurfaceMode < 0.5)
                    {
                        float edge = r + 1.65 * (field.g - 0.12) + 1.42 * (turf.r - 0.08);
                        cover = max(smoothstep(1.17, 2.32, edge), smoothstep(2.04, 2.39, r));
                        float2 earthUv = tile * 1.32;
                        grain = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, earthUv).rgb;
                        float3 soil = SAMPLE_TEXTURE2D(_ClayMap, sampler_ClayMap, earthUv).rgb * float3(1.1, 1.035, 0.955) * (0.56 + 0.44 * grain.r);
                        baseColour = lerp(soil, leaves, cover);
                        relief = lerp(SAMPLE_TEXTURE2D(_ClayNMap, sampler_ClayNMap, earthUv).rgb, relief, cover);
                        bump = lerp(0.51, 0.31, cover);
                    }

                    float3 n = bumpNormal(IN.n0, IN.tan0, relief, bump);
                    float visible = 0.1 + 0.9 * smoothstep(-0.038, 0.038, 0.48869219 - atlas.b * 0.56);
                    float direct = IN.flow.y * visible;
                    float light = max(0.03, dot(n, sun));
                    float3 sky = steppeDiffuse(_LightLevel) * (0.36 + 0.64 * atlas.g);
                    float3 sunlit = float3(1.0, 0.881, 0.695) * direct * (0.09 + 1.55 * light);
                    c = baseColour * (sky + sunlit) * (0.46 + 0.54 * atlas.r);

                    if (_SurfaceMode < 0.5)
                    {
                        float lobe = max(0.0, dot(n, normalize(v + sun)));
                        lobe *= lobe; lobe *= lobe;
                        c += sunlit * (1.0 - cover) * 0.024 * (1.0 - grain.g) * lobe;
                    }

                    c *= 1.0 - (0.14 + 0.18 * direct) * SAMPLE_TEXTURE2D(_RootsMap, sampler_RootsMap, p.xz / 18.0 + 0.5).r;
                    float3 haze = lerp(float3(0.062, 0.107, 0.15), float3(0.206, 0.259, 0.168), _LightLevel);
                    c = lerp(c, haze, 0.33 * smoothstep(8.0, 21.8, r));

                    // Soft dancer grounding contact shadow
                    float2 dDancer = p.xz - float2(_ContactBody.x, -_ContactBody.z);
                    c *= 1.0 - 0.34 * exp(-dot(dDancer, dDancer) * 4.5);
                }
                else if (_SurfaceMode < 2.5)
                {
                    // 2 = Feather grass blades
                    c = IN.paint * (0.88 + 0.12 * tile.x) * (0.76 + 0.24 * atlas.r);
                }
                else if (_SurfaceMode < 3.5)
                {
                    // 3 = Stone Ovoo cairn (exact steppe-grass.js stones)
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile * 0.34).rgb, 0.76);
                    float3 stone = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile * 0.34).rgb;
                    float rough = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile * 0.34).g;
                    float horizon = smoothstep(-0.006, 0.006, atan2(sun.y, length(sun.xz)) - atlas.b * 0.56);
                    float key = groundWindow(p, _Clock) * (0.21 + 0.79 * horizon);
                    c = (IN.paint * 0.76 + stone * 0.63) * (fieldLight(n, atlas, key) + steppeDiffuse(_LightLevel) * 0.22);
                    c += amber * key * ggx(n, v, sun, 0.38 + rough * 0.49, normalVariance(n)) * 0.11;
                }
                else if (_SurfaceMode < 4.5)
                {
                    // 4 = Timber Larch pole (exact steppe-grass.js larch)
                    float band = rockNoise(tile * float2(64.0, 4.1));
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.28);
                    float key = groundWindow(p, _Clock);
                    c = (0.63 + 0.61 * band) * IN.paint * (fieldLight(n, atlas, key) + 0.54 * steppeDiffuse(_LightLevel));
                }
                else if (_SurfaceMode < 5.5)
                {
                    // 5 = Cotton Tibetan Wind Prayers banners (exact steppe-grass.js banners)
                    float2 hem = abs(tile - 0.5);
                    float border = softLine(max(hem.x, hem.y) - 0.42, 0.012);
                    float wear = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile * 0.4).g;
                    float3 pigment = lerp(IN.paint, float3(0.76, 0.608, 0.37), 0.065 + 0.29 * border + 0.21 * wear);
                    float sunlight = 0.32 + 0.78 * abs(dot(normalize(IN.n0), sun));
                    c = pigment * (steppeDiffuse(_LightLevel) + amber * groundWindow(p, _Clock) * sunlight) * (0.73 + 0.48 * wear) * (0.79 + 0.21 * atlas.r);
                }
                else
                {
                    // 6 = BellMetal PrayerWheel & WindHorse (exact steppe-grass.js wheel)
                    float patina = rockNoise(tile * 23.0);
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.24);
                    float rough = 0.186 + 0.264 * patina;
                    float key = groundWindow(p, _Clock);
                    float hl = ggx(n, v, sun, rough, normalVariance(n));
                    float3 metal = lerp(IN.paint, float3(0.057, 0.163, 0.14), 0.78 * smoothstep(0.56, 0.88, patina));
                    float3 edge = reflectionProbe(v, n);
                    c = metal * (0.137 + 0.36 * edge * _LightLevel + key * amber * (0.134 + 0.54 * hl + 0.65 * max(dot(n, sun), 0.0))) * (0.61 + 0.39 * atlas.r);
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
