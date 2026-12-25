using System;
using Lumina.Core;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Lumina.Tests
{
    public sealed class LuminaEditModeTests
    {
        [Test]
        public void ShadersExistAndCompileWithoutErrors()
        {
            var pre = AssetDatabase.LoadAssetAtPath<ComputeShader>("Assets/Shaders/GaussianPreprocess.compute");
            var radix = AssetDatabase.LoadAssetAtPath<ComputeShader>("Assets/Shaders/GaussianRadixSort.compute");
            var render = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/GaussianSplatRender.shader");
            var sky = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaTwilightSky.shader");
            var shaft = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaFollowShaft.shader");
            var sigil = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaFloorSigil.shader");
            var simple = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaSimpleColor.shader");
            var gltfPbr = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaGltfPbr.shader");
            var mote = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaParticleMote.shader");
            var cDome = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaCinemaDome.shader");
            var cFloor = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaCinemaFloor.shader");
            var wormhole = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaWormholeTunnel.shader");

            Assert.IsNotNull(pre, "GaussianPreprocess.compute missing");
            Assert.IsNotNull(radix, "GaussianRadixSort.compute missing");
            Assert.IsNotNull(render, "GaussianSplatRender.shader missing");
            Assert.IsNotNull(sky, "LuminaTwilightSky.shader missing");
            Assert.IsNotNull(shaft, "LuminaFollowShaft.shader missing");
            Assert.IsNotNull(sigil, "LuminaFloorSigil.shader missing");
            Assert.IsNotNull(simple, "LuminaSimpleColor.shader missing");
            Assert.IsNotNull(gltfPbr, "LuminaGltfPbr.shader missing");
            Assert.IsNotNull(mote, "LuminaParticleMote.shader missing");
            Assert.IsNotNull(cDome, "LuminaCinemaDome.shader missing");
            Assert.IsNotNull(cFloor, "LuminaCinemaFloor.shader missing");
            Assert.IsNotNull(wormhole, "LuminaWormholeTunnel.shader missing");

            Assert.IsFalse(ShaderUtil.ShaderHasError(render), "GaussianSplatRender.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(sky), "LuminaTwilightSky.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(shaft), "LuminaFollowShaft.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(sigil), "LuminaFloorSigil.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(simple), "LuminaSimpleColor.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(gltfPbr), "LuminaGltfPbr.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(mote), "LuminaParticleMote.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(cDome), "LuminaCinemaDome.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(cFloor), "LuminaCinemaFloor.shader has compile errors");
            Assert.IsFalse(ShaderUtil.ShaderHasError(wormhole), "LuminaWormholeTunnel.shader has compile errors");

            Assert.IsTrue(pre.HasKernel("CSResetArgs"));
            Assert.IsTrue(pre.HasKernel("CSPreprocess"));
            Assert.IsTrue(radix.HasKernel("CSRadixHistogram"));
            Assert.IsTrue(radix.HasKernel("CSRadixScanBlocks"));
            Assert.IsTrue(radix.HasKernel("CSRadixScanDigits"));
            Assert.IsTrue(radix.HasKernel("CSRadixScatter"));
        }

        [Test]
        public void RadixSortReferenceSortsBackToFrontWithoutInversions()
        {
            var rng = new System.Random(42);
            const int n = 1024;
            var depths = new float[n];
            var keys = new uint[n];
            var vals = new uint[n];
            for (int i = 0; i < n; i++)
            {
                depths[i] = 0.05f + (float)rng.NextDouble() * 50f;
                keys[i] = RadixSortReference.EncodeBackToFrontDepthKey(depths[i]);
                vals[i] = (uint)i;
            }

            RadixSortReference.Sort4Pass8Bit(keys, vals, n);
            for (int i = 1; i < n; i++)
            {
                Assert.GreaterOrEqual(depths[vals[i - 1]], depths[vals[i]],
                    $"Back-to-front order violated at index {i}");
            }
        }
    }
}
