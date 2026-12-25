Shader "Lumina/SteppeBakeClouds"
{
    Properties
    {
        _Cumulus ("Cumulus Field", 2D) = "gray" {}
        _Vapour ("Vapour 3D", 3D) = "" {}
        _Sun ("Sun Dir RH", Vector) = (-0.5063, 0.4695, -0.7235, 0)
    }
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Cull Off
            ZWrite Off
            ZTest Always

            HLSLPROGRAM
            #pragma target 3.5
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURE2D(_Cumulus); SAMPLER(sampler_Cumulus);
            TEXTURE3D(_Vapour);  SAMPLER(sampler_Vapour);

            CBUFFER_START(UnityPerMaterial)
                float4 _Sun;
            CBUFFER_END

            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; };
            struct Varyings   { float4 positionCS : SV_POSITION; float2 st : TEXCOORD0; };

            static const float PI_N = 3.14159265359;

            float hash21(float2 p)
            {
                float3 q = frac(p.xyx * float3(0.1031, 0.103, 0.0973));
                q += dot(q, q.yzx + 33.33);
                return frac((q.x + q.y) * q.z);
            }

            float puff(float3 p)
            {
                float3 f = frac(p);
                return SAMPLE_TEXTURE3D_LOD(_Vapour, sampler_Vapour, (floor(p) + f * f * (3.0 - 2.0 * f) + 0.5) / 64.0, 0.0).r;
            }

            float density(float3 p)
            {
                float3 sun = _Sun.xyz;
                float h = (p.y - 0.6) / 0.38;
                float2 uv = (p.xz - sun.xz * (0.6 / sun.y)) * float2(1.0, -1.0) / 3.03 + 0.5;
                float moisture = SAMPLE_TEXTURE2D_LOD(_Cumulus, sampler_Cumulus, uv, 4.1).r;
                float3 q = p * float3(2.5, 3.8, 3.9) + float3(5.9, 6.3, 11.0);
                // GLSL mat2(.8,.6,-.6,.8) * q.xz (column-major!)
                q.xz = float2(0.8 * q.x - 0.6 * q.z, 0.6 * q.x + 0.8 * q.z);
                q += 0.48 * (SAMPLE_TEXTURE3D_LOD(_Vapour, sampler_Vapour, q.zxy * 0.024, 0.0).rrr - 0.5);
                float body = 0.47 * puff(q) + 0.23 * puff(2.21 * q.zxy) + 0.14 * puff(5.2 * q.yzx)
                           + 0.095 * puff(12.6 * q) + 0.065 * puff(30.3 * q.zxy);
                float envelope = 0.305 * h * h + 0.24 * (1.0 - smoothstep(-0.06, 0.17, h));
                float sunward = 1.0 - smoothstep(0.14, 0.48, length(p.xz - p.y * sun.xz / sun.y));
                return smoothstep(0.515, 0.686, body + 0.175 * (moisture - 0.55) - envelope - 0.17 * sunward);
            }

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                OUT.positionCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.st = IN.uv;
                return OUT;
            }

            // Exact 1:1 port of ar/xr/objects/stage/steppe-bake.js volumetric 42-step cumulus cloud bake
            half4 frag(Varyings IN) : SV_Target
            {
                float3 sun = _Sun.xyz;
                float az = (IN.st.x - 0.5) * 2.0 * PI_N;
                float elevation = max(0.088, sin(IN.st.y * PI_N * 0.5));
                float3 d = float3(sin(az), 0.0, -cos(az)) * sqrt(max(0.0, 1.0 - elevation * elevation));
                d.y = elevation;
                float3 stepRay = d / elevation;
                float ds = 0.41 / 42.0;
                float3 p = stepRay * (0.578 + ds * (0.38 + 0.24 * hash21(IN.positionCS.xy)));
                float3 colour = float3(0.0, 0.0, 0.0);
                float trans = 1.0;

                [loop]
                for (int i = 0; i < 42; i++)
                {
                    float m = density(p);
                    if (m > 0.001)
                    {
                        float shadow = 0.91 * density(p + 0.055 * sun)
                                     + 0.63 * density(p + 0.155 * sun)
                                     + 0.31 * density(p + 0.27 * sun);
                        float scatter = exp2(-4.3 * shadow);
                        float height = clamp((p.y - 0.6) * 3.6, 0.0, 1.0);
                        float light = 0.03 + 0.69 * scatter + 0.38 * height;
                        float3 albedo = lerp(float3(0.186, 0.282, 0.426), float3(1.26, 1.165, 1.015), light);
                        float opacity = 1.0 - exp2(-m * ds * 28.0 / elevation);
                        colour += trans * opacity * albedo;
                        trans *= 1.0 - opacity;
                        if (trans < 0.006) break;
                    }
                    p += stepRay * ds;
                }

                float fade = smoothstep(0.087, 0.267, d.y);
                return half4(sqrt(max(0.0, colour * (0.5 * fade))), (1.0 - trans) * fade);
            }
            ENDHLSL
        }
    }
}
