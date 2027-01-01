using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Lumina.Rendering
{
    /// <summary>
    /// Owns GPU buffers for one 3DGS/4DGS actor (PLY, GSSEQ v1/v2/v4, or FTC1),
    /// dispatches GPU Compute preprocess + radix sort, and draws via URP RenderFeature.
    /// </summary>
    public sealed class GaussianSplatRenderer : MonoBehaviour
    {
        public static readonly List<GaussianSplatRenderer> ActiveRenderers = new List<GaussianSplatRenderer>();

        [Header("Shaders")]
        public ComputeShader preprocessShader;
        public ComputeShader radixSortShader;
        public Shader renderShader;

        [Header("Actor Settings")]
        public ShadowCasterRole shadowCasterRole = ShadowCasterRole.None;
        public float targetHeightMeters = 1.6f;
        [Range(0f, 1f)] public float globalOpacity = 1f;
        [Range(0f, 1f)] public float revealProgress = 1f;
        [Range(0f, 0.5f)] public float nearClamp = 0.08f;
        public float frustumPad = 1.45f;
        public float ftcPlaybackTime;

        [Header("Actor Shader Effects")]
        public int fxMode; // 0=none, 1=scan, 2=stardust, 3=portal, 9=statue, 10=awaken, 12=gather, 13=ascend
        [Range(0f, 1f)] public float fxProgress = 1f;
        public float fxClock;
        [Range(0f, 1f)] public float fxPull;
        public Vector3 fxOriginLocal = new Vector3(0f, 0.55f, 0f);
        public Vector4 touchLocal = Vector4.zero;

        [Header("Stage Rim Lighting")]
        [Range(0f, 1.5f)] public float stageLight = 0.65f;
        public float stageClock;
        [Range(0f, 1f)] public float stagePulse;
        public Color stageTint = Color.white;
        public Color stageGold = new Color(1f, 0.65f, 0.25f, 1f);

        [Header("Shared X-Ray Lens (Global)")]
        public static int GlobalLensMode; // 0=off, 1=core, 2=spectral, 3=cyber
        public static Vector3 GlobalLensCenterWS;
        public static Vector3 GlobalLensNormalWS = new Vector3(0f, 0f, -1f);
        public static float GlobalLensRadius = 0.38f;
        public static float GlobalLensClock;

        // Wave 7 Mobile Vulkan Performance Controls (shared across all active Gaussian actors & props)
        public static GaussianSortBitMode GlobalSortBitMode = GaussianSortBitMode.Radix16Bit2Pass;
        public static bool GlobalTightOpacityCutoff = true;
        public static int ActiveSortPassCount => RadixSortReference.GetPassCount(GlobalSortBitMode);
        public static string ActiveSortBitModeKey => RadixSortReference.GetModeKey(GlobalSortBitMode);

        public int SplatCount { get; private set; }
        public int ShCoeffs { get; private set; }
        public bool IsDynamicFtc { get; private set; }
        public bool Antialiased { get; private set; }
        public bool HasData => SplatCount > 0 && _splatBuffers[_activeSlot] != null && _material != null;
        public ActorCalibration CurrentCalibration => _calibration;

        private const int BufferRingSize = 3;
        private readonly ComputeBuffer[] _splatBuffers = new ComputeBuffer[BufferRingSize];
        private readonly ComputeBuffer[] _temporalBuffers = new ComputeBuffer[BufferRingSize];
        private readonly ComputeBuffer[] _shBuffers = new ComputeBuffer[BufferRingSize];
        private readonly int[] _allocatedCapacities = new int[BufferRingSize];
        private readonly int[] _allocatedShLengths = new int[BufferRingSize];
        private int _activeSlot;

        private ComputeBuffer _sortKeys;
        private ComputeBuffer _sortValues;
        private ComputeBuffer _drawArgs;
        private GaussianGpuRadixSort _sorter;
        private Material _material;
        private ActorCalibration _calibration = new ActorCalibration();
        private int _sortCapacity;

        private int _kResetArgs = -1;
        private int _kPreprocess = -1;

        private static readonly int IdSplats = Shader.PropertyToID("_Splats");
        private static readonly int IdTemporal = Shader.PropertyToID("_Temporal");
        private static readonly int IdShBuffer = Shader.PropertyToID("_ShBuffer");
        private static readonly int IdDrawArgs = Shader.PropertyToID("_DrawArgs");
        private static readonly int IdSortKeys = Shader.PropertyToID("_SortKeys");
        private static readonly int IdSortValues = Shader.PropertyToID("_SortValues");
        private static readonly int IdSortedIndices = Shader.PropertyToID("_SortedIndices");
        private static readonly int IdSplatCount = Shader.PropertyToID("_SplatCount");
        private static readonly int IdIsDynamicFtc = Shader.PropertyToID("_IsDynamicFtc");
        private static readonly int IdSortBitMode = Shader.PropertyToID("_SortBitMode");
        private static readonly int IdShCoeffs = Shader.PropertyToID("_ShCoeffs");
        private static readonly int IdAntialiased = Shader.PropertyToID("_Antialiased");
        private static readonly int IdConvertSrgb = Shader.PropertyToID("_ConvertSrgbToLinear");
        private static readonly int IdTightOpacityCutoff = Shader.PropertyToID("_TightOpacityCutoff");
        private static readonly int IdTimeSec = Shader.PropertyToID("_TimeSec");
        private static readonly int IdOpacity = Shader.PropertyToID("_Opacity");
        private static readonly int IdNearClamp = Shader.PropertyToID("_NearClamp");
        private static readonly int IdRevealProgress = Shader.PropertyToID("_RevealProgress");
        private static readonly int IdRevealHeight = Shader.PropertyToID("_RevealHeight");
        private static readonly int IdRevealUp = Shader.PropertyToID("_RevealUp");
        private static readonly int IdRevealRight = Shader.PropertyToID("_RevealRight");
        private static readonly int IdRevealFront = Shader.PropertyToID("_RevealFront");
        private static readonly int IdRevealPivot = Shader.PropertyToID("_RevealPivot");
        private static readonly int IdFrustumPad = Shader.PropertyToID("_FrustumPad");
        private static readonly int IdFxMode = Shader.PropertyToID("_FxMode");
        private static readonly int IdFxProgress = Shader.PropertyToID("_FxProgress");
        private static readonly int IdFxClock = Shader.PropertyToID("_FxClock");
        private static readonly int IdFxPull = Shader.PropertyToID("_FxPull");
        private static readonly int IdFxOriginLocal = Shader.PropertyToID("_FxOriginLocal");
        private static readonly int IdTouchLocal = Shader.PropertyToID("_TouchLocal");
        private static readonly int IdStageLight = Shader.PropertyToID("_StageLight");
        private static readonly int IdStageClock = Shader.PropertyToID("_StageClock");
        private static readonly int IdStagePulse = Shader.PropertyToID("_StagePulse");
        private static readonly int IdStageTint = Shader.PropertyToID("_StageTint");
        private static readonly int IdStageGold = Shader.PropertyToID("_StageGold");
        private static readonly int IdLensMode = Shader.PropertyToID("_LensMode");
        private static readonly int IdLensCenterWS = Shader.PropertyToID("_LensCenterWS");
        private static readonly int IdLensNormalWS = Shader.PropertyToID("_LensNormalWS");
        private static readonly int IdLensRadius = Shader.PropertyToID("_LensRadius");
        private static readonly int IdLensClock = Shader.PropertyToID("_LensClock");
        private static readonly int IdModelToWorld = Shader.PropertyToID("_ModelToWorld");
        private static readonly int IdWorldToModel = Shader.PropertyToID("_WorldToModel");
        private static readonly int IdCullView = Shader.PropertyToID("_CullView");
        private static readonly int IdCullProj = Shader.PropertyToID("_CullProj");

        private void OnEnable()
        {
            if (!ActiveRenderers.Contains(this)) ActiveRenderers.Add(this);
            EnsureResources();
        }

        private void OnDisable()
        {
            ActiveRenderers.Remove(this);
        }

        private void OnDestroy()
        {
            ActiveRenderers.Remove(this);
            ReleaseGpuBuffers();
            _sorter?.Dispose();
            _sorter = null;
            if (_material != null)
            {
                Destroy(_material);
                _material = null;
            }
        }

        private void EnsureResources()
        {
            if (preprocessShader == null)
                preprocessShader = Resources.Load<ComputeShader>("Shaders/GaussianPreprocess");
            if (radixSortShader == null)
                radixSortShader = Resources.Load<ComputeShader>("Shaders/GaussianRadixSort");
            if (renderShader == null)
                renderShader = Shader.Find("Lumina/GaussianSplatRender");

            if (preprocessShader != null && _kResetArgs < 0)
            {
                _kResetArgs = preprocessShader.FindKernel("CSResetArgs");
                _kPreprocess = preprocessShader.FindKernel("CSPreprocess");
            }
            if (radixSortShader != null && _sorter == null)
            {
                _sorter = new GaussianGpuRadixSort(radixSortShader);
            }
            if (renderShader != null && _material == null)
            {
                _material = new Material(renderShader) { hideFlags = HideFlags.DontSave };
            }
            if (_drawArgs == null)
            {
                _drawArgs = new ComputeBuffer(4, sizeof(uint), ComputeBufferType.IndirectArguments);
                _drawArgs.SetData(new uint[] { 6u, 0u, 0u, 0u });
            }
        }

        public void UploadFrame(DecodedGaussianFrame frame, ActorCalibration overrideCalibration = null)
        {
            if (frame == null || frame.Count <= 0) return;
            EnsureResources();

            // Rotate across 3 GPU buffer slots so uploading frame N never stalls Vulkan while the GPU reads frame N-1
            int nextSlot = (_activeSlot + 1) % BufferRingSize;
            int count = frame.Count;
            if (count > _allocatedCapacities[nextSlot])
            {
                int newCap = Math.Max(256, ((count + 255) / 256) * 256);
                _splatBuffers[nextSlot]?.Release();
                _temporalBuffers[nextSlot]?.Release();

                _splatBuffers[nextSlot] = new ComputeBuffer(newCap, Marshal.SizeOf<GaussianSplatGpu>());
                _temporalBuffers[nextSlot] = new ComputeBuffer(newCap, Marshal.SizeOf<FtcTemporalGpu>());
                _allocatedCapacities[nextSlot] = newCap;
            }
            if (count > _sortCapacity)
            {
                int newCap = Math.Max(256, ((count + 255) / 256) * 256);
                _sortKeys?.Release();
                _sortValues?.Release();
                _sortKeys = new ComputeBuffer(newCap, sizeof(uint));
                _sortValues = new ComputeBuffer(newCap, sizeof(uint));
                _sortCapacity = newCap;
            }

            _splatBuffers[nextSlot].SetData(frame.Splats, 0, 0, count);

            IsDynamicFtc = frame.IsDynamicFtc && frame.Temporal != null && frame.Temporal.Length >= count;
            if (IsDynamicFtc)
            {
                _temporalBuffers[nextSlot].SetData(frame.Temporal, 0, 0, count);
            }

            int shLen = frame.ShCoeffs > 0 && frame.ShData != null
                ? Math.Min(frame.ShData.Length, count * frame.ShCoeffs * 3)
                : 0;
            int requiredSh = Math.Max(4, shLen);
            if (_shBuffers[nextSlot] == null || requiredSh > _allocatedShLengths[nextSlot])
            {
                _shBuffers[nextSlot]?.Release();
                _shBuffers[nextSlot] = new ComputeBuffer(requiredSh, sizeof(float));
                _allocatedShLengths[nextSlot] = requiredSh;
            }
            if (shLen > 0)
            {
                _shBuffers[nextSlot].SetData(frame.ShData, 0, 0, shLen);
            }

            _activeSlot = nextSlot;
            SplatCount = count;
            ShCoeffs = shLen > 0 ? frame.ShCoeffs : 0;
            Antialiased = frame.Antialiased;
            if (overrideCalibration != null) _calibration = overrideCalibration;
            else if (frame.Calibration != null) _calibration = frame.Calibration;
        }

        public Matrix4x4 ComputeModelToWorldMatrix()
        {
            Mat4 cal = _calibration.BuildSourceToUnityActorMatrix(targetHeightMeters);
            var m = new Matrix4x4
            {
                m00 = cal.M00, m10 = cal.M10, m20 = cal.M20, m30 = cal.M30,
                m01 = cal.M01, m11 = cal.M11, m21 = cal.M21, m31 = cal.M31,
                m02 = cal.M02, m12 = cal.M12, m22 = cal.M22, m32 = cal.M32,
                m03 = cal.M03, m13 = cal.M13, m23 = cal.M23, m33 = cal.M33
            };
            return transform.localToWorldMatrix * m;
        }

        /// <summary>
        /// Runs Pass 1 (Compute Preprocess + Frustum Cull) and Pass 2 (GPU Radix Sort) for the given camera.
        /// </summary>
        public void EnqueuePreprocessAndSort(CommandBuffer cmd, Camera cam)
        {
            if (!HasData || preprocessShader == null || _sorter == null || cam == null) return;

            Matrix4x4 modelToWorld = ComputeModelToWorldMatrix();
            Matrix4x4 cullView = cam.worldToCameraMatrix;
            Matrix4x4 cullProj = GL.GetGPUProjectionMatrix(cam.projectionMatrix, false);

            // Reset indirect draw args
            cmd.SetComputeBufferParam(preprocessShader, _kResetArgs, IdDrawArgs, _drawArgs);
            cmd.DispatchCompute(preprocessShader, _kResetArgs, 1, 1, 1);

            // Preprocess & frustum cull
            cmd.SetComputeIntParam(preprocessShader, IdSplatCount, SplatCount);
            cmd.SetComputeIntParam(preprocessShader, IdIsDynamicFtc, IsDynamicFtc ? 1 : 0);
            cmd.SetComputeIntParam(preprocessShader, IdSortBitMode, (int)GlobalSortBitMode);
            cmd.SetComputeFloatParam(preprocessShader, IdTimeSec, ftcPlaybackTime);
            cmd.SetComputeFloatParam(preprocessShader, IdRevealProgress, revealProgress);
            cmd.SetComputeFloatParam(preprocessShader, IdRevealHeight, _calibration.ReferenceHeight);
            cmd.SetComputeVectorParam(preprocessShader, IdRevealUp, new Vector4(_calibration.SourceUp.X, _calibration.SourceUp.Y, _calibration.SourceUp.Z, 0f));
            cmd.SetComputeVectorParam(preprocessShader, IdRevealRight, new Vector4(_calibration.SourceRight.X, _calibration.SourceRight.Y, _calibration.SourceRight.Z, 0f));
            cmd.SetComputeVectorParam(preprocessShader, IdRevealFront, new Vector4(_calibration.SourceFront.X, _calibration.SourceFront.Y, _calibration.SourceFront.Z, 0f));
            cmd.SetComputeVectorParam(preprocessShader, IdRevealPivot, new Vector4(_calibration.Pivot.X, _calibration.Pivot.Y, _calibration.Pivot.Z, 0f));
            cmd.SetComputeFloatParam(preprocessShader, IdFrustumPad, frustumPad);
            cmd.SetComputeIntParam(preprocessShader, IdFxMode, fxMode);
            cmd.SetComputeFloatParam(preprocessShader, IdFxProgress, fxProgress);
            cmd.SetComputeFloatParam(preprocessShader, IdFxClock, fxClock);
            cmd.SetComputeFloatParam(preprocessShader, IdFxPull, fxPull);
            cmd.SetComputeVectorParam(preprocessShader, IdFxOriginLocal, new Vector4(fxOriginLocal.x, fxOriginLocal.y, fxOriginLocal.z, 0f));
            cmd.SetComputeVectorParam(preprocessShader, IdTouchLocal, touchLocal);
            cmd.SetComputeMatrixParam(preprocessShader, IdModelToWorld, modelToWorld);
            cmd.SetComputeMatrixParam(preprocessShader, IdCullView, cullView);
            cmd.SetComputeMatrixParam(preprocessShader, IdCullProj, cullProj);

            cmd.SetComputeBufferParam(preprocessShader, _kPreprocess, IdSplats, _splatBuffers[_activeSlot]);
            cmd.SetComputeBufferParam(preprocessShader, _kPreprocess, IdTemporal, _temporalBuffers[_activeSlot]);
            cmd.SetComputeBufferParam(preprocessShader, _kPreprocess, IdDrawArgs, _drawArgs);
            cmd.SetComputeBufferParam(preprocessShader, _kPreprocess, IdSortKeys, _sortKeys);
            cmd.SetComputeBufferParam(preprocessShader, _kPreprocess, IdSortValues, _sortValues);

            int groups = (SplatCount + 255) / 256;
            cmd.DispatchCompute(preprocessShader, _kPreprocess, groups, 1, 1);

            // Wave 7: Configurable 2-pass (16-bit default) or 4-pass (32-bit fallback) 8-bit GPU Radix Sort
            _sorter.EnqueueSort(cmd, _drawArgs, _sortKeys, _sortValues, SplatCount, GlobalSortBitMode);
        }

        public void PrepareDrawMaterial()
        {
            if (!HasData) return;
            Matrix4x4 modelToWorld = ComputeModelToWorldMatrix();
            Matrix4x4 worldToModel = modelToWorld.inverse;

            _material.SetBuffer(IdSplats, _splatBuffers[_activeSlot]);
            _material.SetBuffer(IdTemporal, _temporalBuffers[_activeSlot]);
            _material.SetBuffer(IdShBuffer, _shBuffers[_activeSlot]);
            _material.SetBuffer(IdSortedIndices, _sortValues);
            _material.SetMatrix(IdModelToWorld, modelToWorld);
            _material.SetMatrix(IdWorldToModel, worldToModel);
            _material.SetFloat(IdTimeSec, ftcPlaybackTime);
            _material.SetFloat(IdOpacity, globalOpacity);
            _material.SetFloat(IdNearClamp, nearClamp);
            _material.SetFloat(IdRevealProgress, revealProgress);
            _material.SetFloat(IdRevealHeight, _calibration.ReferenceHeight);
            _material.SetVector(IdRevealUp, new Vector4(_calibration.SourceUp.X, _calibration.SourceUp.Y, _calibration.SourceUp.Z, 0f));
            _material.SetVector(IdRevealRight, new Vector4(_calibration.SourceRight.X, _calibration.SourceRight.Y, _calibration.SourceRight.Z, 0f));
            _material.SetVector(IdRevealFront, new Vector4(_calibration.SourceFront.X, _calibration.SourceFront.Y, _calibration.SourceFront.Z, 0f));
            _material.SetVector(IdRevealPivot, new Vector4(_calibration.Pivot.X, _calibration.Pivot.Y, _calibration.Pivot.Z, 0f));
            _material.SetInt(IdIsDynamicFtc, IsDynamicFtc ? 1 : 0);
            _material.SetInt(IdShCoeffs, ShCoeffs);
            _material.SetInt(IdAntialiased, Antialiased ? 1 : 0);
            _material.SetInt(IdConvertSrgb, QualitySettings.activeColorSpace == ColorSpace.Linear ? 1 : 0);
            _material.SetInt(IdTightOpacityCutoff, GlobalTightOpacityCutoff ? 1 : 0);
            _material.SetInt(IdFxMode, fxMode);
            _material.SetFloat(IdFxProgress, fxProgress);
            _material.SetFloat(IdFxClock, fxClock);
            _material.SetFloat(IdFxPull, fxPull);
            _material.SetVector(IdFxOriginLocal, new Vector4(fxOriginLocal.x, fxOriginLocal.y, fxOriginLocal.z, 0f));
            _material.SetVector(IdTouchLocal, touchLocal);
            _material.SetFloat(IdStageLight, stageLight);
            _material.SetFloat(IdStageClock, stageClock);
            _material.SetFloat(IdStagePulse, stagePulse);
            _material.SetVector(IdStageTint, new Vector4(stageTint.r, stageTint.g, stageTint.b, 1f));
            _material.SetVector(IdStageGold, new Vector4(stageGold.r, stageGold.g, stageGold.b, 1f));
            _material.SetInt(IdLensMode, GlobalLensMode);
            _material.SetVector(IdLensCenterWS, new Vector4(GlobalLensCenterWS.x, GlobalLensCenterWS.y, GlobalLensCenterWS.z, 0f));
            _material.SetVector(IdLensNormalWS, new Vector4(GlobalLensNormalWS.x, GlobalLensNormalWS.y, GlobalLensNormalWS.z, 0f));
            _material.SetFloat(IdLensRadius, GlobalLensRadius);
            _material.SetFloat(IdLensClock, GlobalLensClock);
        }

        public Material RenderMaterial => _material;
        public ComputeBuffer IndirectDrawArgs => _drawArgs;
        public ComputeBuffer ActiveSplatBuffer => _splatBuffers[_activeSlot];
        public ComputeBuffer ActiveTemporalBuffer => _temporalBuffers[_activeSlot];

        private static readonly int IdShadowStride = Shader.PropertyToID("_ShadowStride");
        private static readonly int IdShadowOpticalScale = Shader.PropertyToID("_ShadowOpticalScale");
        private static readonly int IdShadowAoScale = Shader.PropertyToID("_ShadowAoScale");
        private static readonly int IdShadowInvTexSize = Shader.PropertyToID("_ShadowInvTexSize");

        /// <summary>
        /// Zero-copy binding of the active _Splats + _Temporal GPU buffers and actor state into a
        /// reusable MaterialPropertyBlock for LuminaActorShadowFeature (no sorting, no CPU readback).
        /// </summary>
        public bool PopulateShadowPropertyBlock(
            MaterialPropertyBlock mpb,
            int stride,
            float opticalScale,
            float aoScale,
            float invTexSize)
        {
            if (mpb == null || !HasData) return false;
            var splatBuf = _splatBuffers[_activeSlot];
            var tempBuf = _temporalBuffers[_activeSlot];
            if (splatBuf == null) return false;

            Matrix4x4 modelToWorld = ComputeModelToWorldMatrix();
            mpb.Clear();
            mpb.SetBuffer(IdSplats, splatBuf);
            if (tempBuf != null) mpb.SetBuffer(IdTemporal, tempBuf);
            mpb.SetMatrix(IdModelToWorld, modelToWorld);
            mpb.SetInt(IdSplatCount, SplatCount);
            mpb.SetInt(IdIsDynamicFtc, IsDynamicFtc ? 1 : 0);
            mpb.SetInt(IdShadowStride, Math.Max(1, stride));
            mpb.SetFloat(IdTimeSec, ftcPlaybackTime);
            mpb.SetFloat(IdOpacity, globalOpacity);
            mpb.SetFloat(IdRevealProgress, revealProgress);
            mpb.SetFloat(IdRevealHeight, _calibration.ReferenceHeight);
            mpb.SetVector(IdRevealUp, new Vector4(_calibration.SourceUp.X, _calibration.SourceUp.Y, _calibration.SourceUp.Z, 0f));
            mpb.SetVector(IdRevealRight, new Vector4(_calibration.SourceRight.X, _calibration.SourceRight.Y, _calibration.SourceRight.Z, 0f));
            mpb.SetVector(IdRevealFront, new Vector4(_calibration.SourceFront.X, _calibration.SourceFront.Y, _calibration.SourceFront.Z, 0f));
            mpb.SetVector(IdRevealPivot, new Vector4(_calibration.Pivot.X, _calibration.Pivot.Y, _calibration.Pivot.Z, 0f));
            mpb.SetInt(IdFxMode, fxMode);
            mpb.SetFloat(IdFxProgress, fxProgress);
            mpb.SetFloat(IdFxClock, fxClock);
            mpb.SetFloat(IdFxPull, fxPull);
            mpb.SetVector(IdFxOriginLocal, new Vector4(fxOriginLocal.x, fxOriginLocal.y, fxOriginLocal.z, 0f));
            mpb.SetVector(IdTouchLocal, touchLocal);
            mpb.SetFloat(IdShadowOpticalScale, opticalScale);
            mpb.SetFloat(IdShadowAoScale, aoScale);
            mpb.SetFloat(IdShadowInvTexSize, invTexSize);
            return true;
        }

        /// <summary>
        /// Clears active splat data and frees large GPU buffers (e.g. when hiding the dual-scan transition slot)
        /// while preserving shader/material/sorter handles for instant reuse on the next swap.
        /// </summary>
        public void ClearData()
        {
            for (int i = 0; i < BufferRingSize; i++)
            {
                _splatBuffers[i]?.Release();
                _temporalBuffers[i]?.Release();
                _shBuffers[i]?.Release();
                _splatBuffers[i] = null;
                _temporalBuffers[i] = null;
                _shBuffers[i] = null;
                _allocatedCapacities[i] = 0;
                _allocatedShLengths[i] = 0;
            }
            _sortKeys?.Release();
            _sortValues?.Release();
            _sortKeys = null;
            _sortValues = null;
            _sortCapacity = 0;
            SplatCount = 0;
            ShCoeffs = 0;
            IsDynamicFtc = false;
        }

        private void ReleaseGpuBuffers()
        {
            for (int i = 0; i < BufferRingSize; i++)
            {
                _splatBuffers[i]?.Release();
                _temporalBuffers[i]?.Release();
                _shBuffers[i]?.Release();
                _splatBuffers[i] = null;
                _temporalBuffers[i] = null;
                _shBuffers[i] = null;
                _allocatedCapacities[i] = 0;
                _allocatedShLengths[i] = 0;
            }
            _sortKeys?.Release();
            _sortValues?.Release();
            _drawArgs?.Release();
            _sortKeys = null;
            _sortValues = null;
            _drawArgs = null;
            _sortCapacity = 0;
            SplatCount = 0;
        }
    }
}
