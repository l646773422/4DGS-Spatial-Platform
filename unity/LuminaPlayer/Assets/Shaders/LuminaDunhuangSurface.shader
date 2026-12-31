Shader "Lumina/DunhuangSurface"
{
    Properties
    {
        _SurfaceMode ("Mode 0=Floor 1=Fresco 2=Niche 3=Roof 4=SandStone 5=Gilt 6=Bronze 7=Coffers 8=Relief 9=Silk", Float) = 0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        _BaseMap ("Base Map", 2D) = "white" {}
        _BumpMap ("Bump Map", 2D) = "bump" {}
        _DataMap ("Data Map (Roughness/Age)", 2D) = "white" {}
        _LightMap ("LightMap (UV1 AO/Bounce)", 2D) = "white" {}
        _Sun ("Sun Dir RH", Vector) = (0.1298, 0.5299, 0.8381, 0)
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
            #include "LuminaActorShadowCommon.hlsl"

            TEXTURE2D(_BaseMap);      SAMPLER(sampler_BaseMap);
            TEXTURE2D(_BumpMap);      SAMPLER(sampler_BumpMap);
            TEXTURE2D(_DataMap);      SAMPLER(sampler_DataMap);
            TEXTURE2D(_LightMap);     SAMPLER(sampler_LightMap);
            TEXTURE2D(_LuminaEnvHdr); SAMPLER(sampler_LuminaEnvHdr);
            float _LuminaEnvHasHdr;

            float4 _DunhuangWicks[12];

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
                float3 p          : TEXCOORD0;
                float3 n0         : TEXCOORD1;
                float4 tan0       : TEXCOORD2;
                float2 tile       : TEXCOORD3;
                float2 lightUV    : TEXCOORD4;
                float3 paint      : TEXCOORD5;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            static const float PI_N = 3.14159265359;
            static const float3 daylight = float3(1.0, 0.92, 0.8);
            static const float3 flameCol = float3(1.0, 0.52, 0.18);

            float bell(float x) { return exp2(-x * x); }
            float schlick(float f0, float nv) { return f0 + (1.0 - f0) * pow(1.0 - clamp(nv, 0.0, 1.0), 5.0); }
            float softLine(float d, float w)
            {
                float px = max(1e-5, fwidth(d));
                return (1.0 - smoothstep(w, w + px, abs(d))) * min(1.0, 1.8 * w / px);
            }
            float wave(float2 xz, float t)
            {
                return 0.55 * sin(xz.x * 0.52 + xz.y * 0.31 - t * 2.15) + 0.45 * sin(xz.x * 0.27 - xz.y * 0.64 - t * 1.48);
            }
            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }
            float colourNoise(float2 p)
            {
                float2 i = floor(p), f = frac(p);
                f *= f * (3.0 - 2.0 * f);
                return lerp(lerp(hash21(i), hash21(i + float2(1.0, 0.0)), f.x),
                            lerp(hash21(i + float2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
            }
            float3 bumpNormal(float3 n0, float4 tan0, float3 texel, float strength)
            {
                float3 n = normalize(n0);
                float3 t = normalize(tan0.xyz - n * dot(n, tan0.xyz));
                float3 b = cross(n, t) * tan0.w;
                return normalize(n + strength * (t * (texel.r * 2.0 - 1.0) + b * (texel.g * 2.0 - 1.0)));
            }
            float3 reflectionProbe(float3 v, float3 n)
            {
                float3 r = reflect(-v, n);
                if (_LuminaEnvHasHdr > 0.5)
                {
                    float2 uv = float2(atan2(r.x, -r.z) / (2.0 * PI_N) + 0.5, asin(clamp(r.y, -1.0, 1.0)) / PI_N + 0.5);
                    return min(float3(2.0, 2.0, 2.0), SAMPLE_TEXTURE2D(_LuminaEnvHdr, sampler_LuminaEnvHdr, uv).rgb);
                }
                return float3(0.18, 0.11, 0.06);
            }
            float lampFalloff(float3 d, float3 n, float r)
            {
                float falloff = (1.0 - smoothstep(4.12, 10.32, r)) / (r + 0.071);
                float nl = max(0.021, dot(n, d) * rsqrt(r + 0.001));
                return falloff * (0.062 + 0.94 * nl);
            }
            float lampPools(float3 p, float3 n)
            {
                float pool = 0.0;
                [unroll]
                for (int i = 0; i < 12; i++)
                {
                    float4 w = _DunhuangWicks[i];
                    float3 d = w.xyz - p;
                    float r = dot(d, d);
                    if (r > 10.32 || w.w <= 0.0) continue;
                    pool += w.w * lampFalloff(d, n, r);
                }
                return 0.418 * pool;
            }
            float3 caveLight(float pool, float3 atlas)
            {
                float2 bake = 4.0 * atlas.gb * atlas.gb;
                float ao = 0.36 + 0.64 * atlas.r;
                float fill = 0.41;
                float3 ambient = float3(0.9, 0.61, 0.438) * 0.112;
                float3 bounce = float3(bake.y, lerp(bake.y, bake.x, 0.66), bake.x);
                return ao * (ambient + fill * bounce + flameCol * pool);
            }
            float3 enclosure(float3 p, float3 n, float3 atlas)
            {
                return caveLight(lampPools(p, n), atlas);
            }
            float windowLight(float3 p, float3 sun)
            {
                float2 q = p.xy - p.z * sun.xy / sun.z - float2(0.0, 0.8);
                return 1.0 - smoothstep(0.68, 1.43, length(q * float2(1.0, 0.76)));
            }
            float windowOnWall(float3 p)
            {
                float2 q = (p.xy - float2(-0.58, 1.28)) / float2(2.13, 2.28);
                return 1.0 - smoothstep(0.21, 1.26, dot(q, q));
            }
            float3 sunPool(float3 n, float win)
            {
                return daylight * win * (0.14 + 1.74 * max(0.0, dot(_Sun.xyz, n)));
            }
            float3 goldLeaf(float3 v, float3 n, float wear, float phase)
            {
                float nh = max(0.0, dot(n, normalize(_Sun.xyz + v)));
                float metal = pow(nh, 44.0) * max(0.0, dot(_Sun.xyz, n));
                float grazing = 1.0 - clamp(dot(v, n), 0.0, 1.0);
                float3 refl = reflectionProbe(v, n);
                float3 leaf = float3(0.58, 0.35, 0.08);
                float3 bole = float3(0.26, 0.05, 0.03);
                float lustre = phase * (0.228 + 1.25 * metal + 0.34 * grazing * grazing * grazing);
                float3 surface = leaf * (0.145 + lustre + refl * 0.34) + daylight * 0.09 * lustre;
                return lerp(surface, bole, smoothstep(0.372, 0.791, wear));
            }
            float lotusDistance(float2 pt, float r)
            {
                float theta = atan2(pt.y, pt.x);
                float x = abs(frac(theta * (16.0 / PI_N) + 0.5) - 0.5) * 0.374;
                float y = abs(r - 1.895);
                float width = 0.115 * (1.0 - smoothstep(0.025, 0.182, y));
                float petal = max(x - width, y - 0.18);
                return clamp(0.5 + 4.0 * petal, 0.0, 1.0);
            }
            float floorContactShadow(float2 pt, float r, float deck)
            {
                float contact = 1.0 - 0.48 * bell((r - 2.19) / 0.074) * (1.0 - deck);
                if (r > 2.17)
                {
                    float2 mirrored = float2(abs(pt.x), pt.y);
                    float nearest = 4.0;
                    [unroll]
                    for (int i = 1; i < 12; i += 2)
                    {
                        float2 off = mirrored - _DunhuangWicks[i].xz;
                        nearest = min(nearest, dot(off, off));
                    }
                    contact *= (1.0 - 0.87 * exp2(-nearest * 26.0)) * (1.0 - 0.51 * exp2(-nearest * 6.7));
                    float2 foot = max(abs(mirrored - float2(2.28, -5.66)) - float2(0.331, 0.39), 0.0);
                    contact *= 1.0 - 0.82 * exp2(-dot(foot, foot) * 26.0);
                }
                return contact;
            }
            float3 paintedSilk(float2 uv, float3 plaster)
            {
                float2 grid = uv + plaster.xy * 0.021;
                float2 cell = frac(grid) - 0.5;
                float2 corner = frac(grid + 0.5) - 0.5;
                float r = length(cell);
                float az = atan2(cell.y, cell.x);
                float inset = abs(fmod(floor(grid.x) + floor(grid.y), 2.0));
                float diamond = abs(cell.x) + abs(cell.y);
                float3 sea = float3(0.031, 0.097, 0.093);
                float3 iron = float3(0.163, 0.036, 0.023);
                float3 cream = float3(0.47, 0.298, 0.121);
                float3 keyline = float3(0.054, 0.031, 0.019);
                float3 baseC = lerp(sea, iron, inset * 0.77);
                float fillet = max(softLine(diamond - 0.48, 0.008), softLine(diamond - 0.412, 0.004));
                float3 col = lerp(baseC, float3(0.102, 0.173, 0.12), smoothstep(0.46, 0.58, diamond));
                col = lerp(col, cream, 0.66 * fillet);
                float shape = r - 0.196 - 0.076 * cos(az * 8.0) - 0.021 * sin(az * 16.0);
                col = lerp(col, lerp(iron, sea, inset), 1.0 - smoothstep(-0.004, 0.006, shape));
                col = lerp(col, keyline, softLine(shape, 0.014));
                col = lerp(col, cream, 0.78 * softLine(shape - 0.012, 0.005));
                float petal = softLine(r - 0.12 - 0.062 * cos(az * 8.0), 0.011) + softLine(r - 0.068, 0.014);
                col = lerp(col, float3(0.386, 0.142, 0.061), clamp(petal, 0.0, 1.0));
                float dr = length(corner), angle = atan2(corner.x, corner.y);
                float petalEnd = 0.103 + 0.051 * cos(4.0 * angle);
                float quatrefoil = softLine(dr - petalEnd, 0.008) + softLine(dr - 0.032, 0.017);
                float anther = softLine(dr - 0.211, 0.006) * smoothstep(-0.38, 0.08, cos(angle * 16.0));
                float bead = softLine(r - 0.039, 0.029);
                return lerp(col, cream, clamp(bead + 0.74 * quatrefoil + 0.57 * anther, 0.0, 1.0));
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
                float2 tile = float2(IN.uv0.x, 1.0 - IN.uv0.y);

                if (_SurfaceMode > 8.5)
                {
                    // Flying silk ribbon flutter (exact grotto-surfaces.js Silk.bend)
                    float f = tile.y;
                    float a = sin(3.14159 * f);
                    float flow = wave(p.xz, _Clock);
                    float turn = sin(3.46 * _Clock + 17.0 * f + tile.x * 2.65);
                    p += a * float3(0.117 * flow, 0.063 * turn, 0.084 * flow);
                }

                OUT.positionCS = TransformWorldToHClip(float3(p.x, p.y, -p.z));
                OUT.p = p;
                OUT.n0 = normalize(float3(nWS.x, nWS.y, -nWS.z));
                OUT.tan0 = float4(normalize(float3(tWS.x, tWS.y, -tWS.z)), IN.tangentOS.w);
                OUT.tile = tile;
                OUT.lightUV = float2(IN.uv1.x, 1.0 - IN.uv1.y);
                OUT.paint = IN.color.rgb;
                return OUT;
            }

            // Exact 1:1 port of ALL 10 surfaces in ar/xr/objects/stage/grotto-surfaces.js + grotto-light.js
            half4 frag(Varyings IN, bool isFrontFace : SV_IsFrontFace) : SV_Target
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

                if (_SurfaceMode < 0.5)
                {
                    // 0 = Floor (Deck & Pavement)
                    float3 colour = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile).rgb;
                    float3 texel = SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb;
                    float r = length(p.xz);
                    float deck = step(r, 2.177);
                    float3 n = bumpNormal(IN.n0, IN.tan0, texel, 0.68 - 0.27 * deck);
                    float edge = 1.0 - smoothstep(0.0, 0.6, 4.0 - abs(p.x));
                    float grit = smoothstep(0.3, 0.73, edge + 0.49 * texel.g);
                    colour = lerp(colour, float3(0.381, 0.226, 0.128), grit);
                    float distField = lotusDistance(p.xz, r);
                    float contact = floorContactShadow(p.xz, r, deck);
                    float win = windowLight(p, sun);
                    float3 amb = enclosure(p, n, atlas);
                    float lineL = 1.0 - smoothstep(0.032, 0.083, abs(distField - 0.5));
                    float border = 1.0 - smoothstep(0.009, 0.024, abs(abs(r - 1.895) - 0.188));
                    float chiselled = max(lineL, border);
                    colour *= 0.72 + 0.11 * texel.r;
                    colour = lerp(colour, float3(0.24, 0.089, 0.025), chiselled * 0.64);
                    float3 pool = sunPool(n, win);
                    float refl = 0.025 * pow(max(0.0, dot(n, normalize(v + sun))), 12.0);
                    c = ((amb + pool) * colour + daylight * refl * pool) * contact;
                    float3 posWS = float3(p.x, p.y, -p.z);
                    float3 nWS = normalize(float3(n.x, n.y, -n.z));
                    c = ApplyLuminaActorShadow(c, posWS, nWS, 1.0);
                }
                else if (_SurfaceMode < 1.5)
                {
                    // 1 = Fresco (Pipa and attendants murals with real pigment aging + 12-lamp soot)
                    float2 layers = tile * float2(2.0, 1.0);
                    float3 baseC = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile).rgb;
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile);
                    float3 clay = SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, layers).rgb;
                    float ochre = 0.906 + 0.29 * clay.r;
                    float smoke = 0.0;
                    [unroll]
                    for (int i = 0; i < 12; i++)
                    {
                        float3 q = p - _DunhuangWicks[i].xyz;
                        float height = max(0.23, q.y);
                        if (height > 2.64 || q.y < -0.22) continue;
                        float side = length(q.xz) / (0.36 + height * 0.387);
                        smoke += bell(side) * smoothstep(-0.22, 0.46, q.y) * (1.0 - smoothstep(1.16, 2.64, height));
                    }
                    float lead = min(1.0, age.g * 1.14);
                    float peel = clamp(0.84 * age.r + 0.4 * clay.r, 0.0, 1.0);
                    float edge = smoothstep(0.12, 0.41, peel) * (1.0 - smoothstep(0.48, 0.83, peel));
                    float3 tone = lerp(baseC * float3(0.92, 0.966, 1.14), float3(0.23, 0.17, 0.14), lead);
                    tone = lerp(tone, float3(0.305, 0.195, 0.112) * ochre, smoothstep(0.28, 0.68, peel));
                    tone *= 1.0 - (0.61 * smoke + 0.12) * age.b;
                    tone = lerp(tone, float3(0.249, 0.171, 0.118), 0.18 + 0.26 * age.b);
                    tone *= 0.63 + 0.474 * clay.g - 0.464 * edge;
                    c = tone * enclosure(p, IN.n0, atlas);
                }
                else if (_SurfaceMode < 2.5)
                {
                    // 2 = Niche (Sanctuary mandorla)
                    float2 q = float2(p.x, p.y - 1.61);
                    float r = length(q);
                    float2 uv = q * 0.346;
                    float3 plaster = SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, uv).rgb;
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, uv);
                    float3 n = bumpNormal(IN.n0, IN.tan0, plaster, 0.54);
                    float a = atan2(q.x, q.y);
                    float feather = sin(32.0 * a + r * 7.0);
                    float rays = softLine(r - 1.3 + 0.14 * feather, 0.019) + softLine(r - 1.289, 0.008);
                    float field = smoothstep(1.342, 1.401, r);
                    float halo = length(q - float2(0.0, 0.599));
                    float3 tint = lerp(float3(0.389, 0.235, 0.121), float3(0.161, 0.042, 0.026), field);
                    tint = lerp(tint, float3(0.076, 0.193, 0.154), smoothstep(1.68, 1.72, r));
                    tint = lerp(tint, float3(0.377, 0.239, 0.135), 0.68 * (1.0 - smoothstep(0.55, 0.69, halo)));
                    tint = lerp(tint, float3(0.37, 0.248, 0.129), age.r);
                    tint *= 0.89 - 0.17 * age.b + 0.37 * plaster.r + 0.14 * clamp(rays, 0.0, 1.0) + 0.048 * feather;
                    tint *= 0.88 + 0.15 * plaster.g;
                    float door = windowOnWall(p);
                    c = tint * (enclosure(p, n, atlas) * 0.39 + daylight * door * (0.43 + 0.31 * max(0.0, dot(n, sun))));
                }
                else if (_SurfaceMode < 3.5)
                {
                    // 3 = Roof (Painted vault with real frieze band + paintedSilk + cave AO!)
                    float3 N = isFrontFace ? IN.n0 : -IN.n0;
                    bool slope = abs(N.y) > 0.41 && abs(N.y) < 0.987;
                    bool flank = abs(N.x) > abs(N.z);
                    float u = flank ? p.z : p.x;
                    float h = (p.y - 3.68) * (flank ? 1.59 : 2.73);
                    float2 q = slope ? float2(u, h) : p.xz;
                    float2 coord = q * float2(0.56, 0.64);
                    float3 texel = SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, coord).rgb;
                    float3 lattice = paintedSilk(q * (slope ? 0.985 : 2.617), texel);
                    float2 crop = float2(u / 7.21 + 0.5, 0.275 - clamp(h * 0.279, 0.005, 0.27));
                    float3 band = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, crop).rgb;
                    float frieze = slope ? 1.0 - smoothstep(0.941, 0.956, h) : 0.0;
                    float3 tone = lerp(lattice, 0.8 * band, frieze);
                    tone *= 0.76 + 0.36 * texel.r;
                    float dusty = 0.75 + 0.16 * texel.g;
                    float glow = 0.071 + 0.156 + 0.29;
                    float3 light = enclosure(p, IN.n0, atlas) + daylight * glow;
                    c = tone * light * dusty * (0.31 + 0.69 * atlas.r);
                }
                else if (_SurfaceMode < 4.5)
                {
                    // 4 = SandStone (Petals, Dust, Cliff)
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.532);
                    float3 stone = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile).rgb;
                    float sunlit = smoothstep(5.55, 6.1, p.z) * (0.098 + 0.87 * max(0.0, dot(n, sun)));
                    float spill = max(0.0, -n.z) * 0.086;
                    float grit = stone.r;
                    float terrace = 0.5 + 0.35 * n.y;
                    float sediment = stone.g;
                    float exterior = smoothstep(5.54, 6.22, p.z);
                    float3 tone = lerp(stone, IN.paint, 0.32) * (0.593 + 0.28 * grit + 0.32 * sediment);
                    tone *= lerp(float3(0.796, 0.74, 0.698), float3(0.882, 0.887, 0.923), exterior);
                    float3 light = enclosure(p, n, atlas) + daylight * (spill + sunlit + 0.051);
                    float contact = smoothstep(0.1, 1.3, length(p.xz) - 2.04);
                    float drift = (1.0 - smoothstep(0.016, 0.48, p.y)) * smoothstep(3.24, 4.0, abs(p.x)) * (1.0 - exterior);
                    float crest = smoothstep(0.014, 0.66, abs(n.y));
                    float3 strata = lerp(float3(0.676, 0.525, 0.447), float3(1.31, 1.217, 1.14), terrace);
                    tone *= lerp(float3(1.0, 1.0, 1.0), strata * lerp(0.74, 1.09, crest), exterior);
                    float3 haze = float3(0.688, 0.526, 0.379);
                    c = lerp(tone * light * (0.87 + 0.13 * contact) * (1.0 - 0.42 * drift), haze, 0.56 * smoothstep(7.0, 17.3, p.z));
                }
                else if (_SurfaceMode < 5.5)
                {
                    // 5 = Gilt (Worn gold leaf, CaissonLotus)
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile * 0.415);
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile * 0.857).rgb, 0.272);
                    float light = 1.0;
                    float burnish = smoothstep(0.34, 0.95, age.b);
                    float wear = clamp(0.51 * age.r + 0.38 * burnish + 0.16 + 0.12 * age.g, 0.0, 1.0);
                    float3 leaf = goldLeaf(v, n, wear, 0.72 * light);
                    float contour = clamp(0.43 + 0.76 * abs(dot(n, normalize(float3(0.64, -0.44, 0.51)))), 0.32, 1.0);
                    float3 lit = enclosure(p, n, atlas) + float3(0.464, 0.353, 0.214) * light;
                    c = leaf * (IN.paint + 0.47) * (lit + daylight * 0.353 * light) * contour * (0.38 + 0.62 * atlas.r);
                }
                else if (_SurfaceMode < 6.5)
                {
                    // 6 = Bronze (Twelve offerings lamps)
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.26);
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile);
                    float oxide = smoothstep(0.18, 0.96, age.b * 0.61 + age.r * 0.28 + 0.19 * age.g);
                    float3 tarnish = lerp(IN.paint, float3(0.064, 0.114, 0.088), oxide);
                    float3 pool = enclosure(p, n, atlas);
                    float3 sheen = reflectionProbe(v, n) * (0.18 + 0.28 * schlick(0.23, dot(n, v))) * _LightLevel;
                    float rim = pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 3.0);
                    float3 patina = (tarnish + 0.051) * (0.42 * pool + 1.47 * sheen);
                    c = patina + flameCol * rim * (0.025 * pool + 0.055 * sheen) + daylight * 0.037 * pow(max(0.0, dot(n, normalize(v + sun))), 32.0) * _LightLevel;
                }
                else if (_SurfaceMode < 7.5)
                {
                    // 7 = Coffers (Lacquered beams, Interlocking squares)
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile);
                    float3 tone = lerp(IN.paint, float3(0.133, 0.071, 0.042), 0.24 + 0.43 * age.r + 0.21 * age.b);
                    float sweep = step(4.93, p.y);
                    float3 soft = float3(1.0, 0.726, 0.395) * (0.123 + 0.137 * sweep);
                    c = tone * (enclosure(p, IN.n0, atlas) + soft) * (0.672 + 0.32 * age.g) + soft * (0.06 + 0.12 * abs(IN.n0.y));
                }
                else if (_SurfaceMode < 8.5)
                {
                    // 8 = Relief (Flame relief, ThreeHares)
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile * 0.88).rgb, 0.31);
                    float4 age = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile);
                    float3 mineral = lerp(IN.paint, float3(0.174, 0.096, 0.055), 0.19 + age.r * 0.52 + 0.173 * age.b);
                    float ceiling = step(5.0, p.y);
                    float3 side = normalize(float3(0.65, -0.47, 0.54));
                    float incident = max(0.0, dot(n, side));
                    float glow = (0.118 + 0.342 * incident) + ceiling * (0.118 + 0.432 * incident);
                    float3 light = enclosure(p, n, atlas) + daylight * glow;
                    if (p.z < -5.7) light += daylight * windowOnWall(p) * 0.22;
                    c = mineral * (0.27 + 0.73 * atlas.r) * light * (0.77 + 0.29 * age.g);
                }
                else
                {
                    // 9 = Flying Silk ribbons
                    float3 n = normalize(isFrontFace ? IN.n0 : -IN.n0);
                    float light = 0.35 + 0.65 * abs(dot(sun, n));
                    float hem = softLine(abs(tile.x - 0.5) - 0.416, 0.013);
                    float sheen = pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 3.0);
                    float weave = colourNoise(tile * float2(38.0, 476.0));
                    float3 hue = lerp(IN.paint, float3(0.76, 0.448, 0.103), hem * 0.81);
                    c = hue * (0.76 + 0.21 * weave) * (enclosure(p, n, atlas) + daylight * (0.19 + 0.68 * light + 0.31 * sheen));
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
