using System;
using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
#if UNITY_6000_0_OR_NEWER
using UnityEngine.Rendering.RenderGraphModule;
#endif

namespace Lumina.Rendering
{
    /// <summary>
    /// URP 17 RenderGraph ScriptableRendererFeature for Wave 4.5 4DGS Dynamic Soft Shadows:
    /// - Executes ONCE per frame (mono, shared across both stereo eyes) at BeforeRenderingOpaques
    ///   with ZERO depth buffer, ZERO _CameraDepthTexture copy, preserving UseNativeRenderPass=1.
    /// - Layer A: Order-independent Beer-Lambert optical depth (RG16F: R=tau, G=tau_near) +
    ///   Kawase blur pyramid for height-aware PCSS contact hardening.
    /// - Layer B: Low-altitude (<0.55m) nadir Contact AO (R8) + Kawase blur; auto-zeros on jump.
    /// - Zero-cost OFF / PalmMode bypass: releases all shadow RTs (0 B VRAM) and skips all passes (0.00 ms).
    /// - Publishes unified StageFusionLightingRig globals (including Ground Bounce + Phase 2 SH9/Fresnel/ESM reserve).
    /// </summary>
    public sealed class LuminaActorShadowFeature : ScriptableRendererFeature
    {
        public RenderPassEvent injectionPoint = RenderPassEvent.BeforeRenderingOpaques;

        // Shared runtime state driven by ShowPlayerController / StageManager
        public static StageFusionLightingRig ActiveRig { get; private set; } = StageFusionLightingRigRegistry.GetRig("yangshuo-karst");
        public static ActorShadowQualityProfile ActiveProfile { get; private set; } = ActorShadowQualityProfile.Off;
        public static Phase2FusionRuntimeProfile ActivePhase2Profile { get; private set; } = Phase2FusionRuntimeProfile.Off;
        public static bool ActorFusionMasterEnabled { get; private set; } = true;
        public static float StageShadowWeight { get; private set; } = 1.0f;
        public static float GroundY { get; private set; }
        public static Vector3 ActorAnchorWS { get; private set; }
        public static float ActorHeightMeters { get; private set; } = 1.62f;
        public static bool InTheatreActive { get; private set; }

        // Live telemetry for LuminaAutomationServer & profiling
        public static bool LastFramePassExecuted { get; private set; }
        public static int LastFrameCasterCount { get; private set; }
        public static long AllocatedVramBytes { get; private set; }
        public static int AllocatedSunMapSize { get; private set; }
        public static int AllocatedContactAoSize { get; private set; }
        public static ActorFusionMode ActiveFusionMode => ActivePhase2Profile.FusionMode;
        public static bool Sh9Active => InTheatreActive && ActivePhase2Profile.Sh9Active && (ActiveRig?.Phase2?.RelightStrength ?? 0f) > 0.001f;
        public static bool RimActive => InTheatreActive && ActivePhase2Profile.RimActive && (ActiveRig?.Phase2?.FresnelRimStrength ?? 0f) > 0.001f;
        public static ShadowVolumeEvolutionMode ActiveVolumeMode => ActiveProfile.VolumeMode;

        // Bidirectional stage flipbook shadow state (e.g. Seychelles animated 4x4 palm leaf shadow on actor)
        private static Texture _stageFlipbookTex;
        private static Vector4 _stageFlipbookParams;
        private static Vector4 _stageFlipbookBounds;
        private static Vector4 _stageFlipbookST = new Vector4(1f, 1f, 0f, 0f);
        public static bool HasStageFlipbook => _stageFlipbookTex != null && _stageFlipbookParams.x >= 1f;

        private LuminaActorShadowPass _pass;

        // Global shader property IDs (LuminaActorShadowCommon.hlsl)
        private static readonly int IdSunMap0 = Shader.PropertyToID("_LuminaActorShadowMap0");
        private static readonly int IdSunMap1 = Shader.PropertyToID("_LuminaActorShadowMap1");
        private static readonly int IdSunMap2 = Shader.PropertyToID("_LuminaActorShadowMap2");
        private static readonly int IdSunMap3 = Shader.PropertyToID("_LuminaActorShadowMap3");
        private static readonly int IdContactAoMap = Shader.PropertyToID("_LuminaContactAoMap");

        private static readonly int IdSunProjU = Shader.PropertyToID("_LuminaSunProjU");
        private static readonly int IdSunProjV = Shader.PropertyToID("_LuminaSunProjV");
        private static readonly int IdSunDirWS = Shader.PropertyToID("_LuminaSunDirWS");
        private static readonly int IdShadowAmbientTint = Shader.PropertyToID("_LuminaShadowAmbientTint");
        private static readonly int IdShadowParams = Shader.PropertyToID("_LuminaShadowParams");
        private static readonly int IdShadowFilterParams = Shader.PropertyToID("_LuminaShadowFilterParams");
        private static readonly int IdNadirBounds = Shader.PropertyToID("_LuminaNadirBounds");
        private static readonly int IdSunFadeParams = Shader.PropertyToID("_LuminaSunFadeParams");
        private static readonly int IdGroundBounce = Shader.PropertyToID("_LuminaGroundBounce");
        private static readonly int IdIrradianceSH9 = Shader.PropertyToID("_LuminaIrradianceSH9");
        private static readonly int IdStudioBaseSH9 = Shader.PropertyToID("_LuminaStudioBaseSH9");
        private static readonly int IdRelightParams = Shader.PropertyToID("_LuminaRelightParams");
        private static readonly int IdFresnelRim = Shader.PropertyToID("_LuminaFresnelRim");
        private static readonly int IdPhase2Params = Shader.PropertyToID("_LuminaPhase2Params");
        private static readonly int IdStageFlipbookTex = Shader.PropertyToID("_LuminaStageFlipbookTex");
        private static readonly int IdStageFlipbookParams = Shader.PropertyToID("_LuminaStageFlipbookParams");
        private static readonly int IdStageFlipbookBounds = Shader.PropertyToID("_LuminaStageFlipbookBounds");
        private static readonly int IdStageFlipbookST = Shader.PropertyToID("_LuminaStageFlipbookST");
        private static readonly int IdGlobalLensMode = Shader.PropertyToID("_LuminaGlobalLensMode");
        private static readonly int IdGlobalLensCenterRadius = Shader.PropertyToID("_LuminaGlobalLensCenterRadius");

        private static readonly Vector4[] Sh9Scratch = new Vector4[Phase2RelightingReserve.ShBandCount];
        private static readonly Vector4[] StudioSh9Scratch = new Vector4[Phase2RelightingReserve.ShBandCount];

        public static void SetStageFlipbook(Texture tex, Vector4 colsRowsRateClock, Vector4 boundsMinXZInvSizeXZ, Vector4 uvST)
        {
            _stageFlipbookTex = tex;
            _stageFlipbookParams = colsRowsRateClock;
            _stageFlipbookBounds = boundsMinXZInvSizeXZ;
            _stageFlipbookST = uvST;
        }

        public static void ClearStageFlipbook()
        {
            _stageFlipbookTex = null;
            _stageFlipbookParams = Vector4.zero;
            _stageFlipbookBounds = Vector4.zero;
            _stageFlipbookST = new Vector4(1f, 1f, 0f, 0f);
            Shader.SetGlobalTexture(IdStageFlipbookTex, Texture2D.whiteTexture);
            Shader.SetGlobalVector(IdStageFlipbookParams, Vector4.zero);
        }

        public static void ConfigureRuntime(
            string stageId,
            bool mrPassthroughMode,
            GraphicsQualitySettings qualitySettings,
            bool isMobileOrXr,
            bool inTheatreActive,
            Vector3 actorAnchorWS,
            float groundY,
            float actorHeightMeters,
            float stageShadowWeight)
        {
            ActiveRig = StageFusionLightingRigRegistry.GetRig(stageId, mrPassthroughMode);
            ActorFusionMasterEnabled = qualitySettings.ActorFusion;
            ActivePhase2Profile = inTheatreActive
                ? StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(qualitySettings, isMobileOrXr)
                : Phase2FusionRuntimeProfile.Off;
            ActiveProfile = inTheatreActive
                ? StageFusionLightingRigRegistry.ResolveQualityProfile(qualitySettings, isMobileOrXr)
                : ActorShadowQualityProfile.Off;
            InTheatreActive = inTheatreActive;
            ActorAnchorWS = actorAnchorWS;
            GroundY = groundY;
            ActorHeightMeters = Mathf.Clamp(actorHeightMeters, 0.25f, 3.0f);
            StageShadowWeight = Mathf.Clamp01(stageShadowWeight);

            PublishLensAndFusionGlobals();
        }

        public static void ResetForLobby()
        {
            InTheatreActive = false;
            ActiveProfile = ActorShadowQualityProfile.Off;
            ActivePhase2Profile = Phase2FusionRuntimeProfile.Off;
            StageShadowWeight = 0f;
            LastFramePassExecuted = false;
            LastFrameCasterCount = 0;
            ClearStageFlipbook();
            PublishDisabledGlobals();
        }

        private static void PublishLensAndFusionGlobals()
        {
            Shader.SetGlobalFloat(IdGlobalLensMode, GaussianSplatRenderer.GlobalLensMode);
            Shader.SetGlobalVector(IdGlobalLensCenterRadius, new Vector4(
                GaussianSplatRenderer.GlobalLensCenterWS.x,
                GaussianSplatRenderer.GlobalLensCenterWS.y,
                GaussianSplatRenderer.GlobalLensCenterWS.z,
                GaussianSplatRenderer.GlobalLensRadius));

            var rig = ActiveRig ?? StageFusionLightingRigRegistry.GetRig("default");
            Float3 sunDir = rig.ResolveSunDirUnity();
            Shader.SetGlobalVector(IdSunDirWS, new Vector4(sunDir.X, sunDir.Y, sunDir.Z, GroundY));

            float bounceStrength = (InTheatreActive && ActorFusionMasterEnabled)
                ? rig.GroundBounceStrength * Mathf.Clamp01(StageShadowWeight)
                : 0f;
            Shader.SetGlobalVector(IdGroundBounce, new Vector4(
                rig.GroundBounceColor.X,
                rig.GroundBounceColor.Y,
                rig.GroundBounceColor.Z,
                bounceStrength));

            // Publish Wave 6B Phase 2 TranSplat 9-SH, Fresnel Rim, Ribbon Soft Curve, VSM, and Bidirectional Flipbook globals
            var studioSh = StageFusionLightingRigRegistry.StudioBaseSH9;
            for (int i = 0; i < StudioSh9Scratch.Length; i++)
            {
                var sc = studioSh[i];
                StudioSh9Scratch[i] = new Vector4(sc.X, sc.Y, sc.Z, sc.W);
            }
            Shader.SetGlobalVectorArray(IdStudioBaseSH9, StudioSh9Scratch);

            var p2 = rig.Phase2;
            var p2Prof = ActivePhase2Profile;
            if (p2 != null && p2.IrradianceSH9 != null)
            {
                int n = Math.Min(Sh9Scratch.Length, p2.IrradianceSH9.Length);
                for (int i = 0; i < n; i++)
                {
                    var c = p2.IrradianceSH9[i];
                    Sh9Scratch[i] = new Vector4(c.X, c.Y, c.Z, c.W);
                }
                Shader.SetGlobalVectorArray(IdIrradianceSH9, Sh9Scratch);

                float effRelight = (InTheatreActive && p2Prof.Sh9Active)
                    ? p2.RelightStrength * p2Prof.Sh9StrengthScale
                    : 0f;
                Shader.SetGlobalVector(IdRelightParams, new Vector4(
                    effRelight,
                    p2.RelightClampMin,
                    p2.RelightClampMax,
                    p2.NormalSmoothMix));

                float effRim = (InTheatreActive && p2Prof.RimActive)
                    ? p2.FresnelRimStrength * p2Prof.RimStrengthScale
                    : 0f;
                Shader.SetGlobalVector(IdFresnelRim, new Vector4(
                    p2.FresnelRimColor.X, p2.FresnelRimColor.Y, p2.FresnelRimColor.Z, effRim));

                bool enableBidir = InTheatreActive
                    && p2Prof.BidirectionalShadowEnabled
                    && p2.BidirectionalMeshShadowEnabled
                    && HasStageFlipbook;
                float effBidir = enableBidir ? p2.BidirectionalShadowStrength : 0f;
                Shader.SetGlobalVector(IdPhase2Params, new Vector4(
                    p2.FresnelRimPower,
                    p2Prof.RibbonSoftCurveEnabled ? 1f : 0f,
                    (float)ActiveProfile.VolumeMode,
                    effBidir));

                Shader.SetGlobalTexture(IdStageFlipbookTex, enableBidir ? _stageFlipbookTex : Texture2D.whiteTexture);
                Shader.SetGlobalVector(IdStageFlipbookParams, enableBidir ? _stageFlipbookParams : Vector4.zero);
                Shader.SetGlobalVector(IdStageFlipbookBounds, enableBidir ? _stageFlipbookBounds : Vector4.zero);
                Shader.SetGlobalVector(IdStageFlipbookST, _stageFlipbookST);
            }
            else
            {
                Shader.SetGlobalVector(IdRelightParams, Vector4.zero);
                Shader.SetGlobalVector(IdFresnelRim, Vector4.zero);
                Shader.SetGlobalVector(IdPhase2Params, Vector4.zero);
                Shader.SetGlobalTexture(IdStageFlipbookTex, Texture2D.whiteTexture);
                Shader.SetGlobalVector(IdStageFlipbookParams, Vector4.zero);
            }
        }

        private static void PublishDisabledGlobals()
        {
            Shader.SetGlobalVector(IdShadowAmbientTint, new Vector4(1f, 1f, 1f, 0f));
            Shader.SetGlobalVector(IdShadowParams, new Vector4(0f, 0f, 1f, -100f));
            Shader.SetGlobalVector(IdNadirBounds, new Vector4(0f, 0f, 0.25f, 0f));
            Shader.SetGlobalVector(IdGroundBounce, Vector4.zero);
            Shader.SetGlobalVector(IdRelightParams, Vector4.zero);
            Shader.SetGlobalVector(IdFresnelRim, Vector4.zero);
            Shader.SetGlobalVector(IdPhase2Params, Vector4.zero);
            Shader.SetGlobalTexture(IdStageFlipbookTex, Texture2D.whiteTexture);
            Shader.SetGlobalVector(IdStageFlipbookParams, Vector4.zero);
            Shader.SetGlobalTexture(IdSunMap0, Texture2D.blackTexture);
            Shader.SetGlobalTexture(IdSunMap1, Texture2D.blackTexture);
            Shader.SetGlobalTexture(IdSunMap2, Texture2D.blackTexture);
            Shader.SetGlobalTexture(IdSunMap3, Texture2D.blackTexture);
            Shader.SetGlobalTexture(IdContactAoMap, Texture2D.blackTexture);
        }

        public override void Create()
        {
            _pass?.Dispose();
            _pass = new LuminaActorShadowPass
            {
                renderPassEvent = injectionPoint
            };
        }

        protected override void Dispose(bool disposing)
        {
            _pass?.Dispose();
            _pass = null;
            AllocatedVramBytes = 0L;
            AllocatedSunMapSize = 0;
            AllocatedContactAoSize = 0;
            LastFramePassExecuted = false;
            LastFrameCasterCount = 0;
            base.Dispose(disposing);
        }

        public override void AddRenderPasses(ScriptableRenderer renderer, ref RenderingData renderingData)
        {
            var cam = renderingData.cameraData.camera;
            if (cam == null) return;
            // Skip preview, editor scene-view, and zero-cullingMask planar water reflection cameras
            if (renderingData.cameraData.cameraType != CameraType.Game || cam.cullingMask == 0)
                return;

            bool shouldRun = InTheatreActive
                && ActiveProfile.IsEnabled
                && StageShadowWeight > StageFusionLightingRigRegistry.ShadowSkipWeightThreshold
                && HasEligibleCasters();

            if (!shouldRun)
            {
                _pass?.ReleaseTargetsIfAllocated();
                PublishDisabledGlobals();
                if (InTheatreActive && ActorFusionMasterEnabled)
                {
                    // Preserve Ground Bounce when user turned off DynamicShadowMode only, or zero if PalmMode faded
                    PublishLensAndFusionGlobals();
                }
                LastFramePassExecuted = false;
                LastFrameCasterCount = 0;
                return;
            }

            _pass.renderPassEvent = injectionPoint;
            if (_pass.PrepareFrame(ActiveRig, ActiveProfile, ActorAnchorWS, GroundY, ActorHeightMeters, StageShadowWeight))
            {
                renderer.EnqueuePass(_pass);
            }
            else
            {
                LastFramePassExecuted = false;
                LastFrameCasterCount = 0;
            }
        }

        private static bool HasEligibleCasters()
        {
            var list = GaussianSplatRenderer.ActiveRenderers;
            for (int i = 0; i < list.Count; i++)
            {
                var r = list[i];
                if (r == null || !r.isActiveAndEnabled || !r.HasData || r.globalOpacity <= 0.004f)
                    continue;
                if (r.shadowCasterRole == ShadowCasterRole.PrimaryActor ||
                    r.shadowCasterRole == ShadowCasterRole.TransitionActor)
                    return true;
            }
            return false;
        }

        private sealed class LuminaActorShadowPass : ScriptableRenderPass, IDisposable
        {
            private const int MaxSunLevels = 4; // Mip 0 (full) + up to 3 Kawase blur levels
            private const float SunOpticalScale = 0.44f;
            private const float NadirAoOpticalScale = 0.20f;

            private Material _casterMat;
            private Material _blurMat;

            private readonly RTHandle[] _sunHandles = new RTHandle[MaxSunLevels];
            private RTHandle _aoRawHandle;
            private RTHandle _aoBlurHandle;
            private ActorShadowQualityProfile _allocatedProfile;

            private readonly List<CasterDrawEntry> _casters = new List<CasterDrawEntry>(8);
            private readonly List<MaterialPropertyBlock> _sunMpbPool = new List<MaterialPropertyBlock>(8);
            private readonly List<MaterialPropertyBlock> _aoMpbPool = new List<MaterialPropertyBlock>(8);
            private readonly MaterialPropertyBlock[] _blurMpbPool = new MaterialPropertyBlock[4];

            private int _lastRenderedFrame = -1;
            private ShadowProjectionFrame _projFrame;
            private ActorShadowQualityProfile _frameProfile;
            private StageFusionLightingRig _frameRig;
            private float _frameWeight;

            private static readonly int IdSourceTex = Shader.PropertyToID("_SourceTex");
            private static readonly int IdBlurTexelOffset = Shader.PropertyToID("_BlurTexelOffset");

            private struct CasterDrawEntry
            {
                public MaterialPropertyBlock SunMpb;
                public MaterialPropertyBlock AoMpb;
                public int SunInstanceCount;
                public int AoInstanceCount;
            }

            public LuminaActorShadowPass()
            {
                for (int i = 0; i < _blurMpbPool.Length; i++)
                    _blurMpbPool[i] = new MaterialPropertyBlock();
            }

            public void Dispose()
            {
                ReleaseTargetsIfAllocated();
                if (_casterMat != null)
                {
                    UnityEngine.Object.DestroyImmediate(_casterMat);
                    _casterMat = null;
                }
                if (_blurMat != null)
                {
                    UnityEngine.Object.DestroyImmediate(_blurMat);
                    _blurMat = null;
                }
            }

            public void ReleaseTargetsIfAllocated()
            {
                bool releasedAny = false;
                for (int i = 0; i < MaxSunLevels; i++)
                {
                    if (_sunHandles[i] != null)
                    {
                        _sunHandles[i].Release();
                        _sunHandles[i] = null;
                        releasedAny = true;
                    }
                }
                if (_aoRawHandle != null)
                {
                    _aoRawHandle.Release();
                    _aoRawHandle = null;
                    releasedAny = true;
                }
                if (_aoBlurHandle != null)
                {
                    _aoBlurHandle.Release();
                    _aoBlurHandle = null;
                    releasedAny = true;
                }
                if (releasedAny || _allocatedProfile.IsEnabled)
                {
                    _allocatedProfile = ActorShadowQualityProfile.Off;
                    AllocatedVramBytes = 0L;
                    AllocatedSunMapSize = 0;
                    AllocatedContactAoSize = 0;
                }
            }

            private bool EnsureShadersAndMaterials()
            {
                if (_casterMat == null)
                {
                    Shader casterSh = Shader.Find("Lumina/ActorShadowCaster");
                    if (casterSh == null) return false;
                    _casterMat = new Material(casterSh) { hideFlags = HideFlags.DontSave };
                }
                if (_blurMat == null)
                {
                    Shader blurSh = Shader.Find("Lumina/ActorShadowBlur");
                    if (blurSh == null) return false;
                    _blurMat = new Material(blurSh) { hideFlags = HideFlags.DontSave };
                }
                return true;
            }

            private void EnsureTargets(ActorShadowQualityProfile profile)
            {
                if (_allocatedProfile.Equals(profile) && _sunHandles[0] != null)
                    return;

                ReleaseTargetsIfAllocated();
                if (!profile.IsEnabled) return;

                GraphicsFormat sunFmt = profile.VolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F
                    ? GraphicsFormat.R16G16B16A16_SFloat
                    : GraphicsFormat.R16G16_SFloat;

                int size = profile.SunMapSize;
                int levels = Mathf.Clamp(profile.BlurLevels + 1, 2, MaxSunLevels);
                for (int i = 0; i < levels; i++)
                {
                    int dim = Mathf.Max(16, size >> i);
                    _sunHandles[i] = RTHandles.Alloc(
                        dim, dim,
                        slices: 1,
                        depthBufferBits: DepthBits.None,
                        colorFormat: sunFmt,
                        filterMode: FilterMode.Bilinear,
                        wrapMode: TextureWrapMode.Clamp,
                        dimension: TextureDimension.Tex2D,
                        enableRandomWrite: false,
                        useMipMap: false,
                        autoGenerateMips: false,
                        msaaSamples: MSAASamples.None,
                        name: $"LuminaActorShadowSun_Mip{i}");
                }

                if (profile.EnableContactAo && profile.ContactAoSize > 0)
                {
                    int aoDim = profile.ContactAoSize;
                    int aoBlurDim = Mathf.Max(16, aoDim >> 1);
                    _aoRawHandle = RTHandles.Alloc(
                        aoDim, aoDim,
                        slices: 1,
                        depthBufferBits: DepthBits.None,
                        colorFormat: GraphicsFormat.R8_UNorm,
                        filterMode: FilterMode.Bilinear,
                        wrapMode: TextureWrapMode.Clamp,
                        dimension: TextureDimension.Tex2D,
                        msaaSamples: MSAASamples.None,
                        name: "LuminaActorContactAo_Raw");
                    _aoBlurHandle = RTHandles.Alloc(
                        aoBlurDim, aoBlurDim,
                        slices: 1,
                        depthBufferBits: DepthBits.None,
                        colorFormat: GraphicsFormat.R8_UNorm,
                        filterMode: FilterMode.Bilinear,
                        wrapMode: TextureWrapMode.Clamp,
                        dimension: TextureDimension.Tex2D,
                        msaaSamples: MSAASamples.None,
                        name: "LuminaActorContactAo_Blur");
                }

                _allocatedProfile = profile;
                AllocatedVramBytes = profile.EstimateVramBytes();
                AllocatedSunMapSize = profile.SunMapSize;
                AllocatedContactAoSize = profile.EnableContactAo ? profile.ContactAoSize : 0;
            }

            public bool PrepareFrame(
                StageFusionLightingRig rig,
                ActorShadowQualityProfile profile,
                Vector3 actorAnchorWS,
                float groundY,
                float actorHeightMeters,
                float weight)
            {
                if (!EnsureShadersAndMaterials()) return false;
                EnsureTargets(profile);
                if (_sunHandles[0] == null) return false;

                _frameRig = rig ?? StageFusionLightingRigRegistry.GetRig("default");
                _frameProfile = profile;
                _frameWeight = weight;
                _projFrame = StageFusionLightingRigRegistry.ComputeProjectionFrame(
                    new Float3(actorAnchorWS.x, actorAnchorWS.y, actorAnchorWS.z),
                    groundY,
                    actorHeightMeters,
                    _frameRig,
                    profile.EnableContactAo && _aoBlurHandle != null);

                // Publish frame uniforms immediately so both caster pass and scene receivers read identical projection
                Shader.SetGlobalVector(IdSunProjU, new Vector4(_projFrame.SunProjU.X, _projFrame.SunProjU.Y, _projFrame.SunProjU.Z, _projFrame.SunProjU.W));
                Shader.SetGlobalVector(IdSunProjV, new Vector4(_projFrame.SunProjV.X, _projFrame.SunProjV.Y, _projFrame.SunProjV.Z, _projFrame.SunProjV.W));
                Shader.SetGlobalVector(IdSunDirWS, new Vector4(_projFrame.SunDirUnity.X, _projFrame.SunDirUnity.Y, _projFrame.SunDirUnity.Z, _projFrame.GroundY));
                Shader.SetGlobalVector(IdShadowAmbientTint, new Vector4(
                    _frameRig.ShadowAmbientTint.X,
                    _frameRig.ShadowAmbientTint.Y,
                    _frameRig.ShadowAmbientTint.Z,
                    _frameWeight));
                Shader.SetGlobalVector(IdShadowParams, new Vector4(
                    _frameRig.MaxCastOpacity,
                    _frameRig.ContactAoOpacity,
                    _frameRig.PenumbraScale,
                    _frameRig.WaterCutoffY));
                Shader.SetGlobalVector(IdShadowFilterParams, new Vector4(
                    profile.BlurLevels,
                    profile.UseRotatedVogel ? 1f : 0f,
                    1f / Mathf.Max(16, profile.SunMapSize),
                    _frameRig.BlackLevelLift));
                Shader.SetGlobalVector(IdNadirBounds, new Vector4(
                    _projFrame.NadirBounds.X,
                    _projFrame.NadirBounds.Y,
                    _projFrame.NadirBounds.Z,
                    _projFrame.NadirBounds.W));
                Shader.SetGlobalVector(IdSunFadeParams, new Vector4(
                    _projFrame.SunFadeParams.X,
                    _projFrame.SunFadeParams.Y,
                    _projFrame.SunFadeParams.Z,
                    _projFrame.SunFadeParams.W));

                // Collect eligible casters for this frame (PrimaryActor + TransitionActor + High-tier nearby Props)
                _casters.Clear();
                var list = GaussianSplatRenderer.ActiveRenderers;
                float invSunTex = 1f / Mathf.Max(16, profile.SunMapSize);
                float invAoTex = profile.EnableContactAo && profile.ContactAoSize > 0
                    ? 1f / Mathf.Max(16, profile.ContactAoSize)
                    : 1f / 128f;
                float maxPropDistSq = profile.MaxPropDistanceMeters * profile.MaxPropDistanceMeters;

                for (int i = 0; i < list.Count; i++)
                {
                    var r = list[i];
                    if (r == null || !r.isActiveAndEnabled || !r.HasData || r.globalOpacity <= 0.004f)
                        continue;

                    int sunStride;
                    int aoStride;
                    if (r.shadowCasterRole == ShadowCasterRole.PrimaryActor ||
                        r.shadowCasterRole == ShadowCasterRole.TransitionActor)
                    {
                        sunStride = profile.SunStride;
                        aoStride = profile.ContactAoStride;
                    }
                    else if (r.shadowCasterRole == ShadowCasterRole.Prop && profile.CastProps)
                    {
                        Vector3 diff = r.transform.position - actorAnchorWS;
                        float flatDistSq = diff.x * diff.x + diff.z * diff.z;
                        if (flatDistSq > maxPropDistSq) continue;
                        sunStride = Mathf.Max(profile.SunStride, profile.PropStride);
                        aoStride = Mathf.Max(profile.ContactAoStride, profile.PropStride);
                    }
                    else
                    {
                        continue;
                    }

                    int slot = _casters.Count;
                    while (_sunMpbPool.Count <= slot) _sunMpbPool.Add(new MaterialPropertyBlock());
                    while (_aoMpbPool.Count <= slot) _aoMpbPool.Add(new MaterialPropertyBlock());

                    // Normalize optical depth gently by actor splat density so 58k Dunhuang and 115k Latin
                    // dancers produce equally crisp, physically consistent silhouettes & ribbons.
                    float densityNorm = Mathf.Clamp(110000f / Mathf.Max(25000f, (float)r.SplatCount), 0.85f, 1.95f);
                    float effSunScale = SunOpticalScale * densityNorm;
                    float effAoScale = NadirAoOpticalScale * densityNorm;

                    var sunMpb = _sunMpbPool[slot];
                    if (!r.PopulateShadowPropertyBlock(sunMpb, sunStride, effSunScale, effAoScale, invSunTex))
                        continue;

                    int sunInstances = (r.SplatCount + sunStride - 1) / sunStride;
                    int aoInstances = 0;
                    MaterialPropertyBlock aoMpb = null;
                    if (profile.EnableContactAo && aoStride > 0 && _aoRawHandle != null)
                    {
                        aoMpb = _aoMpbPool[slot];
                        if (r.PopulateShadowPropertyBlock(aoMpb, aoStride, effSunScale, effAoScale, invAoTex))
                        {
                            aoInstances = (r.SplatCount + aoStride - 1) / aoStride;
                        }
                    }

                    _casters.Add(new CasterDrawEntry
                    {
                        SunMpb = sunMpb,
                        AoMpb = aoMpb,
                        SunInstanceCount = sunInstances,
                        AoInstanceCount = aoInstances
                    });
                }

                LastFrameCasterCount = _casters.Count;
                if (_casters.Count == 0)
                {
                    Shader.SetGlobalVector(IdShadowAmbientTint, new Vector4(1f, 1f, 1f, 0f));
                    return false;
                }

                LastFramePassExecuted = true;
                return true;
            }

#if UNITY_6000_0_OR_NEWER
            private sealed class CasterRasterPassData
            {
                public Material CasterMat;
                public int ShaderPass;
                public List<CasterDrawEntry> Casters;
                public bool IsAoPass;
            }

            private sealed class BlurRasterPassData
            {
                public Material BlurMat;
                public int ShaderPass;
                public RTHandle SrcRTHandle;
                public MaterialPropertyBlock Mpb;
                public Vector4 TexelOffset;
            }

            public override void RecordRenderGraph(RenderGraph renderGraph, ContextContainer frameData)
            {
                if (_casters.Count == 0 || _sunHandles[0] == null || _casterMat == null || _blurMat == null)
                    return;

                // Ensure mono execution at most once per rendered frame even if secondary capture cameras run
                int frameNow = Time.frameCount;
                if (_lastRenderedFrame == frameNow)
                {
                    BindGlobalTexturesImmediate();
                    return;
                }
                _lastRenderedFrame = frameNow;

                int blurLevels = Mathf.Clamp(_frameProfile.BlurLevels, 1, MaxSunLevels - 1);
                TextureHandle hSun0 = renderGraph.ImportTexture(_sunHandles[0]);

                // Pass 1: Layer A Sun Silhouette RG16F (no depth buffer, Blend One One, mono)
                using (var builder = renderGraph.AddRasterRenderPass<CasterRasterPassData>("LuminaActorShadow_SunRG16F", out var data))
                {
                    data.CasterMat = _casterMat;
                    data.ShaderPass = 0;
                    data.Casters = _casters;
                    data.IsAoPass = false;

                    builder.SetRenderAttachment(hSun0, 0, AccessFlags.Write);
                    builder.AllowPassCulling(false);
                    builder.SetGlobalTextureAfterPass(hSun0, IdSunMap0);
                    builder.SetRenderFunc(static (CasterRasterPassData passData, RasterGraphContext ctx) =>
                    {
                        ctx.cmd.ClearRenderTarget(false, true, Color.clear);
                        var list = passData.Casters;
                        for (int i = 0; i < list.Count; i++)
                        {
                            var entry = list[i];
                            if (entry.SunInstanceCount <= 0) continue;
                            ctx.cmd.DrawProcedural(
                                Matrix4x4.identity,
                                passData.CasterMat,
                                passData.ShaderPass,
                                MeshTopology.Triangles,
                                6,
                                entry.SunInstanceCount,
                                entry.SunMpb);
                        }
                    });
                }

                // Pass 2: Kawase Blur Pyramid (1..3 levels: Mip0 -> Mip1 -> Mip2 -> Mip3)
                TextureHandle prevTex = hSun0;
                int prevDim = _frameProfile.SunMapSize;
                int[] sunGlobalIds = { IdSunMap0, IdSunMap1, IdSunMap2, IdSunMap3 };

                for (int lvl = 1; lvl <= blurLevels; lvl++)
                {
                    RTHandle srcRt = _sunHandles[lvl - 1];
                    RTHandle dstRt = _sunHandles[lvl];
                    if (srcRt == null || dstRt == null) break;

                    TextureHandle hDst = renderGraph.ImportTexture(dstRt);
                    float offsetPx = 1.0f + 0.5f * (lvl - 1);
                    float invPrev = 1f / Mathf.Max(16, prevDim);
                    Vector4 texelOffset = new Vector4(offsetPx * invPrev, offsetPx * invPrev, 0f, 0f);

                    using (var builder = renderGraph.AddRasterRenderPass<BlurRasterPassData>($"LuminaActorShadow_Kawase{lvl}", out var data))
                    {
                        data.BlurMat = _blurMat;
                        data.ShaderPass = 0;
                        data.SrcRTHandle = srcRt;
                        data.Mpb = _blurMpbPool[lvl - 1];
                        data.TexelOffset = texelOffset;

                        builder.UseTexture(prevTex, AccessFlags.Read);
                        builder.SetRenderAttachment(hDst, 0, AccessFlags.Write);
                        builder.AllowPassCulling(false);
                        builder.SetGlobalTextureAfterPass(hDst, sunGlobalIds[lvl]);
                        if (lvl == blurLevels)
                        {
                            for (int fill = lvl + 1; fill < MaxSunLevels; fill++)
                                builder.SetGlobalTextureAfterPass(hDst, sunGlobalIds[fill]);
                        }
                        builder.SetRenderFunc(static (BlurRasterPassData passData, RasterGraphContext ctx) =>
                        {
                            passData.Mpb.Clear();
                            passData.Mpb.SetTexture(IdSourceTex, passData.SrcRTHandle.rt);
                            passData.Mpb.SetVector(IdBlurTexelOffset, passData.TexelOffset);
                            ctx.cmd.DrawProcedural(
                                Matrix4x4.identity,
                                passData.BlurMat,
                                passData.ShaderPass,
                                MeshTopology.Triangles,
                                3,
                                1,
                                passData.Mpb);
                        });
                    }

                    prevTex = hDst;
                    prevDim = Mathf.Max(16, prevDim >> 1);
                }

                // Pass 3: Layer B Nadir Low-Altitude Contact AO (128^2/192^2 R8 -> half-res Kawase blur)
                if (_frameProfile.EnableContactAo && _aoRawHandle != null && _aoBlurHandle != null)
                {
                    TextureHandle hAoRaw = renderGraph.ImportTexture(_aoRawHandle);
                    TextureHandle hAoBlur = renderGraph.ImportTexture(_aoBlurHandle);

                    using (var builder = renderGraph.AddRasterRenderPass<CasterRasterPassData>("LuminaActorShadow_NadirAO_R8", out var data))
                    {
                        data.CasterMat = _casterMat;
                        data.ShaderPass = 1;
                        data.Casters = _casters;
                        data.IsAoPass = true;

                        builder.SetRenderAttachment(hAoRaw, 0, AccessFlags.Write);
                        builder.AllowPassCulling(false);
                        builder.SetRenderFunc(static (CasterRasterPassData passData, RasterGraphContext ctx) =>
                        {
                            ctx.cmd.ClearRenderTarget(false, true, Color.clear);
                            var list = passData.Casters;
                            for (int i = 0; i < list.Count; i++)
                            {
                                var entry = list[i];
                                if (entry.AoInstanceCount <= 0 || entry.AoMpb == null) continue;
                                ctx.cmd.DrawProcedural(
                                    Matrix4x4.identity,
                                    passData.CasterMat,
                                    passData.ShaderPass,
                                    MeshTopology.Triangles,
                                    6,
                                    entry.AoInstanceCount,
                                    entry.AoMpb);
                            }
                        });
                    }

                    float invAo = 1f / Mathf.Max(16, _frameProfile.ContactAoSize);
                    Vector4 aoOffset = new Vector4(1.35f * invAo, 1.35f * invAo, 0f, 0f);

                    using (var builder = renderGraph.AddRasterRenderPass<BlurRasterPassData>("LuminaActorShadow_NadirAO_Blur", out var data))
                    {
                        data.BlurMat = _blurMat;
                        data.ShaderPass = 1;
                        data.SrcRTHandle = _aoRawHandle;
                        data.Mpb = _blurMpbPool[3];
                        data.TexelOffset = aoOffset;

                        builder.UseTexture(hAoRaw, AccessFlags.Read);
                        builder.SetRenderAttachment(hAoBlur, 0, AccessFlags.Write);
                        builder.AllowPassCulling(false);
                        builder.SetGlobalTextureAfterPass(hAoBlur, IdContactAoMap);
                        builder.SetRenderFunc(static (BlurRasterPassData passData, RasterGraphContext ctx) =>
                        {
                            passData.Mpb.Clear();
                            passData.Mpb.SetTexture(IdSourceTex, passData.SrcRTHandle.rt);
                            passData.Mpb.SetVector(IdBlurTexelOffset, passData.TexelOffset);
                            ctx.cmd.DrawProcedural(
                                Matrix4x4.identity,
                                passData.BlurMat,
                                passData.ShaderPass,
                                MeshTopology.Triangles,
                                3,
                                1,
                                passData.Mpb);
                        });
                    }
                }
                else
                {
                    Shader.SetGlobalTexture(IdContactAoMap, Texture2D.blackTexture);
                }
            }
#endif

            private void BindGlobalTexturesImmediate()
            {
                int blurLevels = Mathf.Clamp(_frameProfile.BlurLevels, 1, MaxSunLevels - 1);
                if (_sunHandles[0] != null) Shader.SetGlobalTexture(IdSunMap0, _sunHandles[0].rt);
                RTHandle last = _sunHandles[0];
                int[] ids = { IdSunMap0, IdSunMap1, IdSunMap2, IdSunMap3 };
                for (int i = 1; i < MaxSunLevels; i++)
                {
                    if (i <= blurLevels && _sunHandles[i] != null) last = _sunHandles[i];
                    if (last != null) Shader.SetGlobalTexture(ids[i], last.rt);
                }
                Shader.SetGlobalTexture(IdContactAoMap,
                    (_frameProfile.EnableContactAo && _aoBlurHandle != null) ? _aoBlurHandle.rt : Texture2D.blackTexture);
            }

            [System.Obsolete("Compatibility Mode fallback for non-RenderGraph URP.")]
            public override void Execute(ScriptableRenderContext context, ref RenderingData renderingData)
            {
                if (_casters.Count == 0 || _sunHandles[0] == null || _casterMat == null || _blurMat == null)
                    return;

                CommandBuffer cmd = CommandBufferPool.Get("LuminaActorShadow_Legacy");
                cmd.SetRenderTarget(_sunHandles[0]);
                cmd.ClearRenderTarget(false, true, Color.clear);
                for (int i = 0; i < _casters.Count; i++)
                {
                    var e = _casters[i];
                    if (e.SunInstanceCount > 0)
                        cmd.DrawProcedural(Matrix4x4.identity, _casterMat, 0, MeshTopology.Triangles, 6, e.SunInstanceCount, e.SunMpb);
                }

                int blurLevels = Mathf.Clamp(_frameProfile.BlurLevels, 1, MaxSunLevels - 1);
                int prevDim = _frameProfile.SunMapSize;
                for (int lvl = 1; lvl <= blurLevels; lvl++)
                {
                    if (_sunHandles[lvl - 1] == null || _sunHandles[lvl] == null) break;
                    float off = (1.0f + 0.5f * (lvl - 1)) / Mathf.Max(16, prevDim);
                    var mpb = _blurMpbPool[lvl - 1];
                    mpb.Clear();
                    mpb.SetTexture(IdSourceTex, _sunHandles[lvl - 1].rt);
                    mpb.SetVector(IdBlurTexelOffset, new Vector4(off, off, 0f, 0f));
                    cmd.SetRenderTarget(_sunHandles[lvl]);
                    cmd.DrawProcedural(Matrix4x4.identity, _blurMat, 0, MeshTopology.Triangles, 3, 1, mpb);
                    prevDim = Mathf.Max(16, prevDim >> 1);
                }

                if (_frameProfile.EnableContactAo && _aoRawHandle != null && _aoBlurHandle != null)
                {
                    cmd.SetRenderTarget(_aoRawHandle);
                    cmd.ClearRenderTarget(false, true, Color.clear);
                    for (int i = 0; i < _casters.Count; i++)
                    {
                        var e = _casters[i];
                        if (e.AoInstanceCount > 0 && e.AoMpb != null)
                            cmd.DrawProcedural(Matrix4x4.identity, _casterMat, 1, MeshTopology.Triangles, 6, e.AoInstanceCount, e.AoMpb);
                    }
                    float invAo = 1.35f / Mathf.Max(16, _frameProfile.ContactAoSize);
                    var mpb = _blurMpbPool[3];
                    mpb.Clear();
                    mpb.SetTexture(IdSourceTex, _aoRawHandle.rt);
                    mpb.SetVector(IdBlurTexelOffset, new Vector4(invAo, invAo, 0f, 0f));
                    cmd.SetRenderTarget(_aoBlurHandle);
                    cmd.DrawProcedural(Matrix4x4.identity, _blurMat, 1, MeshTopology.Triangles, 3, 1, mpb);
                }

                BindGlobalTexturesImmediate();
                context.ExecuteCommandBuffer(cmd);
                CommandBufferPool.Release(cmd);
            }
        }
    }
}
