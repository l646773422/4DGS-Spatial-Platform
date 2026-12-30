using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Lumina.Core;
using Lumina.Playback;
using Lumina.Rendering;
using UnityEngine;

namespace Lumina.Interaction
{
    /// <summary>
    /// Marks a static 3DGS prop as interactive/grabbable with optional physics throw and home reset.
    /// </summary>
    public sealed class GrabbableGaussianProp : MonoBehaviour
    {
        public string propId;
        public string assetId;
        public bool isGrabbable = true;
        public Vector3 homeLocalPosition;
        public Quaternion homeLocalRotation;
        public bool IsHeld { get; set; }
        public Rigidbody Body { get; private set; }

        private void Awake()
        {
            Body = GetComponent<Rigidbody>();
        }

        public void BeginGrab()
        {
            IsHeld = true;
            if (Body != null)
            {
                if (!Body.isKinematic)
                {
                    Body.linearVelocity = Vector3.zero;
                    Body.angularVelocity = Vector3.zero;
                }
                Body.isKinematic = true;
            }
        }

        public void EndGrab(Vector3 releaseVelocity)
        {
            IsHeld = false;
            if (Body != null && isGrabbable)
            {
                Body.isKinematic = false;
                Body.linearVelocity = releaseVelocity;
            }
        }

        public void ResetHome()
        {
            IsHeld = false;
            if (Body != null)
            {
                if (!Body.isKinematic)
                {
                    Body.linearVelocity = Vector3.zero;
                    Body.angularVelocity = Vector3.zero;
                }
                Body.isKinematic = true;
            }
            transform.localPosition = homeLocalPosition;
            transform.localRotation = homeLocalRotation;
        }
    }

    /// <summary>
    /// Loads static 3DGS display tables and grabbable 3DGS props (yes_hand, jake, kunkun, shiba, squirtle)
    /// from ShowBlueprint v2 or an on-demand Showcase Table preset.
    /// </summary>
    public sealed class ShowPropManager : MonoBehaviour
    {
        public Transform stageRoot;
        public ComputeShader preprocessShader;
        public ComputeShader radixSortShader;
        public Shader renderShader;

        public bool ShowcaseTableActive { get; private set; }
        public int ActivePropCount => _spawnedObjects.Count;

        private Dictionary<string, StaticPropCatalogItem> _catalog;
        private readonly Dictionary<string, DecodedGaussianFrame> _plyCache = new Dictionary<string, DecodedGaussianFrame>(StringComparer.Ordinal);
        private readonly List<GameObject> _spawnedObjects = new List<GameObject>();
        private int _loadGeneration;
        private CancellationTokenSource _loadCts;

        private void OnDestroy()
        {
            ClearProps();
            foreach (var kv in _plyCache) kv.Value.Dispose();
            _plyCache.Clear();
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

        public void ClearProps()
        {
            CancelActiveLoad();
            for (int i = 0; i < _spawnedObjects.Count; i++)
                if (_spawnedObjects[i] != null) Destroy(_spawnedObjects[i]);
            _spawnedObjects.Clear();
            ShowcaseTableActive = false;
        }

        public async Task LoadBlueprintPropsAsync(
            ShowBlueprintModel blueprint,
            LuminaLanClient lanClient,
            string localRepoRoot,
            CancellationToken ct,
            LuminaAssetStore assetStore = null)
        {
            ClearProps();
            if (blueprint == null || (blueprint.Tables.Count == 0 && blueprint.Props.Count == 0))
                return;

            int gen = _loadGeneration;
            _loadCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            CancellationToken linkedCt = _loadCts.Token;

            try
            {
                await EnsureCatalogAsync(assetStore, lanClient, localRepoRoot, linkedCt);
                if (IsStale(gen, linkedCt)) return;
                Transform parent = stageRoot != null ? stageRoot : transform;

                var tableMap = new Dictionary<string, ShowTableEntry>(StringComparer.Ordinal);
                foreach (var tb in blueprint.Tables)
                {
                    if (IsStale(gen, linkedCt)) return;
                    tableMap[tb.Id] = tb;
                    await SpawnTableAsync(parent, tb.Id, tb.Position, tb.Yaw, assetStore, lanClient, localRepoRoot, gen, linkedCt);
                }

                foreach (var pr in blueprint.Props)
                {
                    if (IsStale(gen, linkedCt)) return;
                    Float3 posRh = pr.Position;
                    float yawRh = pr.Yaw;
                    if (!string.IsNullOrEmpty(pr.TableId) && tableMap.TryGetValue(pr.TableId, out var tb))
                    {
                        posRh = ShowBlueprintEvaluator.LocalToWorldRh(tb.Position, tb.Yaw, new Float3(pr.SlotXZAndYaw.X, ObjectCatalogParser.DisplayTableTopHeightMeters, pr.SlotXZAndYaw.Y));
                        yawRh = tb.Yaw + pr.SlotXZAndYaw.Z;
                    }
                    await SpawnPropAsync(parent, pr.Id, pr.AssetId, posRh, yawRh, pr.Scale, pr.Behavior == "grabbable", assetStore, lanClient, localRepoRoot, gen, linkedCt);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation on show/stage switch
            }
        }

        public async Task ToggleShowcaseTableAsync(LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct, LuminaAssetStore assetStore = null)
        {
            if (ShowcaseTableActive)
            {
                ClearProps();
                return;
            }

            ClearProps();
            int gen = _loadGeneration;
            _loadCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            CancellationToken linkedCt = _loadCts.Token;

            try
            {
                await EnsureCatalogAsync(assetStore, lanClient, localRepoRoot, linkedCt);
                if (IsStale(gen, linkedCt)) return;
                Transform parent = stageRoot != null ? stageRoot : transform;
                ShowcaseTableActive = true;

                var tablePos = new Float3(1.52f, 0f, -0.45f);
                float tableYaw = -0.52f;
                await SpawnTableAsync(parent, "showcase-table", tablePos, tableYaw, assetStore, lanClient, localRepoRoot, gen, linkedCt);

                var slots = ObjectCatalogParser.DisplayTableSlots;
                for (int i = 0; i < slots.Length; i++)
                {
                    if (IsStale(gen, linkedCt)) return;
                    var slot = slots[i];
                    Float3 posRh = ShowBlueprintEvaluator.LocalToWorldRh(
                        tablePos, tableYaw,
                        new Float3(slot.SlotX, ObjectCatalogParser.DisplayTableTopHeightMeters, slot.SlotZ));
                    await SpawnPropAsync(parent, $"showcase-{slot.AssetId}", slot.AssetId, posRh, tableYaw, 1.0f, true, assetStore, lanClient, localRepoRoot, gen, linkedCt);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation on show/stage switch
            }
        }

        private async Task EnsureCatalogAsync(LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            if (_catalog != null) return;
            string json = null;
            if (assetStore != null)
            {
                json = await assetStore.ReadStringAsync("ar/content/objects/catalog.json", lanClient, ct);
            }
            if (json == null && !string.IsNullOrEmpty(localRepoRoot))
            {
                string p = Path.Combine(localRepoRoot, "ar", "content", "objects", "catalog.json");
                if (File.Exists(p)) json = await Task.Run(() => File.ReadAllText(p), ct);
            }
            if (json == null && lanClient != null && lanClient.IsReachable)
            {
                try { json = await lanClient.GetStringAsync("/ar/content/objects/catalog.json", ct); }
                catch { }
            }
            _catalog = json != null ? ObjectCatalogParser.Parse(json) : new Dictionary<string, StaticPropCatalogItem>();
        }

        private async Task SpawnTableAsync(Transform parent, string id, Float3 posRh, float yawRh, LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            DecodedGaussianFrame frame = await LoadPlyCachedAsync("display-table", "display-table.ply", assetStore, lanClient, localRepoRoot, ct);
            if (frame == null || IsStale(gen, ct)) return;

            var go = new GameObject($"Table_{id}");
            go.transform.SetParent(parent, false);
            Float3 pos = MathUtil.StageRhToUnityLh(posRh);
            go.transform.localPosition = new Vector3(pos.X, pos.Y, pos.Z);
            go.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(yawRh), 0f);

            var col = go.AddComponent<BoxCollider>();
            col.center = new Vector3(0f, ObjectCatalogParser.DisplayTableTopHeightMeters * 0.5f, 0f);
            col.size = new Vector3(0.62f, ObjectCatalogParser.DisplayTableTopHeightMeters, 0.50f);

            // Exact Web table.js calibration (scale=0.294, tabletop flat at Y=+0.75m, feet grounded at Y=0)
            ActorCalibration tableCal = ObjectCatalogParser.CreateDisplayTableCalibration();
            var r = AttachRenderer(go);
            r.targetHeightMeters = 1.0f;
            r.stageLight = 0.25f;
            r.UploadFrame(frame, tableCal);
            _spawnedObjects.Add(go);
        }

        private async Task SpawnPropAsync(
            Transform parent,
            string id,
            string assetId,
            Float3 posRh,
            float yawRh,
            float scale,
            bool grabbable,
            LuminaAssetStore assetStore,
            LuminaLanClient lanClient,
            string localRepoRoot,
            int gen,
            CancellationToken ct)
        {
            if (_catalog == null || !_catalog.TryGetValue(assetId, out var meta)) return;
            DecodedGaussianFrame frame = await LoadPlyCachedAsync(assetId, meta.PlyRelPath, assetStore, lanClient, localRepoRoot, ct);
            if (frame == null || IsStale(gen, ct)) return;

            var go = new GameObject($"Prop_{id}_{assetId}");
            go.transform.SetParent(parent, false);
            Float3 pos = MathUtil.StageRhToUnityLh(posRh);
            go.transform.localPosition = new Vector3(pos.X, pos.Y, pos.Z);
            go.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(yawRh), 0f);

            var col = go.AddComponent<SphereCollider>();
            col.center = new Vector3(0f, meta.Size * 0.5f * scale, 0f);
            col.radius = Mathf.Max(0.08f, meta.Size * 0.65f * scale);

            var rb = go.AddComponent<Rigidbody>();
            rb.isKinematic = true;
            rb.mass = 0.5f;

            var grab = go.AddComponent<GrabbableGaussianProp>();
            grab.propId = id;
            grab.assetId = assetId;
            grab.isGrabbable = grabbable;
            grab.homeLocalPosition = go.transform.localPosition;
            grab.homeLocalRotation = go.transform.localRotation;

            var r = AttachRenderer(go);
            r.targetHeightMeters = Mathf.Max(0.05f, scale);
            r.stageLight = 0.35f;
            r.UploadFrame(frame, meta.Calibration);
            _spawnedObjects.Add(go);
        }

        private GaussianSplatRenderer AttachRenderer(GameObject go)
        {
            var r = go.AddComponent<GaussianSplatRenderer>();
            r.preprocessShader = preprocessShader;
            r.radixSortShader = radixSortShader;
            r.renderShader = renderShader;
            return r;
        }

        private async Task<DecodedGaussianFrame> LoadPlyCachedAsync(string key, string relPath, LuminaAssetStore assetStore, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            if (_plyCache.TryGetValue(key, out var cached)) return cached;
            byte[] bytes = null;
            if (assetStore != null)
            {
                bytes = await assetStore.ReadBytesAsync($"ar/content/objects/{relPath}", lanClient, ct);
            }
            if (bytes == null && !string.IsNullOrEmpty(localRepoRoot))
            {
                string p = Path.Combine(localRepoRoot, "ar", "content", "objects", relPath.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(p)) bytes = await Task.Run(() => File.ReadAllBytes(p), ct);
            }
            if (bytes == null && lanClient != null && lanClient.IsReachable)
            {
                try { bytes = await lanClient.GetBytesAsync($"/ar/content/objects/{relPath}", ct); }
                catch { }
            }
            if (bytes == null || ct.IsCancellationRequested) return null;

            bool computeCal = key != "display-table";
            DecodedGaussianFrame decoded = await Task.Run(() => PlyDecoder.Decode(bytes, computeCalibration: computeCal), ct);
            if (ct.IsCancellationRequested)
            {
                decoded?.Dispose();
                return null;
            }
            if (_plyCache.TryGetValue(key, out var existing))
            {
                decoded?.Dispose();
                return existing;
            }
            _plyCache[key] = decoded;
            return decoded;
        }
    }
}
