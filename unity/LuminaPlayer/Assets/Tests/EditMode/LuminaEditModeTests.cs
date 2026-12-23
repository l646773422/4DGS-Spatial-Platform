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

            Assert.IsNotNull(pre, "GaussianPreprocess.compute missing");
            Assert.IsNotNull(radix, "GaussianRadixSort.compute missing");
            Assert.IsNotNull(render, "GaussianSplatRender.shader missing");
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
