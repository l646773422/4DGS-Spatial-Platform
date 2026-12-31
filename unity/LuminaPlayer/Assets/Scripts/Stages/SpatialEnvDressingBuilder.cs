using System;
using System.Collections.Generic;
using Lumina.Core;
using Lumina.Rendering;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.XR;

namespace Lumina.Stages
{
    /// <summary>
    /// Native Unity 6 URP runtime for all 9 SpatialSystemEnv.apk reused stages (6 hero flagship venues + 3 extra).
    /// Aligns rendering 1:1 with SpatialSystemEnv.apk:
    /// - Inline Filmic highlight soft-shoulder parity on mobile PICO (applyPostProcessToneMap=True in YangShuo.bundle)
    /// - Nyquist-safe per-material MipmapBias + 16x Anisotropic Filtering + Trilinear on terrain/rocks/foliage
    /// - 4x MSAA Alpha-to-Coverage (AlphaToMask On) on masked foliage + YangShuo two-pass core/edge foliage
    /// - Native MaterialX water shaders (yangshuo masked dual-bump, madagascar/coastal box-projected pano, twilight sea)
    /// - Seychelles 4x4 animated palm shadow flipbook
    /// - Configurable Actor Contact/Sun-Cast Shadow (ActorFusionEnabled) and Planar Water Reflection (WaterReflectionEnabled)
    ///   with ZERO GPU cost / allocation when disabled.
    /// </summary>
    public sealed class SpatialEnvDressingBuilder
    {
        public bool Active { get; private set; }
        public bool WaterReflectionEnabled { get; private set; }
        public bool ActorFusionEnabled { get; private set; } = true;
        public bool HasWaterPlane => _activeRig != null && _activeRig.WaterPlaneY.HasValue && _waterMaterials.Count > 0;
        public int CloudMaterialCount => _cloudMaterials.Count;
        public float LastCloudClock { get; private set; }
        public float LastAppliedRockMipBias { get; private set; }

        private SpatialEnvStageRig _activeRig;
        private Transform _dressingRoot;
        private bool _isVisible = true;
        private GameObject _reflCamGo;
        private Camera _reflCam;
        private RenderTexture _reflRt;
        private readonly List<Material> _stageMaterials = new List<Material>();
        private readonly List<Material> _waterMaterials = new List<Material>();
        private readonly List<Material> _cloudMaterials = new List<Material>();
        private readonly List<(Transform tr, Vector3 baseLocalPos, float phaseOffset, float driftAmp)> _cloudNodes =
            new List<(Transform, Vector3, float, float)>();
        private readonly List<Material> _ownedMaterials = new List<Material>();
        private Texture _flipbookAtlasTex;
        private Vector3 _flipbookColsRowsRate;
        private Vector4 _flipbookBoundsXZ;
        private Vector4 _flipbookST = new Vector4(1f, 1f, 0f, 0f);

        private static readonly int IdBaseColor = Shader.PropertyToID("_BaseColor");
        private static readonly int IdBaseMap = Shader.PropertyToID("_BaseMap");
        private static readonly int IdGltfBase = Shader.PropertyToID("_BaseColorTex");
        private static readonly int IdGltfNorm = Shader.PropertyToID("_NormalTex");
        private static readonly int IdGltfMr = Shader.PropertyToID("_MetallicRoughnessTex");
        private static readonly int IdGltfEmissive = Shader.PropertyToID("_EmissiveTex");
        private static readonly int IdGltfOcc = Shader.PropertyToID("_OcclusionTex");
        private static readonly int IdGain = Shader.PropertyToID("_Gain");
        private static readonly int IdClock = Shader.PropertyToID("_Clock");
        private static readonly int IdCloudClock = Shader.PropertyToID("_CloudClock");
        private static readonly int IdCloudOpacity = Shader.PropertyToID("_CloudOpacity");
        private static readonly int IdCloudParams = Shader.PropertyToID("_CloudParams");
        private static readonly int IdCloudFlowParams = Shader.PropertyToID("_CloudFlowParams");
        private static readonly int IdHasCloudFlowMap = Shader.PropertyToID("_HasCloudFlowMap");
        private static readonly int IdCloudFlowMap = Shader.PropertyToID("_CloudFlowMap");
        private static readonly int IdMipBias = Shader.PropertyToID("_MipBias");
        private static readonly int IdAlphaCutoff = Shader.PropertyToID("_AlphaCutoff");
        private static readonly int IdAlphaTest = Shader.PropertyToID("_AlphaTest");
        private static readonly int IdPassMode = Shader.PropertyToID("_PassMode");
        private static readonly int IdPassThreshold = Shader.PropertyToID("_PassThreshold");
        private static readonly int IdAdditive = Shader.PropertyToID("_Additive");
        private static readonly int IdIsTransparent = Shader.PropertyToID("_IsTransparent");
        private static readonly int IdAlphaToCoverage = Shader.PropertyToID("_AlphaToCoverage");
        private static readonly int IdCull = Shader.PropertyToID("_Cull");
        private static readonly int IdSrcBlend = Shader.PropertyToID("_SrcBlend");
        private static readonly int IdDstBlend = Shader.PropertyToID("_DstBlend");
        private static readonly int IdZWrite = Shader.PropertyToID("_ZWrite");
        private static readonly int IdZTest = Shader.PropertyToID("_ZTest");
        private static readonly int IdDancerReflGain = Shader.PropertyToID("_DancerReflGain");
        private static readonly int IdDancerReflTex = Shader.PropertyToID("_DancerReflTex");
        private static readonly int IdReflVP = Shader.PropertyToID("_ReflVP");

        public void SetVisible(bool visible)
        {
            _isVisible = visible;
        }

        public void Clear()
        {
            Active = false;
            _activeRig = null;
            _dressingRoot = null;
            LastCloudClock = 0f;
            LastAppliedRockMipBias = 0f;
            _stageMaterials.Clear();
            _waterMaterials.Clear();
            _cloudMaterials.Clear();
            _cloudNodes.Clear();
            _flipbookAtlasTex = null;
            _flipbookColsRowsRate = Vector3.zero;
            _flipbookBoundsXZ = Vector4.zero;
            _flipbookST = new Vector4(1f, 1f, 0f, 0f);
            LuminaActorShadowFeature.ClearStageFlipbook();
            ReleaseReflectionResources();
            for (int i = 0; i < _ownedMaterials.Count; i++)
            {
                if (_ownedMaterials[i] != null) UnityEngine.Object.Destroy(_ownedMaterials[i]);
            }
            _ownedMaterials.Clear();
        }

        private void ReleaseReflectionResources()
        {
            if (_reflCam != null) _reflCam.targetTexture = null;
            if (_reflCamGo != null) UnityEngine.Object.Destroy(_reflCamGo);
            _reflCamGo = null;
            _reflCam = null;
            if (_reflRt != null)
            {
                _reflRt.Release();
                UnityEngine.Object.Destroy(_reflRt);
                _reflRt = null;
            }
        }

        private void EnsureReflectionResources()
        {
            if (_reflRt != null && _reflCam != null) return;
            // Unity 6 URP RenderGraph requires a valid depth-stencil buffer on any camera output RenderTexture.
            var desc = new RenderTextureDescriptor(512, 512)
            {
                graphicsFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.R8G8B8A8_SRGB,
                depthStencilFormat = UnityEngine.Experimental.Rendering.GraphicsFormat.D16_UNorm,
                msaaSamples = 1,
                useMipMap = false,
                autoGenerateMips = false
            };
            _reflRt = new RenderTexture(desc)
            {
                name = "SpatialEnvDancerReflectionRT",
                wrapMode = TextureWrapMode.Clamp,
                filterMode = FilterMode.Bilinear
            };
            _reflRt.Create();

            _reflCamGo = new GameObject("SpatialEnvWaterReflectionCamera");
            _reflCam = _reflCamGo.AddComponent<Camera>();
            _reflCam.enabled = false;
            _reflCam.cullingMask = 0; // Renders ZERO scene meshes; GaussianSplatRenderFeature draws actor splats only
            _reflCam.clearFlags = CameraClearFlags.SolidColor;
            _reflCam.backgroundColor = new Color(0f, 0f, 0f, 0f);
            _reflCam.allowHDR = false;
            _reflCam.allowMSAA = false;
            _reflCam.nearClipPlane = 0.08f;
            _reflCam.farClipPlane = 60f;
            _reflCam.targetTexture = _reflRt;
            var camData = _reflCamGo.AddComponent<UnityEngine.Rendering.Universal.UniversalAdditionalCameraData>();
            camData.renderPostProcessing = false;
            camData.renderShadows = false;
        }

        public void SetOpticsOptions(bool waterReflection, bool actorFusion)
        {
            WaterReflectionEnabled = waterReflection;
            ActorFusionEnabled = actorFusion;
            ApplyOpticsState();
        }

        public bool Build(string stageId, GameObject glbInstance, Transform dressingRoot, byte[] glbBytes, bool waterReflection, bool actorFusion)
        {
            Clear();
            if (!SpatialEnvStageRegistry.TryGetRig(stageId, out var rig) || glbInstance == null)
                return false;

            _activeRig = rig;
            _dressingRoot = dressingRoot;
            WaterReflectionEnabled = waterReflection;
            ActorFusionEnabled = actorFusion;

            Shader unlitSh = Shader.Find("Lumina/SpatialEnvUnlit");
            Shader waterSh = Shader.Find("Lumina/SpatialEnvWater");
            Shader flipSh = Shader.Find("Lumina/SpatialEnvFlipbook");
            if (unlitSh == null)
            {
                Debug.LogWarning($"[Lumina.SpatialEnv] Missing shader Lumina/SpatialEnvUnlit for '{stageId}'.");
                return false;
            }

            SpatialEnvGlbMetadata meta = SpatialEnvGlbMetadata.Parse(glbBytes);
            var replacedCache = new Dictionary<string, Material>(StringComparer.Ordinal);
            var cloudNameCounts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var transparentRenderers = new List<(MeshRenderer renderer, float dist, int? drawOrder, bool softOverlay)>();

            // Enforce crisp hardware anisotropic filtering globally while SpatialEnv stage is active
            QualitySettings.anisotropicFiltering = AnisotropicFiltering.ForceEnable;

            var renderers = glbInstance.GetComponentsInChildren<MeshRenderer>(true);
            for (int ri = 0; ri < renderers.Length; ri++)
            {
                var mr = renderers[ri];
                string objName = mr.gameObject.name;
                string parentName = mr.transform.parent != null ? mr.transform.parent.name : "";
                meta.NodesByName.TryGetValue(objName, out var nodeMeta);
                if (nodeMeta == null && !string.IsNullOrEmpty(parentName))
                    meta.NodesByName.TryGetValue(parentName, out nodeMeta);

                var mats = mr.sharedMaterials;
                bool anySky = (nodeMeta != null && nodeMeta.SpatialSky) ||
                              objName.IndexOf("sky", StringComparison.OrdinalIgnoreCase) >= 0;
                bool anyTransparent = false;
                bool anySoftOverlay = false;
                bool anyCloudOnRenderer = false;
                int skyLayer = 0;
                bool modified = false;

                for (int mi = 0; mi < mats.Length; mi++)
                {
                    Material src = mats[mi];
                    if (src == null) continue;

                    string matName = StripUnityInstanceSuffix(src.name);
                    meta.MaterialsByName.TryGetValue(matName, out var matMeta);

                    bool isSky = anySky || (matMeta != null && matMeta.SpatialSky);
                    if (isSky && matMeta != null) skyLayer = Math.Max(skyLayer, matMeta.SpatialSkyLayer);

                    bool isCloudCandidate = !isSky && (matMeta?.Cloud != null
                        || SpatialCloudMotion.IsCloudMaterialName(matMeta?.Name)
                        || SpatialCloudMotion.IsCloudMaterialName(matName)
                        || SpatialCloudMotion.IsCloudMaterialName(objName));
                    string cacheKey = isCloudCandidate
                        ? $"{src.GetInstanceID()}|0|{objName}"
                        : $"{src.GetInstanceID()}|{(isSky ? 1 : 0)}";
                    if (!replacedCache.TryGetValue(cacheKey, out Material dst))
                    {
                        dst = BuildMaterial(src, matMeta, objName, rig, isSky, unlitSh, waterSh, flipSh, out bool isAnimatedCloud, out float appliedBias);
                        if (dst != null)
                        {
                            replacedCache[cacheKey] = dst;
                            _ownedMaterials.Add(dst);
                            _stageMaterials.Add(dst);
                            if (matMeta?.Water != null) _waterMaterials.Add(dst);
                            if (!isSky && matMeta?.Water == null && matMeta?.Flipbook == null && !isAnimatedCloud)
                                LastAppliedRockMipBias = appliedBias;
                            if (isAnimatedCloud)
                            {
                                _cloudMaterials.Add(dst);
                                anyCloudOnRenderer = true;
                            }
                        }
                    }
                    else if (dst != null && _cloudMaterials.Contains(dst))
                    {
                        anyCloudOnRenderer = true;
                    }

                    if (dst != null)
                    {
                        mats[mi] = dst;
                        modified = true;
                        bool isMatTrans = !isSky && (
                            (matMeta != null && (matMeta.AlphaMode == "BLEND" || matMeta.IsAdditive || matMeta.Flipbook != null)) ||
                            (matMeta == null && src.renderQueue >= (int)RenderQueue.Transparent));
                        if (isMatTrans) anyTransparent = true;
                        if (matMeta != null && matMeta.Flipbook != null)
                        {
                            anySoftOverlay = true;
                            Texture fbTex = dst.HasProperty(IdBaseMap) ? dst.GetTexture(IdBaseMap) : null;
                            if (fbTex != null && _flipbookAtlasTex == null)
                            {
                                Bounds b = mr.bounds;
                                float sx = Mathf.Max(0.5f, b.size.x);
                                float sz = Mathf.Max(0.5f, b.size.z);
                                _flipbookAtlasTex = fbTex;
                                _flipbookColsRowsRate = new Vector3(matMeta.Flipbook.Cols, matMeta.Flipbook.Rows, matMeta.Flipbook.Rate);
                                _flipbookBoundsXZ = new Vector4(b.min.x, b.min.z, 1f / sx, 1f / sz);
                                Vector2 stScale = dst.GetTextureScale(IdBaseMap);
                                Vector2 stOff = dst.GetTextureOffset(IdBaseMap);
                                _flipbookST = new Vector4(stScale.x, stScale.y, stOff.x, stOff.y);
                                LuminaActorShadowFeature.SetStageFlipbook(
                                    _flipbookAtlasTex,
                                    new Vector4(_flipbookColsRowsRate.x, _flipbookColsRowsRate.y, _flipbookColsRowsRate.z, 0f),
                                    _flipbookBoundsXZ,
                                    _flipbookST);
                            }
                        }
                    }
                }

                if (modified) mr.sharedMaterials = mats;

                // Turn off Unity shadow casting/receiving on pure baked Unlit SpatialEnv meshes (huge mobile win)
                mr.shadowCastingMode = ShadowCastingMode.Off;
                mr.receiveShadows = false;

                if (anyCloudOnRenderer && !anySky)
                {
                    cloudNameCounts.TryGetValue(objName, out int sameIdx);
                    cloudNameCounts[objName] = sameIdx + 1;
                    if (SpatialCloudMotion.ShouldHideOverlappingCloudNode(stageId, objName, sameIdx))
                    {
                        mr.enabled = false;
                        continue;
                    }
                    float phaseOff = (_cloudNodes.Count * 1.13f);
                    float amp = 2.6f + (_cloudNodes.Count % 3) * 0.9f;
                    _cloudNodes.Add((mr.transform, mr.transform.localPosition, phaseOff, amp));
                }

                if (anySky)
                {
                    // Never frustum-cull sky dome
                    var mf = mr.GetComponent<MeshFilter>();
                    if (mf != null && mf.sharedMesh != null)
                        mf.sharedMesh.bounds = new Bounds(Vector3.zero, Vector3.one * 500f);
                }
                else if (anyTransparent)
                {
                    float dist = nodeMeta != null ? nodeMeta.SpatialDist : 0f;
                    int? drawOrder = nodeMeta?.SpatialDrawOrder;
                    transparentRenderers.Add((mr, dist, drawOrder, anySoftOverlay));
                }
            }

            // Deterministic far-to-near transparent sorting matching SpatialSystemEnv.apk DrawOrderGroup
            // (when spatialDrawOrder is present, strictly follow APK order ascending; otherwise fall back
            // to spatialDist descending) in unique per-renderer queue slots 2150..2484 (strictly BEFORE
            // BeforeRenderingTransparents 2500 where GaussianSplatRenderFeature draws the 4DGS actor).
            transparentRenderers.Sort((a, b) =>
            {
                if (a.drawOrder.HasValue && b.drawOrder.HasValue)
                {
                    int cmp = a.drawOrder.Value.CompareTo(b.drawOrder.Value);
                    if (cmp != 0) return cmp;
                }
                return b.dist.CompareTo(a.dist);
            });
            int nextTransQ = 2150;
            var usedQueueMats = new HashSet<Material>();
            for (int i = 0; i < transparentRenderers.Count; i++)
            {
                var (mr, _, _, isFlipbook) = transparentRenderers[i];
                int q = isFlipbook ? 2488 : Mathf.Min(2484, nextTransQ++);
                var mats = mr.sharedMaterials;
                bool changed = false;
                for (int m = 0; m < mats.Length; m++)
                {
                    var mat = mats[m];
                    if (mat == null || mat.renderQueue < 2150) continue;
                    if (!usedQueueMats.Add(mat))
                    {
                        bool wasCloud = _cloudMaterials.Contains(mat);
                        // Clone shared transparent material so each depth layer keeps its own exact queue
                        mat = new Material(mat) { name = $"{mat.name}_q{q}" };
                        _ownedMaterials.Add(mat);
                        _stageMaterials.Add(mat);
                        if (wasCloud) _cloudMaterials.Add(mat);
                        mats[m] = mat;
                        changed = true;
                        usedQueueMats.Add(mat);
                    }
                    mat.renderQueue = q;
                }
                if (changed) mr.sharedMaterials = mats;
            }

            // Legacy 3-blob floating _shadowQuad retired in Wave 4.5: real 4DGS dynamic soft shadows are now
            // inlined directly into ground & foreground furniture materials via _LUMINA_ACTOR_SHADOW.
            Active = true;
            ApplyOpticsState();
            Debug.Log($"[Lumina.SpatialEnv] Dressed '{stageId}' ({_stageMaterials.Count} mats, {_waterMaterials.Count} water, {_cloudMaterials.Count} animated clouds, {transparentRenderers.Count} sorted transparents, fusion={ActorFusionEnabled}, waterRefl={WaterReflectionEnabled}).");
            return true;
        }

        public void Update(float clock, float gain, Vector3 actorPosUnity, bool reducedMotion = false, Texture dancerReflTex = null)
        {
            if (!Active) return;

            bool stageVisible = _isVisible && (_dressingRoot == null || _dressingRoot.gameObject.activeInHierarchy);
            if (!stageVisible) return;

            float g = Mathf.Max(0.02f, gain);
            float cloudClock = SpatialCloudMotion.ComputeCloudClock(clock, reducedMotion);
            LastCloudClock = cloudClock;

            if (_flipbookAtlasTex != null)
            {
                LuminaActorShadowFeature.SetStageFlipbook(
                    _flipbookAtlasTex,
                    new Vector4(_flipbookColsRowsRate.x, _flipbookColsRowsRate.y, _flipbookColsRowsRate.z, clock),
                    _flipbookBoundsXZ,
                    _flipbookST);
            }

            for (int i = 0; i < _stageMaterials.Count; i++)
            {
                var m = _stageMaterials[i];
                if (m == null) continue;
                m.SetFloat(IdGain, g);
                if (m.HasProperty(IdClock)) m.SetFloat(IdClock, clock);
            }
            for (int i = 0; i < _cloudMaterials.Count; i++)
            {
                var cm = _cloudMaterials[i];
                if (cm != null) cm.SetFloat(IdCloudClock, cloudClock);
            }
            // Gentle multi-layer parallax drift of cloud cards across distant mountain ridges
            for (int i = 0; i < _cloudNodes.Count; i++)
            {
                var (tr, basePos, phaseOff, amp) = _cloudNodes[i];
                if (tr == null) continue;
                float dx = Mathf.Sin(cloudClock * 0.14f + phaseOff) * amp;
                float dy = Mathf.Cos(cloudClock * 0.09f + phaseOff * 1.3f) * (amp * 0.12f);
                tr.localPosition = new Vector3(basePos.x + dx, basePos.y + dy, basePos.z);
            }

            Texture activeRefl = dancerReflTex;
            Matrix4x4 reflVP = Matrix4x4.identity;
            bool hasReflVP = false;

            if (activeRefl == null && WaterReflectionEnabled && HasWaterPlane && g > 0.05f && Camera.main != null)
            {
                Camera mainCam = Camera.main;
                float wy = _activeRig.WaterPlaneY.Value;
                Vector3 cPos = mainCam.transform.position;
                Vector3 cFwd = mainCam.transform.forward;
                Vector3 cUp = mainCam.transform.up;

                if (PlanarReflectionMath.ComputeHorizontalPlaneMirrorPose(
                    new Float3(cPos.x, cPos.y, cPos.z),
                    new Float3(cFwd.x, cFwd.y, cFwd.z),
                    new Float3(cUp.x, cUp.y, cUp.z),
                    wy,
                    out Float3 rPos, out Float3 rFwd, out Float3 rUp))
                {
                    EnsureReflectionResources();
                    _reflCam.transform.SetPositionAndRotation(
                        new Vector3(rPos.X, rPos.Y, rPos.Z),
                        Quaternion.LookRotation(new Vector3(rFwd.X, rFwd.Y, rFwd.Z), new Vector3(rUp.X, rUp.Y, rUp.Z)));

                    if (XRSettings.isDeviceActive)
                    {
                        Matrix4x4 pLeft = mainCam.GetStereoProjectionMatrix(Camera.StereoscopicEye.Left);
                        Matrix4x4 pRight = mainCam.GetStereoProjectionMatrix(Camera.StereoscopicEye.Right);
                        if (PlanarReflectionMath.ComputeStereoCoveringFovAspect(
                            pLeft.m00, pLeft.m02, pLeft.m11, pLeft.m12,
                            pRight.m00, pRight.m02, pRight.m11, pRight.m12,
                            out float stereoFov, out float stereoAspect))
                        {
                            _reflCam.fieldOfView = stereoFov;
                            _reflCam.aspect = stereoAspect;
                        }
                        else
                        {
                            _reflCam.fieldOfView = Mathf.Clamp(mainCam.fieldOfView, 65f, 115f);
                            _reflCam.aspect = Mathf.Clamp(mainCam.aspect, 0.85f, 1.8f);
                        }
                    }
                    else
                    {
                        _reflCam.fieldOfView = mainCam.fieldOfView;
                        _reflCam.aspect = mainCam.aspect;
                    }

                    _reflCam.Render();
                    // Standard un-flipped projection * view maps worldPos directly into Unity RenderTexture [0,1] UV
                    // consistently across D3D11, Vulkan (PICO), OpenGL, and Single-Pass Instanced Stereo VR.
                    reflVP = _reflCam.projectionMatrix * _reflCam.worldToCameraMatrix;
                    hasReflVP = true;
                    activeRefl = _reflRt;
                }
            }

            float reflGain = (WaterReflectionEnabled && activeRefl != null && (hasReflVP || dancerReflTex != null)) ? 1f : 0f;
            for (int i = 0; i < _waterMaterials.Count; i++)
            {
                var wm = _waterMaterials[i];
                if (wm == null) continue;
                wm.SetFloat(IdDancerReflGain, reflGain);
                if (reflGain > 0.001f)
                {
                    wm.SetTexture(IdDancerReflTex, activeRefl);
                    if (hasReflVP) wm.SetMatrix(IdReflVP, reflVP);
                }
            }
        }

        private void ApplyOpticsState()
        {
            if (!WaterReflectionEnabled)
            {
                ReleaseReflectionResources();
                for (int i = 0; i < _waterMaterials.Count; i++)
                {
                    if (_waterMaterials[i] != null)
                        _waterMaterials[i].SetFloat(IdDancerReflGain, 0f);
                }
            }
        }

        private static Material BuildMaterial(
            Material src,
            SpatialEnvMaterialMeta meta,
            string nodeName,
            SpatialEnvStageRig rig,
            bool isSky,
            Shader unlitSh,
            Shader waterSh,
            Shader flipSh,
            out bool isAnimatedCloud,
            out float appliedMipBias)
        {
            isAnimatedCloud = false;
            appliedMipBias = 0f;
            Texture baseTex = src.HasProperty(IdGltfBase) ? src.GetTexture(IdGltfBase) : null;
            Vector2 baseScale = src.HasProperty(IdGltfBase) ? src.GetTextureScale(IdGltfBase) : Vector2.one;
            Vector2 baseOffset = src.HasProperty(IdGltfBase) ? src.GetTextureOffset(IdGltfBase) : Vector2.zero;
            Color baseCol = src.HasProperty(IdBaseColor) ? src.GetColor(IdBaseColor) : Color.white;

            // 1. Seychelles animated palm shadow flipbook
            if (meta?.Flipbook != null && flipSh != null)
            {
                var fb = meta.Flipbook;
                var dst = new Material(flipSh) { name = $"SpatialFlip_{src.name}" };
                if (baseTex != null)
                {
                    ConfigureStageTexture(baseTex, isEnvPano: false, clampUV: true);
                    dst.SetTexture(IdBaseMap, baseTex);
                    dst.SetTextureScale(IdBaseMap, baseScale);
                    dst.SetTextureOffset(IdBaseMap, baseOffset);
                }
                dst.SetVector("_FlipTiles", new Vector4(fb.Cols, fb.Rows, 0f, 0f));
                dst.SetFloat("_FlipRate", fb.Rate);
                dst.SetVector("_FlipColor", new Vector4(fb.Color[0], fb.Color[1], fb.Color[2], fb.Color[3]));
                dst.SetFloat(IdGain, 1f);
                dst.renderQueue = 2488;
                return dst;
            }

            // 2. Authentic MaterialX Water (YangShuo, Madagascar, CoastalRetreat, BeachfrontCinema)
            if (meta?.Water != null && waterSh != null)
            {
                var w = meta.Water;
                var dst = new Material(waterSh) { name = $"SpatialWater_{src.name}" };
                dst.SetColor(IdBaseColor, baseCol);
                if (baseTex != null)
                {
                    ConfigureStageTexture(baseTex, isEnvPano: false, clampUV: false);
                    dst.SetTexture(IdBaseMap, baseTex);
                    dst.SetTextureScale(IdBaseMap, baseScale);
                    dst.SetTextureOffset(IdBaseMap, baseOffset);
                }

                Texture normTex = src.HasProperty(IdGltfNorm) ? src.GetTexture(IdGltfNorm) : null;
                if (normTex == null && src.HasProperty(IdGltfMr)) normTex = src.GetTexture(IdGltfMr);
                Texture emiTex = src.HasProperty(IdGltfEmissive) ? src.GetTexture(IdGltfEmissive) : null;
                Texture occTex = src.HasProperty(IdGltfOcc) ? src.GetTexture(IdGltfOcc) : null;

                bool isTransparent = meta.AlphaMode == "BLEND";
                dst.SetFloat(IdIsTransparent, isTransparent ? 1f : 0f);
                dst.SetFloat(IdCull, (float)CullMode.Off);
                dst.SetFloat(IdSrcBlend, isTransparent ? (float)BlendMode.SrcAlpha : (float)BlendMode.One);
                dst.SetFloat(IdDstBlend, isTransparent ? (float)BlendMode.OneMinusSrcAlpha : (float)BlendMode.Zero);
                dst.SetFloat(IdZWrite, isTransparent ? 0f : 1f);
                dst.renderQueue = isTransparent ? 2485 : (int)RenderQueue.Geometry;

                dst.SetVector("_WaterReflTint", new Vector4(rig.WaterTint.X, rig.WaterTint.Y, rig.WaterTint.Z, 1f));
                dst.SetFloat(IdDancerReflGain, 0f);
                dst.SetFloat(IdGain, 1f);

                if (string.Equals(w.Mode, "yangshuo", StringComparison.OrdinalIgnoreCase))
                {
                    dst.SetFloat("_WaterMode", 0f);
                    if (normTex != null) { ConfigureStageTexture(normTex, false, false); dst.SetTexture("_Bump1", normTex); }
                    if (emiTex != null) { ConfigureStageTexture(emiTex, false, false); dst.SetTexture("_Bump2", emiTex); }
                    if (occTex != null)
                    {
                        ConfigureStageTexture(occTex, false, false);
                        dst.SetTexture("_WaterMask", occTex);
                        dst.SetTextureScale("_WaterMask", src.GetTextureScale(IdGltfOcc));
                        dst.SetTextureOffset("_WaterMask", src.GetTextureOffset(IdGltfOcc));
                    }
                    dst.SetVector("_MainTile", new Vector4(w.MainTile[0], w.MainTile[1], w.MainTile[2], w.MainTile[3]));
                    dst.SetVector("_DetailTile", new Vector4(w.DetailTile[0], w.DetailTile[1], w.DetailTile[2], w.DetailTile[3]));
                    dst.SetVector("_WaterParams", new Vector4(w.MainScale, w.DetailScale, w.BaseNoise, w.Atten));
                }
                else if (string.Equals(w.Mode, "box-pano", StringComparison.OrdinalIgnoreCase))
                {
                    dst.SetFloat("_WaterMode", 1f);
                    if (normTex != null) { ConfigureStageTexture(normTex, false, false); dst.SetTexture("_Bump1", normTex); }
                    if (occTex != null) { ConfigureStageTexture(occTex, false, false); dst.SetTexture("_Bump2", occTex); }
                    if (emiTex != null)
                    {
                        ConfigureStageTexture(emiTex, isEnvPano: true, clampUV: false);
                        dst.SetTexture("_EnvPano", emiTex);
                        dst.SetTextureScale("_EnvPano", src.GetTextureScale(IdGltfEmissive));
                        dst.SetTextureOffset("_EnvPano", src.GetTextureOffset(IdGltfEmissive));
                    }
                    dst.SetVector("_WaterShift", new Vector4(w.Shift[0], w.Shift[1], w.Shift[2], 0f));
                    dst.SetVector("_WaveTile1", new Vector4(w.Tiling1[0], w.Tiling1[1], w.Speed1[0], w.Speed1[1]));
                    dst.SetVector("_WaveTile2", new Vector4(w.Tiling2[0], w.Tiling2[1], w.Speed2[0], w.Speed2[1]));
                    dst.SetVector("_WaveDist", new Vector4(w.Dist1, w.Dist2, w.Falloff, w.ProxyDist));
                    dst.SetFloat("_EnvIntensity", w.EnvIntensity);
                    dst.SetVector("_ProbePos", new Vector4(w.ProbePos[0], w.ProbePos[1], w.ProbePos[2], 0f));
                    dst.SetVector("_BoxMin", new Vector4(w.BoxMin[0], w.BoxMin[1], w.BoxMin[2], 0f));
                    dst.SetVector("_BoxMax", new Vector4(w.BoxMax[0], w.BoxMax[1], w.BoxMax[2], 0f));
                    dst.SetVector("_WaterFlags", new Vector4(
                        (w.HasEnv && emiTex != null) ? 1f : 0f,
                        (w.HasProxy && baseTex != null) ? 1f : 0f,
                        w.PanoForwardNegZ ? 1f : 0f,
                        occTex != null ? 1f : 0f));
                }
                else
                {
                    dst.SetFloat("_WaterMode", 2f);
                    dst.SetVector("_WaterShift", new Vector4(w.Shift[0], w.Shift[1], w.Shift[2], 0f));
                }
                return dst;
            }

            // 3. Standard Baked Unlit / Sky / Two-Pass Foliage / Soft Transparent Card
            {
                var dst = new Material(unlitSh) { name = $"SpatialUnlit_{src.name}" };
                dst.SetColor(IdBaseColor, baseCol);
                if (baseTex != null)
                {
                    ConfigureStageTexture(baseTex, isEnvPano: isSky, clampUV: false);
                    dst.SetTexture(IdBaseMap, baseTex);
                    dst.SetTextureScale(IdBaseMap, baseScale);
                    dst.SetTextureOffset(IdBaseMap, baseOffset);
                }

                bool isAdditive = meta != null && meta.IsAdditive;
                bool isMasked = !isSky && meta != null && meta.AlphaMode == "MASK";
                bool isBlend = !isSky && (isAdditive || (meta != null && meta.AlphaMode == "BLEND"));
                int passRole = meta != null ? meta.TwoPassRole : 0;
                bool isMobileOrXr = Application.isMobilePlatform || XRSettings.isDeviceActive;
                float currentScale = XRSettings.isDeviceActive ? XRSettings.eyeTextureResolutionScale : 1.0f;
                float mipBias = SpatialEnvStageRegistry.ResolveMaterialMipBias(meta, isSky, isMobileOrXr, currentScale);
                appliedMipBias = mipBias;

                dst.SetFloat(IdGain, 1f);
                dst.SetFloat(IdMipBias, mipBias);
                dst.SetFloat(IdPassMode, passRole);
                dst.SetFloat(IdPassThreshold, meta != null ? meta.PassThreshold : 0.9f);
                dst.SetFloat(IdAdditive, isAdditive ? 1f : 0f);
                dst.SetFloat(IdIsTransparent, (isBlend || (isSky && isAdditive)) ? 1f : 0f);

                bool doubleSided = isSky || isBlend || isMasked || (meta != null && meta.DoubleSided);
                dst.SetFloat(IdCull, doubleSided ? (float)CullMode.Off : (float)CullMode.Back);

                // Animated drifting clouds (YangShuo m_yangshuo_yun, Xiata m_Flowmapyun_*, Seychelles SG_Flowmap_cloud)
                SpatialCloudMotionParams cloudParams = !isSky ? SpatialCloudMotion.Resolve(meta, src.name, nodeName) : default;
                if (cloudParams.IsAnimatedCloud && baseTex != null)
                {
                    isAnimatedCloud = true;
                    baseTex.wrapModeU = TextureWrapMode.Repeat;
                    baseTex.wrapModeV = TextureWrapMode.Clamp;
                    dst.SetVector(IdCloudParams, new Vector4(1f, cloudParams.DriftSpeedU, cloudParams.DriftSpeedV, cloudParams.FlowStrength));
                    dst.SetVector(IdCloudFlowParams, new Vector4(cloudParams.TimeScale, cloudParams.FlowOffset, cloudParams.FlowDirX, cloudParams.FlowDirY));
                    dst.SetFloat(IdCloudClock, 0f);
                    dst.SetFloat(IdCloudOpacity, SpatialCloudMotion.ResolveCloudOpacity(rig?.Id, src.name, nodeName));

                    Texture flowTex = src.HasProperty(IdGltfEmissive) ? src.GetTexture(IdGltfEmissive) : null;
                    if (flowTex != null && cloudParams.HasFlowMap)
                    {
                        ConfigureStageTexture(flowTex, isEnvPano: false, clampUV: false);
                        dst.SetTexture(IdCloudFlowMap, flowTex);
                        dst.SetTextureScale(IdCloudFlowMap, src.GetTextureScale(IdGltfEmissive));
                        dst.SetTextureOffset(IdCloudFlowMap, src.GetTextureOffset(IdGltfEmissive));
                        dst.SetFloat(IdHasCloudFlowMap, 1f);
                    }
                    else
                    {
                        dst.SetFloat(IdHasCloudFlowMap, 0f);
                    }
                }

                // Wave 4.5: Enable local _LUMINA_ACTOR_SHADOW strictly on ground & foreground furniture materials
                // (sky domes, distant mountains, clouds, water, and distant foliage pay literally ZERO ALU cost).
                if (StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow(
                    rig?.Id, meta?.Name ?? src.name, nodeName,
                    isSky: isSky, isWater: false, isFlipbook: false,
                    isAnimatedCloud: isAnimatedCloud, isAdditive: isAdditive))
                {
                    dst.EnableKeyword("_LUMINA_ACTOR_SHADOW");
                }

                if (isSky)
                {
                    dst.SetFloat(IdAlphaTest, 0f);
                    dst.SetFloat(IdAlphaToCoverage, 0f);
                    dst.SetFloat(IdZWrite, 0f);
                    dst.SetFloat(IdZTest, isAdditive ? (float)CompareFunction.LessEqual : (float)CompareFunction.Always);
                    dst.SetFloat(IdSrcBlend, isAdditive ? (float)BlendMode.One : (float)BlendMode.One);
                    dst.SetFloat(IdDstBlend, isAdditive ? (float)BlendMode.One : (float)BlendMode.Zero);
                    dst.renderQueue = (int)RenderQueue.Background + (meta != null ? meta.SpatialSkyLayer : 0);
                }
                else if (passRole == 1 || isMasked)
                {
                    // Hardware 4x MSAA Alpha-to-Coverage eliminates jagged bamboo & foliage edges!
                    dst.SetFloat(IdAlphaTest, 1f);
                    dst.SetFloat(IdAlphaCutoff, meta != null ? meta.AlphaCutoff : 0.45f);
                    dst.SetFloat(IdAlphaToCoverage, 1f);
                    dst.SetFloat(IdZWrite, 1f);
                    dst.SetFloat(IdZTest, (float)CompareFunction.LessEqual);
                    dst.SetFloat(IdSrcBlend, (float)BlendMode.One);
                    dst.SetFloat(IdDstBlend, (float)BlendMode.Zero);
                    dst.renderQueue = 2100;
                }
                else if (isAdditive)
                {
                    dst.SetFloat(IdAlphaTest, 0f);
                    dst.SetFloat(IdAlphaToCoverage, 0f);
                    dst.SetFloat(IdZWrite, 0f);
                    dst.SetFloat(IdZTest, (float)CompareFunction.LessEqual);
                    dst.SetFloat(IdSrcBlend, (float)BlendMode.One);
                    dst.SetFloat(IdDstBlend, (float)BlendMode.One);
                    dst.renderQueue = 2480;
                }
                else if (isBlend)
                {
                    // Soft alpha-blending with APK opacityThreshold (0.10) on foliage/mountain cards to drop
                    // residual ETC1S/alpha=1..25 background haze while preserving silky leaf silhouettes;
                    // soft overlays (clouds/mist/glass) keep 0.004 floor for smooth atmospheric falloff.
                    bool isSoft = meta != null && meta.SpatialSoftOverlay;
                    dst.SetFloat(IdAlphaTest, 0f);
                    dst.SetFloat(IdAlphaCutoff, isSoft ? 0.004f : 0.10f);
                    dst.SetFloat(IdAlphaToCoverage, 0f);
                    dst.SetFloat(IdZWrite, 0f);
                    dst.SetFloat(IdZTest, (float)CompareFunction.LessEqual);
                    dst.SetFloat(IdSrcBlend, (float)BlendMode.SrcAlpha);
                    dst.SetFloat(IdDstBlend, (float)BlendMode.OneMinusSrcAlpha);
                    dst.renderQueue = 2150;
                }
                else
                {
                    dst.SetFloat(IdAlphaTest, 0f);
                    dst.SetFloat(IdAlphaToCoverage, 0f);
                    dst.SetFloat(IdZWrite, 1f);
                    dst.SetFloat(IdZTest, (float)CompareFunction.LessEqual);
                    dst.SetFloat(IdSrcBlend, (float)BlendMode.One);
                    dst.SetFloat(IdDstBlend, (float)BlendMode.Zero);
                    dst.renderQueue = (int)RenderQueue.Geometry;
                }
                return dst;
            }
        }

        private static void ConfigureStageTexture(Texture tex, bool isEnvPano, bool clampUV)
        {
            if (tex == null) return;
            if (isEnvPano)
            {
                // Avoid mipmap seam at equirectangular atan2 wrap-around and keep sky smooth
                tex.anisoLevel = 1;
                tex.filterMode = FilterMode.Bilinear;
                tex.wrapModeU = TextureWrapMode.Repeat;
                tex.wrapModeV = TextureWrapMode.Clamp;
                return;
            }

            // Match SpatialSystemEnv.apk LINEAR_MIPMAP_LINEAR + crisp hardware anisotropic filtering (up to 16x)
            tex.anisoLevel = 16;
            tex.filterMode = FilterMode.Trilinear;
            if (clampUV)
            {
                tex.wrapModeU = TextureWrapMode.Clamp;
                tex.wrapModeV = TextureWrapMode.Clamp;
            }
        }

        private static string StripUnityInstanceSuffix(string name)
        {
            if (string.IsNullOrEmpty(name)) return "";
            const string suffix = " (Instance)";
            if (name.EndsWith(suffix, StringComparison.Ordinal))
                return name.Substring(0, name.Length - suffix.Length);
            return name;
        }
    }
}
