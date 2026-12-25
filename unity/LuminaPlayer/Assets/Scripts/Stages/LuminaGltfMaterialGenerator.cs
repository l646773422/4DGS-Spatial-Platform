using GLTFast;
using GLTFast.Logging;
using GLTFast.Materials;
using GLTFast.Schema;
using UnityEngine;
using UnityEngine.Rendering;
using Material = UnityEngine.Material;

namespace Lumina.Stages
{
    /// <summary>
    /// Purpose-built URP glTF 2.0 PBR MaterialGenerator backed by Lumina/GltfPbr.
    /// Avoids Unity URP ShaderGraph stripping (magenta materials in player builds)
    /// and compiles in milliseconds for both Windows D3D11 and PICO Vulkan Single-Pass Stereo.
    /// </summary>
    public sealed class LuminaGltfMaterialGenerator : MaterialGenerator
    {
        private static readonly int IdBaseColor = Shader.PropertyToID("_BaseColor");
        private static readonly int IdBaseColorTex = Shader.PropertyToID("_BaseColorTex");
        private static readonly int IdMetallicFactor = Shader.PropertyToID("_MetallicFactor");
        private static readonly int IdRoughnessFactor = Shader.PropertyToID("_RoughnessFactor");
        private static readonly int IdMetallicRoughnessTex = Shader.PropertyToID("_MetallicRoughnessTex");
        private static readonly int IdNormalTex = Shader.PropertyToID("_NormalTex");
        private static readonly int IdNormalScale = Shader.PropertyToID("_NormalScale");
        private static readonly int IdHasNormalTex = Shader.PropertyToID("_HasNormalTex");
        private static readonly int IdOcclusionTex = Shader.PropertyToID("_OcclusionTex");
        private static readonly int IdOcclusionStrength = Shader.PropertyToID("_OcclusionStrength");
        private static readonly int IdEmissiveColor = Shader.PropertyToID("_EmissiveColor");
        private static readonly int IdEmissiveTex = Shader.PropertyToID("_EmissiveTex");
        private static readonly int IdUnlit = Shader.PropertyToID("_Unlit");
        private static readonly int IdAlphaCutoff = Shader.PropertyToID("_AlphaCutoff");
        private static readonly int IdAlphaTest = Shader.PropertyToID("_AlphaTest");
        private static readonly int IdCull = Shader.PropertyToID("_Cull");
        private static readonly int IdSrcBlend = Shader.PropertyToID("_SrcBlend");
        private static readonly int IdDstBlend = Shader.PropertyToID("_DstBlend");
        private static readonly int IdZWrite = Shader.PropertyToID("_ZWrite");

        private readonly Shader _shader;

        public LuminaGltfMaterialGenerator(Shader pbrShader)
        {
            _shader = pbrShader != null
                ? pbrShader
                : (Shader.Find("Lumina/GltfPbr") ?? Shader.Find("Lumina/SimpleColor"));
        }

        protected override Material GenerateDefaultMaterial(bool pointsSupport = false)
        {
            var mat = new Material(_shader) { name = DefaultMaterialName };
            mat.SetColor(IdBaseColor, Color.white);
            mat.SetFloat(IdMetallicFactor, 0f);
            mat.SetFloat(IdRoughnessFactor, 0.8f);
            return mat;
        }

        public override Material GenerateMaterial(MaterialBase gltfMaterial, IGltfReadable gltf, bool pointsSupport = false)
        {
            if (_shader == null) return null;

            var mat = new Material(_shader)
            {
                name = string.IsNullOrEmpty(gltfMaterial.name) ? "glTF-Material" : gltfMaterial.name
            };

            bool isUnlit = gltfMaterial.Extensions?.KHR_materials_unlit != null;
            mat.SetFloat(IdUnlit, isUnlit ? 1f : 0f);

            Color baseColor = Color.white;
            if (gltfMaterial.PbrMetallicRoughness != null)
            {
                var pbr = gltfMaterial.PbrMetallicRoughness;
                baseColor = pbr.BaseColor;
                mat.SetFloat(IdMetallicFactor, pbr.metallicFactor);
                mat.SetFloat(IdRoughnessFactor, pbr.roughnessFactor);

                BindTexture(pbr.BaseColorTexture, mat, gltf, IdBaseColorTex);
                BindTexture(pbr.MetallicRoughnessTexture, mat, gltf, IdMetallicRoughnessTex);
            }
            mat.SetColor(IdBaseColor, baseColor);

            if (BindTexture(gltfMaterial.NormalTexture, mat, gltf, IdNormalTex))
            {
                mat.SetFloat(IdHasNormalTex, 1f);
                mat.SetFloat(IdNormalScale, gltfMaterial.NormalTexture.scale);
            }

            if (BindTexture(gltfMaterial.OcclusionTexture, mat, gltf, IdOcclusionTex))
            {
                mat.SetFloat(IdOcclusionStrength, gltfMaterial.OcclusionTexture.strength);
            }

            Color emissive = gltfMaterial.Emissive;
            mat.SetColor(IdEmissiveColor, emissive);
            BindTexture(gltfMaterial.EmissiveTexture, mat, gltf, IdEmissiveTex);

            mat.SetFloat(IdCull, gltfMaterial.doubleSided ? (float)CullMode.Off : (float)CullMode.Back);

            switch (gltfMaterial.GetAlphaMode())
            {
                case MaterialBase.AlphaMode.Mask:
                    mat.SetFloat(IdAlphaTest, 1f);
                    mat.SetFloat(IdAlphaCutoff, gltfMaterial.alphaCutoff);
                    mat.SetFloat(IdSrcBlend, (float)BlendMode.One);
                    mat.SetFloat(IdDstBlend, (float)BlendMode.Zero);
                    mat.SetFloat(IdZWrite, 1f);
                    mat.renderQueue = (int)RenderQueue.AlphaTest;
                    break;
                case MaterialBase.AlphaMode.Blend:
                    mat.SetFloat(IdAlphaTest, 0f);
                    mat.SetFloat(IdSrcBlend, (float)BlendMode.SrcAlpha);
                    mat.SetFloat(IdDstBlend, (float)BlendMode.OneMinusSrcAlpha);
                    mat.SetFloat(IdZWrite, 0f);
                    mat.renderQueue = (int)RenderQueue.Transparent;
                    break;
                default:
                    mat.SetFloat(IdAlphaTest, 0f);
                    mat.SetFloat(IdSrcBlend, (float)BlendMode.One);
                    mat.SetFloat(IdDstBlend, (float)BlendMode.Zero);
                    mat.SetFloat(IdZWrite, 1f);
                    mat.renderQueue = (int)RenderQueue.Geometry;
                    break;
            }

            return mat;
        }

        private static bool BindTexture(TextureInfoBase texInfo, Material mat, IGltfReadable gltf, int propId)
        {
            if (texInfo == null || texInfo.index < 0) return false;
            var tex = gltf.GetTexture(texInfo.index);
            if (tex == null) return false;

            mat.SetTexture(propId, tex);

            var transform = texInfo.Extensions?.KHR_texture_transform;
            if (transform != null)
            {
                Vector2 scale = transform.scale != null && transform.scale.Length >= 2
                    ? new Vector2(transform.scale[0], transform.scale[1])
                    : Vector2.one;
                Vector2 offset = transform.offset != null && transform.offset.Length >= 2
                    ? new Vector2(transform.offset[0], transform.offset[1])
                    : Vector2.zero;
                mat.SetTextureScale(propId, scale);
                mat.SetTextureOffset(propId, offset);
            }
            return true;
        }
    }
}
