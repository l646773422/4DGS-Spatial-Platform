using System;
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
    /// Loads and manages all 9 LUMINA stages:
    /// - 7 GLB + Radiance HDR stages (premiere/stage.glb + premiere/house.hdr)
    /// - snow-sunrise-16k 6-face cubemap skybox
    /// - neon-arena procedural dance floor + lighting + dynamic widgets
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
        private GameObject _skyDome;
        private Material _skyMaterial;
        private Texture2D _hdrTexture;
        private Material _cubemapSkyboxMat;
        private Texture2D[] _cubemapFaces;
        private string _currentStageId;
        private float _baseKeyIntensity = 1.2f;
        private bool _mrPassthroughMode;

        private static readonly int IdHue = Shader.PropertyToID("_Hue");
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
            if (_mrPassthroughMode)
            {
                _mrPassthroughMode = false;
                LuminaOpenXrHardwareFeature.SetPassthroughEnabled(false);
            }
            ClearStageObjects();
            if (_skyMaterial != null) Destroy(_skyMaterial);
            if (_cubemapSkyboxMat != null) Destroy(_cubemapSkyboxMat);
            if (_hdrTexture != null) Destroy(_hdrTexture);
            DisposeCubemapFaces();
        }

        public async Task LoadStageAsync(
            ShowBlueprintModel blueprint,
            LuminaLanClient lanClient,
            string localRepoRoot,
            CancellationToken ct)
        {
            string stageId = string.IsNullOrWhiteSpace(blueprint?.StageId) ? "celestial-pavilion" : blueprint.StageId;
            ApplyAtmosphere(blueprint);
            widgetsBuilder?.Rebuild(stageRoot != null ? stageRoot : transform, blueprint?.Widgets);

            if (stageId == _currentStageId && _loadedStageInstance != null)
            {
                return;
            }

            ClearStageObjects();
            _currentStageId = stageId;

            if (stageId == "neon-arena")
            {
                BuildProceduralNeonArena();
                SetHdrPanorama(null);
                RenderSettings.skybox = null;
                dressingController?.DressStage("neon-arena", _loadedStageInstance, stageRoot != null ? stageRoot : transform);
                if (_skyDome != null) _skyDome.SetActive(dressingController == null || !dressingController.HasCustomSkyDome);
                return;
            }

            if (stageId == "snow-sunrise-16k")
            {
                BuildSnowFloor();
                await LoadSnowSunriseCubemapAsync(lanClient, localRepoRoot, ct);
                return;
            }

            // Standard GLB + HDR stage (7 premiere stages)
            RenderSettings.skybox = null;
            if (_skyDome != null) _skyDome.SetActive(true);
            await Task.WhenAll(
                LoadStageGlbAsync(stageId, lanClient, localRepoRoot, ct),
                LoadStageHdrAsync(stageId, lanClient, localRepoRoot, ct));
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

        private async Task LoadStageGlbAsync(string stageId, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            byte[] glbBytes = null;
            string sourceUri = $"http://local/stages/{stageId}/premiere/stage.glb";

            // Try LAN premiere/stage.glb first, then stage.glb, then local repo disk fallback
            if (lanClient != null)
            {
                try
                {
                    glbBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/premiere/stage.glb", ct);
                    sourceUri = lanClient.GetStageGlbUrl(stageId, premiere: true);
                }
                catch
                {
                    try
                    {
                        glbBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/stage.glb", ct);
                        sourceUri = lanClient.GetStageGlbUrl(stageId, premiere: false);
                    }
                    catch { /* fallback below */ }
                }
            }

            if (glbBytes == null && !string.IsNullOrEmpty(localRepoRoot))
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

            if (glbBytes == null || ct.IsCancellationRequested)
            {
                BuildFallbackFloor();
                return;
            }

            try
            {
                byte[] gltfLoadBytes = SpatialEnvStageRegistry.IsSpatialEnvStage(stageId)
                    ? SpatialEnvGlbMetadata.PatchGlbForUnityGltfast(glbBytes)
                    : glbBytes;
                var matGen = new LuminaGltfMaterialGenerator(gltfPbrShader);
                var gltf = new GltfImport(materialGenerator: matGen, logger: new GLTFast.Logging.ConsoleLogger());
                var importSettings = new ImportSettings { AnisotropicFilterLevel = 8 };
                bool ok = await gltf.Load(gltfLoadBytes, new Uri(sourceUri), importSettings);
                if (!ok)
                {
                    Debug.LogWarning($"[Lumina.Stage] glTFast Load() returned false for '{stageId}' ({glbBytes.Length / 1024f:F0} KiB)");
                    BuildFallbackFloor();
                    return;
                }
                if (ct.IsCancellationRequested) return;

                _loadedStageInstance = new GameObject($"Stage_{stageId}");
                _loadedStageInstance.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
                // glTFast converts glTF RH (x,y,z) -> Unity LH (-x,y,+z); rotating 180 deg around Y yields (+x,y,-z),
                // matching MathUtil.StageRhToUnityLh so hero stage architecture faces the audience at Unity z=-4.2.
                _loadedStageInstance.transform.localRotation = Quaternion.Euler(0f, 180f, 0f);
                await gltf.InstantiateMainSceneAsync(_loadedStageInstance.transform);

                // Ensure a floor collider exists for interactive raycast floor ripples
                var floorColliderGo = new GameObject("InteractiveFloorCollider");
                floorColliderGo.transform.SetParent(_loadedStageInstance.transform, false);
                var bc = floorColliderGo.AddComponent<BoxCollider>();
                bc.center = new Vector3(0f, -0.05f, 0f);
                bc.size = new Vector3(30f, 0.1f, 30f);

                // Apply per-stage Web Premiere shader overrides, GLB texture extraction & baked skies
                dressingController?.DressStage(stageId, _loadedStageInstance, stageRoot != null ? stageRoot : transform, glbBytes);
                if (_skyDome != null && dressingController != null && dressingController.HasCustomSkyDome)
                {
                    _skyDome.SetActive(false);
                }

                Debug.Log($"[Lumina.Stage] Loaded GLB stage '{stageId}' ({glbBytes.Length / 1024f:F0} KiB)");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Stage] GLB instantiate failed for '{stageId}': {ex.Message}");
                BuildFallbackFloor();
            }
        }

        private async Task LoadStageHdrAsync(string stageId, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            byte[] hdrBytes = null;
            if (lanClient != null)
            {
                try
                {
                    hdrBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/premiere/house.hdr", ct);
                }
                catch
                {
                    try { hdrBytes = await lanClient.GetBytesAsync($"/ar/content/stages/{Uri.EscapeDataString(stageId)}/house.hdr", ct); }
                    catch { }
                }
            }
            if (hdrBytes == null && !string.IsNullOrEmpty(localRepoRoot))
            {
                string p1 = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "premiere", "house.hdr");
                string p2 = Path.Combine(localRepoRoot, "ar", "content", "stages", stageId, "house.hdr");
                string chosen = File.Exists(p1) ? p1 : (File.Exists(p2) ? p2 : null);
                if (chosen != null) hdrBytes = await Task.Run(() => File.ReadAllBytes(chosen), ct);
            }

            if (hdrBytes == null || ct.IsCancellationRequested)
            {
                SetHdrPanorama(null);
                return;
            }

            try
            {
                HdrImage img = await Task.Run(() => HdrReader.Decode(hdrBytes, flipY: true), ct);
                if (ct.IsCancellationRequested) return;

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
            catch (Exception ex)
            {
                Debug.LogWarning($"[Lumina.Stage] HDR decode skipped for '{stageId}': {ex.Message}");
                SetHdrPanorama(null);
            }
        }

        private async Task LoadSnowSunriseCubemapAsync(LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            string[] names = { "pz", "nz", "px", "nx", "py", "ny" };
            string[] props = { "_FrontTex", "_BackTex", "_LeftTex", "_RightTex", "_UpTex", "_DownTex" };
            var faces = new Texture2D[6];

            for (int i = 0; i < 6; i++)
            {
                byte[] jpg = null;
                if (lanClient != null)
                {
                    try { jpg = await lanClient.GetBytesAsync($"/ar/content/environments/snow-sunrise/{names[i]}.jpg", ct); }
                    catch { }
                }
                if (jpg == null && !string.IsNullOrEmpty(localRepoRoot))
                {
                    string p = Path.Combine(localRepoRoot, "ar", "content", "environments", "snow-sunrise", names[i] + ".jpg");
                    if (File.Exists(p)) jpg = await Task.Run(() => File.ReadAllBytes(p), ct);
                }
                if (jpg == null || ct.IsCancellationRequested) return;
                var tex = new Texture2D(2, 2, TextureFormat.RGB24, false);
                tex.LoadImage(jpg);
                tex.wrapMode = TextureWrapMode.Clamp;
                faces[i] = tex;
            }

            DisposeCubemapFaces();
            _cubemapFaces = faces;
            Shader sky6 = Shader.Find("Skybox/6 Sided");
            if (sky6 != null)
            {
                if (_cubemapSkyboxMat != null) Destroy(_cubemapSkyboxMat);
                _cubemapSkyboxMat = new Material(sky6);
                for (int i = 0; i < 6; i++) _cubemapSkyboxMat.SetTexture(props[i], faces[i]);
                RenderSettings.skybox = _cubemapSkyboxMat;
                if (Camera.main != null) Camera.main.clearFlags = CameraClearFlags.Skybox;
                if (_skyDome != null) _skyDome.SetActive(false);
                Debug.Log("[Lumina.Stage] Loaded snow-sunrise-16k 6-sided cubemap skybox.");
            }
        }

        private void BuildProceduralNeonArena()
        {
            var root = new GameObject("Stage_neon-arena");
            root.transform.SetParent(stageRoot != null ? stageRoot : transform, false);
            _loadedStageInstance = root;

            var simple = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            var fMat = new Material(simple) { color = new Color(0.05f, 0.015f, 0.07f, 1f) };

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

        public void SetOpticsOptions(bool waterReflection, bool actorFusion)
        {
            dressingController?.SetOpticsOptions(waterReflection, actorFusion);
        }

        public void SetStageAndDressingVisible(bool visible)
        {
            if (_loadedStageInstance != null && _loadedStageInstance.activeSelf != visible)
                _loadedStageInstance.SetActive(visible);
            dressingController?.SetVisible(visible);
            bool useGenericSky = visible && _currentStageId != "snow-sunrise-16k" && (dressingController == null || !dressingController.HasCustomSkyDome);
            if (_skyDome != null && _skyDome.activeSelf != useGenericSky)
                _skyDome.SetActive(useGenericSky);
        }

        public void SetMrPassthroughMode(bool mrMode)
        {
            _mrPassthroughMode = mrMode;
            LuminaOpenXrHardwareFeature.SetPassthroughEnabled(mrMode);

            if (_loadedStageInstance != null) _loadedStageInstance.SetActive(!mrMode);
            dressingController?.SetVisible(!mrMode);
            bool useGenericSky = !mrMode && _currentStageId != "snow-sunrise-16k" && (dressingController == null || !dressingController.HasCustomSkyDome);
            if (_skyDome != null) _skyDome.SetActive(useGenericSky);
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

        public void ClearForLobby()
        {
            if (_mrPassthroughMode)
            {
                _mrPassthroughMode = false;
                LuminaOpenXrHardwareFeature.SetPassthroughEnabled(false);
            }
            ClearStageObjects();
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
            dressingController?.Clear();
            if (_loadedStageInstance != null)
            {
                Destroy(_loadedStageInstance);
                _loadedStageInstance = null;
            }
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
