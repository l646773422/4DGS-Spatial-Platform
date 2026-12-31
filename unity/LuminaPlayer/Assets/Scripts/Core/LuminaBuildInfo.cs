using System;
using Newtonsoft.Json.Linq;

namespace Lumina.Core
{
    public sealed class LuminaBuildInfoData
    {
        public string Version = "0.4.0";
        public string Branch = "dev";
        public string Commit = "0000000";
        public bool Dirty;
        public string BuiltAt = "";
        public string Platform = "PC";
        public int BundleShowCount;
        public int BundleGsseqCount;
        public string BundleHash = "";
        public string BundleSummary = "";

        public string ShortBranch => LuminaBuildInfo.FormatShortBranch(Branch);
        public string CommitBadge => Dirty ? $"{Commit}*" : Commit;
    }

    /// <summary>
    /// Pure C# build version metadata & formatting helper loaded from Resources/LuminaBuildInfo.json.
    /// Automatically stamped by unity/build-lumina.ps1 and Unity IPreprocessBuildWithReport.
    /// </summary>
    public static class LuminaBuildInfo
    {
        public const string DefaultVersion = "0.4.0";
        public const string ResourceName = "LuminaBuildInfo";
        public const string AssetRelPath = "Assets/Resources/LuminaBuildInfo.json";

        public static string FormatShortBranch(string rawBranch)
        {
            if (string.IsNullOrWhiteSpace(rawBranch)) return "dev";
            string trimmed = rawBranch.Trim();
            if (trimmed.StartsWith("refs/heads/", StringComparison.OrdinalIgnoreCase))
                trimmed = trimmed.Substring("refs/heads/".Length);
            int slash = trimmed.LastIndexOf('/');
            if (slash >= 0 && slash + 1 < trimmed.Length)
                return trimmed.Substring(slash + 1);
            return trimmed;
        }

        public static string BuildBundleSummary(int showCount, int gsseqCount, string manifestHash)
        {
            if (showCount <= 0 || gsseqCount <= 0)
            {
                if (showCount > 0 && gsseqCount <= 0)
                    return $"缺离线.gsseq包 ({showCount}套无演员)";
                return "缺离线包";
            }

            string shortHash = FormatShortHash(manifestHash);
            return string.IsNullOrEmpty(shortHash)
                ? $"离线{showCount}套"
                : $"离线{showCount}套 · {shortHash}";
        }

        public static string FormatShortHash(string hash)
        {
            if (string.IsNullOrWhiteSpace(hash)) return "";
            string h = hash.Trim();
            return h.Length > 8 ? h.Substring(0, 8) : h;
        }

        public static int CountGsseqFiles(LuminaBundleManifest manifest)
        {
            if (manifest == null || manifest.Files == null) return 0;
            int count = 0;
            for (int i = 0; i < manifest.Files.Count; i++)
            {
                string p = manifest.Files[i]?.Path;
                if (!string.IsNullOrEmpty(p) &&
                    p.EndsWith(".gsseq", StringComparison.OrdinalIgnoreCase))
                {
                    count++;
                }
            }
            return count;
        }

        public static LuminaBuildInfoData ParseJson(string json)
        {
            var data = new LuminaBuildInfoData();
            if (string.IsNullOrWhiteSpace(json))
            {
                data.BundleSummary = "未注入构建信息";
                return data;
            }

            try
            {
                int start = (json.Length > 0 && json[0] == '\uFEFF') ? 1 : 0;
                var obj = JObject.Parse(start > 0 ? json.Substring(start) : json);
                string ver = obj.Value<string>("version");
                if (!string.IsNullOrWhiteSpace(ver)) data.Version = ver.Trim();
                string branch = obj.Value<string>("branch");
                if (!string.IsNullOrWhiteSpace(branch)) data.Branch = branch.Trim();
                string commit = obj.Value<string>("commit");
                if (!string.IsNullOrWhiteSpace(commit)) data.Commit = commit.Trim();
                data.Dirty = obj.Value<bool?>("dirty") ?? false;
                data.BuiltAt = (obj.Value<string>("builtAt") ?? "").Trim();
                string plat = obj.Value<string>("platform");
                if (!string.IsNullOrWhiteSpace(plat)) data.Platform = plat.Trim();
                data.BundleShowCount = obj.Value<int?>("bundleShowCount") ?? 0;
                data.BundleGsseqCount = obj.Value<int?>("bundleGsseqCount") ?? 0;
                data.BundleHash = FormatShortHash(obj.Value<string>("bundleHash"));
                string summary = obj.Value<string>("bundleSummary");
                data.BundleSummary = !string.IsNullOrWhiteSpace(summary)
                    ? summary.Trim()
                    : BuildBundleSummary(data.BundleShowCount, data.BundleGsseqCount, data.BundleHash);
            }
            catch
            {
                data.BundleSummary = "构建信息解析异常";
            }

            return data;
        }

        public static string ToJson(LuminaBuildInfoData data)
        {
            data ??= new LuminaBuildInfoData();
            string summary = !string.IsNullOrWhiteSpace(data.BundleSummary)
                ? data.BundleSummary
                : BuildBundleSummary(data.BundleShowCount, data.BundleGsseqCount, data.BundleHash);

            var obj = new JObject
            {
                ["version"] = string.IsNullOrWhiteSpace(data.Version) ? DefaultVersion : data.Version.Trim(),
                ["branch"] = string.IsNullOrWhiteSpace(data.Branch) ? "dev" : data.Branch.Trim(),
                ["commit"] = string.IsNullOrWhiteSpace(data.Commit) ? "0000000" : data.Commit.Trim(),
                ["dirty"] = data.Dirty,
                ["builtAt"] = data.BuiltAt ?? "",
                ["platform"] = string.IsNullOrWhiteSpace(data.Platform) ? "PC" : data.Platform.Trim(),
                ["bundleShowCount"] = data.BundleShowCount,
                ["bundleGsseqCount"] = data.BundleGsseqCount,
                ["bundleHash"] = FormatShortHash(data.BundleHash),
                ["bundleSummary"] = summary
            };
            return obj.ToString(Newtonsoft.Json.Formatting.Indented);
        }

        public static string ResolveEffectiveBundleSummary(LuminaBuildInfoData data, LuminaBundleManifest runtimeManifest = null)
        {
            if (runtimeManifest != null)
            {
                int shows = runtimeManifest.Shows != null ? runtimeManifest.Shows.Count : 0;
                int gsseq = CountGsseqFiles(runtimeManifest);
                return BuildBundleSummary(shows, gsseq, runtimeManifest.ManifestHash);
            }
            if (data != null && !string.IsNullOrWhiteSpace(data.BundleSummary))
                return data.BundleSummary;
            return "缺离线包";
        }

        public static bool IsBundleHealthy(LuminaBuildInfoData data, LuminaBundleManifest runtimeManifest = null)
        {
            if (runtimeManifest != null)
                return runtimeManifest.Shows != null && runtimeManifest.Shows.Count > 0 && CountGsseqFiles(runtimeManifest) > 0;
            return data != null && data.BundleShowCount > 0 && data.BundleGsseqCount > 0;
        }

        /// <summary>
        /// Concise single-line build stamp for the Star Dome Cinema Lobby bottom bar.
        /// Example: "构建版本：unity-native-player@34786c1 · 2026-12-31 11:50 · 离线8套 · ed0782a6"
        /// </summary>
        public static string FormatLobbyBanner(LuminaBuildInfoData data, LuminaBundleManifest runtimeManifest = null)
        {
            data ??= new LuminaBuildInfoData();
            string branchCommit = $"{data.ShortBranch}@{data.CommitBadge}";
            string timePart = string.IsNullOrWhiteSpace(data.BuiltAt) ? "dev-build" : data.BuiltAt;
            string bundlePart = ResolveEffectiveBundleSummary(data, runtimeManifest);
            string platPart = string.IsNullOrWhiteSpace(data.Platform) ? "" : $" · {data.Platform}";
            return $"构建版本：{branchCommit} · {timePart}{platPart} · {bundlePart}";
        }

        /// <summary>
        /// Compact header line displayed at the top of WorldSpaceHud when Debug HUD is turned ON.
        /// </summary>
        public static string FormatDebugHeader(LuminaBuildInfoData data, LuminaBundleManifest runtimeManifest = null)
        {
            data ??= new LuminaBuildInfoData();
            string ver = string.IsNullOrWhiteSpace(data.Version) ? DefaultVersion : data.Version;
            string branchCommit = $"{data.ShortBranch}@{data.CommitBadge}";
            string timePart = string.IsNullOrWhiteSpace(data.BuiltAt) ? "dev" : data.BuiltAt;
            string platPart = string.IsNullOrWhiteSpace(data.Platform) ? "PC" : data.Platform;
            string bundlePart = ResolveEffectiveBundleSummary(data, runtimeManifest);
            return $"Lumina v{ver} | {branchCommit} ({platPart}) | {timePart} | {bundlePart}";
        }
    }

    /// <summary>
    /// Pure C# configuration & persistence policy for the floating Debug Info Panel (WorldSpaceHud).
    /// Defaults to OFF (false) on fresh install so theatre view is completely unobstructed until toggled ON.
    /// </summary>
    public static class DebugHudConfig
    {
        public const string PlayerPrefsKey = "Lumina.DebugHudVisible";
        public const bool DefaultVisible = false;

        public static bool ResolvePersistedState(bool hasKey, int storedValue)
        {
            return hasKey ? storedValue != 0 : DefaultVisible;
        }

        public static int EncodePersistedState(bool visible) => visible ? 1 : 0;

        public static string FormatLobbyToggleLabel(bool visible) => visible ? "调试信息: 开" : "调试信息: 关";

        public static string FormatDockToggleLabel(bool visible) => visible ? "调试·开" : "调试·关";

        public static string FormatActorSourceLine(
            string actorFileName,
            string loadStrategy,
            bool isFallback,
            string fallbackReason = null)
        {
            if (isFallback)
            {
                string file = string.IsNullOrWhiteSpace(actorFileName) ? "FTC1 (id01)" : actorFileName.Trim();
                string why = string.IsNullOrWhiteSpace(fallbackReason) ? "gsseq-unavailable" : fallbackReason.Trim();
                return $"FALLBACK: {file} [{why}]";
            }

            string name = string.IsNullOrWhiteSpace(actorFileName) ? "loading..." : actorFileName.Trim();
            string srcTag = NormalizeStrategyTag(loadStrategy);
            return string.IsNullOrEmpty(srcTag)
                ? $"Actor: {name}"
                : $"Actor: {name} ({srcTag})";
        }

        public static string NormalizeStrategyTag(string strategy)
        {
            if (string.IsNullOrWhiteSpace(strategy)) return "";
            switch (strategy.Trim().ToLowerInvariant())
            {
                case "android-apk-stored-slice": return "APK";
                case "android-persistent-cache": return "APK-cache";
                case "android-zip-stream-cache": return "APK-stream";
                case "android-download-handler-file": return "APK-dl";
                case "streaming-assets-disk": return "OfflineBundle";
                case "local-repo-rel":
                case "local-repo-dist": return "LocalRepo";
                case "remote-lan": return "LAN";
                default: return strategy.Trim();
            }
        }
    }
}
