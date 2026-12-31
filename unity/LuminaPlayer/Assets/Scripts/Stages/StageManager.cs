using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using GLTFast;
using Lumina.Core;
using Lumina.Playback;
using Lumina.XR;
using UnityEngine;

namespace Lumina.Stages
{
    /// <summary>
    /// Loads and manages all LUMINA stages:
    /// - GLB + Radiance HDR stages (premiere/stage.glb + premiere/house.hdr) and SpatialSystemEnv stages
    /// - snow-sunrise-16k 6-face cubemap skybox
    /// - neon-arena procedural dance floor + lighting + dynamic widgets
    /// Tracks and disposes GltfImport instances and temporary runtime Materials, and guards async stage
    /// switching with a monotonic load generation + linked CancellationTokenSource.
    /// </summary>
    public sealed class StageManager : MonoBehaviour
    {
        public Transform stageRoot;
        public Light keyLight;
        public Shader twilightSkyShader;
        public Shader gltfPbrShader;
        public StageWidgetsBuilder widgetsBuilder;
        public StageDressingController dressingController;

        private GameObject _loadedStageInstance;
        private GltfImport _activeGltfImport;
        private readonly List<Material> _stageOwnedMaterials = new List<Material>();
        private GameObject _skyDome;
        private Material _skyMaterial;
        private GameObject _shadowCatcherQuad;
        private Material _shadowCatcherMat;
        private Texture2D _hdrTexture;
        private Material _cubemapSkyboxMat;
        private Texture2D[] _cubemapFaces;
        private Cubemap _stageOwnedCubemap;
        private string _currentStageId;
        private float _baseKeyIntensity = 1.2f;
        private bool _mrPassthroughMode;
        private int _loadGeneration;
        private bool _stageReady;
        private bool _stageLoading;
        private CancellationTokenSource _loadCts;

        public bool HasWaterPlane => dressingController != null && dressingController.HasWaterPlane;
        public bool HasHybridGrass => dressingController != null && dressingController.HasHybridGrass;
        public int HybridGrassBladeCount => dressingController != null ? dressingController.HybridGrassBladeCount : 0;
        public string HybridGrassMode => dressingController != null ? dressingController.HybridGrassMode : "none";
        public int CloudMaterialCount => dressingController != null ? dressingController.CloudMaterialCount : 0;
        public float CloudAnimationPhase => dressingController != null ? dressingController.CloudAnimationPhase : 0f;
        public float SpatialEnvRockMipBias => dressingController != null ? dressingController.SpatialEnvRockMipBias : 0f;
        public bool IsStageReady => _stageReady && !_stageLoading && _loadedStageInstance != null;
        public bool IsStageLoading => _stageLoading;
        public string CurrentStageId => _currentStageId;
        public bool MrPassthroughMode => _mrPassthroughMode;
        public bool ShadowCatcherActive => _shadowCatcherQuad != null && _shadowCatcherQuad.activeSelf;

        private static readonly int IdHue = Shader.PropertyToID("_Hue");
        private static readonly int IdCatcherShadowColor = Shader.PropertyToID("_ShadowColor");
        private static readonly int IdCatcherMaxAlpha = Shader.PropertyToID("_MaxAlpha");
        private static readonly int IdCatcherGain = Shader.PropertyToID("_Gain");
        private static readonly int IdIntensity = Shader.PropertyToID("_Intensity");
        private static readonly int IdAlpha = Shader.PropertyToID("_Alpha");
        private static readonly int IdScoreTime = Shader.PropertyToID("_ScoreTime");
        private static readonly int IdHdrTex = Shader.PropertyToID("_HdrTex");
        private static readonly int IdHdrMix = Shader.PropertyToID("_HdrMix");
        private static readonly int IdGlobalEnvHdr = Shader.PropertyToID("_LuminaEnvHdr");
        private static readonly int IdGlobalEnvHasHdr = Shader.PropertyToID("_LuminaEnvHasHdr");
        private static readonly int IdGlobalEnvIntensity = Shader.PropertyToID("_LuminaEnvIntensity");

        private void Awake()
        {
            if (twilightSkyShader == null)
                twilightSkyShader = Shader.Find("Lumina/TwilightSky");
            if (gltfPbrShader == null)
                gltfPbrShader = Shader.Find("Lumina/GltfPbr");
            if (widgetsBuilder == null)
                widgetsBuilder = gameObject.AddComponent<StageWidgetsBuilder>();
            if (dressingController == null)
                dressingController = gameObject.AddComponent<StageDressingController>();
            EnsureSkyDome();
        }

        private void OnDestroy()
        {
            CancelActiveLoad();
            if (_mrPassthroughMode)
            {
                _mrPassthroughMode = false;
                LuminaOpenXrHardwareFeature.SetPassthroughEnabled(false);
            }
            ClearStageObjects();
            if (_shadowCatcherQuad != null) Destroy(_shadowCatcherQuad);
            if (_shadowCatcherMat != null) Destroy(_shadowCatcherMat);
            if (_skyMaterial != null) Destroy(_skyMaterial);
            if (_cubemapSkyboxMat != null) Destroy(_cubemapSkyboxMat);
            if (_hdrTexture != null) Destroy(_hdrTexture);
            DisposeCubemapFaces();
        }

        private int BeginNewLoadGeneration(CancellationToken externalCt, out CancellationToken linkedCt)
        {
            CancelActiveLoad();
            _loadCts = CancellationTokenSource.CreateLinkedTokenSource(externalCt);
            linkedCt = _loadCts.Token;
            return _loadGeneration;
        }

        private void CancelActiveLoad()
        {
            _loadGeneration++;
            if (_loadCts != null)
            {
                try { _loadCts.Cancel(); } catch { }
                _loadCts.Dispose();
                _loadCts = null;
            }
        }

        private bool IsStale(int generation, CancellationToken ct) =>
            generation != _loadGeneration || ct.IsCancellationRequested;

        public async Task LoadStageAsync(
            ShowBlueprintModel blueprint,
            LuminaLanClient lanClient,
            string localRepoRoot,
            CancellationToken ct,
            LuminaAssetStore assetStore = null)
        {
            string stageId = string.IsNullOrWhiteSpace(blueprint?.StageId) ? "celestial-pavilion" : blueprint.StageId;
            ApplyAtmosphere(blueprint);
            widgetsBuilder?.Rebuild(stageRoot != null ? stageRoot : transform, blueprint?.Widgets);

            if (stageId == _currentStageId && _loadedStageInstance != null && _stageReady)
            {
                return;
            }

            int gen = BeginNewLoadGeneration(ct, out CancellationToken linkedCt);
            _stageReady = false;
            _stageLoading = true;
            ClearStageObjects();
            _currentStageId = stageId;

            try
            {
                if (stageId == "neon-arena")
                {
                    BuildProceduralNeonArena();
                    SetHdrPanorama(null);
                    RenderSettings.skybox = null;
                    dressingController?.DressStage("neon-arena", _loadedStageInstance, stageRoot != null ? stageRoot : transform);
                    ApplyVisibilityState();
                    _stageReady = true;
                    return;
                }

                if (stageId == "snow-sunrise-16k")
                {
                    BuildSnowFloor();
                    ApplyVisibilityState();
                    await LoadSnowSunriseCubemapAsync(assetStore, lanClient, localRepoRoot, gen, linkedCt);
                    if (!IsStale(gen, linkedCt)) _stageReady = true;
                    return;
                }

                if (stageId == "panorama-meadow")
                {
                    RenderSettings.skybox = null;
                    SetHdrPanorama(null);
                    await LoadPanoramaMeadowStageAsync(assetStore, lanClient, localRepoRoot, gen, linkedCt);
                    if (!IsStale(gen, linkedCt)) _stageReady = true;
                    return;
                }

                // Standard GLB + HDR stage (plus optional alpine cubemap for xiata-valley)
                RenderSettings.skybox = null;
                if (_skyDome != null) _skyDome.SetActive(!_mrPassthroughMode);
                if (stageId == "xiata-valley")
                {
                    await LoadXiataValleyStageAsync(assetStore, lanClient, localRepoRoot, gen, linkedCt);
                    if (!IsStale(gen, linkedCt)) _stageReady = true;
                    return;
                }
                await Task.WhenAll(
                    LoadStageGlbAsync(stageId, assetStore, lanClient, localRepoRoot, gen, linkedCt),
                    LoadStageHdrAsync(stageId, assetStore, lanClient, localRepoRoot, gen, linkedCt));
                if (!IsStale(gen, linkedCt)) _stageReady = true;
            }
            finally
            {
                if (gen == _loadGeneration) _stageLoading = false;
            }
        }

        public void UpdateAtmosphereAtTime(ShowBlueprintModel blueprint, double showTime, float twilightAlpha, float entryLightGain = 1f, float pulse = 0f, float tidePulse = 0f, Vector3 actorPos = default)
        {
            float curveVal = blueprint != null
                ? ShowBlueprintEvaluator.EvaluateCurve(blueprint.LightIntensityCurve, showTime)
                : 1f;
            float intensity = (blueprint?.LightIntensity ?? 1f) * curveVal * Mathf.Clamp(entryLightGain, 0.01f, 2f);

            if (keyLight != null)
            {
                keyLight.intensity = Mathf.Clamp(_baseKeyIntensity * intensity, 0.02f, 3.0f);
            }
            Shader.SetGlobalFloat(IdGlobalEnvIntensity, Mathf.Clamp(intensity, 0.04f, 2.2f));

            if (_skyMaterial != null)
            {
                _skyMaterial.SetFloat(IdScoreTime, (float)showTime);
                _skyMaterial.SetFloat(IdIntensity, Mathf.Max(0.04f, intensity));
                _skyMaterial.SetFloat(IdAlpha, Mathf.Clamp01(twilightAlpha));
            }

            dressingController?.UpdateDressing(showTime, intensity, pulse, tidePulse, actorPos);
            widgetsBuilder?.UpdateWidgets(showTime, blueprint?.Timeline?.Duration ?? 28.0);
        }

        private void ApplyAtmosphere(ShowBlueprintModel bp)
        {
            Color tint = bp != null ? new Color(bp.Tint.X, bp.Tint.Y, bp.Tint.Z) : Color.white;
            Color gold = bp != null ? new Color(bp.Gold.X, bp.Gold.Y, bp.Gold.Z) : new Color(1f, 0.65f, 0.25f);

            if (keyLight != null)
            {
                keyLight.color = Color.Lerp(Color.white, tint, 0.55f);
                _baseKeyIntensity = 1.25f;
            }
            RenderSettings.ambientMode = UnityEngine.Rendering.AmbientMode.Flat;
            RenderSettings.ambientLight = Color.Lerp(new Color(0.14f, 0.16f, 0.22f), tint * 0.35f, 0.5f);

            if (_skyMaterial != null)
            {
                _skyMaterial.SetColor(IdHue, gold);
            }
        }

        private void EnsureSkyDome()
        {
            if (_skyDome != null || twilightSkyShader == null) return;
            _skyDome = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            _skyDome.name = "LuminaTwilightSkyDome";
            Destroy(_skyDome.GetComponent<Collider>());
            _skyDome.transform.SetParent(transform, false);
            _skyDome.transform.localScale = Vector3.one * 120f;
            _skyMaterial = new Material(twilightSkyShader);
            _skyDome.GetComponent<Renderer>().sharedMaterial = _skyMaterial;
        }

        private async Task LoadStageGlbAsync(string stageId, LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            byte[] glbBytes = null;
            string sourceUri = $"http://local/stages/{stageId}/premiere/stage.glb";

            // 1. Unified offline-first LuminaAssetStore (bundle -> local repo -> LAN if reachable)
            if (assetStore != null)
            {
                string premRel = $"ar/content/stages/{stageId}/premiere/stage.glb";
                string rootRel = $"ar/content/stages/{stageId}/stage.glb";
                glbBytes = await assetStore.ReadBytesAsync(premRel, lanClient, ct);
                if (glbBytes != null)
                {
                    sourceUri = assetStore.TryResolveLocalDiskPath(premRel, out string diskP)
                        ? "file://" + diskP.Replace('\\', '/')
                        : $"http://local/{premRel}";
                }
                else if (!IsStale(gen, ct))
                {
                    glbBytes = await assetStore.ReadBytesAsync(rootRel, lanClient, ct);
                    if (glbBytes != null)
                    {
                        sourceUri = assetStore.TryResolveLocalDiskPath(rootRel, out string diskP)
                            ? "file://" + diskP.Replace('\\', '/')
                            : $"http://local/{rootRel}";
                    }
                }
            }
            else
            {
                // Legacy direct fallback when no assetStore is provided
                if (!string.IsNullOrEmpty(localRepoRoot))
                {
                    string p1 = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "premiere", "stage.glb");
                    string p2 = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "stage.glb");
                    string chosen = File.Exists(p1) ? p1 : (File.Exists(p2) ? p2 : null);
                    if (chosen != null)
                    {
                        glbBytes = await Task.Run(() => File.ReadAllBytes(chosen), ct);
                        sourceUri = "file://" + chosen.Replace('\\', '/');
                    }
                }

                if (glbBytes == null && lanClient != null && lanClient.IsReachable && !IsStale(gen, ct))
                {
                    try
                    {
                        glbBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/premiere/stage.glb", ct);
                        sourceUri = lanClient.GetStageGlbUrl(stageId, premiere: true);
                    }
                    catch (OperationCanceledException) { return; }
                    catch
                    {
                        if (IsStale(gen, ct)) return;
                        try
                        {
                            glbBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/stage.glb", ct);
                            sourceUri = lanClient.GetStageGlbUrl(stageId, premiere: false);
                        }
                        catch (OperationCanceledException) { return; }
                        catch { }
                    }
                }
            }

            if (IsStale(gen, ct)) return;

            if (glbBytes == null)
            {
                BuildFallbackFloor();
                ApplyVisibilityState();
                return;
            }

            GltfImport gltf = null;
            GameObject stageInstance = null;
            try
            {
                byte[] gltfLoadBytes = SpatialEnvStageRegistry.IsSpatialEnvStage(stageId)
                    ? SpatialEnvGlbMetadata.PatchGlbForUnityGltfast(glbBytes)
                    : glbBytes;
                var matGen = new LuminaGltfMaterialGenerator(gltfPbrShader);
                gltf = new GltfImport(materialGenerator: matGen, logger: new GLTFast.Logging.ConsoleLogger());
                var importSettings = new ImportSettings { AnisotropicFilterLevel = 16, GenerateMipMaps = true };
                bool ok = await gltf.Load(gltfLoadBytes, new Uri(sourceUri), importSettings);
                if (IsStale(gen, ct))
                {
                    gltf.Dispose();
                    return;
                }
                if (!ok)
                {
                    gltf.Dispose();
                    Debug.LogWarning($"[Lumina.Stage] glTFast Load() returned false for '{stageId}' ({glbBytes.Length / 1024f:F0} KiB)");
                    BuildFallbackFloor();
                    ApplyVisibilityState();
                    return;
                }

                stageInstance = new GameObject($"Stage_{stageId}");
                stageInstance.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
                if (stageId == "basketball-arena")
                {
                    // Exact Z-up->Y-up leveling + court yaw + Z framing offset from basketball-arena.js
                    StageTransformLh bb = Stage4StageRegistry.ComputeBasketballArenaUnityTransform();
                    var bbRot = new Quaternion(bb.RotationUnity.X, bb.RotationUnity.Y, bb.RotationUnity.Z, bb.RotationUnity.W);
                    stageInstance.transform.localPosition = new Vector3(bb.PositionUnity.X, bb.PositionUnity.Y, bb.PositionUnity.Z);
                    stageInstance.transform.localRotation = bbRot * Quaternion.Euler(0f, 180f, 0f);
                }
                else
                {
                    // glTFast converts glTF RH (x,y,z) -> Unity LH (-x,y,+z); rotating 180 deg around Y yields (+x,y,-z),
                    // matching MathUtil.StageRhToUnityLh so hero stage architecture faces the audience at Unity z=-4.2.
                    stageInstance.transform.localRotation = Quaternion.Euler(0f, 180f, 0f);
                }
                await gltf.InstantiateMainSceneAsync(stageInstance.transform);

                if (IsStale(gen, ct))
                {
                    Destroy(stageInstance);
                    gltf.Dispose();
                    return;
                }

                // Commit ownership only after all awaits succeed for the active generation
                _loadedStageInstance = stageInstance;
                _activeGltfImport = gltf;
                stageInstance = null;
                gltf = null;

                // Ensure a world-aligned floor collider exists for interactive raycast floor ripples
                var floorColliderGo = new GameObject("InteractiveFloorCollider");
                floorColliderGo.transform.SetParent(_loadedStageInstance.transform, false);
                if (stageId == "basketball-arena")
                {
                    floorColliderGo.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
                    // Re-attach cleanly under a neutral wrapper if needed; keep collider level at y=0
                    floorColliderGo.transform.SetParent(_loadedStageInstance.transform, true);
                    floorColliderGo.transform.rotation = Quaternion.identity;
                    floorColliderGo.transform.position = (stageRoot != null ? stageRoot.position : transform.position);
                }
                var bc = floorColliderGo.AddComponent<BoxCollider>();
                bc.center = new Vector3(0f, -0.05f, 0f);
                bc.size = new Vector3(30f, 0.1f, 30f);

                // Apply per-stage Web Premiere shader overrides, GLB texture extraction & baked skies
                dressingController?.DressStage(stageId, _loadedStageInstance, stageRoot != null ? stageRoot : transform, glbBytes);
                ApplyVisibilityState();

                Debug.Log($"[Lumina.Stage] Loaded GLB stage '{stageId}' ({glbBytes.Length / 1024f:F0} KiB)");
            }
            catch (OperationCanceledException)
            {
                if (stageInstance != null) Destroy(stageInstance);
                gltf?.Dispose();
            }
            catch (Exception ex)
            {
                if (stageInstance != null) Destroy(stageInstance);
                gltf?.Dispose();
                if (IsStale(gen, ct)) return;
                Debug.LogWarning($"[Lumina.Stage] GLB instantiate failed for '{stageId}': {ex.Message}");
                BuildFallbackFloor();
                ApplyVisibilityState();
            }
        }

        private async Task LoadStageHdrAsync(string stageId, LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            string hdrStageId = Stage4StageRegistry.ResolveDefaultHdrSourceStageId(stageId);
            if (string.IsNullOrEmpty(hdrStageId)) hdrStageId = stageId;
            byte[] hdrBytes = null;
            if (assetStore != null)
            {
                hdrBytes = await assetStore.ReadBytesAsync($"ar/content/stages/{hdrStageId}/premiere/house.hdr", lanClient, ct);
                if (hdrBytes == null && !string.Equals(hdrStageId, stageId, StringComparison.OrdinalIgnoreCase) && !IsStale(gen, ct))
                    hdrBytes = await assetStore.ReadBytesAsync($"ar/content/stages/{stageId}/premiere/house.hdr", lanClient, ct);
                if (hdrBytes == null && !IsStale(gen, ct))
                    hdrBytes = await assetStore.ReadBytesAsync($"ar/content/stages/{hdrStageId}/house.hdr", lanClient, ct);
            }
            else
            {
                if (!string.IsNullOrEmpty(localRepoRoot))
                {
                    string p1 = Path.Combine(localRepoRoot, "ar", "content", "stages", hdrStageId, "premiere", "house.hdr");
                    string p2 = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "premiere", "house.hdr");
                    string p3 = Path.Combine(localRepoRoot, "ar", "content", "stages", hdrStageId, "house.hdr");
                    string chosen = File.Exists(p1) ? p1 : (File.Exists(p2) ? p2 : (File.Exists(p3) ? p3 : null));
                    if (chosen != null)
                    {
                        try { hdrBytes = await Task.Run(() => File.ReadAllBytes(chosen), ct); }
                        catch (OperationCanceledException) { return; }
                    }
                }
                if (hdrBytes == null && lanClient != null && lanClient.IsReachable && !IsStale(gen, ct))
                {
                    try { hdrBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(hdrStageId)}/premiere/house.hdr", ct); }
                    catch (OperationCanceledException) { return; }
                    catch
                    {
                        if (IsStale(gen, ct)) return;
                        try { hdrBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(hdrStageId)}/house.hdr", ct); }
                        catch (OperationCanceledException) { return; }
                        catch { }
                    }
                }
            }

            if (IsStale(gen, ct)) return;

            if (hdrBytes == null)
            {
                SetHdrPanorama(null);
                return;
            }

            try
            {
                HdrImage img = await Task.Run(() => HdrReader.Decode(hdrBytes, flipY: true), ct);
                if (IsStale(gen, ct)) return;

                var tex = new Texture2D(img.Width, img.Height, TextureFormat.RGBAHalf, mipChain: false, linear: true)
                {
                    wrapModeU = TextureWrapMode.Repeat,
                    wrapModeV = TextureWrapMode.Clamp,
                    filterMode = FilterMode.Bilinear
                };
                var colors = new Color[img.Width * img.Height];
                for (int i = 0; i < colors.Length; i++)
                {
                    int b = i * 3;
                    colors[i] = new Color(img.Rgb[b], img.Rgb[b + 1], img.Rgb[b + 2], 1f);
                }
                tex.SetPixels(colors);
                tex.Apply(updateMipmaps: false, makeNoLongerReadable: true);
                SetHdrPanorama(tex);
                Debug.Log($"[Lumina.Stage] Loaded HDR panorama '{stageId}' ({img.Width}x{img.Height})");
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation during stage switch
            }
            catch (Exception ex)
            {
                if (IsStale(gen, ct)) return;
                Debug.LogWarning($"[Lumina.Stage] HDR decode skipped for '{stageId}': {ex.Message}");
                SetHdrPanorama(null);
            }
        }

        private async Task LoadSnowSunriseCubemapAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            string[] names = { "pz", "nz", "px", "nx", "py", "ny" };
            string[] props = { "_FrontTex", "_BackTex", "_LeftTex", "_RightTex", "_UpTex", "_DownTex" };
            var faces = new Texture2D[6];

            void CleanupTempFaces()
            {
                for (int k = 0; k < faces.Length; k++)
                {
                    if (faces[k] != null) Destroy(faces[k]);
                    faces[k] = null;
                }
            }

            try
            {
                for (int i = 0; i < 6; i++)
                {
                    if (IsStale(gen, ct)) { CleanupTempFaces(); return; }
                    byte[] jpg = null;
                    if (assetStore != null)
                    {
                        jpg = await assetStore.ReadBytesAsync($"ar/content/environments/snow-sunrise/{names[i]}.jpg", lanClient, ct);
                    }
                    else
                    {
                        if (!string.IsNullOrEmpty(localRepoRoot))
                        {
                            string p = Path.Combine(localRepoRoot, "ar", "content", "environments", "snow-sunrise", names[i] + ".jpg");
                            if (File.Exists(p)) jpg = await Task.Run(() => File.ReadAllBytes(p), ct);
                        }
                        if (jpg == null && lanClient != null && lanClient.IsReachable)
                        {
                            try { jpg = await lanClient.GetBytesAsync($"/ar/content/environments/snow-sunrise/{names[i]}.jpg", ct); }
                            catch (OperationCanceledException) { CleanupTempFaces(); return; }
                            catch { }
                        }
                    }
                    if (jpg == null || IsStale(gen, ct)) { CleanupTempFaces(); return; }

                    var tex = new Texture2D(2, 2, TextureFormat.RGB24, false);
                    tex.LoadImage(jpg);
                    tex.wrapMode = TextureWrapMode.Clamp;
                    faces[i] = tex;
                }

                if (IsStale(gen, ct)) { CleanupTempFaces(); return; }

                DisposeCubemapFaces();
                _cubemapFaces = faces;
                Shader sky6 = Shader.Find("Skybox/6 Sided");
                if (sky6 != null)
                {
                    if (_cubemapSkyboxMat != null) Destroy(_cubemapSkyboxMat);
                    _cubemapSkyboxMat = new Material(sky6);
                    for (int i = 0; i < 6; i++) _cubemapSkyboxMat.SetTexture(props[i], faces[i]);
                    if (!_mrPassthroughMode)
                    {
                        RenderSettings.skybox = _cubemapSkyboxMat;
                        if (Camera.main != null) Camera.main.clearFlags = CameraClearFlags.Skybox;
                    }
                    if (_skyDome != null) _skyDome.SetActive(false);
                    Debug.Log("[Lumina.Stage] Loaded snow-sunrise-16k 6-sided cubemap skybox.");
                }
            }
            catch (OperationCanceledException)
            {
                CleanupTempFaces();
            }
        }

        private void BuildProceduralNeonArena()
        {
            var root = new GameObject("Stage_neon-arena");
            root.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
            _loadedStageInstance = root;

            var simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            var fMat = new Material(simple) { color = new Color(0.05f, 0.015f, 0.07f, 1f) };
            _stageOwnedMaterials.Add(fMat);

            // Main glossy wide arena floor (overridden with Lumina/NeonDeck shader by StageDressingController)
            var floor = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            floor.name = "ArenaDanceFloor";
            floor.transform.SetParent(root.transform, false);
            floor.transform.localPosition = new Vector3(0f, -0.05f, 0f);
            floor.transform.localScale = new Vector3(16f, 0.05f, 16f);
            floor.GetComponent<Renderer>().sharedMaterial = fMat;

            // 3 concentric glowing neon stepped rings (matching neon-arena.jpg)
            float[] radii = { 2.30f, 2.95f, 3.60f };
            float[] heights = { 0.025f, -0.02f, -0.05f };
            var rimMat = new Material(simple) { color = new Color(1.45f, 0.35f, 0.95f, 1f) };
            _stageOwnedMaterials.Add(rimMat);
            for (int tier = 0; tier < radii.Length; tier++)
            {
                const int segs = 64;
                float r = radii[tier];
                float segLen = 2f * Mathf.PI * r / segs;
                for (int i = 0; i < segs; i++)
                {
                    float a = (i / (float)segs) * Mathf.PI * 2f;
                    var seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    seg.name = $"NeonStepRim_{tier}_{i}";
                    Destroy(seg.GetComponent<Collider>());
                    seg.transform.SetParent(root.transform, false);
                    seg.transform.localPosition = new Vector3(Mathf.Cos(a) * r, heights[tier], Mathf.Sin(a) * r);
                    seg.transform.localRotation = Quaternion.Euler(0f, -a * Mathf.Rad2Deg, 0f);
                    seg.transform.localScale = new Vector3(0.045f, 0.036f, segLen * 1.05f);
                    seg.GetComponent<Renderer>().sharedMaterial = rimMat;
                }
            }
        }

        private void BuildSnowFloor()
        {
            var root = new GameObject("Stage_snow-sunrise-16k");
            root.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
            _loadedStageInstance = root;

            var floor = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            floor.name = "SnowFloor";
            floor.transform.SetParent(root.transform, false);
            floor.transform.localPosition = new Vector3(0f, -0.05f, 0f);
            floor.transform.localScale = new Vector3(18f, 0.05f, 18f);
            var simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Sprites/Default");
            var snowMat = new Material(simple) { color = new Color(0.86f, 0.90f, 0.96f, 1f) };
            snowMat.SetFloat("_Lit", 1f);
            _stageOwnedMaterials.Add(snowMat);
            floor.GetComponent<Renderer>().sharedMaterial = snowMat;
        }

        private void BuildFallbackFloor()
        {
            var root = new GameObject("Stage_FallbackFloor");
            root.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
            _loadedStageInstance = root;

            var floor = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            floor.transform.SetParent(root.transform, false);
            floor.transform.localPosition = new Vector3(0f, -0.05f, 0f);
            floor.transform.localScale = new Vector3(10f, 0.05f, 10f);
            var simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Sprites/Default");
            var fbMat = new Material(simple) { color = new Color(0.08f, 0.09f, 0.12f, 1f) };
            fbMat.SetFloat("_Lit", 1f);
            _stageOwnedMaterials.Add(fbMat);
            floor.GetComponent<Renderer>().sharedMaterial = fbMat;
        }

        private void SetHdrPanorama(Texture2D tex)
        {
            if (_hdrTexture != null) Destroy(_hdrTexture);
            _hdrTexture = tex;
            if (_skyMaterial != null)
            {
                _skyMaterial.SetTexture(IdHdrTex, tex != null ? tex : Texture2D.blackTexture);
                _skyMaterial.SetFloat(IdHdrMix, tex != null ? 0.85f : 0f);
            }
            Shader.SetGlobalTexture(IdGlobalEnvHdr, tex != null ? tex : Texture2D.blackTexture);
            Shader.SetGlobalFloat(IdGlobalEnvHasHdr, tex != null ? 1f : 0f);
        }

        private void ApplyVisibilityState()
        {
            bool visible = !_mrPassthroughMode;
            if (_loadedStageInstance != null && _loadedStageInstance.activeSelf != visible)
                _loadedStageInstance.SetActive(visible);
            dressingController?.SetVisible(visible);
            bool useGenericSky = visible && _currentStageId != "snow-sunrise-16k" && (dressingController == null || !dressingController.HasCustomSkyDome);
            if (_skyDome != null && _skyDome.activeSelf != useGenericSky)
                _skyDome.SetActive(useGenericSky);
        }

        private async Task LoadPanoramaMeadowStageAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            var root = new GameObject("Stage_panorama-meadow");
            root.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
            var floorColliderGo = new GameObject("InteractiveFloorCollider");
            floorColliderGo.transform.SetParent(root.transform, false);
            var bc = floorColliderGo.AddComponent<BoxCollider>();
            bc.center = new Vector3(0f, -0.05f, 0f);
            bc.size = new Vector3(30f, 0.1f, 30f);
            _loadedStageInstance = root;

            int faceSize = Application.isMobilePlatform ? 1024 : 2048;
            Cubemap cube = await LoadCubemapAssetAsync("grasslands-sunset", faceSize, assetStore, lanClient, localRepoRoot, gen, ct);
            if (IsStale(gen, ct))
            {
                if (cube != null) Destroy(cube);
                return;
            }
            SetStageOwnedCubemap(cube);
            dressingController?.DressPanoramaMeadow(stageRoot != null ? stageRoot : transform, cube);
            ApplyVisibilityState();
        }

        private async Task LoadXiataValleyStageAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            // Check locally for optional alps-peak pack first (0 network 404s when absent); otherwise use git-tracked cycles-vista!
            bool hasLocalAlps = HasLocalEnvironmentFace("alps-peak", assetStore, localRepoRoot);
            string envId = hasLocalAlps ? "alps-peak" : "cycles-vista";
            float yawOffset = hasLocalAlps ? 1.62f : Mathf.PI;
            int faceSize = Application.isMobilePlatform ? 1024 : 2048;

            Task glbTask = LoadStageGlbAsync("xiata-valley", assetStore, lanClient, localRepoRoot, gen, ct);
            Task hdrTask = LoadStageHdrAsync("xiata-valley", assetStore, lanClient, localRepoRoot, gen, ct);
            Task<Cubemap> cubeTask = LoadCubemapAssetAsync(envId, faceSize, assetStore, lanClient, localRepoRoot, gen, ct);

            await Task.WhenAll(glbTask, hdrTask, cubeTask);
            Cubemap cube = cubeTask.Result;
            if (IsStale(gen, ct))
            {
                if (cube != null) Destroy(cube);
                return;
            }

            SetStageOwnedCubemap(cube);
            dressingController?.DressXiataValley(_loadedStageInstance, stageRoot != null ? stageRoot : transform, cube, yawOffset, hasLocalAlps);
            ApplyVisibilityState();
        }

        private static bool HasLocalEnvironmentFace(string envId, LuminaAssetStore assetStore, string localRepoRoot)
        {
            string rel = $"ar/content/environments/{envId}/px.jpg";
            if (assetStore != null && assetStore.TryResolveLocalDiskPath(rel, out _)) return true;
            if (!string.IsNullOrEmpty(localRepoRoot))
            {
                string p = Path.Combine(localRepoRoot, "ar", "content", "environments", envId, "px.jpg");
                if (File.Exists(p)) return true;
            }
            return false;
        }

        private async Task<Cubemap> LoadCubemapAssetAsync(
            string envId,
            int targetFaceSize,
            LuminaAssetStore assetStore,
            LuminaLanClient lanClient,
            string localRepoRoot,
            int gen,
            CancellationToken ct)
        {
            string[] names = { "px", "nx", "py", "ny", "pz", "nz" };
            CubemapFace[] cubeFaces =
            {
                CubemapFace.PositiveX, CubemapFace.NegativeX,
                CubemapFace.PositiveY, CubemapFace.NegativeY,
                CubemapFace.PositiveZ, CubemapFace.NegativeZ
            };

            var faceBytes = new byte[6][];
            for (int i = 0; i < 6; i++)
            {
                if (IsStale(gen, ct)) return null;
                string rel = $"ar/content/environments/{envId}/{names[i]}.jpg";
                byte[] jpg = null;
                if (assetStore != null)
                {
                    jpg = await assetStore.ReadBytesAsync(rel, lanClient, ct);
                }
                else
                {
                    if (!string.IsNullOrEmpty(localRepoRoot))
                    {
                        string p = Path.Combine(localRepoRoot, "ar", "content", "environments", envId, names[i] + ".jpg");
                        if (File.Exists(p)) jpg = await Task.Run(() => File.ReadAllBytes(p), ct);
                    }
                    if (jpg == null && lanClient != null && lanClient.IsReachable)
                    {
                        try { jpg = await lanClient.GetBytesAsync("/" + rel, ct); }
                        catch (OperationCanceledException) { return null; }
                        catch { }
                    }
                }
                if (jpg == null || IsStale(gen, ct)) return null;
                faceBytes[i] = jpg;
            }

            if (IsStale(gen, ct)) return null;

            int actualSize = Mathf.Clamp(targetFaceSize, 512, 2048);
            Cubemap cube = null;
            Texture2D scratch = new Texture2D(2, 2, TextureFormat.RGBA32, mipChain: false, linear: false);
            try
            {
                for (int i = 0; i < 6; i++)
                {
                    if (!scratch.LoadImage(faceBytes[i], markNonReadable: false))
                        throw new InvalidOperationException($"Failed to decode cubemap face {envId}/{names[i]}.jpg");

                    int faceDim = Mathf.Min(actualSize, Mathf.Min(scratch.width, scratch.height));
                    if (cube == null)
                    {
                        cube = new Cubemap(faceDim, TextureFormat.RGBA32, mipChain: true)
                        {
                            name = $"Cubemap_{envId}",
                            wrapMode = TextureWrapMode.Clamp,
                            filterMode = FilterMode.Trilinear,
                            anisoLevel = 4
                        };
                    }

                    Color[] pixels = ReadFacePixelsTopDown(scratch, cube.width);
                    cube.SetPixels(pixels, cubeFaces[i]);
                }

                cube?.Apply(updateMipmaps: true, makeNoLongerReadable: true);
                Debug.Log($"[Lumina.Stage] Loaded 6-face cubemap '{envId}' ({cube?.width ?? 0}px/face, mipmaps=on).");
                return cube;
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Stage] Cubemap build failed for '{envId}': {ex.Message}");
                if (cube != null) Destroy(cube);
                return null;
            }
            finally
            {
                Destroy(scratch);
            }
        }

        private static Color[] ReadFacePixelsTopDown(Texture2D src, int dstSize)
        {
            if (src.width == dstSize && src.height == dstSize)
            {
                Color[] raw = src.GetPixels();
                var flipped = new Color[raw.Length];
                for (int y = 0; y < dstSize; y++)
                {
                    Array.Copy(raw, (dstSize - 1 - y) * dstSize, flipped, y * dstSize, dstSize);
                }
                return flipped;
            }

            // GPU bilinear downsample via temporary RenderTexture (fast, crisp, zero CPU box-filter stutter)
            RenderTexture rt = RenderTexture.GetTemporary(dstSize, dstSize, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            Texture2D readback = new Texture2D(dstSize, dstSize, TextureFormat.RGBA32, mipChain: false, linear: false);
            RenderTexture prev = RenderTexture.active;
            try
            {
                Graphics.Blit(src, rt);
                RenderTexture.active = rt;
                readback.ReadPixels(new Rect(0, 0, dstSize, dstSize), 0, 0);
                readback.Apply(false, false);
                Color[] raw = readback.GetPixels();
                var flipped = new Color[raw.Length];
                for (int y = 0; y < dstSize; y++)
                {
                    Array.Copy(raw, (dstSize - 1 - y) * dstSize, flipped, y * dstSize, dstSize);
                }
                return flipped;
            }
            finally
            {
                RenderTexture.active = prev;
                RenderTexture.ReleaseTemporary(rt);
                Destroy(readback);
            }
        }

        private void SetStageOwnedCubemap(Cubemap next)
        {
            if (_stageOwnedCubemap != null && _stageOwnedCubemap != next)
            {
                Destroy(_stageOwnedCubemap);
            }
            _stageOwnedCubemap = next;
        }

        public void SetQualitySettings(QualityPresetId preset, bool reducedMotion)
        {
            dressingController?.SetQualitySettings(preset, reducedMotion);
        }

        public void SetOpticsOptions(bool waterReflection, bool actorFusion)
        {
            dressingController?.SetOpticsOptions(waterReflection, actorFusion);
        }

        public void SetStageAndDressingVisible(bool visible)
        {
            bool effective = visible && !_mrPassthroughMode;
            if (_loadedStageInstance != null && _loadedStageInstance.activeSelf != effective)
                _loadedStageInstance.SetActive(effective);
            dressingController?.SetVisible(effective);
            bool useGenericSky = effective && _currentStageId != "snow-sunrise-16k" && (dressingController == null || !dressingController.HasCustomSkyDome);
            if (_skyDome != null && _skyDome.activeSelf != useGenericSky)
                _skyDome.SetActive(useGenericSky);
        }

        public void SetMrPassthroughMode(bool mrMode)
        {
            _mrPassthroughMode = mrMode;
            LuminaOpenXrHardwareFeature.SetPassthroughEnabled(mrMode);
            ApplyVisibilityState();

            if (mrMode)
            {
                RenderSettings.skybox = null;
                if (Camera.main != null)
                {
                    Camera.main.clearFlags = CameraClearFlags.SolidColor;
                    Camera.main.backgroundColor = Color.clear;
                }
            }
            else if (_currentStageId == "snow-sunrise-16k" && _cubemapSkyboxMat != null)
            {
                RenderSettings.skybox = _cubemapSkyboxMat;
                if (Camera.main != null) Camera.main.clearFlags = CameraClearFlags.Skybox;
            }
            else if (Camera.main != null)
            {
                Camera.main.clearFlags = CameraClearFlags.Skybox;
                Camera.main.backgroundColor = new Color(0.02f, 0.03f, 0.06f, 1f);
            }
        }

        public void UpdateShadowCatcher(
            bool inTheatreActive,
            bool shadowEnabled,
            float stageShadowWeight,
            float lightingGain,
            Vector3 actorPosUnity,
            StageFusionLightingRig rig)
        {
            bool wantsCatcher = inTheatreActive
                && shadowEnabled
                && stageShadowWeight > StageFusionLightingRigRegistry.ShadowSkipWeightThreshold
                && (_mrPassthroughMode || (rig != null && rig.UseTransparentCatcher));

            if (!wantsCatcher)
            {
                if (_shadowCatcherQuad != null && _shadowCatcherQuad.activeSelf)
                    _shadowCatcherQuad.SetActive(false);
                return;
            }

            EnsureShadowCatcherQuad();
            if (_shadowCatcherQuad == null || _shadowCatcherMat == null) return;

            if (!_shadowCatcherQuad.activeSelf) _shadowCatcherQuad.SetActive(true);
            float groundY = stageRoot != null ? stageRoot.position.y : 0f;
            _shadowCatcherQuad.transform.position = new Vector3(actorPosUnity.x, groundY + 0.002f, actorPosUnity.z);
            if (rig != null)
            {
                var tint = _mrPassthroughMode
                    ? new Color(0.02f, 0.025f, 0.035f, 1f)
                    : new Color(rig.ShadowAmbientTint.X * 0.14f, rig.ShadowAmbientTint.Y * 0.14f, rig.ShadowAmbientTint.Z * 0.14f, 1f);
                _shadowCatcherMat.SetColor(IdCatcherShadowColor, tint);
                _shadowCatcherMat.SetFloat(IdCatcherMaxAlpha, Mathf.Clamp01(rig.CatcherMaxAlpha));
            }
            _shadowCatcherMat.SetFloat(IdCatcherGain, Mathf.Clamp01(lightingGain));
        }

        private void EnsureShadowCatcherQuad()
        {
            if (_shadowCatcherQuad != null) return;
            Shader sh = Shader.Find("Lumina/ActorShadowCatcher");
            if (sh == null) return;

            _shadowCatcherMat = new Material(sh) { name = "LuminaActorShadowCatcherMat" };
            _shadowCatcherMat.renderQueue = 2494;

            _shadowCatcherQuad = GameObject.CreatePrimitive(PrimitiveType.Quad);
            _shadowCatcherQuad.name = "LuminaMrActorShadowCatcher";
            Destroy(_shadowCatcherQuad.GetComponent<Collider>());
            // Parent directly under StageManager (NOT _loadedStageInstance / _dressingRoot) so MR passthrough keeps it active
            _shadowCatcherQuad.transform.SetParent(transform, false);
            _shadowCatcherQuad.transform.localPosition = new Vector3(0f, 0.002f, 0f);
            _shadowCatcherQuad.transform.localRotation = Quaternion.Euler(90f, 0f, 0f);
            _shadowCatcherQuad.transform.localScale = new Vector3(4.6f, 4.6f, 1f);
            var mr = _shadowCatcherQuad.GetComponent<MeshRenderer>();
            mr.sharedMaterial = _shadowCatcherMat;
            mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            mr.receiveShadows = false;
            _shadowCatcherQuad.SetActive(false);
        }

        public void ClearForLobby()
        {
            CancelActiveLoad();
            if (_shadowCatcherQuad != null && _shadowCatcherQuad.activeSelf)
                _shadowCatcherQuad.SetActive(false);
            if (_mrPassthroughMode)
            {
                _mrPassthroughMode = false;
                LuminaOpenXrHardwareFeature.SetPassthroughEnabled(false);
            }
            ClearStageObjects();
            SetHdrPanorama(null);
            widgetsBuilder?.Clear();
            _currentStageId = null;
            RenderSettings.skybox = null;
            if (_skyDome != null) _skyDome.SetActive(false);
            if (Camera.main != null)
            {
                Camera.main.clearFlags = CameraClearFlags.Skybox;
                Camera.main.backgroundColor = new Color(0.02f, 0.03f, 0.06f, 1f);
            }
        }

        private void ClearStageObjects()
        {
            _stageReady = false;
            _stageLoading = false;
            dressingController?.Clear();
            SetStageOwnedCubemap(null);
            if (_loadedStageInstance != null)
            {
                Destroy(_loadedStageInstance);
                _loadedStageInstance = null;
            }
            if (_activeGltfImport != null)
            {
                _activeGltfImport.Dispose();
                _activeGltfImport = null;
            }
            for (int i = 0; i < _stageOwnedMaterials.Count; i++)
            {
                if (_stageOwnedMaterials[i] != null)
                    Destroy(_stageOwnedMaterials[i]);
            }
            _stageOwnedMaterials.Clear();
        }

        private void DisposeCubemapFaces()
        {
            if (_cubemapFaces == null) return;
            for (int i = 0; i < _cubemapFaces.Length; i++)
                if (_cubemapFaces[i] != null) Destroy(_cubemapFaces[i]);
            _cubemapFaces = null;
        }
    }
}
