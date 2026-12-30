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
            string[] shaderPaths =
            {
                "Assets/Shaders/GaussianSplatRender.shader",
                "Assets/Shaders/LuminaTwilightSky.shader",
                "Assets/Shaders/LuminaFollowShaft.shader",
                "Assets/Shaders/LuminaFloorSigil.shader",
                "Assets/Shaders/LuminaSimpleColor.shader",
                "Assets/Shaders/LuminaGltfPbr.shader",
                "Assets/Shaders/LuminaParticleMote.shader",
                "Assets/Shaders/LuminaAmbientMote.shader",
                "Assets/Shaders/LuminaCinemaDome.shader",
                "Assets/Shaders/LuminaCinemaFloor.shader",
                "Assets/Shaders/LuminaWormholeTunnel.shader",
                "Assets/Shaders/LuminaWormholeNebula.shader",
                "Assets/Shaders/LuminaWormholeStreaks.shader",
                "Assets/Shaders/LuminaWormholeSparkles.shader",
                "Assets/Shaders/LuminaGrottoRock.shader",
                "Assets/Shaders/LuminaGrottoAperture.shader",
                "Assets/Shaders/LuminaGrottoSunbeam.shader",
                "Assets/Shaders/LuminaGrottoMist.shader",
                "Assets/Shaders/LuminaGrottoCrystal.shader",
                "Assets/Shaders/LuminaVirtualHand.shader",
                "Assets/Shaders/LuminaLotusMetal.shader",
                "Assets/Shaders/LuminaConsole.shader",
                "Assets/Shaders/LuminaPlaque.shader",
                "Assets/Shaders/LuminaHologramRing.shader",
                "Assets/Shaders/LuminaPavilionDeck.shader",
                "Assets/Shaders/LuminaPavilionSky.shader",
                "Assets/Shaders/LuminaPavilionWater.shader",
                "Assets/Shaders/LuminaAbyssDeck.shader",
                "Assets/Shaders/LuminaAbyssSky.shader",
                "Assets/Shaders/LuminaStageGlow.shader",
                "Assets/Shaders/LuminaPrismDeck.shader",
                "Assets/Shaders/LuminaPrismWall.shader",
                "Assets/Shaders/LuminaPrismWell.shader",
                "Assets/Shaders/LuminaPrismSky.shader",
                "Assets/Shaders/LuminaObservatoryDeck.shader",
                "Assets/Shaders/LuminaObservatorySky.shader",
                "Assets/Shaders/LuminaDunhuangSurface.shader",
                "Assets/Shaders/LuminaSnowBakeMountain.shader",
                "Assets/Shaders/LuminaSnowBakeCirrus.shader",
                "Assets/Shaders/LuminaSnowSurface.shader",
                "Assets/Shaders/LuminaSnowSky.shader",
                "Assets/Shaders/LuminaSteppeBakeHorizon.shader",
                "Assets/Shaders/LuminaSteppeBakeClouds.shader",
                "Assets/Shaders/LuminaSteppeSurface.shader",
                "Assets/Shaders/LuminaSteppeSky.shader",
                "Assets/Shaders/LuminaNeonDeck.shader",
                "Assets/Shaders/LuminaNeonSky.shader",
                "Assets/Shaders/LuminaSpatialEnvUnlit.shader",
                "Assets/Shaders/LuminaSpatialEnvWater.shader",
                "Assets/Shaders/LuminaSpatialEnvFlipbook.shader",
                "Assets/Shaders/LuminaSpatialEnvContactShadow.shader",
                "Assets/Shaders/LuminaSponzaDualUv.shader",
                "Assets/Shaders/LuminaXiataTerrain.shader",
                "Assets/Shaders/LuminaXiataFoliage.shader",
                "Assets/Shaders/LuminaPanoramaMeadowSky.shader",
                "Assets/Shaders/LuminaHybridGrass.shader"
            };

            Assert.IsNotNull(pre, "GaussianPreprocess.compute missing");
            Assert.IsNotNull(radix, "GaussianRadixSort.compute missing");
            foreach (string sp in shaderPaths)
            {
                var sh = AssetDatabase.LoadAssetAtPath<Shader>(sp);
                Assert.IsNotNull(sh, $"{sp} missing");
                Assert.IsFalse(ShaderUtil.ShaderHasError(sh), $"{sp} has compile errors");
            }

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
