using System;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Lumina.Rendering
{
    /// <summary>
    /// Configurable 2-pass (16-bit default) or 4-pass (32-bit fallback) 8-bit GPU Radix Sort dispatcher
    /// for Gaussian splat depth keys. Operates completely on GPU using indirect activeCount in drawArgs[1].
    /// </summary>
    public sealed class GaussianGpuRadixSort : IDisposable
    {
        private const int BlockSize = 256;
        private const int Radix = 256;

        private readonly ComputeShader _shader;
        private readonly int _kHistogram;
        private readonly int _kScanBlocks;
        private readonly int _kScanDigits;
        private readonly int _kScatter;

        private ComputeBuffer _keysAlt;
        private ComputeBuffer _valuesAlt;
        private ComputeBuffer _blockHistograms;
        private ComputeBuffer _digitTotals;
        private ComputeBuffer _digitOffsets;
        private int _capacity;

        private static readonly int IdDrawArgs = Shader.PropertyToID("_DrawArgs");
        private static readonly int IdKeysIn = Shader.PropertyToID("_KeysIn");
        private static readonly int IdValuesIn = Shader.PropertyToID("_ValuesIn");
        private static readonly int IdKeysOut = Shader.PropertyToID("_KeysOut");
        private static readonly int IdValuesOut = Shader.PropertyToID("_ValuesOut");
        private static readonly int IdBlockHistograms = Shader.PropertyToID("_BlockHistograms");
        private static readonly int IdDigitTotals = Shader.PropertyToID("_DigitTotals");
        private static readonly int IdDigitOffsets = Shader.PropertyToID("_DigitOffsets");
        private static readonly int IdNumBlocks = Shader.PropertyToID("_NumBlocks");
        private static readonly int IdBitShift = Shader.PropertyToID("_BitShift");

        public GaussianGpuRadixSort(ComputeShader radixShader)
        {
            _shader = radixShader ?? throw new ArgumentNullException(nameof(radixShader));
            _kHistogram = _shader.FindKernel("CSRadixHistogram");
            _kScanBlocks = _shader.FindKernel("CSRadixScanBlocks");
            _kScanDigits = _shader.FindKernel("CSRadixScanDigits");
            _kScatter = _shader.FindKernel("CSRadixScatter");

            _digitTotals = new ComputeBuffer(Radix, sizeof(uint));
            _digitOffsets = new ComputeBuffer(Radix, sizeof(uint));
        }

        public void EnsureCapacity(int maxSplats)
        {
            if (maxSplats <= _capacity) return;
            int cap = Math.Max(256, NextPowerOfTwoOrBlockAligned(maxSplats));
            int numBlocks = (cap + BlockSize - 1) / BlockSize;

            _keysAlt?.Release();
            _valuesAlt?.Release();
            _blockHistograms?.Release();

            _keysAlt = new ComputeBuffer(cap, sizeof(uint));
            _valuesAlt = new ComputeBuffer(cap, sizeof(uint));
            _blockHistograms = new ComputeBuffer(Radix * numBlocks, sizeof(uint));
            _capacity = cap;
        }

        /// <summary>
        /// Enqueues 2 radix passes (16-bit piecewise nonlinear depth keys, -50% mobile Vulkan sort bandwidth)
        /// or 4 radix passes (32-bit float keys for A/B regression / fallback).
        /// Output always ends back in keysA / valuesA with zero extra copy because both 2 and 4 are even.
        /// </summary>
        public void EnqueueSort(
            CommandBuffer cmd,
            ComputeBuffer drawArgs,
            ComputeBuffer keysA,
            ComputeBuffer valuesA,
            int maxSplats,
            GaussianSortBitMode sortBitMode = GaussianSortBitMode.Radix16Bit2Pass)
        {
            if (maxSplats <= 0) return;
            EnsureCapacity(maxSplats);

            int numBlocks = (maxSplats + BlockSize - 1) / BlockSize;
            int passCount = RadixSortReference.GetPassCount(sortBitMode);
            cmd.SetComputeIntParam(_shader, IdNumBlocks, numBlocks);

            for (int pass = 0; pass < passCount; pass++)
            {
                bool even = (pass & 1) == 0;
                ComputeBuffer kIn = even ? keysA : _keysAlt;
                ComputeBuffer vIn = even ? valuesA : _valuesAlt;
                ComputeBuffer kOut = even ? _keysAlt : keysA;
                ComputeBuffer vOut = even ? _valuesAlt : valuesA;

                cmd.SetComputeIntParam(_shader, IdBitShift, pass * 8);

                // 1. Per-block 256-bin histograms
                cmd.SetComputeBufferParam(_shader, _kHistogram, IdDrawArgs, drawArgs);
                cmd.SetComputeBufferParam(_shader, _kHistogram, IdKeysIn, kIn);
                cmd.SetComputeBufferParam(_shader, _kHistogram, IdBlockHistograms, _blockHistograms);
                cmd.DispatchCompute(_shader, _kHistogram, numBlocks, 1, 1);

                // 2. Exclusive prefix sum across blocks per digit (256 parallel groups)
                cmd.SetComputeBufferParam(_shader, _kScanBlocks, IdBlockHistograms, _blockHistograms);
                cmd.SetComputeBufferParam(_shader, _kScanBlocks, IdDigitTotals, _digitTotals);
                cmd.DispatchCompute(_shader, _kScanBlocks, Radix, 1, 1);

                // 3. Exclusive prefix sum across the 256 digits
                cmd.SetComputeBufferParam(_shader, _kScanDigits, IdDigitTotals, _digitTotals);
                cmd.SetComputeBufferParam(_shader, _kScanDigits, IdDigitOffsets, _digitOffsets);
                cmd.DispatchCompute(_shader, _kScanDigits, 1, 1, 1);

                // 4. Stable scatter
                cmd.SetComputeBufferParam(_shader, _kScatter, IdDrawArgs, drawArgs);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdKeysIn, kIn);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdValuesIn, vIn);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdKeysOut, kOut);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdValuesOut, vOut);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdBlockHistograms, _blockHistograms);
                cmd.SetComputeBufferParam(_shader, _kScatter, IdDigitOffsets, _digitOffsets);
                cmd.DispatchCompute(_shader, _kScatter, numBlocks, 1, 1);
            }
        }

        public void Dispose()
        {
            _keysAlt?.Release();
            _valuesAlt?.Release();
            _blockHistograms?.Release();
            _digitTotals?.Release();
            _digitOffsets?.Release();
            _keysAlt = null;
            _valuesAlt = null;
            _blockHistograms = null;
            _digitTotals = null;
            _digitOffsets = null;
            _capacity = 0;
        }

        private static int NextPowerOfTwoOrBlockAligned(int n)
        {
            int aligned = ((n + BlockSize - 1) / BlockSize) * BlockSize;
            return aligned;
        }
    }
}
