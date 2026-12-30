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
                Body.isKinematic = true;
                Body.linearVelocity = Vector3.zero;
                Body.angularVelocity = Vector3.zero;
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
                Body.isKinematic = true;
                Body.linearVelocity = Vector3.zero;
                Body.angularVelocity = Vector3.zero;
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
            CancellationToken ct)
        {
            ClearProps();
            if (blueprint == null || (blueprint.Tables.Count == 0 && blueprint.Props.Count == 0))
                return;

            int gen = _loadGeneration;
            _loadCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            CancellationToken linkedCt = _loadCts.Token;

            try
            {
                await EnsureCatalogAsync(lanClient, localRepoRoot, linkedCt);
                if (IsStale(gen, linkedCt)) return;
                Transform parent = stageRoot != null ? stageRoot : transform;

                var tableMap = new Dictionary<string, ShowTableEntry>(StringComparer.Ordinal);
                foreach (var tb in blueprint.Tables)
                {
                    if (IsStale(gen, linkedCt)) return;
                    tableMap[tb.Id] = tb;
                    await SpawnTableAsync(parent, tb.Id, tb.Position, tb.Yaw, lanClient, localRepoRoot, gen, linkedCt);
                }

                foreach (var pr in blueprint.Props)
                {
                    if (IsStale(gen, linkedCt)) return;
                    Float3 posRh = pr.Position;
                    float yawRh = pr.Yaw;
                    if (!string.IsNullOrEmpty(pr.TableId) && tableMap.TryGetValue(pr.TableId, out var tb))
                    {
                        posRh = ShowBlueprintEvaluator.LocalToWorldRh(tb.Position, tb.Yaw, new Float3(pr.SlotXZAndYaw.X, 0.75f, pr.SlotXZAndYaw.Y));
                        yawRh = tb.Yaw + pr.SlotXZAndYaw.Z;
                    }
                    await SpawnPropAsync(parent, pr.Id, pr.AssetId, posRh, yawRh, pr.Scale, pr.Behavior == "grabbable", lanClient, localRepoRoot, gen, linkedCt);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation on show/stage switch
            }
        }

        public async Task ToggleShowcaseTableAsync(LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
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
                await EnsureCatalogAsync(lanClient, localRepoRoot, linkedCt);
                if (IsStale(gen, linkedCt)) return;
                Transform parent = stageRoot != null ? stageRoot : transform;
                ShowcaseTableActive = true;

                var tablePos = new Float3(1.45f, 0f, -0.35f);
                float tableYaw = -0.45f;
                await SpawnTableAsync(parent, "showcase-table", tablePos, tableYaw, lanClient, localRepoRoot, gen, linkedCt);

                string[] propIds = { "shiba", "squirtle", "jake", "kunkun", "yes_hand" };
                for (int i = 0; i < propIds.Length; i++)
                {
                    if (IsStale(gen, linkedCt)) return;
                    float sx = (i - 2) * 0.24f;
                    Float3 posRh = ShowBlueprintEvaluator.LocalToWorldRh(tablePos, tableYaw, new Float3(sx, 0.78f, 0f));
                    await SpawnPropAsync(parent, $"showcase-{propIds[i]}", propIds[i], posRh, tableYaw, 1.0f, true, lanClient, localRepoRoot, gen, linkedCt);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal cancellation on show/stage switch
            }
        }

        private async Task EnsureCatalogAsync(LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            if (_catalog != null) return;
            string json = null;
            if (lanClient != null)
            {
                try { json = await lanClient.GetStringAsync("/ar/content/objects/catalog.json", ct); }
                catch { }
            }
            if (json == null && !string.IsNullOrEmpty(localRepoRoot))
            {
                string p = Path.Combine(localRepoRoot, "ar", "content", "objects", "catalog.json");
                if (File.Exists(p)) json = await Task.Run(() => File.ReadAllText(p), ct);
            }
            _catalog = json != null ? ObjectCatalogParser.Parse(json) : new Dictionary<string, StaticPropCatalogItem>();
        }

        private async Task SpawnTableAsync(Transform parent, string id, Float3 posRh, float yawRh, LuminaLanClient lanClient, string localRepoRoot, int gen, CancellationToken ct)
        {
            DecodedGaussianFrame frame = await LoadPlyCachedAsync("display-table", "display-table.ply", lanClient, localRepoRoot, ct);
            if (frame == null || IsStale(gen, ct)) return;

            var go = new GameObject($"Table_{id}");
            go.transform.SetParent(parent, false);
            Float3 pos = MathUtil.StageRhToUnityLh(posRh);
            go.transform.localPosition = new Vector3(pos.X, pos.Y, pos.Z);
            go.transform.localRotation = Quaternion.Euler(0f, MathUtil.StageYawRhToUnityDegrees(yawRh), 0f);

            var col = go.AddComponent<BoxCollider>();
            col.center = new Vector3(0f, 0.375f, 0f);
            col.size = new Vector3(1.3f, 0.75f, 0.65f);

            var r = AttachRenderer(go);
            r.targetHeightMeters = 0.75f;
            r.stageLight = 0.35f;
            r.UploadFrame(frame, frame.Calibration);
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
            LuminaLanClient lanClient,
            string localRepoRoot,
            int gen,
            CancellationToken ct)
        {
            if (_catalog == null || !_catalog.TryGetValue(assetId, out var meta)) return;
            DecodedGaussianFrame frame = await LoadPlyCachedAsync(assetId, meta.PlyRelPath, lanClient, localRepoRoot, ct);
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
            r.stageLight = 0.45f;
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

        private async Task<DecodedGaussianFrame> LoadPlyCachedAsync(string key, string relPath, LuminaLanClient lanClient, string localRepoRoot, CancellationToken ct)
        {
            if (_plyCache.TryGetValue(key, out var cached)) return cached;
            byte[] bytes = null;
            if (lanClient != null)
            {
                try { bytes = await lanClient.GetBytesAsync($"/ar/content/objects/{relPath}", ct); }
                catch { }
            }
            if (bytes == null && !string.IsNullOrEmpty(localRepoRoot))
            {
                string p = Path.Combine(localRepoRoot, "ar", "content", "objects", relPath.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(p)) bytes = await Task.Run(() => File.ReadAllBytes(p), ct);
            }
            if (bytes == null || ct.IsCancellationRequested) return null;

            DecodedGaussianFrame decoded = await Task.Run(() => PlyDecoder.Decode(bytes, computeCalibration: true), ct);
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
