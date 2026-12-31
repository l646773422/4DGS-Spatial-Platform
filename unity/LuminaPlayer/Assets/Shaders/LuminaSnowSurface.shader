Shader "Lumina/SnowSurface"
{
    Properties
    {
        _SurfaceMode ("Mode 0=Deck 1=Drifts 2=Basalt 3=Chime 4=Crystal", Float) = 0
        _BaseMap ("Base Map", 2D) = "white" {}
        _BumpMap ("Bump Map", 2D) = "bump" {}
        _DataMap ("Data Map (Roughness)", 2D) = "white" {}
        _LightMap ("LightMap (UV1 AO/Sky/Horizon)", 2D) = "white" {}
        _PowderMap ("Snow Powder (Roughness)", 2D) = "white" {}
        _GrainMap ("Snow Grain (Normal)", 2D) = "bump" {}
        _FissureMap ("Ice Fissure (Deck Roughness)", 2D) = "black" {}
        _IceNormalMap ("Ice Normal (Deck Normal)", 2D) = "bump" {}
        _Skyline ("Skyline Rings", 2D) = "black" {}
        _SkyLUT ("Atmospheric Sky LUT", 2D) = "black" {}
        _Sun ("Sun Dir RH", Vector) = (-0.1732, 0.0715, -0.9823, 0)
        _SkyLayer ("Sky LUT Slice", Vector) = (4, 0.84, 0, 0)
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
            Cull Back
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
            TEXTURE2D(_PowderMap);    SAMPLER(sampler_PowderMap);
            TEXTURE2D(_GrainMap);     SAMPLER(sampler_GrainMap);
            TEXTURE2D(_FissureMap);   SAMPLER(sampler_FissureMap);
            TEXTURE2D(_IceNormalMap); SAMPLER(sampler_IceNormalMap);
            TEXTURE2D(_Skyline);      SAMPLER(sampler_Skyline);
            TEXTURE2D(_SkyLUT);       SAMPLER(sampler_SkyLUT);
            TEXTURE2D(_LuminaEnvHdr); SAMPLER(sampler_LuminaEnvHdr);
            float _LuminaEnvHasHdr;

            CBUFFER_START(UnityPerMaterial)
                float _SurfaceMode;
                float4 _Sun;
                float4 _SkyLayer;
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
            static const float3 sunGold = float3(1.0, 0.514, 0.194);

            float sq(float x) { return x * x; }
            float schlick(float f0, float nv) { return f0 + (1.0 - f0) * pow(1.0 - clamp(nv, 0.0, 1.0), 5.0); }

            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }
            float snowNoise(float2 p)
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
                return lerp(float3(0.15, 0.22, 0.36), float3(0.75, 0.56, 0.44), saturate(r.y * 0.5 + 0.5));
            }
            float2 ringHit(float2 p, float2 d, float radius)
            {
                float b = dot(p, d);
                float t = sqrt(max(0.0, b * b + radius * radius - dot(p, p))) - b;
                float2 q = p + d * t;
                return float2(atan2(q.x, -q.y), t);
            }
            float profileHeight(float ring, float az)
            {
                float u = frac(az * 0.15915494309 + 0.5);
                return SAMPLE_TEXTURE2D_LOD(_Skyline, sampler_Skyline, float2(u, (ring + 0.5) * 0.25), 0.0).r;
            }
            float sunThrough(float3 p, float3 sun, float ring, float radius)
            {
                float2 hit = ringHit(p.xz, normalize(sun.xz), radius);
                float slope = atan2(profileHeight(ring, hit.x) - p.y, hit.y);
                return smoothstep(-0.00466, 0.00466, atan2(sun.y, length(sun.xz)) - slope);
            }
            float sunVisibleAt(float3 p, float3 sun)
            {
                return sunThrough(p, sun, 0.0, 46.0) * sunThrough(p, sun, 1.0, 90.0) * sunThrough(p, sun, 2.0, 180.0);
            }
            float shine(float3 q, float3 atlas)
            {
                float3 sun = _Sun.xyz;
                float delta = atan2(sun.y, length(sun.xz)) - atlas.b * 0.10;
                float edge = 0.024 + 0.64 * min(0.04, fwidth(delta));
                return sunVisibleAt(q, sun) * smoothstep(-edge, edge, delta);
            }
            float3 skyFill()
            {
                return lerp(float3(0.009, 0.021, 0.052), float3(0.146, 0.221, 0.374), _LightLevel);
            }
            float3 snowSkyRadiance(float3 d)
            {
                float3 sun = _Sun.xyz;
                float az = acos(clamp(dot(normalize(sun.xz), normalize(d.xz + float2(1e-7, 1e-7))), -1.0, 1.0));
                float h = sqrt(max(0.0, asin(clamp(d.y, 0.0, 1.0)) * 0.63661977));
                float2 uv = float2((0.5 + 127.0 * az / PI_N) / 128.0, (_SkyLayer.x * 64.0 + 0.5 + 63.0 * h) / 384.0);
                float3 s0 = SAMPLE_TEXTURE2D_LOD(_SkyLUT, sampler_SkyLUT, uv, 0.0).rgb;
                float3 s1 = SAMPLE_TEXTURE2D_LOD(_SkyLUT, sampler_SkyLUT, uv + float2(0.0, 1.0 / 6.0), 0.0).rgb;
                float3 sky = lerp(s0, s1, _SkyLayer.y);
                float nearSun = exp2(-5.0 * az);
                float over = 1.0 - exp2(-d.y * 5.0);
                float3 air = float3(0.019, 0.054, 0.152) * (0.44 + 0.57 * over) + sky * float3(0.6, 0.47, 0.56) / (1.0 + sky * float3(0.28, 0.15, 0.104));
                air += nearSun * exp2(-h * 6.0) * float3(0.48, 0.154, 0.029);
                float angle = length(d - sun);
                float aureole = exp2(-angle * 38.0) * 1.92 + exp2(-angle * 9.0) * 0.29;
                return air + float3(1.0, 0.44, 0.114) * aureole;
            }
            float3 snowHorizon(float3 d)
            {
                float3 sun = _Sun.xyz;
                float wash = max(0.0, -d.z) * exp2(-abs(d.x - sun.x) * 6.0);
                float streak = sq(sq(sq(wash)));
                float3 snow = lerp(float3(0.012, 0.023, 0.058), float3(0.146, 0.221, 0.374), _LightLevel);
                return snow + float3(0.92, 0.44, 0.161) * wash * (0.13 + 0.47 * _LightLevel) + float3(0.59, 0.38, 0.17) * streak;
            }
            float3 powderLight(float3 v, float3 n, float3 pack, float3 atlas, float amount, float varN)
            {
                float roll = 0.75 + 0.22 * max(0.0, n.y) + 0.25 * dot(n, normalize(float3(-1.0, 0.0, 0.6)));
                float3 c = skyFill() * (0.55 + 0.45 * atlas.g) * (0.66 + 0.4 * pack.r) * roll;
                if (amount > 0.0)
                {
                    float3 sun = _Sun.xyz;
                    float cosine = max(0.0, dot(n, sun));
                    float back = max(0.0, dot(-v, sun));
                    float fringe = sq(back * back * back) * (1.0 - max(0.0, dot(v, n))) * (0.15 + 0.85 * pack.b);
                    float spec = 0.12 * ggx(n, v, sun, lerp(0.17, 0.61, pack.g), varN);
                    float3 direct = sunGold * (1.15 * cosine + 0.047 + spec) + float3(1.0, 0.615, 0.309) * fringe * 0.49;
                    c += direct * (amount * 0.75);
                }
                return c * (0.47 + 0.53 * atlas.r);
            }
            float bankSun(float3 p, float3 atlas, float r)
            {
                float dist = abs(r - 2.30);
                if (dist < 0.16)
                {
                    float seam = 1.0 - smoothstep(0.015, 0.16, dist);
                    float2 dir = normalize(_Sun.xz);
                    float b = dot(p.xz, dir);
                    float t = sqrt(max(0.0, b * b + 2.49 * 2.49 - r * r)) - b;
                    float2 at = p.xz + t * dir;
                    float a = atan2(at.x, -at.y);
                    float crest = profileHeight(3.0, a);
                    float m = min(0.101, max(0.0, crest - p.y) / max(0.001, t));
                    float angle = m * (1.0 + m * m * (-1.0 / 3.0 + m * m * 0.2));
                    atlas.b = lerp(atlas.b, clamp(angle / 0.10, 0.0, 1.0), seam);
                }
                return shine(p, atlas);
            }
            float3 lake(float3 p, float3 v, float3 atlas, float light, float3 ice, float3 n, float varN)
            {
                float3 sun = _Sun.xyz;
                const float eta = 1.0 / 1.31;
                float path = rsqrt(max(0.01, 1.0 - eta * eta * (1.0 - v.y * v.y)));
                float2 drift = -v.xz * (eta * path);
                float2 uv = p.xz / 4.71 + 0.5;
                float2 pos = uv + drift * 0.009;
                float3 mask = SAMPLE_TEXTURE2D(_FissureMap, sampler_FissureMap, pos).rgb;
                float veil = snowNoise(p.xz * 0.84) + 0.41 * snowNoise(p.xz * 6.0);
                float3 absorption = exp(-float3(0.45, 0.09, 0.05) * 0.35 * path);
                float3 deep = float3(0.008, 0.043, 0.077) * (0.62 + 0.48 * veil);
                deep += float3(0.085, 0.17, 0.21) * (mask.g + 0.27 * mask.r);
                float3 c = deep * absorption * (0.19 + 0.81 * _LightLevel);
                float fres = schlick(0.018, dot(v, n));
                float3 reflectRay = reflect(-v, n);
                c += snowSkyRadiance(reflectRay) * fres * (0.26 + 0.27 * veil);
                float heating = light * 1.04;
                if (heating > 0.0)
                {
                    float3 fracture = normalize(float3(ice.r + 0.001, 0.081, ice.g + 0.002));
                    float gold = pow(max(0.0, dot(reflect(-v, fracture), sun)), 120.0);
                    float gleam = pow(max(0.0, dot(-v, sun)), 10.0);
                    c += mask.r * sunGold * heating * (0.162 + 0.85 * gold + 0.24 * gleam);
                    float3 h = normalize(v + sun);
                    float smear = exp2(-sq(h.x * 6.3) - sq(h.z * 1.37)) * (1.0 + 0.58 * ice.r);
                    float highlight = 0.084 * ggx(n, v, sun, 0.08, varN) + 0.5 * smear;
                    c += sunGold * heating * (highlight + 0.022);
                }
                return c * (0.83 + 0.17 * atlas.r);
            }
            float3 frozenBank(float3 p, float3 n0, float4 tan0, float2 tile, float3 v, float3 atlas, float3 fine, float r, float direct, float snow, float tint, bool isDeck)
            {
                float3 micro = SAMPLE_TEXTURE2D(_GrainMap, sampler_GrainMap, tile).rgb;
                float3 flatBank = normalize(float3((micro.r - 0.5) * 1.12, 1.0, (micro.g - 0.5) * 1.12));
                float3 bank = isDeck ? flatBank : normalize(lerp(flatBank, bumpNormal(n0, tan0, micro, 0.56), smoothstep(2.31, 2.53, r)));
                float2 dx = ddx(p.xz), dy = ddy(p.xz);
                float3 ice = float3(0.0, 0.0, 0.0);
                if (snow < 1.0)
                    ice = SAMPLE_TEXTURE2D_GRAD(_IceNormalMap, sampler_IceNormalMap, p.xz / 4.71 + 0.5, dx / 4.71, dy / 4.71).rgb * 2.0 - 1.0;
                float2 tilt = ice.rg * 0.068 + (micro.rg - 0.5) * 0.056;
                float3 n = normalize(float3(tilt.x, 1.0, tilt.y));
                float iceVar = normalVariance(n), bankVar = normalVariance(bank);
                float3 powderCol = snow > 0.0 ? powderLight(v, bank, fine, atlas, direct, bankVar) * tint : float3(0.0, 0.0, 0.0);
                if (snow >= 1.0) return powderCol;
                return lerp(lake(p, v, atlas, direct, ice, n, iceVar), powderCol, snow);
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
                OUT.positionCS = TransformWorldToHClip(ws);
                OUT.p = float3(ws.x, ws.y, -ws.z);
                OUT.n0 = normalize(float3(nWS.x, nWS.y, -nWS.z));
                OUT.tan0 = float4(normalize(float3(tWS.x, tWS.y, -tWS.z)), IN.tangentOS.w);
                OUT.tile = float2(IN.uv0.x, 1.0 - IN.uv0.y);
                OUT.lightUV = float2(IN.uv1.x, 1.0 - IN.uv1.y);
                OUT.paint = IN.color.rgb;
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

                if (_SurfaceMode < 0.5)
                {
                    // 0 = Deck (frozen clear glacier pond with real fissureMap & feathered snow rim)
                    float r = length(p.xz);
                    float direct = bankSun(p, atlas, r);
                    float3 posWS = float3(p.x, p.y, -p.z);
                    float3 nWS = normalize(float3(IN.n0.x, IN.n0.y, -IN.n0.z));
                    float castOcc;
                    float aoOcc;
                    float planeMask;
                    EvaluateLuminaActorShadow(posWS, nWS, castOcc, aoOcc, planeMask);
                    float shadowMask = planeMask * _LuminaShadowAmbientTint.w;
                    // Physically cut direct sunGold specular & highlight so polar ice-blue skyFill naturally shines through!
                    direct *= saturate(1.0 - castOcc * shadowMask);

                    float3 fine = SAMPLE_TEXTURE2D(_PowderMap, sampler_PowderMap, tile).rgb;
                    float snow = 0.0;
                    if (r > 1.35)
                    {
                        float carve = snowNoise(p.xz * float2(0.86, 1.63));
                        float feather = snowNoise(p.xz * float2(3.6, 8.3) + carve * 0.46);
                        float bias = 0.32 * carve + 0.17 * feather;
                        float rim = smoothstep(1.72, 2.35, r + fine.r * 0.18 + bias - 0.12);
                        rim = max(rim, smoothstep(2.12, 2.29, r));
                        snow = smoothstep(0.38, 0.79, rim + 0.27 * fine.r - 0.12);
                    }
                    c = frozenBank(p, IN.n0, IN.tan0, tile, v, atlas, fine, r, direct, snow, 1.0, true);
                    // Polar ice-blue ambient shadow tint + nadir boot contact AO
                    c *= lerp(float3(1.0, 1.0, 1.0), float3(0.48, 0.66, 0.88), saturate(castOcc * shadowMask * 0.55));
                    c *= 1.0 - saturate(aoOcc * shadowMask * 0.62);
                }
                else if (_SurfaceMode < 1.5)
                {
                    // 1 = Snow Drifts + frozen sunlit channel toward horizon
                    float r = length(p.xz);
                    float3 fine = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile).rgb;
                    float3 drift = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, p.xz * 0.096).rgb;
                    atlas = lerp(atlas, float3(1.0, 1.0, 0.0), smoothstep(11.5, 15.0, r));
                    float direct = bankSun(p, atlas, r);
                    float3 posWS = float3(p.x, p.y, -p.z);
                    float3 nWS = normalize(float3(IN.n0.x, IN.n0.y, -IN.n0.z));
                    float castOcc;
                    float aoOcc;
                    float planeMask;
                    EvaluateLuminaActorShadow(posWS, nWS, castOcc, aoOcc, planeMask);
                    float shadowMask = planeMask * _LuminaShadowAmbientTint.w;
                    direct *= saturate(1.0 - castOcc * shadowMask);

                    float tint = lerp(1.0, 0.71 + 0.36 * drift.r + 0.23 * drift.b, smoothstep(2.3, 3.0, r));
                    float groove = abs(p.x - 0.174 * p.z + 0.23 * sin(p.z * 2.0));
                    float band = smoothstep(2.3, 3.4, -p.z) * (1.0 - smoothstep(1.55 - 0.115 * p.z, 2.54 - 0.152 * p.z, groove + 0.27 * fine.r + 0.38 * drift.b));
                    float snow = 1.0 - band * 0.94;
                    c = frozenBank(p, IN.n0, IN.tan0, tile, v, atlas, fine, r, direct, snow, tint, false);
                    c *= lerp(float3(1.0, 1.0, 1.0), float3(0.46, 0.65, 0.88), saturate(castOcc * shadowMask * 0.48));
                    c *= 1.0 - saturate(aoOcc * shadowMask * 0.58);
                    if (r > 13.6) c = lerp(c, snowHorizon(-v), smoothstep(13.6, 21.7, r));
                }
                else if (_SurfaceMode < 2.5)
                {
                    // 2 = Basalt jointed columns & sentinel rock (exact snow-ice.js columns)
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile * 0.38).rgb, 0.79);
                    float3 stone = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, tile * 0.38).rgb;
                    float3 arm = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile * 0.38).rgb;
                    float3 fine = SAMPLE_TEXTURE2D(_PowderMap, sampler_PowderMap, tile * 0.32).rgb;
                    float direct = shine(p, atlas);
                    float varN = normalVariance(n);
                    float wet = 0.125 * ggx(n, v, sun, 0.49 * arm.g + 0.066, varN);
                    c = (0.074 + stone * 0.68) * (skyFill() * (0.25 + 0.27 * atlas.g) + sunGold * max(0.0, dot(n, sun)) * direct);
                    c += wet * sunGold * direct;
                    c *= arm.r * (0.45 + 0.55 * atlas.r);
                    float frost = smoothstep(0.08, 0.76, p.y) * smoothstep(0.25, 1.18, 0.53 * fine.r - n.x);
                    c += skyFill() * frost * (0.18 + 0.35 * fine.b) * atlas.r;
                    float snow = smoothstep(0.49, 0.76, n.y + (fine.r - 0.5) * 0.54);
                    if (snow > 0.0) c = lerp(c, powderLight(v, n, fine, atlas, direct, varN), snow);
                    c += float3(0.012, 0.024, 0.033) * smoothstep(0.08, 0.76, p.y) * _LightLevel;
                }
                else if (_SurfaceMode < 3.5)
                {
                    // 3 = Bronze IceChimes ring
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.25);
                    float rough = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile).g;
                    float3 env = reflectionProbe(v, n);
                    float3 dull = lerp(IN.paint, float3(0.032, 0.038, 0.037), smoothstep(0.54, 0.79, rough) * 0.64);
                    float spec = ggx(n, v, sun, 0.16, normalVariance(n));
                    c = dull * (_LightLevel * (0.146 + 0.57 * env) * atlas.r + sunGold * shine(p, atlas) * (0.097 + 0.76 * spec));
                }
                else
                {
                    // 4 = Crystal ChimePrisms
                    float3 n = bumpNormal(IN.n0, IN.tan0, SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, tile).rgb, 0.18);
                    float rough = SAMPLE_TEXTURE2D(_DataMap, sampler_DataMap, tile).r;
                    float rim = schlick(0.07, abs(dot(n, v)));
                    float3 refl = reflectionProbe(v, n);
                    float3 veins = float3(0.068, 0.117, 0.204) * rough;
                    c = lerp(IN.paint * (0.13 + skyFill() * 0.96), refl, rim) + veins;
                    float spec = min(1.47, ggx(n, v, sun, 0.056, normalVariance(n)));
                    c = c * _LightLevel + sunGold * shine(p, atlas) * (0.24 * rim + 0.87 * spec);
                }

                return half4(Aces(c * max(0.05, _Gain)), 1.0);
            }
            ENDHLSL
        }
    }
}
