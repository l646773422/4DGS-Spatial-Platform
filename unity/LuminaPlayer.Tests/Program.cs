using System;
using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.Text;
using Lumina.Core;
using Newtonsoft.Json.Linq;

namespace Lumina.Tests
{
    internal static class Program
    {
        private static int _passed;
        private static int _failed;

        private static int Main(string[] args)
        {
            if (args.Length >= 2 && args[0] == "--dump-frame")
            {
                return DumpFrameForParity(args[1], args.Length >= 3 ? int.Parse(args[2]) : 0);
            }
            if (args.Length >= 2 && args[0] == "--dump-show")
            {
                return DumpShowForParity(args[1]);
            }

            string repoRoot = FindRepoRoot();
            Console.WriteLine($"Lumina.Core Verification Harness | Repo: {repoRoot}");

            Run("Real FTC1 asset (ar/content/id01/model.ftc + config.json)", () => TestRealFtcId01(repoRoot));
            Run("Real static 3DGS PLY asset (ar/content/objects/display-table.ply)", () => TestRealPlyProp(repoRoot));
            Run("GSSEQ v1 (PLY) round-trip + auto-calibration", TestGsseqV1RoundTrip);
            Run("GSSEQ v2 (SOG2) quantized + SH1 round-trip", TestGsseqV2Sog2RoundTrip);
            Run("GSSEQ v4 (4DV1) 256-pt chunk + SH1 round-trip", TestGsseqV4Chunk4dvRoundTrip);
            Run("ShowBlueprint v2 parsing, anchors, presentationLine, sampleCue, curves, audio", () => TestShowBlueprintParity(repoRoot));
            Run("Real Radiance HDR decoder (celestial-pavilion/premiere/house.hdr)", () => TestRealHdrDecode(repoRoot));
            Run("Real ObjectCatalog parser (ar/content/objects/catalog.json)", () => TestRealObjectCatalog(repoRoot));
            Run("Real ActorCatalog parser + performanceCenter RH->LH transform", () => TestRealActorCatalog(repoRoot));
            Run("OpeningChoreography standby, 18/20/24s prologues & all 6 entryModes", TestOpeningChoreography);
            Run("HandGestureRecognizer 21-joint Snap, Lens, JoinedPalms, RealityRip, PalmMenu & Telekinesis", TestHandGestureRecognizer);
            Run("BareHandGestureSession enter->exit restore, stage-reset restore & ShowInteractionsConfig permissions", TestBareHandGestureSession);
            Run("Real Ogg Opus native decoder (celestial-pavilion/audio/main.ogg & phrase-01.ogg) + procedural SFX", () => TestRealOggOpusDecode(repoRoot));
            Run("ActionCuesEvaluator (lift/sleeve cues, abyssal-aurora tideAt & cyber-observatory alignmentAt)", TestActionCuesAndCouplings);
            Run("ShowBlueprint widgets/effects/interactions (neon-arena/show.json)", () => TestNeonArenaWidgetsAndEffects(repoRoot));
            Run("Calibration RH->LH matrix grounds pivot at Y=0 and scales height", TestCalibrationMatrix);
            Run("AudioPcmDecoder int16 LE stereo -> float normalization", TestAudioPcmDecoder);
            Run("RadixSortReference 70k multi-chunk (>256 blocks) back-to-front stress test", TestRadixSortMultiChunk);
            Run("SequenceStreamer local ring-buffer prefetch + pooled disposal", TestSequenceStreamerLocal);
            Run("LuminaLanClient live check against local serve.py (:8765 if running)", TestLanClientIfRunning);
            Run("SpatialSystemEnv 6 hero stage GLB extras, water, flipbook & two-pass metadata", () => TestSpatialEnvSixHeroStages(repoRoot));
            Run("PlanarReflectionMath horizontal mirror camera frame, collinearity & stereo FOV coverage", TestPlanarReflectionMath);
            Run("ShowBlueprint audio.sourceStageId resolution across 6 SpatialEnv + 2 traditional flagship stages", () => TestAudioSourceStageIdResolution(repoRoot));
            Run("LuminaBundleManifest parsing, path safety, real 8-show bundle manifest & UDP 18765 discovery parser", () => TestOfflineBundleManifestAndDiscovery(repoRoot));
            Run("LobbyLayoutMath eye-height adaptation (seated/standing/desktop) & ExitConfirmStateMachine", TestLobbyEyeHeightAndExitConfirm);
            Run("AutomationCommandParser CLI --automation-port, query string & POST /action JSON", TestAutomationCommandParser);
            Run("ObjectCatalogParser display-table.ply upright tabletop calibration (table.js parity)", TestDisplayTableCalibration);
            Run("GestureGuideAtlas 8-row 20-frame @14fps UV inset, standby highlight & permissions", TestGestureGuideAtlas);
            Run("SlapSwipeDetector lateral swipe, rejection guards, cooldown, wave suppression & 6-tier priority", TestSlapSwipeDetector);
            Run("ActorSwapStateMachine Wave 2 3-phase frame-synced dual-scan, 143->143 sync, round-trip & guards", TestActorSwapStateMachine);
            Run("PropTimelineEvaluator AppearSec/DissolveSec 0.35s envelope, scrub/loop, continuous & table clamp", TestPropTimelineEvaluator);
            Run("SnapGestureEvaluator quick vs charged thresholds, dead-zone cancel & ShowInteractionsConfig", TestSnapGestureEvaluator);
            Run("PointerRayArbitrator left/right controller ray dominance, tie-break & bare-hand coexistence", TestPointerRayArbitrator);
            Run("Real alternate FTC1 asset in offline LuminaBundle (menggu-dance if synced)", () => TestOfflineMengguDanceFtc(repoRoot));
            Run("LobbyPaginationStateMachine 28-show paging, priority page 1, bounds & catalog shrink", TestLobbyPaginationStateMachine);
            Run("GraphicsQualityConfig Low/Balanced/High presets, snapping, FFR tiers & JSON round-trip", TestGraphicsQualityConfig);
            Run("OpeningChoreography 20s default + 24s codex timelines & FlipbookStateMachine double-sided leaves", TestOpeningVariantsAndFlipbook);
            Run("CameraBreathingEvaluator desktop breath, comfort zeroing & VR 6DoF anti-sickness iron rule", TestCameraBreathingEvaluator);
            Run("StandbyPlaqueFollowSolver 6DoF yaw deadzone, smooth convergence, distance clamp & eye height", TestStandbyPlaqueFollowSolver);
            Run("AutomationCommandParser Stage 3 actions (lobby_page, quality, flip_book, set_head_pose)", TestAutomationCommandParserStage3);
            Run("DirectorProtocolStateMachine & DirectorSseParser (register, SSE framing, dedup, backoff, telemetry)", TestDirectorProtocolAndSse);
            Run("Stage4StageRegistry (basketball RH->LH transform, sponza GLB extras, audio fallback, hybrid grass)", () => TestStage4StagesAndHybridGrass(repoRoot));
            Run("Wave 1: DesktopWindowPolicy (default 1600x900/82% sizing, CLI flag override, Alt+Enter/F11 toggle)", TestDesktopWindowPolicy);
            Run("Wave 1: OpeningReadinessGate (hold before ready, instant release on ready, max-hold timeout)", TestOpeningReadinessGate);
            Run("Wave 1: SpatialCloudMotion & Yangshuo GLB (cloud flowmap, DrawOrderGroup, grounded raft/bird)", () => TestSpatialCloudAndYangshuoParity(repoRoot));
            Run("Wave 1: GestureGuideAtlas live bottom strip filtering, layout metrics & reduced-motion FPS", TestGestureGuideDockStrip);
            Run("Wave 2: StageActorCasting 3 authoritative .gsseq stage assignments (Latin solo vs Dunhuang gold/blue)", TestWave2StageActorCasting);
            Run("Wave 2: Real 3 authoritative .gsseq actors decode at frame 0 & random seek frame 143 + alignment", () => TestWave2RealGsseqActorsAndFrame143(repoRoot));
            Run("Wave 2: GsseqApkSliceResolver zero-copy STORED ZIP slice & 1 MiB streaming DEFLATED fallback", TestWave2GsseqApkSliceResolver);
            Run("Wave 3: Page 1 Flagship 8 show order (yangshuo default, snowfield-sunrise #7, basketball-arena #8)", () => TestWave3FlagshipPage1Order(repoRoot));
            Run("Wave 3: Coastal Retreat forward anchor (zero table clip) & Xiata soft cloud opacity/crease removal", TestWave3CoastalRetreatAnchorAndXiataClouds);
            Run("Wave 3: UiFollowSmoothSolver frame-rate independence, zero reverse bounce & monotonic settle", TestWave3UiFollowSmoothSolver);
            Run("Wave 3b: LuminaBuildInfo JSON round-trip, branch/bundle summary & missing-bundle warnings", TestWave3bBuildInfoAndFormatters);
            Run("Wave 3b: DebugHudConfig default OFF, PlayerPrefs persistence & loud fallback actor formatting", TestWave3bDebugHudDefaultsAndActorSourceFormatting);
            Run("Wave 3b: GsseqApkSliceResolver Android jar URI extraction & real 1.58 GiB APK STORED decode", TestWave3bGsseqApkRealAndAndroidUri);
            Run("Wave 4b: PICO Vulkan single-NativeRenderPass, safe OpenXR settings & exit-crash guards", () => TestWave4bPicoStereoBlackScreenPrevention(repoRoot));
            Run("Wave 4.5: StageFusionLightingRig 8 flagship stages + MR, projection UV math & Phase 2 reserve", TestWave45StageFusionLightingRigAndProjection);
            Run("Wave 4.5: Dual-layer shadow switches, Low=Eco default, Palm fade, DualScan conservation & receiver filter", TestWave45ShadowQualitySwitchesAndBoundaries);
            Run("Wave 5: One-Euro gaze filter stationary jitter suppression & rapid saccade tracking", TestWave5OneEuroFilterJitterAndSaccade);
            Run("Wave 5: GazeStabilizer 250ms blink hold & Bell-phenomenon eyelid spike rejection", TestWave5BlinkHoldAndBellSpikeRejection);
            Run("Wave 5: GazeStabilizer pre-pinch 110ms focus lock, 100ms lookback & target hysteresis", TestWave5PrePinchFocusLockAndHysteresis);
            Run("Wave 5: GazePointerMode Eye<->Head fallback, 3-frame recovery, LegacyRay default OFF & zero-ray reticle policy", TestWave5GazeModeFallbackAndZeroRayPolicy);
            Run("Wave 5: LookPinchMoveCalculator indirect prop manipulation & Wave 5 AutomationCommandParser", TestWave5LookPinchMoveAndAutomationParser);
            Run("Wave 5 Phase 2: DockErgonomicsSpec 2-row expanded layout (>=5.8 deg) & hit-slop geometry", TestWave5Phase2DockErgonomicsAndHitSlop);
            Run("Wave 5 Phase 2: Procedural UI audio clips, 80ms hover anti-spam cooldown, mute gate & haptics", TestWave5Phase2ProceduralUiAudioAndFeedbackGate);
            Run("Wave 5 Phase 2: LookPinchScrubStateMachine timeline drag, clamping & scrub_timeline parser", TestWave5Phase2LookPinchScrubAndParser);
            Run("VFX Polish: X-Ray Lens PICO trigger tolerances, hysteresis, zero-conflict & Joined Palms cupped pose", TestXrayLensAndPalmGestureTolerances);
            Run("VFX Polish: PalmDancerTransitionStateMachine vanish->gap->appear enter/exit, mid-reversal & clean reset", TestPalmDancerTransitionStateMachine);
            Run("VFX Polish: AutomationCommandParser set_xray_lens, set_palm_mode & freeze_palm_at", TestAutomationVfxLensPalmParsing);
            Run("Unified Integration: Palm<->Shadow 0ms skip linkage, QualityPanel coexistence & shader/NativeRenderPass invariants", () => TestUnifiedIntegrationRedlines(repoRoot));
            Run("Wave 6B: Analytical 9-SH builder, energy/positivity, 8 flagship + MR presets & 3-tier fusion mapping", TestWave6bSphericalHarmonicsAndFusionPresets);
            Run("Wave 6B: Wave 4c NativeRenderPass 4-redline static integrity & zero _CameraDepthTexture guard", () => TestWave6bNativeRenderPassIntegrity(repoRoot));
            Run("Wave 7: 16-bit nonlinear depth quantization (<0.5mm actor zone) & 2-pass GPU Radix Sort", TestWave7Radix16BitQuantizationAnd2PassSort);
            Run("Wave 7: Dynamic tight opacity-cutoff radius & oriented quad area reduction math", TestWave7OpacityCutoffRadiusMath);
            Run("Wave 7: AutomationCommandParser set_sort_mode & set_tight_cutoff endpoints", TestWave7AutomationCommandParsing);
            Run("Negative guard: truncated/invalid GSSEQ & PLY fail cleanly", TestMalformedInputsRejected);

            Console.WriteLine($"\nSummary: {_passed} passed, {_failed} failed.");
            return _failed == 0 ? 0 : 1;
        }

        private static void Run(string name, Action body)
        {
            var sw = Stopwatch.StartNew();
            try
            {
                body();
                sw.Stop();
                _passed++;
                Console.WriteLine($"  [PASS] {name} ({sw.ElapsedMilliseconds} ms)");
            }
            catch (Exception ex)
            {
                sw.Stop();
                _failed++;
                Console.Error.WriteLine($"  [FAIL] {name} ({sw.ElapsedMilliseconds} ms): {ex.Message}\n{ex.StackTrace}");
            }
        }

        private static void Assert(bool cond, string msg)
        {
            if (!cond) throw new Exception("Assertion failed: " + msg);
        }

        private static void AssertNear(float actual, float expected, float tol, string label)
        {
            if (!float.IsFinite(actual) || MathF.Abs(actual - expected) > tol)
                throw new Exception($"{label}: expected {expected} +- {tol}, got {actual}");
        }

        private static string _cachedCommonRepoRoot;
        private static bool _commonRepoRootResolved;

        private static string FindRepoRoot()
        {
            string dir = Directory.GetCurrentDirectory();
            while (dir != null)
            {
                if (File.Exists(Path.Combine(dir, "ar", "content", "catalog.json")) &&
                    Directory.Exists(Path.Combine(dir, "unity", "LuminaPlayer")))
                    return dir;
                dir = Directory.GetParent(dir)?.FullName;
            }
            throw new DirectoryNotFoundException("Could not locate repo root containing ar/content/catalog.json and unity/LuminaPlayer");
        }

        private static string ResolveCommonRepoRoot(string repoRoot)
        {
            if (_commonRepoRootResolved)
                return _cachedCommonRepoRoot;
            _commonRepoRootResolved = true;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "git",
                    Arguments = $"-C \"{repoRoot}\" rev-parse --git-common-dir",
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                using var proc = Process.Start(psi);
                if (proc != null)
                {
                    string raw = proc.StandardOutput.ReadToEnd().Trim();
                    proc.WaitForExit(5000);
                    if (proc.ExitCode == 0 && !string.IsNullOrEmpty(raw))
                    {
                        string gitCommon = Path.IsPathRooted(raw)
                            ? Path.GetFullPath(raw)
                            : Path.GetFullPath(Path.Combine(repoRoot, raw));
                        if (string.Equals(Path.GetFileName(gitCommon.TrimEnd('\\', '/')), ".git", StringComparison.OrdinalIgnoreCase))
                        {
                            string candidate = Directory.GetParent(gitCommon)?.FullName;
                            if (!string.IsNullOrEmpty(candidate) &&
                                !string.Equals(Path.GetFullPath(candidate), Path.GetFullPath(repoRoot), StringComparison.OrdinalIgnoreCase))
                            {
                                _cachedCommonRepoRoot = candidate;
                            }
                        }
                    }
                }
            }
            catch { }
            return _cachedCommonRepoRoot;
        }

        private static string ResolveAssetPath(string repoRoot, string relPath, string cosProfile = "full")
        {
            string normalized = relPath.Replace('/', Path.DirectorySeparatorChar);
            string local = Path.Combine(repoRoot, normalized);
            if (File.Exists(local))
                return local;
            string commonRoot = ResolveCommonRepoRoot(repoRoot);
            if (!string.IsNullOrEmpty(commonRoot))
            {
                string fallback = Path.Combine(commonRoot, normalized);
                if (File.Exists(fallback))
                    return fallback;
            }
            throw new FileNotFoundException(
                $"Missing externalized asset: {relPath} (checked {repoRoot}" +
                (string.IsNullOrEmpty(commonRoot) ? "" : $" and {commonRoot}") +
                $"). Run: python tools/assets/sync-cos-assets.py pull --profile {cosProfile}",
                local);
        }

        private static void TestRealFtcId01(string repoRoot)
        {
            string ftcPath = ResolveAssetPath(repoRoot, "ar/content/id01/model.ftc", "web");
            string cfgPath = Path.Combine(repoRoot, "ar", "content", "id01", "config.json");
            byte[] bytes = File.ReadAllBytes(ftcPath);
            var cal = GsseqContainer.ParseCalibrationObject(JObject.Parse(File.ReadAllText(cfgPath)));

            FtcSequenceInfo seq = FtcDecoder.InspectSequence(bytes);
            Assert(seq != null, "InspectSequence returned null for id01/model.ftc");
            Assert(seq.Segments.Length >= 1, $"Expected >=1 FTC segment, got {seq.Segments.Length}");
            Assert(seq.TotalDurationSec > 1f, $"Expected duration > 1s, got {seq.TotalDurationSec}");

            var seg0 = seq.Segments[0];
            DecodedGaussianFrame frame = FtcDecoder.DecodeSegment(bytes, seg0.ByteStart, seg0.ByteEnd, cal);
            Assert(frame.IsDynamicFtc, "Expected IsDynamicFtc=true");
            Assert(frame.Count > 50000, $"Expected >50k splats in id01 seg0, got {frame.Count}");
            Assert(frame.Splats.Length == frame.Count, "Splats length mismatch");
            Assert(frame.Temporal.Length == frame.Count, "Temporal length mismatch");

            int visible = 0;
            for (int i = 0; i < frame.Count; i++)
            {
                var s = frame.Splats[i];
                Assert(float.IsFinite(s.PosOpacity.X) && float.IsFinite(s.PosOpacity.Y) && float.IsFinite(s.PosOpacity.Z),
                    $"Non-finite pos at {i}");
                Assert(s.PosOpacity.W >= 0f && s.PosOpacity.W <= 1f, $"Alpha out of range at {i}: {s.PosOpacity.W}");
                float qn = MathF.Sqrt(s.Rotation.X * s.Rotation.X + s.Rotation.Y * s.Rotation.Y +
                                      s.Rotation.Z * s.Rotation.Z + s.Rotation.W * s.Rotation.W);
                AssertNear(qn, 1f, 1e-3f, $"quat norm[{i}]");
                if (s.PosOpacity.W >= MathUtil.MinVisibleAlpha) visible++;
            }
            Assert(visible > 10000, $"Expected >10k visible splats, got {visible}");
            Console.WriteLine($"         id01: {seq.Segments.Length} segment(s), {seq.TotalDurationSec:F2}s, seg0={frame.Count} splats, shCoeffs={frame.ShCoeffs}, visible={visible}");
        }

        private static void TestRealPlyProp(string repoRoot)
        {
            string plyPath = Path.Combine(repoRoot, "ar", "content", "objects", "display-table.ply");
            byte[] bytes = File.ReadAllBytes(plyPath);
            DecodedGaussianFrame frame = PlyDecoder.Decode(bytes, computeCalibration: true);
            Assert(frame.Count > 1000, $"Expected >1000 splats in display-table.ply, got {frame.Count}");
            Assert(frame.Calibration != null && frame.Calibration.ReferenceHeight > 0.05f, "Auto-calibration failed");
            Console.WriteLine($"         display-table.ply: {frame.Count} splats, shCoeffs={frame.ShCoeffs}, refHeight={frame.Calibration.ReferenceHeight:F3}m");
        }

        private static void TestGsseqV1RoundTrip()
        {
            byte[] ply = BuildSyntheticPly(antialiased: true);
            byte[] gseq = WrapGsseq(1, "ply", 30f, new[] { ply });
            using var ms = new MemoryStream(gseq);
            var manifest = GsseqContainer.ParseFromStream(ms, "test-v1");
            Assert(manifest.Version == 1 && manifest.Codec == "ply", "Unexpected v1 manifest");
            AssertNear(manifest.Fps, 30f, 1e-4f, "fps");
            Assert(manifest.Frames.Length == 1, "Expected 1 frame");

            var f0 = manifest.Frames[0];
            var frame = GsseqContainer.DecodeFrame(manifest.Codec, gseq.AsSpan((int)f0.Offset, f0.ByteLength), true);
            Assert(frame.Count == 2 && frame.Antialiased && frame.ShCoeffs == 3, "v1 decoded metadata mismatch");
            AssertNear(frame.Splats[0].PosOpacity.X, 1.25f, 1e-5f, "ply x");
            AssertNear(frame.Splats[0].PosOpacity.W, MathUtil.Sigmoid(2.0f), 1e-5f, "ply alpha");
            AssertNear(frame.Splats[0].ScalePad.X, MathF.Exp(-2.0f), 1e-5f, "ply scale x");
            AssertNear(frame.ShData[0], 0.1f, 1e-5f, "ply sh r0");
            AssertNear(frame.ShData[1], 0.4f, 1e-5f, "ply sh g0");
            AssertNear(frame.ShData[2], 0.7f, 1e-5f, "ply sh b0");
        }

        private static void TestGsseqV2Sog2RoundTrip()
        {
            // Build a valid 2-splat SOG2 payload with SH1 (3 coeffs, 1 codebook entry)
            const int count = 2;
            const int shNCount = 1;
            const byte shBands = 1; // 3 coeffs -> 9 bytes -> rawShStride = ceil(9/4) = 3 uint32 = 12 bytes
            const int rawShStride = 3;
            int total = 48 + 4096 + count * 20 + shNCount * rawShStride * 4;
            byte[] payload = new byte[total];
            var span = payload.AsSpan();
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(0, 4), Sog2Decoder.Magic);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(4, 4), count);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(8, 4), shNCount);
            span[12] = shBands;
            span[13] = 1; // smallest-three quatEncoding
            span[14] = 2; // antialiased flag

            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(16, 4), -1f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(20, 4), -1f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(24, 4), -1f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(28, 4), 1f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(32, 4), 1f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(36, 4), 1f);

            // LUT index 200: scale=0.05, sh0=0.8, shN=0.25, alpha=0.9
            int lutIdx = 200;
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(48 + (lutIdx * 4 + 0) * 4, 4), 0.05f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(48 + (lutIdx * 4 + 1) * 4, 4), 0.8f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(48 + (lutIdx * 4 + 2) * 4, 4), 0.25f);
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(48 + (lutIdx * 4 + 3) * 4, 4), 0.9f);

            int meansOff = 48 + 4096;
            // Splat 0 at q = 65535 -> v = +1 -> pos = exp(1)-1
            BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(meansOff + 0, 2), 65535);
            BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(meansOff + 2, 2), 32768);
            BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(meansOff + 4, 2), 0);
            BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(meansOff + 6, 2), 0); // label 0

            int quatOff = meansOff + count * 8;
            span[quatOff + 0] = 128; span[quatOff + 1] = 128; span[quatOff + 2] = 128; span[quatOff + 3] = 252; // identity

            int scaleOff = quatOff + count * 4;
            span[scaleOff + 0] = (byte)lutIdx; span[scaleOff + 1] = (byte)lutIdx; span[scaleOff + 2] = (byte)lutIdx;

            int sh0Off = scaleOff + count * 4;
            span[sh0Off + 0] = (byte)lutIdx; span[sh0Off + 1] = (byte)lutIdx; span[sh0Off + 2] = (byte)lutIdx; span[sh0Off + 3] = (byte)lutIdx;

            int shNOff = sh0Off + count * 4;
            for (int k = 0; k < 9; k++) span[shNOff + k] = (byte)lutIdx;

            byte[] gseq = WrapGsseq(2, "sog-quantized", 25f, new[] { payload });
            using var ms = new MemoryStream(gseq);
            var manifest = GsseqContainer.ParseFromStream(ms, "test-v2");
            var f0 = manifest.Frames[0];
            var frame = GsseqContainer.DecodeFrame(manifest.Codec, gseq.AsSpan((int)f0.Offset, f0.ByteLength), false);

            Assert(frame.Count == 2 && frame.Antialiased && frame.ShCoeffs == 3, "SOG2 metadata mismatch");
            AssertNear(frame.Splats[0].PosOpacity.X, MathF.E - 1f, 1e-4f, "sog x");
            AssertNear(frame.Splats[0].PosOpacity.Z, -(MathF.E - 1f), 1e-4f, "sog z");
            AssertNear(frame.Splats[0].PosOpacity.W, 0.9f, 1e-5f, "sog alpha");
            AssertNear(frame.Splats[0].ScalePad.X, 0.05f, 1e-5f, "sog scale");
            AssertNear(frame.Splats[0].ColorFlags.X, 0.8f, 1e-5f, "sog r");
            AssertNear(frame.ShData[0], 0.25f, 1e-5f, "sog sh0");
        }

        private static void TestGsseqV4Chunk4dvRoundTrip()
        {
            const int count = 2;
            const int chunkCount = 1;
            const byte shBands = 1; // 3 coeffs -> 9 bytes/point
            int total = 32 + chunkCount * 20 * 4 + count * 16 + count * 9;
            byte[] payload = new byte[total];
            var span = payload.AsSpan();
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(0, 4), Chunk4dvDecoder.Magic);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(4, 4), count);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(8, 4), chunkCount);
            span[12] = shBands;
            span[13] = 2; // antialiased
            span[14] = 20;

            float[] chunk = {
                -2f, 0f, -1f,   2f, 4f, 3f,     // posMin, posMax
                -4f, -4f, -4f,  0f, 0f, 0f,     // scaleMin, scaleMax
                0.1f, 0.2f, 0.3f, 0.9f, 0.8f, 0.7f, // colMin, colMax
                -0.5f, 0.5f                     // shMin, shMax
            };
            for (int i = 0; i < 20; i++)
                BinaryPrimitives.WriteSingleLittleEndian(span.Slice(32 + i * 4, 4), chunk[i]);

            int pkOff = 32 + 80;
            // Splat 0: max X (2047), mid Y (512), min Z (0)
            uint pkPos = (2047u << 21) | (512u << 11) | 0u;
            // Identity quat: k=0, sx=sy=sz=512 (~0)
            uint pkRot = (0u << 30) | (512u << 20) | (512u << 10) | 512u;
            // Max scale (log=0 -> exp=1)
            uint pkScale = (2047u << 21) | (1023u << 11) | 2047u;
            // R=255 (0.9), G=0 (0.2), B=255 (0.7), A=255 (1.0)
            uint pkCol = (255u << 24) | (0u << 16) | (255u << 8) | 255u;

            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(pkOff + 0, 4), pkPos);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(pkOff + 4, 4), pkRot);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(pkOff + 8, 4), pkScale);
            BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(pkOff + 12, 4), pkCol);

            int shOff = pkOff + count * 16;
            span[shOff + 0] = 255; // shMax = 0.5

            byte[] gseq = WrapGsseq(4, "chunk-4dv", 25f, new[] { payload });
            using var ms = new MemoryStream(gseq);
            var manifest = GsseqContainer.ParseFromStream(ms, "test-v4");
            var f0 = manifest.Frames[0];
            var frame = GsseqContainer.DecodeFrame(manifest.Codec, gseq.AsSpan((int)f0.Offset, f0.ByteLength), false);

            Assert(frame.Count == 2 && frame.Antialiased && frame.ShCoeffs == 3, "4DV1 metadata mismatch");
            AssertNear(frame.Splats[0].PosOpacity.X, 2f, 1e-4f, "4dv x");
            AssertNear(frame.Splats[0].PosOpacity.Y, 2f, 1e-2f, "4dv y");
            AssertNear(frame.Splats[0].PosOpacity.Z, -1f, 1e-4f, "4dv z");
            AssertNear(frame.Splats[0].PosOpacity.W, 1f, 1e-4f, "4dv alpha");
            AssertNear(frame.Splats[0].ScalePad.X, 1f, 1e-4f, "4dv scale x");
            AssertNear(frame.Splats[0].ColorFlags.X, 0.9f, 1e-4f, "4dv r");
            AssertNear(frame.Splats[0].ColorFlags.Y, 0.2f, 1e-4f, "4dv g");
            AssertNear(frame.Splats[0].ColorFlags.Z, 0.7f, 1e-4f, "4dv b");
            AssertNear(frame.ShData[0], 0.5f, 1e-4f, "4dv sh0");
        }

        private static void TestShowBlueprintParity(string repoRoot)
        {
            string showPath = Path.Combine(repoRoot, "ar", "content", "stages", "celestial-pavilion", "show.json");
            var model = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(showPath));
            Assert(model.StageId == "celestial-pavilion", "StageId mismatch");
            AssertNear((float)model.Timeline.Duration, 28f, 1e-4f, "duration");
            AssertNear((float)model.Timeline.AwakenAtSec, 6f, 1e-4f, "awakenAtSec");

            // Anchor resolution
            AssertNear((float)ShowBlueprintEvaluator.ResolveAnchorString("awaken+0.5", model.Timeline), 6.5f, 1e-4f, "awaken+0.5");
            AssertNear((float)ShowBlueprintEvaluator.ResolveAnchorString("end-1.5", model.Timeline), 26.5f, 1e-4f, "end-1.5");

            // Presentation line without prologue
            var line = ShowBlueprintEvaluator.BuildPresentationLine(model);
            AssertNear((float)line.Duration, 28f, 1e-4f, "short line duration");
            var cueAt10 = ShowBlueprintEvaluator.SampleCue(line, 10.0);
            AssertNear((float)cueAt10.ActorClipTime, 4.0f, 1e-4f, "clipTime at t=10");
            Assert(!cueAt10.Hold && cueAt10.Act == 1, "act at t=10");

            var cueHold = ShowBlueprintEvaluator.SampleCue(line, 17.0);
            Assert(cueHold.Hold && cueHold.Act == 2, "hold at t=17");

            // With antigravity 18s prologue
            model.OpeningEnabled = true;
            model.OpeningVariant = "antigravity";
            var longLine = ShowBlueprintEvaluator.BuildPresentationLine(model);
            AssertNear((float)longLine.IntroDuration, 18f, 1e-4f, "antigravity intro");
            AssertNear((float)longLine.MainOffsetSec, 12f, 1e-4f, "mainOffsetSec");
            AssertNear((float)longLine.Duration, 40f, 1e-4f, "long duration");
        }

        private static void TestRealHdrDecode(string repoRoot)
        {
            string hdrPath = ResolveAssetPath(repoRoot, "ar/content/stages/celestial-pavilion/premiere/house.hdr", "flagship");
            byte[] bytes = File.ReadAllBytes(hdrPath);
            HdrImage img = HdrReader.Decode(bytes, flipY: true);
            Assert(img.Width > 64 && img.Height > 32, $"Unexpected HDR dimensions: {img.Width}x{img.Height}");
            Assert(img.Rgb.Length == img.Width * img.Height * 3, "HDR RGB buffer length mismatch");
            float maxVal = 0f;
            for (int i = 0; i < img.Rgb.Length; i++)
            {
                Assert(float.IsFinite(img.Rgb[i]) && img.Rgb[i] >= 0f, $"Invalid HDR pixel at {i}");
                if (img.Rgb[i] > maxVal) maxVal = img.Rgb[i];
            }
            Assert(maxVal > 0.01f, "HDR image appears all black");
            Console.WriteLine($"         house.hdr: {img.Width}x{img.Height}, peak={maxVal:F2}");
        }

        private static HandFrame21 MakeSyntheticHand(bool isRight, Float3 palmCenter, Float3 palmNormal, Float3 palmForward,
            float fingerCurl = 0f, float thumbMiddleGap = 0.06f, float thumbIndexGap = 0.06f)
        {
            var j = new Float3[21];
            Float3 wrist = palmCenter - palmForward * 0.05f;
            j[0] = wrist;
            Float3 side = Float3.Cross(palmNormal, palmForward).Normalized();
            if (!isRight) side = new Float3(-side.X, -side.Y, -side.Z);

            // 4 fingers: Index(5), Middle(9), Ring(13), Little(17)
            int[] bases = { 5, 9, 13, 17 };
            float[] lat = { -0.03f, -0.01f, 0.01f, 0.03f };
            for (int f = 0; f < 4; f++)
            {
                int b = bases[f];
                Float3 p0 = palmCenter + side * lat[f] + palmForward * 0.03f;
                Float3 d1 = (palmForward * MathF.Cos(fingerCurl * 0.5f) + palmNormal * MathF.Sin(fingerCurl * 0.5f)).Normalized();
                Float3 d2 = (palmForward * MathF.Cos(fingerCurl) + palmNormal * MathF.Sin(fingerCurl)).Normalized();
                Float3 d3 = (palmForward * MathF.Cos(fingerCurl * 1.4f) + palmNormal * MathF.Sin(fingerCurl * 1.4f)).Normalized();
                j[b] = p0;
                j[b + 1] = p0 + d1 * 0.035f;
                j[b + 2] = j[b + 1] + d2 * 0.025f;
                j[b + 3] = j[b + 2] + d3 * 0.020f;
            }

            // Thumb placed relative to middle/index tips (offset along palmNormal/down so index stays clear for snap)
            j[1] = wrist + side * (-0.025f) + palmForward * 0.02f;
            j[2] = j[1] + side * (-0.02f) + palmForward * 0.02f;
            j[3] = j[2] + palmForward * 0.02f;
            if (thumbMiddleGap < 0.03f) j[8] = j[8] + palmNormal * 0.035f; // index clear above snap contact
            j[4] = j[12] - palmNormal * thumbMiddleGap;
            if (thumbIndexGap < 0.015f) j[4] = j[8] - palmNormal * thumbIndexGap;

            return new HandFrame21
            {
                Tracked = true,
                IsRight = isRight,
                Joints = j,
                PalmCenter = palmCenter,
                PalmNormal = palmNormal.Normalized(),
                PalmForward = palmForward.Normalized()
            };
        }

        private static void TestHandGestureRecognizer()
        {
            var rec = new HandGestureRecognizer();
            var eye = new Float3(0f, 1.55f, -4.2f);
            var fwd = new Float3(0f, 0f, 1f);
            var rightAxis = new Float3(1f, 0f, 0f);
            var empty = default(HandFrame21);

            // 1. Quick Snap (contact 80ms -> release)
            var hContact = MakeSyntheticHand(false, new Float3(-0.15f, 1.40f, -3.75f), new Float3(0, 1, 0), fwd, 0f, thumbMiddleGap: 0.012f);
            var hRelease = MakeSyntheticHand(false, new Float3(-0.15f, 1.40f, -3.75f), new Float3(0, 1, 0), fwd, 0f, thumbMiddleGap: 0.060f);
            rec.Update(hContact, empty, eye, fwd, rightAxis, 1.00, 0.02f);
            rec.Update(hContact, empty, eye, fwd, rightAxis, 1.08, 0.08f);
            var snapRes = rec.Update(hRelease, empty, eye, fwd, rightAxis, 1.12, 0.04f);
            Assert(snapRes.QuickSnapTriggered, "Quick snap failed to trigger");

            // 2. Two-Hand X-Ray Lens Aperture
            rec.Reset();
            var lLens = MakeSyntheticHand(false, new Float3(-0.08f, 1.45f, -3.70f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            var rLens = MakeSyntheticHand(true, new Float3(0.08f, 1.45f, -3.70f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            lLens.Joints[4] = new Float3(-0.01f, 1.38f, -3.70f);
            rLens.Joints[4] = new Float3(0.01f, 1.38f, -3.70f);
            lLens.Joints[8] = new Float3(-0.01f, 1.54f, -3.70f);
            rLens.Joints[8] = new Float3(0.01f, 1.54f, -3.70f);
            lLens.Joints[5] = new Float3(-0.09f, 1.46f, -3.70f);
            rLens.Joints[5] = new Float3(0.09f, 1.46f, -3.70f);
            var lensRes = rec.Update(lLens, rLens, eye, fwd, rightAxis, 2.0, 0.02f);
            Assert(lensRes.TwoHandLensActive && lensRes.LensRadius > 0.06f, "Two-hand X-Ray lens failed");

            // 3. Two-Hand Reality Rip (prime 150ms -> pull apart 0.50m)
            rec.Reset();
            var lPrime = MakeSyntheticHand(false, new Float3(-0.05f, 1.45f, -3.70f), new Float3(1, 0, 0), new Float3(0, 1, 0));
            var rPrime = MakeSyntheticHand(true, new Float3(0.05f, 1.45f, -3.70f), new Float3(-1, 0, 0), new Float3(0, 1, 0));
            rec.Update(lPrime, rPrime, eye, fwd, rightAxis, 3.00, 0.08f);
            rec.Update(lPrime, rPrime, eye, fwd, rightAxis, 3.16, 0.16f);
            var lPull = MakeSyntheticHand(false, new Float3(-0.26f, 1.45f, -3.70f), new Float3(1, 0, 0), new Float3(0, 1, 0));
            var rPull = MakeSyntheticHand(true, new Float3(0.26f, 1.45f, -3.70f), new Float3(-1, 0, 0), new Float3(0, 1, 0));
            var ripRes = rec.Update(lPull, rPull, eye, fwd, rightAxis, 3.35, 0.19f);
            Assert(ripRes.RipTriggered, "Two-hand Reality Rip failed to trigger");

            // 4. Right-Hand Cupped-Claw Telekinesis (200ms dwell -> XZ delta)
            rec.Reset();
            var claw0 = MakeSyntheticHand(true, new Float3(0.15f, 1.38f, -3.70f), new Float3(0, 1, 0), fwd, fingerCurl: 0.85f, thumbMiddleGap: 0.07f);
            var claw1 = MakeSyntheticHand(true, new Float3(0.20f, 1.38f, -3.70f), new Float3(0, 1, 0), fwd, fingerCurl: 0.85f, thumbMiddleGap: 0.07f);
            rec.Update(empty, claw0, eye, fwd, rightAxis, 4.00, 0.12f);
            rec.Update(empty, claw0, eye, fwd, rightAxis, 4.25, 0.25f);
            var tkRes = rec.Update(empty, claw1, eye, fwd, rightAxis, 4.30, 0.05f);
            Assert(tkRes.TelekinesisLocked && tkRes.TelekinesisDeltaXZ.X > 0.05f, "Right-hand claw telekinesis failed");
        }

        private static void TestBareHandGestureSession()
        {
            var session = new BareHandGestureSession();
            var allAllowed = new ShowInteractionsConfig();
            var origPose = new ActorPoseSnapshot(
                new Float3(0.25f, 0f, -0.15f),
                new Float4(0f, 0.258819f, 0f, 0.9659258f),
                1.62f);

            // 1. Two-Hand Lens enter -> exit restores GlobalLensMode back to 0 when manual X-Ray is off
            var lensOn = new HandGestureResult
            {
                TwoHandLensActive = true,
                LensCenter = new Float3(0f, 1.4f, -3.5f),
                LensRadius = 0.14f
            };
            var a1 = session.Evaluate(lensOn, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            Assert(a1.ApplyTwoHandLens && a1.LensModeToApply == 1 && !a1.RestoreLensMode, "Two-hand lens should activate");
            Assert(session.TwoHandLensActive, "Session should record lens active");

            var idle = new HandGestureResult();
            var a2 = session.Evaluate(idle, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            Assert(!a2.ApplyTwoHandLens && a2.RestoreLensMode && a2.RestoredLensMode == 0, "Exiting lens must restore mode to 0");
            Assert(!session.TwoHandLensActive, "Session should clear lens active");

            // 1b. Two-Hand Lens enter -> exit restores manual X-Ray mode (e.g. mode 2) when active on controller
            session.Evaluate(lensOn, allAllowed, inStandby: false, controllerXrayMode: 2, origPose);
            var a3 = session.Evaluate(idle, allAllowed, inStandby: false, controllerXrayMode: 2, origPose);
            Assert(a3.RestoreLensMode && a3.RestoredLensMode == 2, "Exiting lens must restore controller X-Ray mode 2");

            // 2. Joined-Palms enter -> saves original height/pose -> exit accurately restores & clears cache
            var palmsOn = new HandGestureResult
            {
                JoinedPalmsActive = true,
                PalmAnchorPos = new Float3(0.05f, 1.32f, -3.80f)
            };
            var p1 = session.Evaluate(palmsOn, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            Assert(p1.ApplyJoinedPalms && !p1.RestoreActorPose, "Joined palms should activate");
            AssertNear(p1.PalmTargetHeightMeters, 0.15f, 1e-5f, "palm target height");
            Assert(session.HasSavedActorPose, "Original dancer pose should be cached");

            // While held with shrunk actor pose, cache must keep the original stage pose (NOT overwrite with 0.15f)
            var shrunkPose = new ActorPoseSnapshot(new Float3(0.05f, 1.32f, -3.80f), new Float4(0f, 1f, 0f, 0f), 0.15f);
            var p2 = session.Evaluate(palmsOn, allAllowed, inStandby: false, controllerXrayMode: 0, shrunkPose);
            Assert(p2.ApplyJoinedPalms && !p2.RestoreActorPose, "Joined palms steady frame");

            var p3 = session.Evaluate(idle, allAllowed, inStandby: false, controllerXrayMode: 0, shrunkPose);
            Assert(!p3.ApplyJoinedPalms && p3.RestoreActorPose, "Exiting joined palms must restore actor pose");
            AssertNear(p3.RestoredActorPose.TargetHeightMeters, 1.62f, 1e-5f, "restored height");
            AssertNear(p3.RestoredActorPose.Position.X, 0.25f, 1e-5f, "restored pos X");
            AssertNear(p3.RestoredActorPose.Position.Z, -0.15f, 1e-5f, "restored pos Z");
            AssertNear(p3.RestoredActorPose.Rotation.W, 0.9659258f, 1e-5f, "restored rot W");
            Assert(!session.HasSavedActorPose, "Saved pose cache must be cleared after exit");

            // Subsequent idle tick must not re-fire restore
            var p4 = session.Evaluate(idle, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            Assert(!p4.RestoreActorPose && !p4.RestoreLensMode, "No duplicate restore after cleanup");

            // 3. Stage switch / reset while active restores lens and clears cached pose without cross-show leak
            session.Evaluate(lensOn, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            var rLensSwitch = session.Reset(controllerXrayMode: 0, restoreSavedActorPose: false);
            Assert(rLensSwitch.RestoreLensMode && rLensSwitch.RestoredLensMode == 0 && !session.TwoHandLensActive,
                "Reset while lens active must restore lens mode");

            session.Evaluate(palmsOn, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            var rStageSwitch = session.Reset(controllerXrayMode: 0, restoreSavedActorPose: false);
            Assert(!rStageSwitch.RestoreActorPose && !session.HasSavedActorPose && !session.JoinedPalmsActive,
                "Show-switch reset must drop saved pose cache without re-applying old show pose");

            // Same-show reset (e.g. ReturnToStandby / SwitchStageOnly) restores saved pose and clears cache
            session.Evaluate(palmsOn, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            var rSameShow = session.Reset(controllerXrayMode: 0, restoreSavedActorPose: true);
            Assert(rSameShow.RestoreActorPose && MathF.Abs(rSameShow.RestoredActorPose.TargetHeightMeters - 1.62f) < 1e-5f,
                "Same-show reset must restore dancer pose");
            Assert(!session.HasSavedActorPose, "Cache must be empty after reset");

            // 4. ShowInteractionsConfig permissions block disallowed bare-hand gestures
            var allBlocked = new ShowInteractionsConfig
            {
                AllowXrayLens = false,
                AllowPalmMode = false,
                AllowWaveRipple = false,
                AllowTelekinesis = false
            };
            var allActiveRaw = new HandGestureResult
            {
                TwoHandLensActive = true,
                LensCenter = new Float3(0f, 1.4f, -3.5f),
                LensRadius = 0.14f,
                JoinedPalmsActive = true,
                PalmAnchorPos = new Float3(0f, 1.3f, -3.7f),
                WaveRippleTriggered = true,
                WaveRipplePos = new Float3(0.3f, 0f, -0.5f),
                TelekinesisLocked = true,
                TelekinesisDeltaXZ = new Float3(0.1f, 0f, 0.2f),
                TelekinesisDeltaYawRad = 0.15f
            };
            var blockedRes = session.Evaluate(allActiveRaw, allBlocked, inStandby: false, controllerXrayMode: 0, origPose);
            Assert(!blockedRes.ApplyTwoHandLens && !blockedRes.FilteredGestures.TwoHandLensActive, "AllowXrayLens=false must block lens");
            Assert(!blockedRes.ApplyJoinedPalms && !blockedRes.FilteredGestures.JoinedPalmsActive, "AllowPalmMode=false must block palm mode");
            Assert(!blockedRes.TriggerWaveRipple && !blockedRes.FilteredGestures.WaveRippleTriggered, "AllowWaveRipple=false must block wave ripple");
            Assert(!blockedRes.ApplyTelekinesis && !blockedRes.FilteredGestures.TelekinesisLocked, "AllowTelekinesis=false must block telekinesis");

            // 4b. If permissions become false mid-gesture, active lens & palm mode cleanly exit and restore
            session.Evaluate(allActiveRaw, allAllowed, inStandby: false, controllerXrayMode: 0, origPose);
            var revRes = session.Evaluate(allActiveRaw, allBlocked, inStandby: false, controllerXrayMode: 0, shrunkPose);
            Assert(revRes.RestoreLensMode && revRes.RestoredLensMode == 0, "Revoking AllowXrayLens mid-gesture must restore lens");
            Assert(revRes.RestoreActorPose && MathF.Abs(revRes.RestoredActorPose.TargetHeightMeters - 1.62f) < 1e-5f,
                "Revoking AllowPalmMode mid-gesture must restore dancer pose");
        }

        private static void TestPlanarReflectionMath()
        {
            // 1. Viewer below or on water plane skips reflection
            Assert(!PlanarReflectionMath.ComputeHorizontalPlaneMirrorPose(
                new Float3(0f, -0.5f, -4f), new Float3(0f, 0f, 1f), new Float3(0f, 1f, 0f),
                waterPlaneY: -0.5f, out _, out _, out _), "Viewer at water plane must skip reflection");

            // 2. Arbitrary pitched + rolled VR head pose reflects into a proper right-handed orthonormal frame
            float wy = -0.35f;
            Float3 camPos = new Float3(0.4f, 1.55f, -4.2f);
            Float3 camFwd = new Float3(0.18f, -0.25f, 0.95f).Normalized();
            Float3 approxUp = new Float3(0.15f, 0.96f, 0.22f).Normalized();
            Float3 camRight = Float3.Cross(approxUp, camFwd).Normalized();
            Float3 camUp = Float3.Cross(camFwd, camRight).Normalized();

            bool ok = PlanarReflectionMath.ComputeHorizontalPlaneMirrorPose(
                camPos, camFwd, camUp, wy, out Float3 rPos, out Float3 rFwd, out Float3 rUp);
            Assert(ok, "Mirror pose should succeed above water plane");
            AssertNear(rPos.X, camPos.X, 1e-5f, "reflPos.X");
            AssertNear(rPos.Y, 2f * wy - camPos.Y, 1e-5f, "reflPos.Y");
            AssertNear(rPos.Z, camPos.Z, 1e-5f, "reflPos.Z");
            AssertNear(Float3.Dot(rFwd, rUp), 0f, 1e-5f, "reflFwd ortho reflUp");

            // 3. Collinearity invariant: ray from reflPos through water point P hits dancer head Q at identical direction
            Float3 dancerHead = new Float3(0f, 1.6f, 0f);
            float tHit = (wy - rPos.Y) / (dancerHead.Y - rPos.Y);
            Float3 waterHit = rPos + (dancerHead - rPos) * tHit;
            AssertNear(waterHit.Y, wy, 1e-5f, "water hit Y");
            Float3 dirToWater = (waterHit - rPos).Normalized();
            Float3 dirToHead = (dancerHead - rPos).Normalized();
            AssertNear(Float3.Dot(dirToWater, dirToHead), 1f, 1e-5f, "water point and reflected head must project identically");
            Assert(Float3.Dot(dancerHead - rPos, rUp) > Float3.Dot(new Float3(0f, wy, 0f) - rPos, rUp),
                "Dancer head must lie above feet along reflUp (no vertical inversion)");

            // 4. Asymmetric stereo projection FOV/aspect extraction covers canted VR lenses
            bool stereoOk = PlanarReflectionMath.ComputeStereoCoveringFovAspect(
                leftM00: 0.92f, leftM02: -0.08f, leftM11: 0.96f, leftM12: 0.03f,
                rightM00: 0.92f, rightM02: 0.08f, rightM11: 0.96f, rightM12: 0.03f,
                out float fovDeg, out float aspect);
            Assert(stereoOk && fovDeg > 90f && fovDeg <= 120f && aspect > 0.9f && aspect < 2.0f,
                $"Unexpected stereo covering frustum: fov={fovDeg}, aspect={aspect}");
        }

        private static void TestRealOggOpusDecode(string repoRoot)
        {
            string mainOgg = Path.Combine(repoRoot, "ar", "content", "stages", "celestial-pavilion", "audio", "main.ogg");
            string phraseOgg = Path.Combine(repoRoot, "ar", "content", "stages", "celestial-pavilion", "audio", "phrase-01.ogg");
            Assert(File.Exists(mainOgg), "Missing " + mainOgg);
            Assert(File.Exists(phraseOgg), "Missing " + phraseOgg);

            byte[] mainBytes = File.ReadAllBytes(mainOgg);
            Assert(OggOpusDecoder.IsOggOpus(mainBytes), "main.ogg not recognized as Ogg Opus");
            var mainPcm = OggOpusDecoder.Decode(mainBytes);
            Assert(mainPcm.SampleRate == 48000 && mainPcm.Channels >= 1, "Unexpected main.ogg PCM format");
            Assert(mainPcm.DurationSec > 10.0, $"Expected main.ogg duration > 10s, got {mainPcm.DurationSec:F2}s");
            double sumSq = 0.0;
            for (int i = 0; i < mainPcm.Samples.Length; i++) sumSq += mainPcm.Samples[i] * mainPcm.Samples[i];
            double rms = Math.Sqrt(sumSq / Math.Max(1, mainPcm.Samples.Length));
            Assert(rms > 0.01, $"main.ogg RMS too low (silent decode?): {rms}");

            byte[] phraseBytes = File.ReadAllBytes(phraseOgg);
            var phrasePcm = OggOpusDecoder.Decode(phraseBytes);
            Assert(phrasePcm.DurationSec > 0.35, $"Expected phrase-01.ogg duration > 0.35s, got {phrasePcm.DurationSec:F2}s");

            // Also verify procedural SFX synthesizers produce finite, non-silent stereo buffers
            var chime = OggOpusDecoder.SynthesizeGlassChime();
            var snap = OggOpusDecoder.SynthesizeSnapImpact(true);
            var press = OggOpusDecoder.SynthesizeConsolePress(true);
            var bell = OggOpusDecoder.SynthesizeShieldBell();
            Assert(chime.DurationSec > 0.8 && snap.DurationSec > 0.6 && press.DurationSec > 0.4 && bell.DurationSec > 0.5,
                "Procedural SFX duration mismatch");
            Console.WriteLine($"         main.ogg: {mainPcm.DurationSec:F2}s ({mainPcm.Channels}ch, RMS={rms:F3}), phrase-01.ogg: {phrasePcm.DurationSec:F2}s");
        }

        private static void TestActionCuesAndCouplings()
        {
            var bp = new ShowBlueprintModel { StageId = "abyssal-aurora" };
            bp.ActionCues.AddRange(ActionCuesEvaluator.DefaultId01Cues());
            var line = ShowBlueprintEvaluator.BuildPresentationLine(bp);

            // 1. Lift cue at clipTime=0.75 + observatory held during 1-beat window
            var stLift = ActionCuesEvaluator.Evaluate(line, bp.ActionCues, showTime: 6.75, actorClipTime: 0.75);
            Assert(stLift.LiftWeight > 0.9f && stLift.ObservatoryAlignMix > 0.99f && stLift.ObservatoryHeld,
                "lift cue & cyber-observatory hold mismatch");

            // 2. Sleeve cue at clipTime=2.35
            var stSleeve = ActionCuesEvaluator.Evaluate(line, bp.ActionCues, showTime: 8.35, actorClipTime: 2.35);
            Assert(stSleeve.SleeveWeight > 0.8f, "sleeve cue mismatch");

            // 3. abyssal-aurora tideAt freezes during [16, 18] and fires ring pulse at release + 0.94s (t = 18.94)
            var stFreeze = ActionCuesEvaluator.Evaluate(line, bp.ActionCues, showTime: 17.2, actorClipTime: 9.99);
            AssertNear((float)stFreeze.TideFlowTime, 16.0f, 1e-4f, "tideAt frozen at FreezeAtSec");
            AssertNear(stFreeze.TideRingPulse, 0f, 1e-4f, "tideRingPulse during freeze");

            var stPulse = ActionCuesEvaluator.Evaluate(line, bp.ActionCues, showTime: 18.94, actorClipTime: 0.94);
            Assert(stPulse.TideRingPulse > 0.95f, $"Expected peak TideRingPulse at t=18.94, got {stPulse.TideRingPulse}");
        }

        private static void TestOpeningChoreography()
        {
            // 1. Standby plaque blocks stage & actor, dissolves over 0.75s after ignite
            var bp = new ShowBlueprintModel { Title = "水月引", EntryMode = "statue-awaken", OpeningEnabled = false };
            var line = ShowBlueprintEvaluator.BuildPresentationLine(bp);
            var sb = OpeningChoreography.Evaluate(line, bp, standby: true, sincePlaqueIgniteSec: -1, showTime: 0);
            Assert(sb.PlaqueVisible && sb.PlaqueOpacity > 0.99f && sb.ActorOpacity < 0.01f, "standby state");
            var dis = OpeningChoreography.Evaluate(line, bp, standby: false, sincePlaqueIgniteSec: 0.375, showTime: 0.375);
            Assert(dis.PlaqueVisible && dis.PlaqueDissolve > 0.45f && dis.JadeSignOpacity > 0.4f && dis.AllowStarCore, "statue-awaken jade sign");

            // 2. 20s default prologue (tunnel -> book -> card -> title -> stage)
            var bp20 = new ShowBlueprintModel { OpeningEnabled = true, OpeningVariant = "default", EntryMode = "statue-awaken" };
            var line20 = ShowBlueprintEvaluator.BuildPresentationLine(bp20);
            AssertNear((float)line20.IntroDuration, 20f, 0.01f, "20s prologue");
            var tTun = OpeningChoreography.Evaluate(line20, bp20, false, 99, 3.0);
            Assert(tTun.TunnelAlpha > 0.8f && !tTun.AllowStarCore && tTun.IsPrologueSkippable, "20s tunnel phase");
            var tCard = OpeningChoreography.Evaluate(line20, bp20, false, 99, 13.5);
            Assert(tCard.BookAlpha > 0.8f && tCard.CanTurnCard, "20s interactive card phase");
            var tTitle = OpeningChoreography.Evaluate(line20, bp20, false, 99, 17.0);
            Assert(tTitle.TitleAlpha > 0.8f, "20s title phase");

            // 3. 18s antigravity prologue (no book)
            var bp18 = new ShowBlueprintModel { OpeningEnabled = true, OpeningVariant = "antigravity" };
            var line18 = ShowBlueprintEvaluator.BuildPresentationLine(bp18);
            AssertNear((float)line18.IntroDuration, 18f, 0.01f, "18s antigravity prologue");
            var ag = OpeningChoreography.Evaluate(line18, bp18, false, 99, 14.0);
            Assert(ag.BookAlpha == 0f && ag.TitleAlpha > 0.8f, "18s antigravity no book + title");

            // 4. blackout-drop, spotlight-reveal, wormhole-arrive, theatre-lights, first-light
            var bpBd = new ShowBlueprintModel { EntryMode = "blackout-drop" };
            var lBd = ShowBlueprintEvaluator.BuildPresentationLine(bpBd);
            var bdDark = OpeningChoreography.Evaluate(lBd, bpBd, false, 99, lBd.TransitionSec + 0.2);
            Assert(bdDark.LightingGain < 0.05f && !bdDark.AllowStarCore, "blackout-drop dark window");

            var bpSp = new ShowBlueprintModel { EntryMode = "spotlight-reveal" };
            var lSp = ShowBlueprintEvaluator.BuildPresentationLine(bpSp);
            var spBeam = OpeningChoreography.Evaluate(lSp, bpSp, false, 99, lSp.AwakenAtSec - 0.5);
            Assert(spBeam.SpotlightBoost > 1.5f && !spBeam.AllowStarCore, "spotlight-reveal beam boost");

            var bpWh = new ShowBlueprintModel { EntryMode = "wormhole-arrive" };
            var lWh = ShowBlueprintEvaluator.BuildPresentationLine(bpWh);
            var whMid = OpeningChoreography.Evaluate(lWh, bpWh, false, 99, 2.0);
            Assert(whMid.TunnelAlpha > 0.8f && !whMid.AllowStarCore, "wormhole-arrive express tunnel");

            var bpTl = new ShowBlueprintModel { EntryMode = "theatre-lights" };
            var lTl = ShowBlueprintEvaluator.BuildPresentationLine(bpTl);
            var tlBefore = OpeningChoreography.Evaluate(lTl, bpTl, false, 99, lTl.AwakenAtSec - 0.5);
            var tlSpot = OpeningChoreography.Evaluate(lTl, bpTl, false, 99, lTl.AwakenAtSec + 0.8);
            Assert(tlBefore.ActorOpacity == 0f && tlSpot.ActorOpacity == 1f && tlSpot.OverheadShaft && !tlSpot.AllowTwilightSky, "theatre-lights");

            var bpFl = new ShowBlueprintModel { EntryMode = "first-light" };
            var lFl = ShowBlueprintEvaluator.BuildPresentationLine(bpFl);
            var flDawn = OpeningChoreography.Evaluate(lFl, bpFl, false, 99, lFl.AwakenAtSec + 1.0);
            Assert(flDawn.LightingGain > 0.3f && !flDawn.AllowTwilightSky && !flDawn.AllowStarCore, "first-light");
        }

        private static void TestRealActorCatalog(string repoRoot)
        {
            string path = Path.Combine(repoRoot, "ar", "content", "catalog.json");
            Assert(File.Exists(path), "Missing " + path);
            var map = ActorCatalog.ParseJson(File.ReadAllText(path));
            Assert(map.TryGetValue("id01", out var id01), "id01 missing from catalog.json");
            AssertNear(id01.PerformanceCenter.X, 0.23f, 0.001f, "id01 performanceCenter.X");
            var cast = new ShowCastEntry { Position = new Float3(0f, 0f, 0f), Yaw = 0f, Height = 1.6f };
            var (posU, yawDeg, h) = ActorCatalog.ResolveActorUnityTransform(cast, id01);
            AssertNear(posU.X, 0.23f, 0.001f, "resolved Unity X");
            AssertNear(posU.Z, 0f, 0.001f, "resolved Unity Z");
            AssertNear(yawDeg, 0f, 0.001f, "resolved Unity yaw");
            AssertNear(h, 1.6f, 0.001f, "resolved height");
            Console.WriteLine($"         catalog.json: id01 performanceCenter=({id01.PerformanceCenter.X:F2},{id01.PerformanceCenter.Y:F2},{id01.PerformanceCenter.Z:F2})");
        }

        private static void TestRealObjectCatalog(string repoRoot)
        {
            string catPath = Path.Combine(repoRoot, "ar", "content", "objects", "catalog.json");
            var catalog = ObjectCatalogParser.Parse(File.ReadAllText(catPath));
            Assert(catalog.Count >= 5, $"Expected >=5 props in catalog, got {catalog.Count}");
            Assert(catalog.ContainsKey("yes_hand") && catalog.ContainsKey("shiba") && catalog.ContainsKey("squirtle"),
                "Missing expected props in catalog");
            Assert(catalog["shiba"].Scale > 0.05f && catalog["shiba"].PlyRelPath.EndsWith(".ply"), "Invalid shiba metadata");
            Console.WriteLine($"         catalog.json: {catalog.Count} static 3DGS props parsed");
        }

        private static void TestNeonArenaWidgetsAndEffects(string repoRoot)
        {
            string neonPath = Path.Combine(repoRoot, "ar", "content", "stages", "neon-arena", "show.json");
            var model = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(neonPath));
            Assert(model.StageId == "neon-arena", "Expected neon-arena stage");
            Assert(model.Widgets.Count >= 3, $"Expected >=3 neon-arena widgets, got {model.Widgets.Count}");
            Assert(model.Effects.Count >= 3, $"Expected derived effects, got {model.Effects.Count}");
            Assert(model.Interactions.AllowXrayLens && model.Interactions.AllowIgnite, "Interactions defaults invalid");
            Console.WriteLine($"         neon-arena: {model.Widgets.Count} widgets, {model.Effects.Count} effects");
        }

        private static void TestCalibrationMatrix()
        {
            // Z-up id01 style calibration: sourceUp=(0,0,1), sourceRight=(-1,0,0), sourceFront=(0,1,0)
            var cal = new ActorCalibration
            {
                SourceRight = new Float3(-1f, 0f, 0f),
                SourceUp = new Float3(0f, 0f, 1f),
                SourceFront = new Float3(0f, 1f, 0f),
                Pivot = new Float3(0.25f, -0.2f, 0.05f),
                ReferenceHeight = 1.4f
            };
            Mat4 m = cal.BuildSourceToUnityActorMatrix(1.6f);
            Float3 foot = m.MultiplyPoint(cal.Pivot);
            AssertNear(foot.X, 0f, 1e-5f, "pivot x");
            AssertNear(foot.Y, 0f, 1e-5f, "pivot y");
            AssertNear(foot.Z, 0f, 1e-5f, "pivot z");

            Float3 head = m.MultiplyPoint(cal.Pivot + cal.SourceUp * cal.ReferenceHeight);
            AssertNear(head.Y, 1.6f, 1e-4f, "head height");
        }

        private static void TestAudioPcmDecoder()
        {
            byte[] pcm = new byte[8];
            BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(0, 2), short.MinValue);
            BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(2, 2), 0);
            BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(4, 2), 16384);
            BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(6, 2), short.MaxValue);
            float[] samples = AudioPcmDecoder.DecodeInt16LeToFloat(pcm);
            Assert(samples.Length == 4, "Expected 4 samples");
            AssertNear(samples[0], -1f, 1e-6f, "min int16");
            AssertNear(samples[1], 0f, 1e-6f, "zero int16");
            AssertNear(samples[2], 0.5f, 1e-6f, "half int16");
            AssertNear(samples[3], 32767f / 32768f, 1e-6f, "max int16");
        }

        private static void TestRadixSortMultiChunk()
        {
            // 70,000 elements -> 274 blocks (> 256), exercising multi-chunk CSRadixScanBlocks!
            const int n = 70000;
            var rng = new Random(1337);
            var depths = new float[n];
            var keys = new uint[n];
            var vals = new uint[n];
            for (int i = 0; i < n; i++)
            {
                depths[i] = (i % 50 == 0) ? 2.5f : (0.02f + (float)rng.NextDouble() * 120f);
                keys[i] = RadixSortReference.EncodeBackToFrontDepthKey(depths[i]);
                vals[i] = (uint)i;
            }

            RadixSortReference.Sort4Pass8Bit(keys, vals, n);

            var seen = new bool[n];
            for (int i = 0; i < n; i++)
            {
                uint idx = vals[i];
                Assert(idx < (uint)n && !seen[idx], $"Duplicate or OOB index at {i}: {idx}");
                seen[idx] = true;
                if (i > 0)
                {
                    Assert(depths[vals[i - 1]] >= depths[idx],
                        $"Back-to-front order violated at {i}: {depths[vals[i - 1]]} < {depths[idx]}");
                }
            }
        }

        private static int DumpFrameForParity(string path, int frameIdx)
        {
            DecodedGaussianFrame frame;
            string codec;
            int totalFrames = 1;
            if (path.EndsWith(".ply", StringComparison.OrdinalIgnoreCase))
            {
                codec = "ply";
                frame = PlyDecoder.Decode(File.ReadAllBytes(path), computeCalibration: true);
            }
            else
            {
                using var fs = File.OpenRead(path);
                var manifest = GsseqContainer.ParseFromStream(fs, Path.GetFileNameWithoutExtension(path));
                codec = manifest.Codec;
                totalFrames = manifest.Frames.Length;
                var entry = manifest.Frames[Math.Clamp(frameIdx, 0, totalFrames - 1)];
                byte[] payload = new byte[entry.ByteLength];
                fs.Position = entry.Offset;
                int read = 0;
                while (read < payload.Length)
                {
                    int r = fs.Read(payload, read, payload.Length - read);
                    if (r <= 0) throw new EndOfStreamException();
                    read += r;
                }
                frame = GsseqContainer.DecodeFrame(manifest.Codec, payload, computeCalibration: true);
            }

            int[] sampleIndices = { 0, Math.Min(1, frame.Count - 1), frame.Count / 3, frame.Count / 2, frame.Count - 1 };
            var samples = new JArray();
            foreach (int idx in sampleIndices)
            {
                var s = frame.Splats[idx];
                var shSample = new JArray();
                if (frame.ShCoeffs > 0)
                {
                    int b = idx * frame.ShCoeffs * 3;
                    for (int k = 0; k < Math.Min(9, frame.ShCoeffs * 3); k++)
                        shSample.Add(frame.ShData[b + k]);
                }
                samples.Add(new JObject
                {
                    ["i"] = idx,
                    ["pos"] = new JArray(s.PosOpacity.X, s.PosOpacity.Y, s.PosOpacity.Z),
                    ["alpha"] = s.PosOpacity.W,
                    ["rot"] = new JArray(s.Rotation.X, s.Rotation.Y, s.Rotation.Z, s.Rotation.W),
                    ["scale"] = new JArray(s.ScalePad.X, s.ScalePad.Y, s.ScalePad.Z),
                    ["col"] = new JArray(s.ColorFlags.X, s.ColorFlags.Y, s.ColorFlags.Z),
                    ["sh"] = shSample
                });
            }

            int visibleCount = 0;
            for (int i = 0; i < frame.Count; i++)
                if (frame.Splats[i].PosOpacity.W >= MathUtil.MinVisibleAlpha) visibleCount++;

            var output = new JObject
            {
                ["codec"] = codec,
                ["totalFrames"] = totalFrames,
                ["count"] = frame.Count,
                ["visibleCount"] = visibleCount,
                ["shCoeffs"] = frame.ShCoeffs,
                ["antialiased"] = frame.Antialiased,
                ["samples"] = samples
            };
            Console.WriteLine(output.ToString(Newtonsoft.Json.Formatting.None));
            frame.Dispose();
            return 0;
        }

        private static int DumpShowForParity(string path)
        {
            var model = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(path));
            var line = ShowBlueprintEvaluator.BuildPresentationLine(model);
            double[] times = { 0.0, 3.0, line.AwakenAtSec, line.PetalAtSec, line.FreezeAtSec + 0.5, line.ReleaseAtSec + 1.0, line.DissolveAtSec + 0.5 };
            var cues = new JArray();
            foreach (double t in times)
            {
                var c = ShowBlueprintEvaluator.SampleCue(line, t);
                cues.Add(new JObject
                {
                    ["t"] = t,
                    ["clip"] = c.ActorClipTime,
                    ["fx"] = c.ActorFx,
                    ["act"] = c.Act,
                    ["hold"] = c.Hold,
                    ["light"] = ShowBlueprintEvaluator.EvaluateCurve(model.LightIntensityCurve, t),
                    ["density"] = ShowBlueprintEvaluator.EvaluateCurve(model.ParticleDensityCurve, t)
                });
            }
            var output = new JObject
            {
                ["stageId"] = model.StageId,
                ["duration"] = line.Duration,
                ["introDuration"] = line.IntroDuration,
                ["mainOffsetSec"] = line.MainOffsetSec,
                ["awakenAtSec"] = line.AwakenAtSec,
                ["cues"] = cues
            };
            Console.WriteLine(output.ToString(Newtonsoft.Json.Formatting.None));
            return 0;
        }

        private static void TestSequenceStreamerLocal()
        {
            byte[] f0 = BuildSyntheticPly(antialiased: false);
            byte[] f1 = BuildSyntheticPly(antialiased: true);
            byte[] gseq = WrapGsseq(1, "ply", 25f, new[] { f0, f1, f0 });
            string tmp = Path.Combine(Path.GetTempPath(), $"lumina-test-{Guid.NewGuid():N}.gsseq");
            try
            {
                File.WriteAllBytes(tmp, gseq);
                GsseqManifest manifest;
                using (var fs = File.OpenRead(tmp))
                    manifest = GsseqContainer.ParseFromStream(fs, "tmp");

                using var streamer = new Lumina.Playback.SequenceStreamer(manifest, tmp, prefetchAhead: 3);
                var decoded0 = streamer.LoadFrameImmediateAsync(0).GetAwaiter().GetResult();
                var decoded1 = streamer.LoadFrameImmediateAsync(1).GetAwaiter().GetResult();
                Assert(decoded0.Count == 2 && !decoded0.Antialiased, "Frame 0 mismatch");
                Assert(decoded1.Count == 2 && decoded1.Antialiased, "Frame 1 mismatch");
                Assert(streamer.Calibration != null, "Streamer should populate calibration");
            }
            finally
            {
                if (File.Exists(tmp)) File.Delete(tmp);
            }
        }

        private static void TestLanClientIfRunning()
        {
            using var client = new Lumina.Playback.LuminaLanClient("http://127.0.0.1:8765");
            try
            {
                var (defId, shows) = client.ListShowsAsync().GetAwaiter().GetResult();
                Assert(shows.Count > 0, "Expected at least 1 show from live serve.py");
                var bp = client.GetShowBlueprintAsync(defId).GetAwaiter().GetResult();
                Assert(!string.IsNullOrEmpty(bp.StageId), "Blueprint missing StageId");
                Console.WriteLine($"         live serve.py :8765 -> default='{defId}' ({shows.Count} shows, stage='{bp.StageId}')");
            }
            catch (Exception ex) when (ex.Message.Contains("refused", StringComparison.OrdinalIgnoreCase) ||
                                       ex.Message.Contains("actively refused", StringComparison.OrdinalIgnoreCase) ||
                                       ex is System.Net.Http.HttpRequestException)
            {
                Console.WriteLine("         serve.py :8765 not reachable (skipped live LAN check)");
            }
        }

        private static void TestMalformedInputsRejected()
        {
            bool threw = false;
            try { GsseqContainer.ParseHeader(new byte[16], 16); }
            catch (InvalidDataException) { threw = true; }
            Assert(threw, "Invalid GSSEQ magic must throw InvalidDataException");

            threw = false;
            try { PlyDecoder.ParseHeader(Encoding.ASCII.GetBytes("not a ply")); }
            catch (InvalidDataException) { threw = true; }
            Assert(threw, "Invalid PLY must throw InvalidDataException");
        }

        private static byte[] BuildSyntheticPly(bool antialiased)
        {
            var sb = new StringBuilder();
            sb.Append("ply\nformat binary_little_endian 1.0\n");
            if (antialiased) sb.Append("comment antialiased 1\n");
            sb.Append("element vertex 2\n");
            string[] props = {
                "x","y","z","f_dc_0","f_dc_1","f_dc_2",
                "f_rest_0","f_rest_1","f_rest_2","f_rest_3","f_rest_4","f_rest_5","f_rest_6","f_rest_7","f_rest_8",
                "opacity","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3"
            };
            foreach (var p in props) sb.Append($"property float {p}\n");
            sb.Append("end_header\n");
            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            int stride = props.Length * 4;
            byte[] buf = new byte[headerBytes.Length + stride * 2];
            Buffer.BlockCopy(headerBytes, 0, buf, 0, headerBytes.Length);

            float[] v0 = {
                1.25f, 0.5f, -0.75f,  0f, 0f, 0f,
                0.1f, 0.2f, 0.3f,  0.4f, 0.5f, 0.6f,  0.7f, 0.8f, 0.9f,
                2.0f,  -2.0f, -2.0f, -2.0f,  1f, 0f, 0f, 0f
            };
            float[] v1 = {
                1.0f, 1.5f, -0.5f,  0f, 0f, 0f,
                0f, 0f, 0f,  0f, 0f, 0f,  0f, 0f, 0f,
                2.0f,  -2.0f, -2.0f, -2.0f,  1f, 0f, 0f, 0f
            };
            for (int i = 0; i < v0.Length; i++)
            {
                BinaryPrimitives.WriteSingleLittleEndian(buf.AsSpan(headerBytes.Length + i * 4, 4), v0[i]);
                BinaryPrimitives.WriteSingleLittleEndian(buf.AsSpan(headerBytes.Length + stride + i * 4, 4), v1[i]);
            }
            return buf;
        }

        private static byte[] WrapGsseq(int version, string codec, float fps, byte[][] frames)
        {
            // Two-pass header padding to 8-byte alignment
            long cursor = 0;
            string BuildJson(long dataStart)
            {
                var arr = new JArray();
                long off = dataStart;
                for (int i = 0; i < frames.Length; i++)
                {
                    arr.Add(new JObject
                    {
                        ["sourceFrame"] = i,
                        ["offset"] = off,
                        ["byteLength"] = frames[i].Length
                    });
                    off += frames[i].Length;
                }
                return new JObject
                {
                    ["version"] = version,
                    ["codec"] = codec,
                    ["compression"] = "none",
                    ["name"] = "unit-test",
                    ["fps"] = fps,
                    ["frames"] = arr
                }.ToString(Newtonsoft.Json.Formatting.None);
            }

            string j0 = BuildJson(1024);
            int paddedLen = ((Encoding.UTF8.GetByteCount(j0) + 64 + 7) / 8) * 8;
            long start = 8 + paddedLen;
            string j1 = BuildJson(start);
            byte[] jBytes = Encoding.UTF8.GetBytes(j1);
            byte[] hdr = new byte[paddedLen];
            Array.Fill(hdr, (byte)' ');
            Buffer.BlockCopy(jBytes, 0, hdr, 0, jBytes.Length);

            cursor = start;
            foreach (var f in frames) cursor += f.Length;
            byte[] outBuf = new byte[cursor];
            BinaryPrimitives.WriteUInt32LittleEndian(outBuf.AsSpan(0, 4), GsseqContainer.Magic);
            BinaryPrimitives.WriteUInt32LittleEndian(outBuf.AsSpan(4, 4), (uint)paddedLen);
            Buffer.BlockCopy(hdr, 0, outBuf, 8, paddedLen);
            long writeOff = start;
            foreach (var f in frames)
            {
                Buffer.BlockCopy(f, 0, outBuf, (int)writeOff, f.Length);
                writeOff += f.Length;
            }
            return outBuf;
        }

        private static void TestSpatialEnvSixHeroStages(string repoRoot)
        {
            Assert(SpatialEnvStageRegistry.HeroStageIds.Length == 6, "Expected 6 hero SpatialSystemEnv stages");
            foreach (string stageId in SpatialEnvStageRegistry.HeroStageIds)
            {
                Assert(SpatialEnvStageRegistry.IsSpatialEnvStage(stageId), $"Registry missing {stageId}");
                Assert(SpatialEnvStageRegistry.TryGetRig(stageId, out var rig), $"Rig missing {stageId}");
                Assert(rig.IsHero, $"Expected hero flag for {stageId}");

                string glbPath = ResolveAssetPath(repoRoot, $"ar/content/stages/{stageId}/premiere/stage.glb", "flagship");
                Assert(File.Exists(glbPath), $"Missing stage.glb: {glbPath}");
                byte[] glb = File.ReadAllBytes(glbPath);
                var meta = SpatialEnvGlbMetadata.Parse(glb);
                Assert(meta.MaterialsByName.Count >= 8, $"{stageId}: expected >=8 materials, got {meta.MaterialsByName.Count}");
                Assert(meta.NodesByName.Count >= 2, $"{stageId}: expected >=2 nodes with extras, got {meta.NodesByName.Count}");

                bool hasSky = false;
                bool hasWater = false;
                bool hasFlipbook = false;
                int pass1 = 0, pass2 = 0;
                foreach (var kv in meta.MaterialsByName)
                {
                    if (kv.Value.SpatialSky) hasSky = true;
                    if (kv.Value.Water != null) hasWater = true;
                    if (kv.Value.Flipbook != null) hasFlipbook = true;
                    if (kv.Value.TwoPassRole == 1) pass1++;
                    if (kv.Value.TwoPassRole == 2) pass2++;
                }
                Assert(hasSky, $"{stageId}: expected spatialSky material");
                if (stageId == "yangshuo-karst")
                {
                    Assert(hasWater, "yangshuo-karst: expected yangshuo water metadata");
                    Assert(pass1 == 2 && pass2 == 2, $"yangshuo-karst: expected 2 pass1 + 2 pass2 foliage mats, got {pass1}/{pass2}");
                    byte[] patched = SpatialEnvGlbMetadata.PatchGlbForUnityGltfast(glb);
                    Assert(!ReferenceEquals(patched, glb), "yangshuo-karst: expected PatchGlbForUnityGltfast to relocate water normalTexture");
                    var patchedMeta = SpatialEnvGlbMetadata.Parse(patched);
                    Assert(patchedMeta.MaterialsByName.Count == meta.MaterialsByName.Count, "yangshuo-karst: patched GLB material count mismatch");
                }
                else if (stageId == "madagascar-island" || stageId == "coastal-retreat")
                {
                    Assert(hasWater, $"{stageId}: expected box-pano water metadata");
                    byte[] patched = SpatialEnvGlbMetadata.PatchGlbForUnityGltfast(glb);
                    Assert(!ReferenceEquals(patched, glb), $"{stageId}: expected PatchGlbForUnityGltfast to relocate water normalTexture");
                }
                else if (stageId == "seychelles-beach")
                {
                    Assert(hasFlipbook, "seychelles-beach: expected palm shadow flipbook metadata");
                }
            }
        }

        private static void TestAudioSourceStageIdResolution(string repoRoot)
        {
            var expectedAudio = new (string stageId, string audioStageId)[]
            {
                ("yangshuo-karst",     "steppe-horizon"),
                ("xiata-ancient-path", "steppe-horizon"),
                ("heidu-mountain",     "snowfield-sunrise"),
                ("coastal-retreat",    "steppe-horizon"),
                ("madagascar-island",  "steppe-horizon"),
                ("seychelles-beach",   "steppe-horizon"),
                ("celestial-pavilion", "celestial-pavilion"),
                ("dunhuang-grotto",    "dunhuang-grotto")
            };

            foreach (var (stageId, expectedSource) in expectedAudio)
            {
                string showPath = Path.Combine(repoRoot, "ar", "content", "stages", stageId, "show.json");
                Assert(File.Exists(showPath), $"Missing show.json for {stageId}");
                var bp = ShowBlueprintEvaluator.ParseBlueprintJson(File.ReadAllText(showPath, Encoding.UTF8));
                string resolved = ShowBlueprintEvaluator.ResolveStageAudioId(bp.Audio, bp.StageId);
                Assert(resolved == expectedSource, $"{stageId}: expected audio stage '{expectedSource}', got '{resolved}'");

                string oggPath = Path.Combine(repoRoot, "ar", "content", "stages", resolved, "audio", "main.ogg");
                Assert(File.Exists(oggPath), $"Resolved audio file missing on disk: {oggPath}");
            }

            // Explicit mainTrack.stageId overrides sourceStageId
            string customJson = "{\"schemaVersion\":2,\"stage\":\"yangshuo-karst\",\"audio\":{\"sourceStageId\":\"steppe-horizon\",\"mainTrack\":{\"kind\":\"stage\",\"stageId\":\"dunhuang-grotto\"}}}";
            var customBp = ShowBlueprintEvaluator.ParseBlueprintJson(customJson);
            Assert(ShowBlueprintEvaluator.ResolveStageAudioId(customBp.Audio, customBp.StageId) == "dunhuang-grotto",
                "Explicit mainTrack.stageId should override sourceStageId");
        }

        private static void TestOfflineBundleManifestAndDiscovery(string repoRoot)
        {
            // 1. Synthetic manifest parsing + path normalization + traversal guard
            string synthetic = "{\"schemaVersion\":1,\"manifestHash\":\"abc123\",\"defaultShowId\":\"celestial-pavilion\",\"shows\":[{\"id\":\"yangshuo-karst\",\"title\":\"阳朔山水\",\"stageId\":\"yangshuo-karst\",\"isDefault\":false,\"audioSourceStageId\":\"steppe-horizon\"}],\"files\":[{\"path\":\"/ar\\\\xr\\\\review\\\\yangshuo-karst.jpg\",\"bytes\":1234,\"sha256\":\"deadbeef\"}]}";
            var m = LuminaBundleManifest.ParseJson(synthetic);
            Assert(m.Shows.Count == 1 && m.Shows[0].AudioSourceStageId == "steppe-horizon", "Synthetic show parse mismatch");
            Assert(m.ContainsFile("ar/xr/review/yangshuo-karst.jpg"), "Normalized path lookup failed");
            Assert(m.ContainsFile("/ar/xr/review/yangshuo-karst.jpg"), "Leading slash lookup failed");
            Assert(!m.ContainsFile("../secret.txt"), "Path traversal must not match");

            bool threw = false;
            try { LuminaBundleManifest.NormalizeRelPath("ar/../etc/passwd"); }
            catch (ArgumentException) { threw = true; }
            Assert(threw, "NormalizeRelPath must reject '..'");

            // 2. Real synced StreamingAssets/LuminaBundle/bundle-manifest.json (if synced on disk)
            string realManifestPath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "StreamingAssets", "LuminaBundle", "bundle-manifest.json");
            if (File.Exists(realManifestPath))
            {
                var real = LuminaBundleManifest.ParseJson(File.ReadAllText(realManifestPath, Encoding.UTF8));
                Assert(real.Shows.Count == 8, $"Expected 8 flagship shows in real bundle-manifest.json, got {real.Shows.Count}");
                Assert(real.DefaultShowId == "yangshuo-karst", $"Expected defaultShowId='yangshuo-karst', got '{real.DefaultShowId}'");
                Assert(real.ContainsFile(StageActorCasting.LatinSoloBundleRelPath), "Bundle missing LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq");
                Assert(!real.ContainsFile("ar/content/actors/LatinSolo_Cropped_v2.gsseq"), "Old 1061 MiB LatinSolo_Cropped_v2.gsseq must be removed from Wave 3 bundle");
                Assert(real.ContainsFile(StageActorCasting.DunhuangGoldBundleRelPath), "Bundle missing DH_Solo_PCG_gold_SH0_v4.gsseq");
                Assert(real.ContainsFile(StageActorCasting.DunhuangBlueBundleRelPath), "Bundle missing DH_Solo_PCG_blue_SH0_v4.gsseq");
                Assert(!real.ContainsFile("ar/content/id01/model.ftc"), "Old placeholder id01/model.ftc must be removed from bundle");
                Assert(!real.ContainsFile("ar/content/menggu-dance/model.ftc"), "Old placeholder menggu-dance/model.ftc must be removed from bundle");
                Assert(real.ContainsFile("ar/content/objects/display-table.ply"), "Bundle missing display-table.ply");
                Assert(real.ContainsFile("ar/content/stages/steppe-horizon/audio/main.ogg"), "Bundle missing steppe-horizon audio");
                Assert(real.ContainsFile("ar/content/stages/snowfield-sunrise/audio/main.ogg"), "Bundle missing snowfield-sunrise audio");
                Assert(real.ContainsFile("ar/content/stages/dunhuang-grotto/audio/main.ogg"), "Bundle missing dunhuang-grotto audio (shared by basketball-arena)");
                foreach (var s in real.Shows)
                {
                    Assert(real.ContainsFile($"ar/xr/review/{s.StageId}.jpg"), $"Bundle missing cover for {s.StageId}");
                }
            }

            // 3. UDP 18765 LAN discovery beacon parser
            var okBeacon = LanDiscoveryParser.ParseBeaconResponse("192.168.0.100", "{\"service\":\"lumina-director\",\"version\":1,\"port\":8765,\"name\":\"StudioPC\"}");
            Assert(okBeacon.Valid && okBeacon.BaseUrl == "http://192.168.0.100:8765" && okBeacon.Name == "StudioPC", "Valid HTTP beacon parse failed");
            var httpsBeacon = LanDiscoveryParser.ParseBeaconResponse("192.168.0.100", "{\"service\":\"lumina-director\",\"version\":1,\"port\":8443,\"name\":\"StudioTLS\"}");
            Assert(httpsBeacon.Valid && httpsBeacon.BaseUrl == "https://192.168.0.100:8443", "Valid HTTPS beacon parse failed");
            var badBeacon = LanDiscoveryParser.ParseBeaconResponse("192.168.0.100", "{\"service\":\"other\",\"port\":8765}");
            Assert(!badBeacon.Valid, "Foreign service beacon must be rejected");
        }

        private static void TestLobbyEyeHeightAndExitConfirm()
        {
            // Seated XR user (eyeY = 0.81m, exact PICO triage reproduction): posters centered near eye, utility bar well below
            var seated = LobbyLayoutMath.ComputeAdaptiveHeights(0.81f, 0.59f, isXr: true);
            AssertNear(seated.CardY, 0.84f, 0.02f, "seated CardY");
            Assert(seated.UtilityY <= 0.40f, $"Seated UtilityY ({seated.UtilityY:F2}m) must sit well below eyeY=0.81m to prevent accidental Exit click");
            Assert(seated.MarqueeY > seated.CardY + 0.45f, "Seated MarqueeY must sit above poster tops");

            // Standing XR user (eyeY = 1.65m)
            var standing = LobbyLayoutMath.ComputeAdaptiveHeights(1.65f, 0.59f, isXr: true);
            AssertNear(standing.CardY, 1.68f, 0.02f, "standing CardY");
            Assert(standing.UtilityY <= 1.20f && standing.UtilityY >= 0.90f, $"Standing UtilityY unexpected: {standing.UtilityY:F2}");

            // Desktop mode stays on fixed studio framing
            var desktop = LobbyLayoutMath.ComputeAdaptiveHeights(0.50f, 0.59f, isXr: false);
            AssertNear(desktop.CardY, LobbyLayoutMath.DesktopCardY, 1e-4f, "desktop CardY");
            AssertNear(desktop.UtilityY, LobbyLayoutMath.DesktopUtilityY, 1e-4f, "desktop UtilityY");

            // Exit confirmation state machine: 1st click arms, 2nd click within window confirms, timeout resets
            var exitSm = new ExitConfirmStateMachine(confirmWindowSec: 4.0f);
            Assert(!exitSm.IsArmed, "ExitConfirm should start disarmed");
            Assert(!exitSm.OnExitClicked(10.0f), "First click must NOT exit immediately");
            Assert(exitSm.IsArmed, "First click must arm confirmation");
            Assert(!exitSm.Update(12.5f) && exitSm.IsArmed, "Should remain armed inside 4s window");
            Assert(exitSm.Update(14.5f) && !exitSm.IsArmed, "Should auto-disarm after 4s timeout");

            Assert(!exitSm.OnExitClicked(20.0f), "Re-arm click must not exit");
            Assert(exitSm.OnExitClicked(21.2f), "Second click within window must confirm exit");
            Assert(!exitSm.IsArmed, "Confirmed exit must reset armed flag");
        }

        private static void TestAutomationCommandParser()
        {
            Assert(AutomationCommandParser.TryParseAutomationPort(new[] { "LuminaPlayer.exe", "--automation-port", "18765" }, out int p1) && p1 == 18765,
                "CLI --automation-port 18765 parse failed");
            Assert(AutomationCommandParser.TryParseAutomationPort(new[] { "--automation-port=19000" }, out int p2) && p2 == 19000,
                "CLI --automation-port=19000 parse failed");
            Assert(!AutomationCommandParser.TryParseAutomationPort(new[] { "--automation-port", "80" }, out _),
                "Privileged port <1024 must be rejected");
            Assert(!AutomationCommandParser.TryParseAutomationPort(new[] { "-screen-width", "1280" }, out _),
                "Missing --automation-port must return false");

            var q = AutomationCommandParser.ParseQueryString("?path=D%3A%2Fout%2F01.png&format=json");
            Assert(q["path"] == "D:/out/01.png" && q["format"] == "json", "Query string decode failed");

            var req1 = AutomationCommandParser.ParseActionJson("{\"action\":\"open_show\",\"stageId\":\"yangshuo-karst\",\"autoStart\":true}");
            Assert(req1.Action == "open_show" && req1.StageId == "yangshuo-karst" && req1.AutoStart == true, "open_show parse failed");

            var req2 = AutomationCommandParser.ParseActionJson("{\"action\":\"set_camera\",\"yaw\":12.5,\"pitch\":8,\"distance\":4.2,\"pos\":[0,1.5,-4.2],\"lookAt\":[0,1.2,0]}");
            Assert(req2.Action == "set_camera" && req2.YawDeg.HasValue && req2.Position.HasValue && req2.LookAt.HasValue, "set_camera parse failed");
            AssertNear(req2.Position.Value.Z, -4.2f, 1e-4f, "set_camera pos.z");

            var req3 = AutomationCommandParser.ParseActionJson("{\"action\":\"trigger_snap\",\"mode\":\"charged\"}");
            Assert(req3.Action == "trigger_snap" && req3.SnapMode == "charged", "trigger_snap parse failed");

            var req4 = AutomationCommandParser.ParseActionJson("{\"action\":\"load_timed_props_demo\",\"appearSec\":12.0,\"dissolveSec\":19.5}");
            Assert(req4.Action == "load_timed_props_demo" && req4.AppearSec == 12.0 && req4.DissolveSec == 19.5, "load_timed_props_demo parse failed");

            var req5 = AutomationCommandParser.ParseActionJson("{\"action\":\"seek_frame\",\"frame\":143,\"pause\":true}");
            Assert(req5.Action == "seek_frame" && req5.FrameIndex == 143 && req5.Pause == true, "seek_frame parse failed");

            var req6 = AutomationCommandParser.ParseActionJson("{\"action\":\"freeze_swap_at\",\"scanProgress\":0.5}");
            Assert(req6.Action == "freeze_swap_at" && req6.ScanProgress.HasValue && MathF.Abs(req6.ScanProgress.Value - 0.5f) < 1e-4f, "freeze_swap_at parse failed");

            bool threw = false;
            try { AutomationCommandParser.ParseActionJson("{}"); }
            catch (ArgumentException) { threw = true; }
            Assert(threw, "Missing 'action' field must throw ArgumentException");
        }

        private static void TestDisplayTableCalibration()
        {
            ActorCalibration cal = ObjectCatalogParser.CreateDisplayTableCalibration();
            AssertNear(cal.ReferenceHeight, 1f / ObjectCatalogParser.DisplayTableScale, 1e-4f, "table refHeight");
            // Basis vectors must be mutually orthogonal and unit length
            AssertNear(Float3.Dot(cal.SourceRight, cal.SourceUp), 0f, 1e-3f, "right.up");
            AssertNear(Float3.Dot(cal.SourceRight, cal.SourceFront), 0f, 1e-3f, "right.front");
            AssertNear(Float3.Dot(cal.SourceUp, cal.SourceFront), 0f, 1e-3f, "up.front");

            // Web tabletop pivot [1.60495903, -0.54980926, 1.86433374] must transform to local (0, +0.75m, 0)
            Mat4 m = cal.BuildSourceToUnityActorMatrix(1.0f);
            float tx = 1.60495903f, ty = -0.54980926f, tz = 1.86433374f;
            float ux = m.M00 * tx + m.M01 * ty + m.M02 * tz + m.M03;
            float uy = m.M10 * tx + m.M11 * ty + m.M12 * tz + m.M13;
            float uz = m.M20 * tx + m.M21 * ty + m.M22 * tz + m.M23;
            AssertNear(ux, 0f, 1e-3f, "tabletop center X");
            AssertNear(uy, ObjectCatalogParser.DisplayTableTopHeightMeters, 1e-3f, "tabletop height Y");
            AssertNear(uz, 0f, 1e-3f, "tabletop center Z");
        }

        private static void TestGestureGuideAtlas()
        {
            var all = GestureGuideAtlas.BuildAllEightCards(null, canSwapActor: true, inStandby: false);
            Assert(all.Count == 8, $"Expected 8 gesture cards, got {all.Count}");
            Assert(all[0].Key == "snap" && all[0].Row == 0 && all[0].StandbyReady, "Row 0 must be snap (standbyReady)");
            Assert(all[1].Key == "swap" && all[1].Row == 1 && !all[1].StandbyReady, "Row 1 must be swap");
            Assert(all[7].Key == "ignite" && all[7].Row == 7, "Row 7 must be ignite");

            // Standby dims non-standby gestures while keeping snap active
            var standbyCards = GestureGuideAtlas.BuildAllEightCards(null, canSwapActor: true, inStandby: true);
            Assert(standbyCards[0].Enabled && !standbyCards[1].Enabled && !standbyCards[2].Enabled, "Standby gating mismatch");

            // Permission gating disables disallowed gestures cleanly
            var restricted = new ShowInteractionsConfig { AllowActorSwap = false, AllowXrayLens = false, AllowPropGrab = false };
            var resCards = GestureGuideAtlas.BuildAllEightCards(restricted, canSwapActor: true, inStandby: false);
            Assert(!resCards[1].Enabled && !resCards[3].Enabled && !resCards[6].Enabled && resCards[0].Enabled, "Permission filter mismatch");

            // Frame index wrap at 14 FPS over 20 frames
            Assert(GestureGuideAtlas.ComputeFrameIndex(0.0, 0f) == 0, "t=0 frame 0");
            Assert(GestureGuideAtlas.ComputeFrameIndex(1.0 / 14.0 + 1e-4, 0f) == 1, "1/14s frame 1");
            Assert(GestureGuideAtlas.ComputeFrameIndex(20.0 / 14.0 + 1e-4, 0f) == 0, "20/14s wraps to frame 0");

            // Row 0 sits at top of Unity texture (V in [7/8, 1]) with inward 0.006 inset
            var uvTop = GestureGuideAtlas.ComputeCellUvRect(0, 0);
            AssertNear(uvTop.X, 0.006f / 20f, 1e-5f, "row0 col0 uMin");
            AssertNear(uvTop.Y, (7f + 0.006f) / 8f, 1e-5f, "row0 col0 vMin");
            AssertNear(uvTop.Width, (1f - 0.012f) / 20f, 1e-5f, "cell uWidth");
            AssertNear(uvTop.Height, (1f - 0.012f) / 8f, 1e-5f, "cell vHeight");

            var uvBot = GestureGuideAtlas.ComputeCellUvRect(7, 19);
            AssertNear(uvBot.X, (19f + 0.006f) / 20f, 1e-5f, "row7 col19 uMin");
            AssertNear(uvBot.Y, 0.006f / 8f, 1e-5f, "row7 col19 vMin");
        }

        private static void TestSlapSwipeDetector()
        {
            var det = new SlapSwipeDetector();
            var eye = new Float3(0f, 1.55f, 0f);
            var right = new Float3(1f, 0f, 0f);

            // 1. Fast lateral open-hand swipe across 0.22m in 150ms triggers + suppresses wave for 500ms
            bool t0 = det.EvaluateSample(true, new Float3(-0.10f, 1.35f, -0.45f), new Float3(1.1f, 0.1f, 0f), true, eye, right, 1.00, true, out _, out _);
            bool t1 = det.EvaluateSample(true, new Float3(0.02f, 1.35f, -0.45f), new Float3(1.8f, 0.1f, 0f), true, eye, right, 1.07, true, out _, out _);
            bool t2 = det.EvaluateSample(true, new Float3(0.12f, 1.35f, -0.45f), new Float3(1.6f, 0.1f, 0f), true, eye, right, 1.14, true, out int dir, out _);
            Assert(!t0 && !t1 && t2 && dir == 1, "Lateral open-hand swipe must trigger with dir=+1");
            Assert(det.IsWaveSuppressed(true, 1.40), "Wave must be suppressed within 500ms after slap swipe");
            Assert(!det.IsWaveSuppressed(true, 1.70), "Wave suppression must expire after 500ms");

            // 2. Cooldown (1.40s) blocks immediate second swipe
            bool cd0 = det.EvaluateSample(true, new Float3(0.10f, 1.35f, -0.45f), new Float3(-1.8f, 0f, 0f), true, eye, right, 1.80, true, out _, out _);
            bool cd1 = det.EvaluateSample(true, new Float3(-0.15f, 1.35f, -0.45f), new Float3(-1.9f, 0f, 0f), true, eye, right, 1.90, true, out _, out _);
            Assert(!cd0 && !cd1, "Cooldown must reject swipe inside 1.40s window");

            // 3. After cooldown: vertical swipe, closed fist, too-low hand, and allowActorSwap=false must all be rejected
            Assert(!det.EvaluateSample(true, new Float3(0f, 1.30f, -0.45f), new Float3(1.2f, 1.5f, 0f), true, eye, right, 3.00, true, out _, out _), "Vertical motion rejected");
            Assert(!det.EvaluateSample(true, new Float3(0f, 1.35f, -0.45f), new Float3(2.0f, 0f, 0f), false, eye, right, 3.10, true, out _, out _), "Closed hand rejected");
            Assert(!det.EvaluateSample(true, new Float3(0f, 0.80f, -0.45f), new Float3(2.0f, 0f, 0f), true, eye, right, 3.20, true, out _, out _), "Hand >0.55m below eye rejected");
            Assert(!det.EvaluateSample(true, new Float3(-0.1f, 1.35f, -0.45f), new Float3(2.0f, 0f, 0f), true, eye, right, 3.30, false, out _, out _), "allowActorSwap=false rejected");

            // 4. Reverse swipe (-X) after cooldown triggers cleanly with dir=-1
            det.EvaluateSample(true, new Float3(0.15f, 1.35f, -0.45f), new Float3(-1.0f, 0f, 0f), true, eye, right, 3.50, true, out _, out _);
            bool rev = det.EvaluateSample(true, new Float3(-0.08f, 1.35f, -0.45f), new Float3(-1.9f, 0.05f, 0f), true, eye, right, 3.60, true, out int revDir, out _);
            Assert(rev && revDir == -1, "Reverse left swipe after cooldown must trigger dir=-1");
        }

        private static void TestActorSwapStateMachine()
        {
            // 1. Frame sync math: exact 143 -> 143 for equal lengths, safe modulo across mismatched lengths
            Assert(ActorSwapStateMachine.ComputeSyncedTargetFrame(143, 250) == 143, "143 -> 143 exact sync failed");
            Assert(ActorSwapStateMachine.ComputeSyncedTargetFrame(143, 100) == 43, "Cross-frame-count modulo failed");
            Assert(ActorSwapStateMachine.ComputeSyncedTargetFrame(0, 250) == 0, "Frame 0 sync failed");
            Assert(ActorSwapStateMachine.ComputeSyncedTargetFrame(-1, 250) == 249, "Negative frame wrap failed");
            double resumeT = ActorSwapStateMachine.ComputeResumeClipTimeSec(143, 25f);
            Assert((int)Math.Floor(resumeT * 25.0) == 143, $"Resume clip time {resumeT} must map back to exact frame 143");

            // 2. Three-phase PreHold -> DualScan -> PostHold -> Idle (gold -> blue at frame 143)
            var plan = StageActorCasting.ResolveForStage("yangshuo-karst");
            var sm = new ActorSwapStateMachine();
            sm.ConfigureRoster(plan.SwapRoster, plan.PrimarySource);
            Assert(sm.HasSwapRoster && sm.CurrentIndex == 0 && sm.CurrentActorDisplayName == "敦煌 · 金衣", "Initial swap roster mismatch");
            Assert(!sm.CanTrigger(inCinemaLobby: true, inStandby: false, allowActorSwap: true), "Blocked in lobby");
            Assert(!sm.CanTrigger(inCinemaLobby: false, inStandby: true, allowActorSwap: true), "Blocked in standby");
            Assert(!sm.CanTrigger(inCinemaLobby: false, inStandby: false, allowActorSwap: false), "Blocked by interactions flag");

            Assert(sm.TryTriggerSwap(143, false, false, true, out var nextSrc, out int gen1), "Swap trigger failed");
            Assert(StageActorCasting.ResolveCanonicalActorId(nextSrc) == StageActorCasting.DunhuangBlueActorId &&
                   sm.Phase == ActorSwapPhase.PreHold && sm.LockedSourceFrame == 143 && !sm.DualRendererActive,
                "PreHold phase expected at frame 143");
            // Re-entrant trigger during active swap must be rejected
            Assert(!sm.TryTriggerSwap(144, false, false, true, out _, out _), "Re-entrant swap must be rejected");

            // PreHold waits seamlessly if incoming frame 143 is still decoding after PreHoldSec (no blank/flash)
            var waitStep = sm.Update(ActorSwapStateMachine.PreHoldSec + 0.15);
            Assert(!waitStep.EnterDualScan && sm.Phase == ActorSwapPhase.PreHold && !sm.DualRendererActive,
                "PreHold must wait smoothly when incoming is not yet decoded");

            // Stale generation notification must be rejected
            Assert(!sm.NotifyIncomingReady(gen1 - 1, 250, out _), "Stale generation must be rejected");
            Assert(sm.NotifyIncomingReady(gen1, 250, out int resolved143) && resolved143 == 143,
                "Incoming ready must resolve exact frame 143");

            // Next tick enters DualScan immediately since PreHoldSec elapsed
            var enterDual = sm.Update(0.016);
            Assert(enterDual.EnterDualScan && sm.Phase == ActorSwapPhase.DualScan && sm.DualRendererActive && sm.ScanProgress == 0f,
                "Expected transition to DualScan with DualRendererActive=true");

            // Test debug hold at 0.50 (deterministic waist split)
            sm.SetDebugHoldScanProgress(0.50f);
            sm.Update(ActorSwapStateMachine.DualScanSec * 0.75);
            Assert(sm.Phase == ActorSwapPhase.DualScan && sm.DualRendererActive && MathF.Abs(sm.ScanProgress - 0.50f) < 1e-4f,
                $"Expected held scanProgress=0.50, got {sm.ScanProgress}");
            sm.SetDebugHoldScanProgress(null);

            // Finish DualScan -> PromoteIncoming -> PostHold
            var promoteStep = sm.Update(ActorSwapStateMachine.DualScanSec * 0.60);
            Assert(promoteStep.PromoteIncoming && sm.Phase == ActorSwapPhase.PostHold && !sm.DualRendererActive &&
                   sm.CurrentIndex == 1 && sm.CurrentActorDisplayName == "敦煌 · 蓝衣" && sm.LockedTargetFrame == 143,
                "Expected PromoteIncoming -> PostHold with 敦煌 · 蓝衣 locked at 143");

            // PostHold holds briefly, then completes and resumes strictly at frame 143
            sm.Update(ActorSwapStateMachine.PostHoldSec * 0.5);
            Assert(sm.Phase == ActorSwapPhase.PostHold, "Should remain in PostHold mid-window");
            var doneStep = sm.Update(ActorSwapStateMachine.PostHoldSec * 0.6);
            Assert(doneStep.CompletedSwap && doneStep.ResumedFrameIndex == 143 &&
                   sm.Phase == ActorSwapPhase.Idle && sm.CompletedSwapCount == 1,
                "Expected completed swap resuming at frame 143");

            // 3. Round-trip swap back (blue -> gold) at frame 200
            Assert(sm.TryTriggerSwap(200, false, false, true, out var backSrc, out int gen2), "Round-trip swap trigger failed");
            Assert(StageActorCasting.ResolveCanonicalActorId(backSrc) == StageActorCasting.DunhuangGoldActorId, "Round-trip must target gold");
            Assert(sm.NotifyIncomingReady(gen2, 250, out int resolved200) && resolved200 == 200, "Round-trip frame 200 sync failed");
            sm.Update(ActorSwapStateMachine.PreHoldSec + 0.01);
            Assert(sm.Phase == ActorSwapPhase.DualScan, "Round-trip DualScan expected");
            sm.Update(ActorSwapStateMachine.DualScanSec + 0.01);
            Assert(sm.Phase == ActorSwapPhase.PostHold && sm.CurrentIndex == 0, "Round-trip PostHold expected");
            var done2 = sm.Update(ActorSwapStateMachine.PostHoldSec + 0.01);
            Assert(done2.CompletedSwap && done2.ResumedFrameIndex == 200 && sm.CompletedSwapCount == 2 && sm.CurrentActorDisplayName == "敦煌 · 金衣",
                "Round-trip completion back to gold at frame 200 failed");

            // 4. Failure recovery returns cleanly to Idle without corrupting index
            Assert(sm.TryTriggerSwap(50, false, false, true, out _, out int gen3), "Third swap trigger failed");
            Assert(sm.NotifyLoadFailed(gen3) && sm.Phase == ActorSwapPhase.Idle && sm.CurrentIndex == 0,
                "Failure recovery must reset to Idle preserving index");

            // 5. Single-actor Latin stage cannot trigger swap
            var latinPlan = StageActorCasting.ResolveForStage("madagascar-island");
            sm.ConfigureRoster(latinPlan.SwapRoster, latinPlan.PrimarySource);
            Assert(!sm.HasSwapRoster && !sm.CanTrigger(false, false, true), "Single-actor Latin roster must block swap");
            Assert(!sm.TryTriggerSwap(10, false, false, true, out _, out _), "TryTriggerSwap on Latin must return false cleanly");
        }

        private static void TestPropTimelineEvaluator()
        {
            string json = @"{
              ""schemaVersion"": 2,
              ""id"": ""prop-window-test"",
              ""stage"": { ""id"": ""celestial-pavilion"" },
              ""timeline"": { ""duration"": 28, ""awakenAtSec"": 6, ""petalAtSec"": 12, ""freezeAtSec"": 16, ""releaseAtSec"": 18, ""dissolveAtSec"": 26, ""openingDuration"": 10 },
              ""tables"": [
                { ""id"": ""t1"", ""position"": [1, 0, 0], ""yaw"": 0, ""appear"": 4.0, ""dissolve"": 18.0 }
              ],
              ""props"": [
                { ""id"": ""p-timed"", ""assetId"": ""shiba"", ""tableId"": ""t1"", ""slot"": { ""x"": 0, ""z"": 0, ""yaw"": 0 }, ""scale"": 1, ""behavior"": ""grabbable"", ""appear"": ""awaken"", ""dissolve"": ""freeze"" },
                { ""id"": ""p-unbounded"", ""assetId"": ""jake"", ""position"": [-1, 0, 0], ""yaw"": 0, ""scale"": 1, ""behavior"": ""decor"", ""decorMotion"": { ""floatAmp"": 0.05, ""spinSpeed"": 1.0 } }
              ]
            }";
            var bp = ShowBlueprintEvaluator.ParseBlueprintJson(json);
            var line = ShowBlueprintEvaluator.BuildPresentationLine(bp);
            var table = bp.Tables[0];
            var timed = bp.Props[0];
            var unbounded = bp.Props[1];

            AssertNear((float)timed.AppearSec, 6.0f, 1e-4f, "timed appear");
            AssertNear((float)timed.DissolveSec, 16.0f, 1e-4f, "timed dissolve");
            var before = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 5.9);
            Assert(!before.Visible && before.Opacity == 0f, "Prop before AppearSec must be hidden");
            var fadeIn = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 6.175);
            Assert(fadeIn.Visible, "Prop mid fade-in must be visible");
            AssertNear(fadeIn.Opacity, 0.5f, 0.02f, "mid fade-in opacity");
            var plateau = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 10.0);
            Assert(plateau.Visible && plateau.Opacity >= 0.999f, "Prop in plateau must be fully opaque");
            var fadeOut = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 15.825);
            Assert(fadeOut.Visible, "Prop mid fade-out must be visible");
            AssertNear(fadeOut.Opacity, 0.5f, 0.02f, "mid fade-out opacity");
            var after = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 16.05);
            Assert(!after.Visible && after.Opacity == 0f, "Prop after DissolveSec must be hidden");

            var scrubBack = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 10.0);
            AssertNear(scrubBack.Opacity, plateau.Opacity, 1e-5f, "scrub backward consistency");
            var loopReset = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 0.0);
            Assert(!loopReset.Visible, "loop reset t=0 must hide timed prop");

            var standbyState = PropTimelineEvaluator.EvaluatePropWindow(timed, table, line, 10.0, inStandby: true);
            Assert(!standbyState.Visible && standbyState.Opacity == 0f, "standby must hide timed props");

            var shortTable = new ShowTableEntry { Id = "t-short", AppearSec = 4.0, DissolveSec = 10.0, Persists = false };
            var clamped = PropTimelineEvaluator.EvaluatePropWindow(timed, shortTable, line, 9.825);
            AssertNear(clamped.Opacity, 0.5f, 0.02f, "prop clamped by table fade-out");
            var clampedGone = PropTimelineEvaluator.EvaluatePropWindow(timed, shortTable, line, 10.2);
            Assert(!clampedGone.Visible, "prop hidden once parent table dissolves");

            Assert(unbounded.Persists && double.IsPositiveInfinity(unbounded.DissolveSec), "omitted dissolve must default unbounded");
            var uMid = PropTimelineEvaluator.EvaluatePropWindow(unbounded, null, line, 10.0);
            Assert(uMid.Visible && uMid.Opacity >= 0.999f && MathF.Abs(uMid.DecorSpinRad - 10f) < 1e-3f, "unbounded decor prop active");

            string contJson = @"{
              ""schemaVersion"": 2,
              ""id"": ""prop-cont-test"",
              ""stage"": { ""id"": ""celestial-pavilion"" },
              ""opening"": { ""enabled"": true, ""variant"": ""antigravity"" },
              ""timeline"": { ""duration"": 28, ""awakenAtSec"": 6, ""petalAtSec"": 12, ""freezeAtSec"": 16, ""releaseAtSec"": 18, ""dissolveAtSec"": 26, ""openingDuration"": 10, ""continuous"": true },
              ""props"": [
                { ""id"": ""p-cont"", ""assetId"": ""shiba"", ""position"": [0,0,0], ""yaw"": 0, ""scale"": 1, ""behavior"": ""decor"", ""appear"": 0, ""dissolve"": ""end"" }
              ]
            }";
            var bpCont = ShowBlueprintEvaluator.ParseBlueprintJson(contJson);
            var lineCont = ShowBlueprintEvaluator.BuildPresentationLine(bpCont);
            var pCont = bpCont.Props[0];
            Assert(pCont.Persists, "continuous show dissolve='end' must persist");
            var duringPrologue = PropTimelineEvaluator.EvaluatePropWindow(pCont, null, lineCont, 12.0);
            Assert(!duringPrologue.Visible, "prologue (t < IntroDuration=18) must hide props");
            var farContinuous = PropTimelineEvaluator.EvaluatePropWindow(pCont, null, lineCont, 120.0);
            Assert(farContinuous.Visible && farContinuous.Opacity >= 0.999f, "continuous persisting prop stays visible past Duration");
        }

        private static void TestSnapGestureEvaluator()
        {
            var eval = new SnapGestureEvaluator();
            var eye = new Float3(0f, 1.55f, 0f);
            var fwd = new Float3(0f, 0f, -1f);
            HandFrame21 emptyRight = default;

            static HandFrame21 MakeSnapHand(float middleGap, float indexSpread)
            {
                var j = new Float3[21];
                j[0] = new Float3(-0.12f, 1.45f, -0.45f);
                j[9] = new Float3(-0.12f, 1.53f, -0.45f);
                j[4] = new Float3(-0.10f, 1.54f, -0.45f);
                j[8] = new Float3(-0.10f, 1.54f + indexSpread, -0.45f);
                j[11] = new Float3(-0.10f + middleGap, 1.55f, -0.45f);
                j[12] = new Float3(-0.10f + middleGap, 1.54f, -0.45f);
                return new HandFrame21 { Tracked = true, IsRight = false, Joints = j, PalmCenter = j[9] };
            }

            // 1. Quick snap: contact 0.08s (< 0.26s) then release -> SnapTriggerKind.Quick
            eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 1.00, false);
            eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 1.08, false);
            var quickRes = eval.Update(MakeSnapHand(0.065f, 0.055f), emptyRight, eye, fwd, 1.12, false);
            Assert(quickRes.Triggered == SnapTriggerKind.Quick, $"Expected Quick snap, got {quickRes.Triggered}");

            // 2. Dead-zone early release (0.50s in [0.26s, 0.95s)): must cancel cleanly, NOT misfire Quick!
            eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 2.00, false);
            var chMid = eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 2.50, false);
            Assert(chMid.Phase == 1 && chMid.ChargeProgress > 0.2f && chMid.ChargeProgress < 0.6f, "Expected Charging phase at 0.50s");
            var cancel1 = eval.Update(MakeSnapHand(0.065f, 0.055f), emptyRight, eye, fwd, 2.54, false);
            var cancel2 = eval.Update(MakeSnapHand(0.065f, 0.055f), emptyRight, eye, fwd, 2.58, false);
            Assert(cancel1.Triggered == SnapTriggerKind.None && cancel2.Triggered == SnapTriggerKind.None, "Early release in charge window must NOT misfire Quick snap");

            // 3. Full charged snap: hold >= 0.95s (Phase 2 Ready) then release -> SnapTriggerKind.Charged
            eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 4.00, false);
            var ready = eval.Update(MakeSnapHand(0.015f, 0.055f), emptyRight, eye, fwd, 5.02, false);
            Assert(ready.Phase == 2 && ready.ChargeProgress >= 0.99f, "Expected Ready phase at 1.02s");
            var chargedRes = eval.Update(MakeSnapHand(0.065f, 0.055f), emptyRight, eye, fwd, 5.06, false);
            Assert(chargedRes.Triggered == SnapTriggerKind.Charged, $"Expected Charged snap, got {chargedRes.Triggered}");

            // 4. SnapActionResolver distinguishes Quick vs Charged and obeys ShowInteractionsConfig
            var dQuickLive = SnapGestureEvaluator.ResolveAction(SnapTriggerKind.Quick, inStandby: false, wantsStandby: true, 5.0, null);
            Assert(dQuickLive.Action == SnapActionType.LiveQuickCue && MathF.Abs(dQuickLive.Strength - 0.32f) < 1e-4f, "Live quick snap -> LiveQuickCue");
            var dChargedLive = SnapGestureEvaluator.ResolveAction(SnapTriggerKind.Charged, inStandby: false, wantsStandby: true, 5.0, null);
            Assert(dChargedLive.Action == SnapActionType.ReturnToStandby && MathF.Abs(dChargedLive.Strength - 0.44f) < 1e-4f, "Live charged snap -> ReturnToStandby");
            var dBlocked = SnapGestureEvaluator.ResolveAction(SnapTriggerKind.Quick, inStandby: false, wantsStandby: true, 5.0, new ShowInteractionsConfig { AllowSnap = false });
            Assert(dBlocked.Action == SnapActionType.BlockedByPermission, "AllowSnap=false must block snap");
            var dIgnite = SnapGestureEvaluator.ResolveAction(SnapTriggerKind.Quick, inStandby: true, wantsStandby: true, -1.0, null);
            Assert(dIgnite.Action == SnapActionType.IgniteFromStandby, "Standby snap -> IgniteFromStandby");
        }

        private static void TestPointerRayArbitrator()
        {
            var arb = new PointerRayArbitrator();

            // 1. Left controller hovering UI while right misses -> Left wins cleanly
            var r1 = arb.Resolve(new PointerArbitrationInput(
                isXrActive: true, hasRightRay: true, rightIsBareHand: false,
                rightPressed: false, rightHeld: false, rightHitUi: false, rightHitDistance: 99f,
                hasLeftRay: true, leftPressed: false, leftHeld: false, leftHitUi: true, leftHitDistance: 2.1f));
            Assert(r1.ActiveSide == PointerHandSide.Left && !r1.Clicked && r1.ShowLeftVisual && r1.ShowRightVisual, "Left hover must win when right misses");

            // 2. Left trigger press while both hit UI -> Left becomes dominant and clicks
            var r2 = arb.Resolve(new PointerArbitrationInput(
                isXrActive: true, hasRightRay: true, rightIsBareHand: false,
                rightPressed: false, rightHeld: false, rightHitUi: true, rightHitDistance: 1.5f,
                hasLeftRay: true, leftPressed: true, leftHeld: true, leftHitUi: true, leftHitDistance: 2.0f));
            Assert(r2.ActiveSide == PointerHandSide.Left && r2.Clicked && arb.DominantHand == PointerHandSide.Left, "Left click must gain dominance");

            // 3. Subsequent tie favors Left (dominant), then Right press switches dominance back to Right
            var r3 = arb.Resolve(new PointerArbitrationInput(
                isXrActive: true, hasRightRay: true, rightIsBareHand: false,
                rightPressed: false, rightHeld: false, rightHitUi: true, rightHitDistance: 1.5f,
                hasLeftRay: true, leftPressed: false, leftHeld: false, leftHitUi: true, leftHitDistance: 2.0f));
            Assert(r3.ActiveSide == PointerHandSide.Left, "Tie must favor last-active Left");

            var r4 = arb.Resolve(new PointerArbitrationInput(
                isXrActive: true, hasRightRay: true, rightIsBareHand: false,
                rightPressed: true, rightHeld: true, rightHitUi: true, rightHitDistance: 1.5f,
                hasLeftRay: true, leftPressed: false, leftHeld: false, leftHitUi: true, leftHitDistance: 2.0f));
            Assert(r4.ActiveSide == PointerHandSide.Right && r4.Clicked && arb.DominantHand == PointerHandSide.Right, "Right click must restore Right dominance");

            // 4. Bare-hand mode disables physical left controller beam to prevent stale ghost beams
            var r5 = arb.Resolve(new PointerArbitrationInput(
                isXrActive: true, hasRightRay: true, rightIsBareHand: true,
                rightPressed: true, rightHeld: true, rightHitUi: true, rightHitDistance: 1.8f,
                hasLeftRay: true, leftPressed: true, leftHeld: true, leftHitUi: true, leftHitDistance: 1.2f));
            Assert(r5.ActiveSide == PointerHandSide.Right && !r5.ShowLeftVisual && r5.ShowRightVisual, "Bare-hand mode must suppress stale physical left ray");
        }

        private static void TestOfflineMengguDanceFtc(string repoRoot)
        {
            string bundleFtc = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "StreamingAssets", "LuminaBundle", "ar", "content", "menggu-dance", "model.ftc");
            string bundleCfg = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "StreamingAssets", "LuminaBundle", "ar", "content", "menggu-dance", "config.json");
            if (!File.Exists(bundleFtc))
            {
                Console.WriteLine("         menggu-dance not present in LuminaBundle (skipped optional alt-actor decode)");
                return;
            }
            byte[] bytes = File.ReadAllBytes(bundleFtc);
            var seq = FtcDecoder.InspectSequence(bytes);
            Assert(seq != null && seq.Segments.Length >= 1, "menggu-dance FTC1 inspect failed");
            ActorCalibration cal = File.Exists(bundleCfg)
                ? GsseqContainer.ParseCalibrationObject(JObject.Parse(File.ReadAllText(bundleCfg)))
                : null;
            using var f0 = FtcDecoder.DecodeSegment(bytes, seq.Segments[0].ByteStart, seq.Segments[0].ByteEnd, cal);
            Assert(f0 != null && f0.Count > 10000, $"Expected >10k splats in menggu-dance seg0, got {f0?.Count ?? 0}");
            Console.WriteLine($"         menggu-dance: {seq.Segments.Length} segment(s), {seq.TotalDurationSec:F2}s, seg0={f0.Count} splats");
        }

        private static void TestLobbyPaginationStateMachine()
        {
            var pager = new LobbyPaginationStateMachine<(string Id, string StageId)>(pageSize: 8);

            // 1. Offline 8-show flagship catalog -> single page, no next/prev
            var offline8 = new System.Collections.Generic.List<(string Id, string StageId)>();
            for (int i = 0; i < LuminaBundleManifest.FlagshipShowIds.Length; i++)
            {
                string sid = LuminaBundleManifest.FlagshipShowIds[i];
                offline8.Add((sid, sid));
            }
            pager.SetCatalog(offline8, s => s.Id, s => s.StageId, LuminaBundleManifest.DefaultShowIdFallback, LuminaBundleManifest.FlagshipShowIds, resetPageToZero: true);
            Assert(pager.TotalItems == 8 && pager.TotalPages == 1 && !pager.HasMultiplePages, "Offline 8 shows must fit on 1 page");
            Assert(!pager.CanGoPrevious && !pager.CanGoNext && !pager.NextPage(), "Single-page mode must block Next/Prev");

            // 2. Full 28-show catalog -> 4 pages (8 + 8 + 8 + 4), page 1 preserves featured default + 8 flagship stages
            var online28 = new System.Collections.Generic.List<(string Id, string StageId)>(offline8);
            for (int i = 0; i < 20; i++)
            {
                online28.Add(($"extra-show-{i:D2}", $"extra-stage-{i:D2}"));
            }
            // Add a duplicate to verify deduplication
            online28.Add(("yangshuo-karst", "yangshuo-karst"));
            pager.SetCatalog(online28, s => s.Id, s => s.StageId, LuminaBundleManifest.DefaultShowIdFallback, LuminaBundleManifest.FlagshipShowIds, resetPageToZero: true);
            Assert(pager.TotalItems == 28 && pager.TotalPages == 4 && pager.HasMultiplePages, $"Expected 28 items / 4 pages, got {pager.TotalItems}/{pager.TotalPages}");
            var p1 = pager.GetCurrentPageItems();
            Assert(p1.Count == 8 && p1[0].Id == "yangshuo-karst", "Page 1 must start with defaultShowId (yangshuo-karst)");
            Assert(p1[1].Id == "xiata-ancient-path", "Page 1 must preserve FlagshipShowIds priority");
            Assert(p1[6].Id == "snowfield-sunrise" && p1[7].Id == "basketball-arena", "Page 1 slots 7-8 must be snowfield-sunrise and basketball-arena");

            // 3. Page navigation through all 4 pages + boundary guards
            Assert(pager.NextPage() && pager.CurrentPageNumber == 2 && pager.GetCurrentPageItems().Count == 8, "Page 2 mismatch");
            Assert(pager.NextPage() && pager.CurrentPageNumber == 3 && pager.GetCurrentPageItems().Count == 8, "Page 3 mismatch");
            Assert(pager.NextPage() && pager.CurrentPageNumber == 4 && pager.GetCurrentPageItems().Count == 4, "Page 4 tail count must be 4");
            Assert(!pager.CanGoNext && !pager.NextPage(), "Page 4 must reject NextPage");
            Assert(pager.PreviousPage() && pager.CurrentPageNumber == 3, "Prev from page 4 must reach page 3");
            Assert(pager.FormatPageIndicator() == "3 / 4", $"Unexpected indicator: {pager.FormatPageIndicator()}");

            // 4. Shrinking catalog clamps CurrentPageIndex safely
            pager.SetCatalog(offline8, s => s.Id, s => s.StageId, LuminaBundleManifest.DefaultShowIdFallback, LuminaBundleManifest.FlagshipShowIds, resetPageToZero: false);
            Assert(pager.CurrentPageIndex == 0 && pager.TotalPages == 1, "Shrinking catalog must clamp page index to 0");
        }

        private static void TestGraphicsQualityConfig()
        {
            var low = GraphicsQualityConfig.GetPreset(QualityPresetId.Low);
            var bal = GraphicsQualityConfig.GetPreset(QualityPresetId.Balanced);
            var high = GraphicsQualityConfig.GetPreset(QualityPresetId.High);

            Assert(GraphicsQualityConfig.PlayerPrefsKey == "Lumina.GraphicsQuality.v2", "Wave 4 must migrate PlayerPrefsKey to v2");
            Assert(GraphicsQualityConfig.MatchPreset(low) == QualityPresetId.Low, "Low preset must match Low");
            Assert(GraphicsQualityConfig.MatchPreset(bal) == QualityPresetId.Balanced, "Balanced preset must match Balanced");
            Assert(GraphicsQualityConfig.MatchPreset(high) == QualityPresetId.High, "High preset must match High");
            Assert(!low.StageAtmosphere && bal.StageAtmosphere && high.StageAtmosphere, "Atmosphere must be off in Low, on in Balanced/High");
            AssertNear(low.RenderScale, 0.85f, 1e-4f, "Low RenderScale must be 0.85");
            AssertNear(bal.RenderScale, 1.00f, 1e-4f, "Balanced RenderScale must be 1.00 (no undersampling)");
            AssertNear(high.RenderScale, 1.10f, 1e-4f, "High RenderScale must be 1.10");
            Assert(low.MsaaSamples == 2 && bal.MsaaSamples == 4 && high.MsaaSamples == 4, "Preset MSAA mismatch");
            Assert(bal.Foveation == FoveationTier.Low && high.Foveation == FoveationTier.Low && low.Foveation == FoveationTier.High, "Wave 4 FFR tier presets mismatch");
            AssertNear(GraphicsQualityConfig.FoveationTierToLevel(FoveationTier.Low), 0.25f, 1e-4f, "Low FFR must be 0.25");
            AssertNear(GraphicsQualityConfig.FoveationTierToLevel(FoveationTier.Medium), 0.40f, 1e-4f, "Medium FFR must be 0.40");
            AssertNear(GraphicsQualityConfig.FoveationTierToLevel(FoveationTier.High), 0.65f, 1e-4f, "High FFR must be 0.65");
            Assert(GraphicsQualityConfig.LevelToFoveationTier(0.25f) == FoveationTier.Low, "0.25 -> Low");
            Assert(GraphicsQualityConfig.LevelToFoveationTier(0.40f) == FoveationTier.Medium, "0.40 -> Medium");
            Assert(GraphicsQualityConfig.LevelToFoveationTier(0.65f) == FoveationTier.High, "0.65 -> High");
            Assert(high.WaterReflection && !bal.WaterReflection && !low.WaterReflection, "Preset WaterReflection mismatch");

            // ReducedMotion comfort toggle does not break preset matching
            var balComfort = bal;
            balComfort.ReducedMotion = true;
            Assert(GraphicsQualityConfig.MatchPreset(balComfort) == QualityPresetId.Balanced, "ReducedMotion must not invalidate Balanced preset match");

            // Custom tweak yields Custom
            var custom = bal;
            custom.MsaaSamples = 2;
            Assert(GraphicsQualityConfig.MatchPreset(custom) == QualityPresetId.Custom, "Modified MSAA=2 must report Custom");

            // Snapping & FFR tier conversions
            AssertNear(GraphicsQualityConfig.SnapRenderScale(0.79f), 0.75f, 1e-4f, "SnapRenderScale 0.79->0.75");
            AssertNear(GraphicsQualityConfig.SnapRenderScale(1.40f), 1.10f, 1e-4f, "SnapRenderScale clamp high -> 1.10");
            AssertNear(GraphicsQualityConfig.SnapRenderScale(float.NaN), 1.00f, 1e-4f, "SnapRenderScale NaN -> 1.00");
            Assert(GraphicsQualityConfig.SnapMsaa(3) == 4 && GraphicsQualityConfig.SnapMsaa(0) == 1, "SnapMsaa mismatch");
            Assert(GraphicsQualityConfig.FoveationTierToLevel(FoveationTier.Low) < GraphicsQualityConfig.FoveationTierToLevel(FoveationTier.High), "FFR tier monotonicity");

            // JSON persistence round-trip & invalid JSON fallback
            string json = GraphicsQualityConfig.SerializeToJson(custom);
            var restored = GraphicsQualityConfig.DeserializeFromJson(json);
            Assert(restored.Equals(GraphicsQualityConfig.Normalize(custom)), "JSON round-trip mismatch");
            var fallback = GraphicsQualityConfig.DeserializeFromJson("{not-valid-json");
            Assert(fallback.Equals(GraphicsQualityConfig.Default), "Malformed JSON must fall back to Default");

            Assert(GraphicsQualityConfig.TryParsePreset("流畅", out var pLow) && pLow == QualityPresetId.Low, "Parse preset 流畅 failed");
            Assert(GraphicsQualityConfig.TryParsePreset("high", out var pHigh) && pHigh == QualityPresetId.High, "Parse preset high failed");

            // Wave 4: Nyquist-safe SpatialEnv MipBias policy (never negative on PICO/XR!)
            var shan07 = new SpatialEnvMaterialMeta { Name = "m_yangshuo_shan_07" };
            var shan06 = new SpatialEnvMaterialMeta { Name = "m_yangshuo_shan_06", ExplicitMipBias = -0.50f };
            var shitou = new SpatialEnvMaterialMeta { Name = "r_yangshuo_shitou_01_m" };
            var ground = new SpatialEnvMaterialMeta { Name = "g_yangshuo_ground_06_m" };
            var sky = new SpatialEnvMaterialMeta { Name = "h_yangshuo_sky_02_m" };

            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(shan07, false, isMobileOrXr: true, renderScale: 1.0f), 0.15f, 1e-4f, "PICO shan_07 must be +0.15");
            Assert(SpatialEnvStageRegistry.ResolveMaterialMipBias(shan06, false, isMobileOrXr: true, renderScale: 1.0f) >= 0.0f, "PICO explicit negative mipBias must be clamped >= 0");
            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(shitou, false, isMobileOrXr: true, renderScale: 1.0f), 0.15f, 1e-4f, "PICO rock must be +0.15");
            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(ground, false, isMobileOrXr: true, renderScale: 1.0f), 0.0f, 1e-4f, "PICO ground must be 0.0");
            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(sky, true, isMobileOrXr: true, renderScale: 1.0f), 0.0f, 1e-4f, "Sky must be 0.0");
            AssertNear(SpatialEnvStageRegistry.ResolveDynamicMipBiasOffset(true, 1.00f), 0.0f, 1e-4f, "PICO 1.00x dynamic offset 0.0");
            AssertNear(SpatialEnvStageRegistry.ResolveDynamicMipBiasOffset(true, 0.85f), 0.10f, 1e-4f, "PICO 0.85x dynamic offset +0.10");
            AssertNear(SpatialEnvStageRegistry.ResolveDynamicMipBiasOffset(false, 0.85f), 0.0f, 1e-4f, "PC dynamic offset 0.0");

            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(shan07, false, isMobileOrXr: false, renderScale: 1.0f), 0.0f, 1e-4f, "PC mountain rock must be 0.0 (no shimmer)");
            AssertNear(SpatialEnvStageRegistry.ResolveMaterialMipBias(ground, false, isMobileOrXr: false, renderScale: 1.0f), -0.10f, 1e-4f, "PC ground 1.00x mild -0.10");

            // Wave 4: OpenXR compositor supersampling (no sharpening!), 72Hz lock, and 0.10m near clip
            Assert(OpenXrCompositionPolicy.XrTypeCompositionLayerSettingsFb == 1000204000u, "XR_TYPE_COMPOSITION_LAYER_SETTINGS_FB must be 1000204000");
            ulong ssOn = OpenXrCompositionPolicy.ResolveProjectionLayerSettingsFlags(extensionEnabled: true, enableSuperSampling: true);
            Assert(ssOn == OpenXrCompositionPolicy.NormalSuperSamplingBit, "Compositor must request NORMAL_SUPER_SAMPLING");
            Assert((ssOn & OpenXrCompositionPolicy.ForbiddenSharpeningMask) == 0UL, "Compositor sharpening bits MUST NEVER be set");
            Assert(OpenXrCompositionPolicy.ResolveProjectionLayerSettingsFlags(extensionEnabled: false, enableSuperSampling: true) == 0UL, "Disabled extension must return 0 flags");
            AssertNear(OpenXrCompositionPolicy.SelectPreferredRefreshRate(new[] { 60f, 72f, 90f }), 72f, 1e-4f, "PICO preferred refresh rate must pick 72Hz");
            AssertNear(OpenXrCompositionPolicy.MainCameraNearClipPlaneMeters, 0.10f, 1e-4f, "Main camera near clip plane must be 0.10m");
        }

        private static void TestOpeningVariantsAndFlipbook()
        {
            // 1. 20s default opening variant
            var bpDefault = new ShowBlueprintModel { OpeningEnabled = true, OpeningVariant = "default", EntryMode = "first-light" };
            var line20 = ShowBlueprintEvaluator.BuildPresentationLine(bpDefault);
            AssertNear((float)line20.IntroDuration, 20f, 0.01f, "default prologue duration");
            var st20Mid = OpeningChoreography.Evaluate(line20, bpDefault, standby: false, sincePlaqueIgniteSec: -1, showTime: 8.5);
            Assert(st20Mid.HasPrologue && st20Mid.IsDefaultPrologue && st20Mid.IsPrologueSkippable, "20s default mid state");
            Assert(st20Mid.VaultAlpha > 0.9f && st20Mid.BookAlpha > 0.9f && st20Mid.CanTurnCard, "20s default vault & book must be visible at t=8.5s");

            // 2. 24s codex opening variant
            var bp24 = new ShowBlueprintModel { OpeningEnabled = true, OpeningVariant = "codex", EntryMode = "first-light" };
            var line24 = ShowBlueprintEvaluator.BuildPresentationLine(bp24);
            AssertNear((float)line24.IntroDuration, 24f, 0.01f, "codex prologue duration");
            var st24Mid = OpeningChoreography.Evaluate(line24, bp24, standby: false, sincePlaqueIgniteSec: -1, showTime: 14.0);
            Assert(st24Mid.HasPrologue && st24Mid.Is24sVariantPrologue && st24Mid.IsPrologueSkippable, "24s codex mid state");
            Assert(st24Mid.VaultAlpha > 0.9f && st24Mid.BookAlpha > 0.9f && st24Mid.CanTurnCard, "24s codex vault & book must be visible at t=14s");

            // 3. Double-sided FlipbookStateMachine smooth turning & front/back visibility at 90 deg
            var fb = new FlipbookStateMachine(leafCount: 4, turnDurationSec: 0.72f);
            Assert(fb.CurrentPage == 0 && fb.IsLeafFrontFacing(0), "Initial leaf 0 must face front");
            fb.FlipNext();
            Assert(fb.ManualOverride && fb.TargetPage == 1, "Manual FlipNext must set target page 1");
            fb.Update(0.20f, autoNormalizedProgress: 0f, reducedMotion: false);
            float midAngle = fb.GetLeafAngleDeg(0);
            Assert(midAngle > 10f && midAngle < 85f && fb.IsLeafFrontFacing(0), $"Leaf 0 early flip angle unexpected: {midAngle}");
            fb.Update(0.30f, autoNormalizedProgress: 0f, reducedMotion: false);
            Assert(fb.GetLeafAngleDeg(0) > 90f && !fb.IsLeafFrontFacing(0), "Leaf 0 past 90 deg must switch to back face");
            fb.Update(0.40f, autoNormalizedProgress: 0f, reducedMotion: false);
            AssertNear(fb.GetLeafAngleDeg(0), 180f, 0.01f, "Leaf 0 finished angle");
            Assert(fb.CurrentPage == 1 && !fb.IsFlipping, "Leaf 0 must settle at page 1");

            // ReducedMotion snaps cleanly without lingering mid-flip
            fb.FlipNext();
            fb.Update(0.016f, autoNormalizedProgress: 0f, reducedMotion: true);
            AssertNear(fb.GetLeafAngleDeg(1), 180f, 0.01f, "ReducedMotion must snap leaf cleanly");
        }

        private static void TestCameraBreathingEvaluator()
        {
            var cfg = CameraBreathingConfig.Default;
            var bp = new ShowBlueprintModel { OpeningEnabled = true, OpeningVariant = "default", EntryMode = "first-light" };
            var line = ShowBlueprintEvaluator.BuildPresentationLine(bp);
            var openSt = OpeningChoreography.Evaluate(line, bp, standby: false, sincePlaqueIgniteSec: -1, showTime: 3.4);
            var liveSt = OpeningChoreography.Evaluate(line, bp, standby: false, sincePlaqueIgniteSec: -1, showTime: 22.0);

            // 1. Desktop opening & live breathing produce smooth non-zero offsets
            var deskOpen = CameraBreathingEvaluator.Evaluate(cfg, openSt, 3.4, isVr: false, reducedMotion: false, inStandby: false);
            Assert(MathF.Abs(deskOpen.FovDeltaDeg) > 0.5f, $"Desktop opening breathing FOV delta should be active, got {deskOpen.FovDeltaDeg}");

            var deskLive = CameraBreathingEvaluator.Evaluate(cfg, liveSt, 1.55, isVr: false, reducedMotion: false, inStandby: false);
            Assert(MathF.Abs(deskLive.PositionOffsetUnity.Y) > 0.005f, $"Desktop live breathing Y offset should be non-zero, got {deskLive.PositionOffsetUnity.Y}");

            // 2. Comfort Mode (reducedMotion=true) zeros camera position and FOV delta
            var comfortOpen = CameraBreathingEvaluator.Evaluate(cfg, openSt, 3.4, isVr: false, reducedMotion: true, inStandby: false);
            AssertNear(comfortOpen.PositionOffsetUnity.X, 0f, 1e-5f, "Comfort X");
            AssertNear(comfortOpen.PositionOffsetUnity.Y, 0f, 1e-5f, "Comfort Y");
            AssertNear(comfortOpen.PositionOffsetUnity.Z, 0f, 1e-5f, "Comfort Z");
            AssertNear(comfortOpen.FovDeltaDeg, 0f, 1e-5f, "Comfort FOV");

            // 3. VR 6DoF Anti-Sickness Iron Rule: STRICT zero camera position & FOV override in VR!
            var vrOpen = CameraBreathingEvaluator.Evaluate(cfg, openSt, 3.4, isVr: true, reducedMotion: false, inStandby: false);
            var vrLive = CameraBreathingEvaluator.Evaluate(cfg, liveSt, 1.55, isVr: true, reducedMotion: false, inStandby: false);
            AssertNear(vrOpen.PositionOffsetUnity.X, 0f, 1e-5f, "VR opening X must be 0");
            AssertNear(vrOpen.PositionOffsetUnity.Y, 0f, 1e-5f, "VR opening Y must be 0");
            AssertNear(vrOpen.PositionOffsetUnity.Z, 0f, 1e-5f, "VR opening Z must be 0");
            AssertNear(vrOpen.FovDeltaDeg, 0f, 1e-5f, "VR opening FOV must be 0");
            AssertNear(vrLive.PositionOffsetUnity.Y, 0f, 1e-5f, "VR live Y must be 0");
            AssertNear(vrLive.FovDeltaDeg, 0f, 1e-5f, "VR live FOV must be 0");
            Assert(vrLive.EnvironmentBreath01 >= 0f && vrLive.EnvironmentBreath01 <= 1f, "VR env breath wave out of range");
        }

        private static void TestStandbyPlaqueFollowSolver()
        {
            var solver = new StandbyPlaqueFollowSolver();
            var headPos = new Float3(0f, 1.55f, -4.2f);
            var fwdZ = new Float3(0f, 0f, 1f);

            var init = solver.Reset(headPos, fwdZ);
            Assert(init.Initialized && !init.IsFollowing, "Initial plaque pose should be settled");
            AssertNear(init.Position.Y, 1.46f, 0.01f, "Initial plaque eye-height Y");
            AssertNear(init.DistanceToHead, 2.40f, 0.02f, "Initial plaque distance");

            // 1. Small head turn inside 22 deg yaw deadzone must NOT trigger following (zero jitter)
            float smallRad = 12f * (MathF.PI / 180f);
            var smallFwd = new Float3(MathF.Sin(smallRad), 0f, MathF.Cos(smallRad));
            var afterSmall = solver.Update(headPos, smallFwd, 0.05f);
            Assert(!afterSmall.IsFollowing, "12 deg head turn inside deadzone must not jitter plaque");

            // 2. Large head turn (48 deg) triggers smooth follow and converges cleanly within ~1.4s
            float bigRad = 48f * (MathF.PI / 180f);
            var bigFwd = new Float3(MathF.Sin(bigRad), 0f, MathF.Cos(bigRad));
            var firstFollow = solver.Update(headPos, bigFwd, 0.05f);
            Assert(firstFollow.IsFollowing, "48 deg head turn must activate follow");
            StandbyPlaquePose converged = firstFollow;
            for (int i = 0; i < 45; i++)
                converged = solver.Update(headPos, bigFwd, 0.033f);
            Assert(MathF.Abs(converged.YawErrorDeg) <= 5.0f, $"Plaque failed to converge yaw error: {converged.YawErrorDeg:F2} deg");
            AssertNear(converged.DistanceToHead, 2.40f, 0.12f, "Converged plaque distance");
            Assert(!converged.IsFollowing, "Plaque should release follow once converged");

            // 3. Walking close to plaque pushes it gently back to comfortable distance (never crowds face)
            var walkedHead = new Float3(converged.Position.X - bigFwd.X * 1.1f, 1.62f, converged.Position.Z - bigFwd.Z * 1.1f);
            StandbyPlaquePose backedOff = solver.Update(walkedHead, bigFwd, 0.033f);
            Assert(backedOff.IsFollowing, "Walking within MinDistanceMeters must trigger follow");
            for (int i = 0; i < 45; i++)
                backedOff = solver.Update(walkedHead, bigFwd, 0.033f);
            Assert(backedOff.DistanceToHead >= 2.25f && backedOff.DistanceToHead <= 2.55f, $"Backed-off distance out of comfort zone: {backedOff.DistanceToHead:F2}m");
        }

        private static void TestAutomationCommandParserStage3()
        {
            var rPage = AutomationCommandParser.ParseActionJson("{\"action\":\"lobby_page\",\"direction\":\"next\",\"page\":2}");
            Assert(rPage.Action == "lobby_page" && rPage.Direction == "next" && rPage.Page == 2, "lobby_page parse failed");

            var rPreset = AutomationCommandParser.ParseActionJson("{\"action\":\"set_quality_preset\",\"preset\":\"high\"}");
            Assert(rPreset.Action == "set_quality_preset" && rPreset.Preset == "high", "set_quality_preset parse failed");

            var rOpt = AutomationCommandParser.ParseActionJson("{\"action\":\"set_quality_option\",\"renderScale\":0.75,\"msaa\":2,\"foveation\":\"low\",\"stageAtmosphere\":false,\"reducedMotion\":true}");
            Assert(rOpt.RenderScale == 0.75f && rOpt.Msaa == 2 && rOpt.Foveation == "low" && rOpt.StageAtmosphere == false && rOpt.ReducedMotion == true, "set_quality_option parse failed");

            var rOpen = AutomationCommandParser.ParseActionJson("{\"action\":\"set_opening_variant\",\"variant\":\"default\",\"timeSec\":7.5}");
            Assert(rOpen.OpeningVariant == "default" && rOpen.TimeSec == 7.5, "set_opening_variant parse failed");

            var rHead = AutomationCommandParser.ParseActionJson("{\"action\":\"set_head_pose\",\"pos\":[0,1.55,-4.2],\"yaw\":45,\"pitch\":0}");
            Assert(rHead.Action == "set_head_pose" && rHead.YawDeg == 45f && rHead.Position.HasValue, "set_head_pose parse failed");
        }

        private static void TestDirectorProtocolAndSse()
        {
            // 1. Device ID sanitization & validation
            string clean = DirectorProtocolStateMachine.SanitizeDeviceId("unity pc.dev#01");
            Assert(DirectorProtocolStateMachine.IsValidDeviceId(clean), $"Sanitized deviceId invalid: {clean}");

            // 2. Register payload stays strictly under director_hub.py 16 KiB limit & parses response
            var shows = new System.Collections.Generic.List<DirectorShowEntry>();
            for (int i = 0; i < 40; i++)
                shows.Add(new DirectorShowEntry { Id = $"show-{i}", Title = $"剧目 {i}", StageId = $"stage-{i}" });
            string regJson = DirectorProtocolStateMachine.SerializeRegisterPayload(
                "unity-pc-test01", "Lumina PC Test", "LuminaNative/Unity6", false, true, "pc",
                new[] { new DirectorCastEntry { Kind = "catalog", Id = "id01", Name = "古典舞", CastValue = "cat:id01", Ready = true } },
                shows);
            Assert(Encoding.UTF8.GetByteCount(regJson) <= DirectorProtocolStateMachine.MaxPayloadBytes, "Register payload exceeded 16 KiB");
            var regObj = JObject.Parse(regJson);
            Assert(regObj.Value<string>("deviceId") == "unity-pc-test01", "Register deviceId mismatch");

            var sm = new DirectorProtocolStateMachine("unity-pc-test01", "Lumina PC Test");
            Assert(sm.State == DirectorClientState.Dormant, "Initial state must be Dormant");
            sm.MarkConnecting();
            Assert(sm.State == DirectorClientState.Connecting, "Should transition to Connecting");
            var parsedReg = DirectorProtocolStateMachine.ParseRegisterResponse("{\"deviceId\":\"unity-pc-test01\",\"name\":\"PC #1\",\"serverTime\":1730000000000,\"cursor\":5}");
            sm.ApplyRegistration(parsedReg);
            sm.MarkStreamOpened();
            Assert(sm.State == DirectorClientState.Connected && sm.AssignedName == "PC #1" && sm.Cursor == 5, "Registration apply failed");

            // 3. Chunked SSE framing + ping comments + command dedup + hub restart cursor reset
            var sse = new DirectorSseParser();
            var ev1 = sse.Feed(": ping\n\nid: 6\nevent: comm");
            Assert(ev1.Count == 0, "Partial SSE frame must not dispatch prematurely");
            var ev2 = sse.Feed("and\ndata: {\"cmdId\":6,\"seq\":6,\"action\":\"selectShow\",\"payload\":{\"showId\":\"basketball-arena\",\"autoStart\":true}}\n\n");
            Assert(ev2.Count == 1 && ev2[0].EventType == "command" && ev2[0].Id == "6", "SSE command frame parse failed");
            Assert(DirectorProtocolStateMachine.TryParseCommandEnvelope(ev2[0].Data, out var cmd6), "Command envelope parse failed");
            Assert(sm.TryAcceptCommand(cmd6), "Fresh seq=6 command must be accepted");
            Assert(!sm.TryAcceptCommand(cmd6), "Duplicate seq=6 command must be rejected");
            Assert(sm.LastProcessedSeq == 6 && sm.LastCommandAction == "selectShow" && sm.ExecutedCommandCount == 1, "State machine seq tracking mismatch");

            // Hub restart resets cursor cleanly when server cursor < local cursor
            sm.ApplyRegistration(new DirectorRegisterResponse { DeviceId = "unity-pc-test01", Name = "PC #1", Cursor = 0 });
            Assert(sm.Cursor == 0 && sm.LastProcessedSeq == 0, "Hub restart must reset cursor to 0");

            // 4. Exponential backoff progression & cap
            Assert(sm.RecordFailure("drop 1") == 1000, "Backoff #1 should be 1000ms");
            Assert(sm.RecordFailure("drop 2") == 2000, "Backoff #2 should be 2000ms");
            Assert(sm.RecordFailure("drop 3") == 4000, "Backoff #3 should be 4000ms");
            Assert(sm.RecordFailure("drop 4") == 8000, "Backoff #4 should be 8000ms");
            Assert(sm.RecordFailure("drop 5") == 15000, "Backoff #5 should cap at 15000ms");
            Assert(sm.State == DirectorClientState.Reconnecting, "Failure must enter Reconnecting state");

            // 5. Telemetry & ACK JSON contain zero NaN/Infinity values
            var snap = new DirectorTelemetrySnapshot
            {
                Phase = "playing",
                ShowId = "basketball-arena",
                StageId = "basketball-arena",
                HasClock = true,
                ClockTime = double.NaN,
                Fps = float.PositiveInfinity,
                QualityRenderScale = 0.85f
            };
            string telJson = DirectorProtocolStateMachine.SerializeTelemetryPayload(snap);
            Assert(!telJson.Contains("NaN") && !telJson.Contains("Infinity"), "Telemetry JSON must never contain NaN or Infinity");
            string ackJson = DirectorProtocolStateMachine.SerializeAckPayload(new DirectorAckPayload { CmdId = 6, Ok = true, Message = "已执行" });
            var ackObj = JObject.Parse(ackJson);
            Assert(ackObj.Value<int>("cmdId") == 6 && ackObj.Value<bool>("ok"), "ACK payload serialization mismatch");
            Assert(DirectorProtocolStateMachine.NormalizeActionName("skip_intro") == "skipintro", "Action normalization failed");
        }

        private static void TestStage4StagesAndHybridGrass(string repoRoot)
        {
            // 1. Basketball Arena exact RH -> LH transform parity against Three.js basketball-arena.js
            StageTransformLh bbLh = Stage4StageRegistry.ComputeBasketballArenaUnityTransform();
            Float3[] samplePtsRh =
            {
                new Float3(0f, 0f, 0f),
                new Float3(1.5f, -2.0f, 0.75f),
                new Float3(-3.2f, 4.1f, -1.8f)
            };
            for (int i = 0; i < samplePtsRh.Length; i++)
            {
                Float3 expectedRh = Stage4StageRegistry.ApplyBasketballArenaRh(samplePtsRh[i]);
                Float3 expectedLh = new Float3(expectedRh.X, expectedRh.Y, -expectedRh.Z);
                // S * p_rh is what glTFast + Euler(0, 180, 0) puts in stageInstance local space
                Float3 sP = new Float3(samplePtsRh[i].X, samplePtsRh[i].Y, -samplePtsRh[i].Z);
                Float3 rotLh = Stage4StageRegistry.RotateVec(bbLh.RotationUnity, sP);
                Float3 actualLh = new Float3(rotLh.X + bbLh.PositionUnity.X, rotLh.Y + bbLh.PositionUnity.Y, rotLh.Z + bbLh.PositionUnity.Z);
                AssertNear(actualLh.X, expectedLh.X, 1e-4f, $"bb[{i}].X");
                AssertNear(actualLh.Y, expectedLh.Y, 1e-4f, $"bb[{i}].Y");
                AssertNear(actualLh.Z, expectedLh.Z, 1e-4f, $"bb[{i}].Z");
            }

            // 2. Real Sponza Courtyard GLB extras.albedoGain extraction
            string sponzaGlb = ResolveAssetPath(repoRoot, "ar/content/stages/sponza-courtyard/premiere/stage.glb", "web");
            var gains = Stage4StageRegistry.ReadMaterialAlbedoGains(File.ReadAllBytes(sponzaGlb));
            Assert(gains.Count >= 10, $"Expected >=10 Sponza albedoGain entries, got {gains.Count}");
            AssertNear(gains["Sponza_VaultPlaster_Upper"], 1.30f, 0.01f, "Sponza_VaultPlaster_Upper albedoGain");
            AssertNear(gains["Sponza_CourtyardBrick_Main"], 1.22f, 0.01f, "Sponza_CourtyardBrick_Main albedoGain");

            // 3. Shared audio.sourceStageId resolution for all 6 Stage 4A stages (prevents LAN 404s)
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("basketball-arena") == "dunhuang-grotto", "basketball-arena audio");
            Assert(Stage4StageRegistry.ResolveDefaultHdrSourceStageId("basketball-arena") == "dunhuang-grotto", "basketball-arena hdr");
            Assert(Stage4StageRegistry.ResolveDefaultHdrSourceStageId("sponza-courtyard") == "cycles-alpine", "sponza-courtyard hdr");
            Assert(Stage4StageRegistry.ResolveDefaultHdrSourceStageId("xiata-valley") == "cycles-alpine", "xiata-valley hdr");
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("sponza-courtyard") == "steppe-horizon", "sponza-courtyard audio");
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("xiata-valley") == "steppe-horizon", "xiata-valley audio");
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("bistro-plaza") == "steppe-horizon", "bistro-plaza audio");
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("panorama-meadow") == "steppe-horizon", "panorama-meadow audio");
            Assert(Stage4StageRegistry.ResolveDefaultAudioSourceStageId("steppe-horizon") == "steppe-horizon", "steppe-horizon audio");

            // 4. Hybrid Grass density budgets (PC vs PICO Mobile across Low/Balanced/High presets)
            int lowMob = Stage4StageRegistry.ComputeActiveBladeCount(Stage4StageRegistry.SteppeBaseBladeCount, QualityPresetId.Low, isMobilePlatform: true);
            int balMob = Stage4StageRegistry.ComputeActiveBladeCount(Stage4StageRegistry.SteppeBaseBladeCount, QualityPresetId.Balanced, isMobilePlatform: true);
            int hiDesk = Stage4StageRegistry.ComputeActiveBladeCount(Stage4StageRegistry.SteppeBaseBladeCount, QualityPresetId.High, isMobilePlatform: false);
            Assert(lowMob < balMob && balMob < hiDesk && hiDesk == Stage4StageRegistry.SteppeBaseBladeCount,
                $"Grass density budget ordering invalid: lowMob={lowMob}, balMob={balMob}, hiDesk={hiDesk}");

            // 5. Steppe & Meadow deterministic blade generation + boot clearing + wind wave + parting
            var steppeBlades = Stage4StageRegistry.GenerateSteppeGrassInstances();
            Assert(steppeBlades.Length >= 14000, $"Expected >=14000 steppe blades, got {steppeBlades.Length}");
            for (int i = 0; i < steppeBlades.Length; i++)
            {
                float r = MathF.Sqrt(steppeBlades[i].RootX * steppeBlades[i].RootX + steppeBlades[i].RootZ * steppeBlades[i].RootZ);
                Assert(r >= 0.179f && r <= 11.01f, $"Steppe blade {i} out of radial bounds: r={r}");
                Assert(steppeBlades[i].Height > 0.02f && steppeBlades[i].Width > 0.004f, $"Steppe blade {i} invalid size");
            }

            var meadowBlades = Stage4StageRegistry.GenerateMeadowGrassInstances();
            Assert(meadowBlades.Length == Stage4StageRegistry.MeadowBaseBladeCount, $"Expected 12000 meadow blades, got {meadowBlades.Length}");

            float hCenter = Stage4StageRegistry.SteppeFieldHeight(0f, 0f);
            AssertNear(hCenter, 0f, 1e-5f, "Steppe field height at center must be 0");
            float w0 = Stage4StageRegistry.EvaluateWindWave(1.2f, -2.5f, 0.0f);
            float w1 = Stage4StageRegistry.EvaluateWindWave(1.2f, -2.5f, 1.0f);
            Assert(MathF.Abs(w0 - w1) > 0.05f, "Wind wave must evolve over time");

            var (pdx, pdz) = Stage4StageRegistry.EvaluateBootParting(0.20f, 0f, 0f, 0f, 0.50f, 0.18f);
            Assert(pdx > 0.04f && MathF.Abs(pdz) < 1e-5f, "Boot parting must push blade outward away from dancer");
            var (farDx, farDz) = Stage4StageRegistry.EvaluateBootParting(2.0f, 0f, 0f, 0f, 0.50f, 0.18f);
            AssertNear(farDx, 0f, 1e-6f, "Far blade must have 0 boot parting");
        }

        private static void TestDesktopWindowPolicy()
        {
            Assert(!DesktopWindowPolicy.HasExplicitScreenArgs(null), "null args should not report explicit screen args");
            Assert(!DesktopWindowPolicy.HasExplicitScreenArgs(new[] { "LuminaPlayer.exe", "--offline" }), "no screen args");
            Assert(DesktopWindowPolicy.HasExplicitScreenArgs(new[] { "LuminaPlayer.exe", "-screen-width", "1280", "-screen-height", "720" }), "explicit -screen-width");
            Assert(DesktopWindowPolicy.HasExplicitScreenArgs(new[] { "LuminaPlayer.exe", "-screen-fullscreen", "0" }), "explicit -screen-fullscreen");

            WindowSizePx fhd = DesktopWindowPolicy.ComputeDefaultWindowSize(1920, 1080);
            Assert(fhd.Width == 1600 && fhd.Height == 900, $"Expected 1600x900 on 1080p, got {fhd}");

            WindowSizePx qhd = DesktopWindowPolicy.ComputeDefaultWindowSize(2560, 1440);
            Assert(qhd.Width >= 1920 && qhd.Width <= 2496 && qhd.Height <= 1330 && (qhd.Width & 1) == 0 && (qhd.Height & 1) == 0,
                $"Invalid 1440p default size: {qhd}");

            WindowSizePx uhd = DesktopWindowPolicy.ComputeDefaultWindowSize(3840, 2160);
            Assert(uhd.Width <= DesktopWindowPolicy.MaxDefaultWidth && uhd.Height <= DesktopWindowPolicy.MaxDefaultHeight,
                $"4K default should respect max cap, got {uhd}");

            WindowSizePx laptop = DesktopWindowPolicy.ComputeDefaultWindowSize(1366, 768);
            Assert(laptop.Width <= 1366 - 64 && laptop.Height <= 768 - 110 && laptop.Width >= 960,
                $"Small laptop default out of work area: {laptop}");

            DesktopFullscreenTransition toFs = DesktopWindowPolicy.ComputeToggleFullscreen(
                currentlyFullscreen: false, currentWidth: 1600, currentHeight: 900,
                savedWindowWidth: 1280, savedWindowHeight: 720, displayWidth: 1920, displayHeight: 1080);
            Assert(toFs.TargetFullscreen && toFs.TargetWidth == 1920 && toFs.TargetHeight == 1080 &&
                   toFs.SavedWindowWidth == 1600 && toFs.SavedWindowHeight == 900,
                "Toggle windowed -> fullscreen must save current windowed size and target native display");

            DesktopFullscreenTransition toWin = DesktopWindowPolicy.ComputeToggleFullscreen(
                currentlyFullscreen: true, currentWidth: 1920, currentHeight: 1080,
                savedWindowWidth: toFs.SavedWindowWidth, savedWindowHeight: toFs.SavedWindowHeight,
                displayWidth: 1920, displayHeight: 1080);
            Assert(!toWin.TargetFullscreen && toWin.TargetWidth == 1600 && toWin.TargetHeight == 900,
                "Toggle fullscreen -> windowed must restore saved windowed size");
        }

        private static void TestOpeningReadinessGate()
        {
            var gate = new OpeningReadinessGate(maxHoldSec: 2.0, curtainLeadSec: 0.95);
            var notReady = new OpeningReadinessSnapshot(stageReady: false, actorReady: true, materialsReady: false);
            var allReady = new OpeningReadinessSnapshot(stageReady: true, actorReady: true, materialsReady: true);

            // Early in prologue (< 17.05s): never hold even if not ready
            var dEarly = gate.Evaluate(10.0, 18.0, hasPrologue: true, notReady, 0.016);
            Assert(!dEarly.IsHolding && Math.Abs(dEarly.EffectiveShowTime - 10.0) < 1e-6, "Should not hold early in prologue");

            // Crossing curtain-lift point (17.05s) while stage is still loading -> must clamp at 17.05s
            var dHold1 = gate.Evaluate(17.5, 18.0, hasPrologue: true, notReady, 0.2);
            Assert(dHold1.IsHolding && Math.Abs(dHold1.EffectiveShowTime - 17.05) < 1e-6, "Should hold at intro-0.95 when not ready");

            // Once stage + actor + materials are all ready -> release immediately
            var dRelease = gate.Evaluate(17.8, 18.0, hasPrologue: true, allReady, 0.016);
            Assert(!dRelease.IsHolding && Math.Abs(dRelease.EffectiveShowTime - 17.8) < 1e-6, "Should release immediately once ready");

            // Safety timeout fallback prevents infinite stall
            gate.Reset();
            OpeningReadinessDecision dTimeout = default;
            for (int i = 0; i < 15; i++)
                dTimeout = gate.Evaluate(17.6, 18.0, hasPrologue: true, notReady, 0.2);
            Assert(!dTimeout.IsHolding && dTimeout.TimedOut && Math.Abs(dTimeout.EffectiveShowTime - 17.6) < 1e-6,
                "Readiness gate must release via timeout fallback after MaxHoldSec");
        }

        private static void TestSpatialCloudAndYangshuoParity(string repoRoot)
        {
            string ysGlbPath = ResolveAssetPath(repoRoot, "ar/content/stages/yangshuo-karst/premiere/stage.glb", "flagship");
            byte[] glbBytes = File.ReadAllBytes(ysGlbPath);
            SpatialEnvGlbMetadata meta = SpatialEnvGlbMetadata.Parse(glbBytes);

            Assert(meta.MaterialsByName.TryGetValue("m_yangshuo_yun", out var yunMat), "m_yangshuo_yun material missing");
            Assert(yunMat.Cloud != null && yunMat.Cloud.HasFlowMap, "m_yangshuo_yun must carry spatialCloud + hasFlowMap=true");
            Assert(meta.NodesByName.TryGetValue("e_yangshuo_zuoanzhibei_02", out var zuoanNode) && zuoanNode.SpatialDrawOrder == 10,
                "e_yangshuo_zuoanzhibei_02 must carry APK DrawOrderGroup order=10");
            Assert(meta.NodesByName.TryGetValue("e_yangshuo_yun_01", out var yunNode) && yunNode.SpatialDrawOrder == 9,
                "e_yangshuo_yun_01 must carry APK DrawOrderGroup order=9");

            // Verify rebuilt raft fishing net (m_yangshuo_wang_01) sits next to bird (dist ~26m, NOT old 44.95m!)
            Assert(meta.NodesByName.TryGetValue("m_yangshuo_wang_01", out var wangNode), "m_yangshuo_wang_01 node missing");
            Assert(meta.NodesByName.TryGetValue("m_yangshuo_bird_01_02", out var birdNode), "m_yangshuo_bird_01_02 node missing");
            Assert(MathF.Abs(wangNode.SpatialDist - birdNode.SpatialDist) < 1.5f,
                $"Raft net dist ({wangNode.SpatialDist}) must match cormorant bird dist ({birdNode.SpatialDist})");

            // Verify SpatialCloudMotion normal vs reduced-motion speed scaling & UV drift
            SpatialCloudMotionParams cp = SpatialCloudMotion.Resolve(yunMat, "m_yangshuo_yun", "e_yangshuo_yun_01");
            Assert(cp.IsAnimatedCloud && cp.HasFlowMap && cp.DriftSpeedU > 0.005f, "Resolved Yangshuo cloud motion params invalid");
            var (u0, _) = SpatialCloudMotion.ComputeUvDrift(0.0, cp, reducedMotion: false);
            var (u4, _) = SpatialCloudMotion.ComputeUvDrift(4.0, cp, reducedMotion: false);
            var (u4Slow, _) = SpatialCloudMotion.ComputeUvDrift(4.0, cp, reducedMotion: true);
            Assert(u4 - u0 > 0.05f, $"Expected visible cloud UV drift over 4s, got {u4 - u0}");
            AssertNear(u4Slow, u4 * SpatialCloudMotion.ReducedMotionSpeedScale, 1e-5f, "ReducedMotion cloud speed scale");

            // Fallback name-based cloud detection for Xiata/Seychelles even without spatialCloud JSON extras
            var xiataFallback = SpatialCloudMotion.Resolve(null, "m_Flowmapyun_1", "e_xiata_yun_01");
            Assert(xiataFallback.IsAnimatedCloud && !xiataFallback.HasFlowMap, "Name-based cloud fallback failed");
        }

        private static void TestGestureGuideDockStrip()
        {
            var ysCfg = new ShowInteractionsConfig
            {
                AllowIgnite = false,
                AllowWaveRipple = false,
                AllowPropGrab = false,
                AllowPalmMode = true,
                AllowTelekinesis = true,
                AllowXrayLens = true,
                AllowSnap = true,
                AllowActorSwap = true
            };
            var liveItems = GestureGuideAtlas.BuildDockStripItems(ysCfg, canSwapActor: true, inStandby: false);
            Assert(liveItems.Count == 5, $"Expected 5 live gestures for Yangshuo, got {liveItems.Count}");
            Assert(liveItems[0].Key == "snap" && liveItems[1].Key == "swap" && liveItems[2].Key == "move" &&
                   liveItems[3].Key == "lens" && liveItems[4].Key == "palm",
                "Yangshuo dock strip gesture ordering mismatch");

            var standbyItems = GestureGuideAtlas.BuildDockStripItems(ysCfg, canSwapActor: true, inStandby: true);
            Assert(standbyItems[0].Enabled && standbyItems[0].StandbyReady, "Snap must remain active/highlighted in standby");
            Assert(!standbyItems[1].Enabled, "Non-standby gestures must dim in standby");

            var singleActorItems = GestureGuideAtlas.BuildDockStripItems(ysCfg, canSwapActor: false, inStandby: false);
            Assert(singleActorItems.Count == 4, $"Swap must hide when canSwapActor=false, got {singleActorItems.Count}");

            GestureGuideAtlas.ComputeDockStripTileMetrics(5, 1280f, 210f,
                out float trayX, out float trayW, out float startX,
                out float tileW, out float tileH, out float gap, out float padY);
            Assert(trayX >= 0f && trayX + trayW <= 1280.1f && tileW > 120f && tileH > 150f && startX >= trayX,
                $"Invalid dock strip layout metrics: trayX={trayX}, trayW={trayW}, tileW={tileW}, tileH={tileH}");

            int fNorm = GestureGuideAtlas.ComputeFrameIndex(1.0, 0f, reducedMotion: false);
            int fSlow = GestureGuideAtlas.ComputeFrameIndex(1.0, 0f, reducedMotion: true);
            Assert(fNorm == 14 && fSlow == 7, $"Expected 14fps normal / 7fps reduced-motion, got {fNorm}/{fSlow}");
        }

        private static void TestWave2StageActorCasting()
        {
            string[] latinStages = { "madagascar-island", "seychelles-beach", "coastal-retreat" };
            foreach (string s in latinStages)
            {
                var p = StageActorCasting.ResolveForStage(s);
                Assert(p.IsLatinSoloStage && !p.AllowActorSwap && p.SwapRoster.Count == 1,
                    $"{s} must be Latin solo with swap disabled");
                Assert(StageActorCasting.ResolveFileName(p.PrimarySource) == StageActorCasting.LatinSoloFileName,
                    $"{s} must map to LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq");
                Assert(StageActorCasting.ResolveBundleRelPath(p.PrimarySource) == StageActorCasting.LatinSoloBundleRelPath,
                    $"{s} bundle rel path mismatch");
            }

            string[] dunhuangStages =
            {
                "celestial-pavilion", "yangshuo-karst", "xiata-ancient-path", "heidu-mountain", "dunhuang-grotto",
                "basketball-arena", "sponza-courtyard", "xiata-valley", "bistro-plaza", "panorama-meadow", "steppe-horizon",
                "snowfield-sunrise", "neon-arena", "prism-nova", "abyssal-aurora", "cyber-observatory"
            };
            foreach (string s in dunhuangStages)
            {
                var p = StageActorCasting.ResolveForStage(s);
                Assert(!p.IsLatinSoloStage && p.AllowActorSwap && p.SwapRoster.Count == 2,
                    $"{s} must be Dunhuang gold/blue dual-swap stage");
                Assert(StageActorCasting.ResolveFileName(p.PrimarySource) == StageActorCasting.DunhuangGoldFileName,
                    $"{s} primary must be DH_Solo_PCG_gold_SH0_v4.gsseq");
                Assert(StageActorCasting.ResolveFileName(p.SwapRoster[1]) == StageActorCasting.DunhuangBlueFileName,
                    $"{s} secondary must be DH_Solo_PCG_blue_SH0_v4.gsseq");
            }
        }

        private static void TestWave2RealGsseqActorsAndFrame143(string repoRoot)
        {
            string bundleActorsDir = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "StreamingAssets", "LuminaBundle", "ar", "content", "actors");
            string mainDistDir = @"D:\Projects\i3DV\4D-Editing-Results\dist";

            string ResolveGsseq(string fileName)
            {
                string p1 = Path.Combine(bundleActorsDir, fileName);
                if (File.Exists(p1)) return p1;
                string p2 = Path.Combine(mainDistDir, fileName);
                if (File.Exists(p2)) return p2;
                return null;
            }

            string latinPath = ResolveGsseq(StageActorCasting.LatinSoloFileName);
            string goldPath = ResolveGsseq(StageActorCasting.DunhuangGoldFileName);
            string bluePath = ResolveGsseq(StageActorCasting.DunhuangBlueFileName);
            Assert(latinPath != null && goldPath != null && bluePath != null,
                "All 3 authoritative .gsseq files must be accessible for Wave 2 verification");

            // 1. LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq (v4 chunk-4dv, 550f @ 25fps, <= 120,000 pts, yDown upright)
            using (var fs = File.OpenRead(latinPath))
            {
                var manifest = GsseqContainer.ParseFromStream(fs, StageActorCasting.LatinSoloFileName);
                Assert(manifest.Version == 4 && manifest.Codec == "chunk-4dv" && manifest.Frames.Length == 550,
                    $"LatinSolo manifest mismatch: v{manifest.Version} {manifest.Codec} {manifest.Frames.Length}f");
                using var streamer = new Lumina.Playback.SequenceStreamer(manifest, latinPath, prefetchAhead: 4);
                var f0 = streamer.LoadFrameImmediateAsync(0).GetAwaiter().GetResult();
                var f171 = streamer.LoadFrameImmediateAsync(171).GetAwaiter().GetResult();
                Assert(f0.Count > 80000 && f0.Count <= 120000 && f171.Count > 80000 && f171.Count <= 120000,
                    $"LatinSolo 120k point counts unexpected: f0={f0.Count}, f172={f171.Count}");
                Assert(streamer.Calibration != null && streamer.Calibration.SourceUp.Y < -0.5f && streamer.Calibration.ReferenceHeight > 1.2f,
                    $"LatinSolo calibration must detect yDown upright (up={streamer.Calibration?.SourceUp.Y}, h={streamer.Calibration?.ReferenceHeight})");
                Console.WriteLine($"         LatinSolo_120k_clean_v4: v{manifest.Version} {manifest.Codec}, {manifest.Frames.Length}f@{manifest.Fps}fps, f0={f0.Count:N0}, f172={f171.Count:N0}, refH={streamer.Calibration.ReferenceHeight:F3}");
            }

            // 2. DH_Solo_PCG_gold_SH0_v4.gsseq & DH_Solo_PCG_blue_SH0_v4.gsseq direct seek to frame 143 + alignment
            DecodedGaussianFrame gold143Copy = null;
            ActorCalibration goldCal = null;
            using (var fs = File.OpenRead(goldPath))
            {
                var manifest = GsseqContainer.ParseFromStream(fs, StageActorCasting.DunhuangGoldFileName);
                Assert(manifest.Version == 4 && manifest.Codec == "chunk-4dv" && manifest.Frames.Length == 250,
                    $"DH gold manifest mismatch: v{manifest.Version} {manifest.Codec} {manifest.Frames.Length}f");
                using var streamer = new Lumina.Playback.SequenceStreamer(manifest, goldPath, prefetchAhead: 4);
                var f143 = streamer.LoadFrameImmediateAsync(143).GetAwaiter().GetResult();
                Assert(f143.Count > 20000 && streamer.Calibration != null && streamer.Calibration.SourceUp.Y > 0.5f,
                    "DH gold direct frame-143 load must compute canonical upright frame-0 calibration");
                goldCal = streamer.Calibration;
                gold143Copy = new DecodedGaussianFrame { Count = f143.Count, Splats = (GaussianSplatGpu[])f143.Splats.Clone() };
                Console.WriteLine($"         DH_Solo_PCG_gold_SH0_v4: v{manifest.Version} {manifest.Codec}, {manifest.Frames.Length}f@{manifest.Fps}fps, f143={f143.Count:N0}, refH={goldCal.ReferenceHeight:F3}");
            }

            using (var fs = File.OpenRead(bluePath))
            {
                var manifest = GsseqContainer.ParseFromStream(fs, StageActorCasting.DunhuangBlueFileName);
                Assert(manifest.Version == 4 && manifest.Codec == "chunk-4dv" && manifest.Frames.Length == 250,
                    $"DH blue manifest mismatch: v{manifest.Version} {manifest.Codec} {manifest.Frames.Length}f");
                using var streamer = new Lumina.Playback.SequenceStreamer(manifest, bluePath, prefetchAhead: 4);
                var f143 = streamer.LoadFrameImmediateAsync(143).GetAwaiter().GetResult();
                Assert(f143.Count > 20000 && streamer.Calibration != null && streamer.Calibration.SourceUp.Y > 0.5f,
                    "DH blue direct frame-143 load must compute canonical upright frame-0 calibration");

                Float3 align = StageActorCasting.ComputeSwapHorizontalAlignmentOffset(gold143Copy, goldCal, f143, streamer.Calibration, 1.62f);
                Assert(float.IsFinite(align.X) && align.Y == 0f && float.IsFinite(align.Z) && MathF.Sqrt(align.X * align.X + align.Z * align.Z) <= 1.25f,
                    $"Invalid horizontal swap alignment offset: ({align.X}, {align.Y}, {align.Z})");
                Console.WriteLine($"         DH_Solo_PCG_blue_SH0_v4: v{manifest.Version} {manifest.Codec}, {manifest.Frames.Length}f@{manifest.Fps}fps, f143={f143.Count:N0}, alignXZ=({align.X:F3}m, {align.Z:F3}m)");
            }
        }

        private static void TestWave2GsseqApkSliceResolver()
        {
            byte[] ply = BuildSyntheticPly(antialiased: false);
            byte[] gseq = WrapGsseq(1, "ply", 25f, new[] { ply, ply });
            string tmpDir = Path.Combine(Path.GetTempPath(), "lumina-apk-slice-test-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(tmpDir);
            string zipPath = Path.Combine(tmpDir, "fake.apk");
            string extractedPath = Path.Combine(tmpDir, "extracted.gsseq");
            try
            {
                using (var fs = File.Create(zipPath))
                using (var za = new System.IO.Compression.ZipArchive(fs, System.IO.Compression.ZipArchiveMode.Create))
                {
                    var stored = za.CreateEntry("assets/LuminaBundle/ar/content/actors/stored.gsseq", System.IO.Compression.CompressionLevel.NoCompression);
                    using (var es = stored.Open()) es.Write(gseq, 0, gseq.Length);

                    var deflated = za.CreateEntry("assets/LuminaBundle/ar/content/actors/deflated.gsseq", System.IO.Compression.CompressionLevel.Fastest);
                    using (var es = deflated.Open()) es.Write(gseq, 0, gseq.Length);
                }

                // 1. Zero-copy STORED slice resolution & direct SequenceStreamer decode at baseOffset
                bool okStored = GsseqApkSliceResolver.TryResolveStoredEntrySlice(
                    zipPath, "assets/LuminaBundle/ar/content/actors/stored.gsseq", out long off, out long len);
                Assert(okStored && off > 0 && len == gseq.Length, $"STORED slice resolution failed (ok={okStored}, off={off}, len={len})");

                GsseqManifest mStored;
                using (var fs = File.OpenRead(zipPath))
                    mStored = GsseqContainer.ParseFromStream(fs, "stored.gsseq", off, len);
                Assert(mStored.Frames.Length == 2, "STORED slice manifest frame count mismatch");

                using (var streamer = new Lumina.Playback.SequenceStreamer(mStored, zipPath, prefetchAhead: 4, filterIsolated: false, baseOffset: off))
                {
                    var f1 = streamer.LoadFrameImmediateAsync(1).GetAwaiter().GetResult();
                    Assert(f1.Count == 2, $"Expected 2 splats from STORED APK slice, got {f1.Count}");
                }

                // 2. DEFLATED entry must return false for zero-copy slice and extract cleanly via fixed streaming buffer
                bool okDeflated = GsseqApkSliceResolver.TryResolveStoredEntrySlice(
                    zipPath, "assets/LuminaBundle/ar/content/actors/deflated.gsseq", out _, out _);
                Assert(!okDeflated, "DEFLATED entry must not report STORED slice");

                bool extracted = GsseqApkSliceResolver.ExtractEntryStreamingAsync(
                    zipPath, "assets/LuminaBundle/ar/content/actors/deflated.gsseq", extractedPath, bufferBytes: 65536).GetAwaiter().GetResult();
                Assert(extracted && File.Exists(extractedPath) && new FileInfo(extractedPath).Length == gseq.Length,
                    "Streaming extraction of DEFLATED entry failed");
            }
            finally
            {
                try { Directory.Delete(tmpDir, recursive: true); } catch { }
            }
        }

        private static void TestWave3FlagshipPage1Order(string repoRoot)
        {
            string[] expected =
            {
                "yangshuo-karst",
                "xiata-ancient-path",
                "heidu-mountain",
                "coastal-retreat",
                "madagascar-island",
                "seychelles-beach",
                "snowfield-sunrise",
                "basketball-arena"
            };
            Assert(LuminaBundleManifest.DefaultShowIdFallback == "yangshuo-karst", "Default flagship must be yangshuo-karst");
            Assert(LuminaBundleManifest.FlagshipShowIds.Length == 8, "Expected exactly 8 flagship shows");
            for (int i = 0; i < expected.Length; i++)
            {
                Assert(LuminaBundleManifest.FlagshipShowIds[i] == expected[i],
                    $"Flagship[{i}] expected '{expected[i]}', got '{LuminaBundleManifest.FlagshipShowIds[i]}'");
            }

            var mixed = new System.Collections.Generic.List<string>
            {
                "art-gallery", "basketball-arena", "celestial-pavilion", "seychelles-beach",
                "dunhuang-grotto", "snowfield-sunrise", "heidu-mountain", "coastal-retreat",
                "madagascar-island", "xiata-ancient-path", "yangshuo-karst", "neon-arena"
            };
            var pager = new LobbyPaginationStateMachine<string>(8);
            pager.SetCatalog(mixed, id => id, id => id, LuminaBundleManifest.DefaultShowIdFallback, LuminaBundleManifest.FlagshipShowIds, resetPageToZero: true);
            var page1 = pager.GetCurrentPageItems();
            Assert(page1.Count == 8, $"Expected 8 items on page 1, got {page1.Count}");
            for (int i = 0; i < expected.Length; i++)
            {
                Assert(page1[i] == expected[i], $"Lobby Page 1[{i}] expected '{expected[i]}', got '{page1[i]}'");
            }

            string realManifestPath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "StreamingAssets", "LuminaBundle", "bundle-manifest.json");
            if (File.Exists(realManifestPath))
            {
                var real = LuminaBundleManifest.ParseJson(File.ReadAllText(realManifestPath, Encoding.UTF8));
                Assert(real.Shows.Count == 8, $"Real bundle expected 8 shows, got {real.Shows.Count}");
                for (int i = 0; i < expected.Length; i++)
                {
                    Assert(real.Shows[i].Id == expected[i], $"Bundle show[{i}] expected '{expected[i]}', got '{real.Shows[i].Id}'");
                    Assert(real.ContainsFile($"ar/content/stages/{expected[i]}/premiere/stage.glb"), $"Missing GLB for {expected[i]}");
                    Assert(real.ContainsFile($"ar/xr/review/{expected[i]}.jpg"), $"Missing cover for {expected[i]}");
                }
            }
        }

        private static void TestWave3CoastalRetreatAnchorAndXiataClouds()
        {
            // Measured GLB geometry for ar/content/stages/coastal-retreat/premiere/stage.glb (Unity LH):
            //   Back sofa (m_hbbs_shafa_2): X in [-2.653, +1.911], seat cushion Y=+0.372, backrest Z <= -3.00, front edge Z=-2.310
            //   Round coffee table (m_hbbs_chaji_1): X in [-0.767, +0.405] (ctr -0.181), Y in [0.008, 0.483] (top 0.341), Z in [-0.931, +0.257]
            //   Upper terrace deck (m_hbbs_kuangjia_1): Y=-0.008, Z in [+1.430, +2.618] (drops to -0.277 beyond +2.618)
            //   LatinSolo 550-frame measured lower-body envelope: local Z in [-0.671, +0.540]
            var coastal = StageActorCasting.ResolveForStage("coastal-retreat");
            Float3 coastalUnity = MathUtil.StageRhToUnityLh(coastal.DefaultAnchorRh);
            StageAudienceSeatSpec coastalSeat = StageActorCasting.ResolveAudienceSeat("coastal-retreat");

            // 1. Audience must sit centrally on the back sofa (clear of backrest Z=-3.00 and behind sofa front Z=-2.31)
            Assert(coastalSeat.DesktopEyePosUnity.Z > -3.00f && coastalSeat.DesktopEyePosUnity.Z < -2.31f,
                $"coastal-retreat desktop eye Z ({coastalSeat.DesktopEyePosUnity.Z:F2}) must sit on main sofa cushion [-3.00, -2.31]");
            Assert(coastalSeat.DesktopEyePosUnity.X > -1.20f && coastalSeat.DesktopEyePosUnity.X < 0.80f,
                $"coastal-retreat desktop eye X ({coastalSeat.DesktopEyePosUnity.X:F2}) must sit centrally on back sofa");
            Assert(coastalSeat.DesktopEyePosUnity.Y >= 1.10f && coastalSeat.DesktopEyePosUnity.Y <= 1.35f,
                $"coastal-retreat seated eye Y ({coastalSeat.DesktopEyePosUnity.Y:F2}) must be natural seated height above 0.372m cushion");
            AssertNear(coastalSeat.XrSeatFloorPosUnity.X, coastalSeat.DesktopEyePosUnity.X, 0.01f, "coastal XR seat X");
            AssertNear(coastalSeat.XrSeatFloorPosUnity.Z, coastalSeat.DesktopEyePosUnity.Z, 0.01f, "coastal XR seat Z");
            AssertNear(coastalSeat.XrSeatFloorPosUnity.Y, 0.008f, 0.01f, "coastal XR seat carpet Y");

            // 2. Dancer must perform on the outer side of the round coffee table (Z > +0.257) with >= 0.45m worst-case 550-frame clearance
            const float tableOuterZ = 0.257f;
            const float terraceDropZ = 2.618f;
            const float latinWorstNegZ = -0.671f; // frame 214 table-level reach toward -Z
            const float latinWorstPosZ = 0.540f;  // frame 358 full-body reach toward +Z
            float minClearanceToTable = (coastalUnity.Z + latinWorstNegZ) - tableOuterZ;
            float minMarginToTerraceEdge = terraceDropZ - (coastalUnity.Z + latinWorstPosZ);
            Assert(coastalUnity.Z > tableOuterZ + 0.80f,
                $"coastal-retreat dancer Unity Z ({coastalUnity.Z:F2}) must stand cleanly outside coffee table (+0.257)");
            Assert(minClearanceToTable >= 0.45f,
                $"coastal-retreat 550-frame worst-case coffee-table clearance ({minClearanceToTable:F3}m) must be >= 0.45m");
            Assert(minMarginToTerraceEdge >= 0.45f,
                $"coastal-retreat 550-frame terrace drop-off margin ({minMarginToTerraceEdge:F3}m) must be >= 0.45m");
            AssertNear(coastalUnity.X, -0.18f, 0.05f, "coastal-retreat dancer X aligned to coffee table axis");
            AssertNear(coastalUnity.Y, -0.008f, 0.015f, "coastal-retreat dancer grounded on terrace/carpet Y");

            // 3. Four-layer depth ordering: Sofa (Audience) < Coffee Table < Dancer < Terrace Edge
            Assert(coastalSeat.DesktopEyePosUnity.Z < -0.931f && -0.931f < tableOuterZ && tableOuterZ < coastalUnity.Z && coastalUnity.Z < terraceDropZ,
                "coastal-retreat must preserve strict 4-layer depth: sofa -> coffee table -> dancer -> terrace edge");

            // 4. Sightline from seated sofa eye over coffee table outer rim (+0.257, Y=0.341) must clear dancer's feet!
            float slopeOverTable = (0.341f - coastalSeat.DesktopEyePosUnity.Y) / (tableOuterZ - coastalSeat.DesktopEyePosUnity.Z);
            float sightlineYAtDancer = coastalSeat.DesktopEyePosUnity.Y + slopeOverTable * (coastalUnity.Z - coastalSeat.DesktopEyePosUnity.Z);
            Assert(sightlineYAtDancer <= 0.05f,
                $"Seated sightline over coffee table must reveal dancer shoes (Y at dancer = {sightlineYAtDancer:F3}m)");

            // 5. Reality Console desktop pose must stay clear of right chaise sofa (X >= 1.895, Z <= -0.440) and coffee table
            Assert(coastalSeat.RealityConsoleDesktopPosUnity.X < 1.85f || coastalSeat.RealityConsoleDesktopPosUnity.Z > -0.30f,
                "coastal-retreat desktop Reality Console must not clip right chaise sofa m_hbbs_shafa_3");

            // 6. Shadow receiver coverage on outer terrace slab (m_hbbs_kuangjia_1) and carpet (m_hbbs_ditan_1) + WaterCutoffY safety
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("coastal-retreat", "m_hbbs_kuangjia_1", "OpaqueWorld", false, false, false, false, false),
                "coastal-retreat outer terrace slab m_hbbs_kuangjia_1 must receive dynamic actor shadow");
            var coastalRig = StageFusionLightingRigRegistry.GetRig("coastal-retreat");
            Assert(coastalUnity.Y > coastalRig.WaterCutoffY + 0.25f,
                $"coastal-retreat dancer floor Y ({coastalUnity.Y:F3}) must stay well above WaterCutoffY ({coastalRig.WaterCutoffY:F3})");

            // 7. Non-coastal stages preserve standard Premiere seat (0, 1.55, -4.2) and origin anchor (0, 0, 0)
            var yangshuo = StageActorCasting.ResolveForStage("yangshuo-karst");
            AssertNear(yangshuo.DefaultAnchorRh.Z, 0f, 0.001f, "yangshuo anchor Z");
            var defaultSeat = StageActorCasting.ResolveAudienceSeat("yangshuo-karst");
            AssertNear(defaultSeat.DesktopEyePosUnity.Z, -4.2f, 0.001f, "default stage desktop seat Z");
            AssertNear(defaultSeat.XrSeatFloorPosUnity.Z, -4.2f, 0.001f, "default stage XR seat Z");

            float xiataCloud2 = SpatialCloudMotion.ResolveCloudOpacity("xiata-ancient-path", "m_Flowmapyun_2", "cloud_02");
            float xiataCloud1 = SpatialCloudMotion.ResolveCloudOpacity("xiata-ancient-path", "m_Flowmapyun_1", "cloud_01");
            float yangshuoCloud = SpatialCloudMotion.ResolveCloudOpacity("yangshuo-karst", "m_yangshuo_yun", "e_yangshuo_yun_01");
            Assert(xiataCloud2 > 0.05f && xiataCloud2 <= 0.22f, $"Xiata cloud_02 opacity ({xiataCloud2}) must be heavily softened");
            Assert(xiataCloud1 > xiataCloud2 && xiataCloud1 <= 0.35f, $"Xiata cloud_01 opacity ({xiataCloud1}) must be airy and soft");
            Assert(yangshuoCloud >= 0.40f && yangshuoCloud <= 0.60f, $"Yangshuo cloud opacity ({yangshuoCloud}) must remain natural");
            Assert(!SpatialCloudMotion.ShouldHideOverlappingCloudNode("xiata-ancient-path", "cloud_02", 0), "First cloud_02 stays visible");
            Assert(SpatialCloudMotion.ShouldHideOverlappingCloudNode("xiata-ancient-path", "cloud_02", 1), "Second overlapping cloud_02 must be hidden");
            Assert(!SpatialCloudMotion.ShouldHideOverlappingCloudNode("yangshuo-karst", "e_yangshuo_yun_01", 1), "Yangshuo clouds stay visible");
        }

        private static void TestWave3UiFollowSmoothSolver()
        {
            var solver = new UiFollowSmoothSolver();
            var camPos = new Float3(0f, 1.55f, -4.2f);
            var up = new Float3(0f, 1f, 0f);

            Float3 DirForYaw(float yawDeg)
            {
                float rad = yawDeg * (MathF.PI / 180f);
                var raw = new Float3(MathF.Sin(rad) * 1.36f, -0.405f, MathF.Cos(rad) * 1.36f);
                float len = MathF.Sqrt(raw.X * raw.X + raw.Y * raw.Y + raw.Z * raw.Z);
                return new Float3(raw.X / len, raw.Y / len, raw.Z / len);
            }

            float targetDist = MathF.Sqrt(1.36f * 1.36f + 0.405f * 0.405f);
            var initPose = solver.Snap(camPos, DirForYaw(-16f), targetDist, up);
            AssertNear(initPose.AngularErrorDeg, 0f, 0.01f, "initial snap error");

            float prevAz = -16f;
            for (int i = 0; i < 20; i++)
            {
                float yaw = -16f + (32f * i / 19f);
                var pose = solver.Step(camPos, DirForYaw(yaw), targetDist, up, 1f / 60f, UiFollowSmoothSolver.DefaultDesktopStiffness);
                float az = MathF.Atan2(pose.Forward.X, pose.Forward.Z) * (180f / MathF.PI);
                Assert(az >= prevAz - 1e-3f, $"Reverse bounce detected at sweep frame {i}: prevAz={prevAz:F3}, az={az:F3}");
                prevAz = az;
            }

            float prevErr = float.MaxValue;
            float finalErr = 999f;
            for (int i = 0; i < 25; i++)
            {
                var pose = solver.Step(camPos, DirForYaw(16f), targetDist, up, 1f / 60f, UiFollowSmoothSolver.DefaultDesktopStiffness);
                Assert(pose.AngularErrorDeg <= prevErr + 1e-4f, $"Non-monotonic settle at frame {i}: prev={prevErr:F4}, cur={pose.AngularErrorDeg:F4}");
                prevErr = pose.AngularErrorDeg;
                finalErr = pose.AngularErrorDeg;
            }
            Assert(finalErr < 0.05f, $"Expected settle convergence < 0.05 deg, got {finalErr:F4}");

            var sA = new UiFollowSmoothSolver();
            var sB = new UiFollowSmoothSolver();
            sA.Snap(camPos, DirForYaw(0f), targetDist, up);
            sB.Snap(camPos, DirForYaw(0f), targetDist, up);
            var pA = sA.Step(camPos, DirForYaw(20f), targetDist, up, 1f / 60f, 16f);
            sB.Step(camPos, DirForYaw(20f), targetDist, up, 1f / 120f, 16f);
            var pB = sB.Step(camPos, DirForYaw(20f), targetDist, up, 1f / 120f, 16f);
            AssertNear(pA.AngularErrorDeg, pB.AngularErrorDeg, 0.02f, "frame-rate independence");
        }

        private static void TestWave3bBuildInfoAndFormatters()
        {
            Assert(LuminaBuildInfo.DefaultVersion == "0.6.0", $"Expected DefaultVersion 0.6.0, got {LuminaBuildInfo.DefaultVersion}");
            var src = new LuminaBuildInfoData
            {
                Version = "0.6.0",
                Branch = "letumoon/unity-native-player",
                Commit = "34786c1",
                Dirty = false,
                BuiltAt = "2026-12-31 11:45",
                Platform = "PICO",
                BundleShowCount = 8,
                BundleGsseqCount = 3,
                BundleHash = "ed0782a63006",
                BundleSummary = LuminaBuildInfo.BuildBundleSummary(8, 3, "ed0782a63006")
            };
            string json = "\uFEFF" + LuminaBuildInfo.ToJson(src);
            var parsed = LuminaBuildInfo.ParseJson(json);
            Assert(parsed.Version == "0.6.0", "Version mismatch");
            Assert(parsed.ShortBranch == "unity-native-player", $"ShortBranch expected unity-native-player, got '{parsed.ShortBranch}'");
            Assert(parsed.Commit == "34786c1" && !parsed.Dirty && parsed.CommitBadge == "34786c1", "Commit badge mismatch");
            Assert(parsed.BundleSummary == "离线8套 · ed0782a6", $"BundleSummary mismatch: '{parsed.BundleSummary}'");

            string banner = LuminaBuildInfo.FormatLobbyBanner(parsed);
            Assert(banner.Contains("unity-native-player@34786c1"), $"Banner missing branch@commit: {banner}");
            Assert(banner.Contains("2026-12-31 11:45"), $"Banner missing timestamp: {banner}");
            Assert(banner.Contains("离线8套 · ed0782a6"), $"Banner missing bundle summary: {banner}");
            Assert(LuminaBuildInfo.IsBundleHealthy(parsed), "Healthy 8-show 3-gsseq bundle must report healthy");

            string header = LuminaBuildInfo.FormatDebugHeader(parsed);
            Assert(header.Contains("v0.6.0") && header.Contains("PICO") && header.Contains("34786c1"), $"Debug header mismatch: {header}");

            // Missing .gsseq offline bundle (e.g. old Stage 3 APK or direct Editor build without sync-lumina-bundle.ps1)
            string missingGsseqSummary = LuminaBuildInfo.BuildBundleSummary(8, 0, "abc12345");
            Assert(missingGsseqSummary.Contains("缺离线.gsseq包"), $"Expected missing gsseq warning, got '{missingGsseqSummary}'");
            string missingAllSummary = LuminaBuildInfo.BuildBundleSummary(0, 0, "");
            Assert(missingAllSummary == "缺离线包", $"Expected '缺离线包', got '{missingAllSummary}'");

            var emptyData = LuminaBuildInfo.ParseJson(null);
            Assert(emptyData.Version == "0.6.0", $"Empty BuildInfo default version expected 0.6.0, got {emptyData.Version}");
            Assert(!LuminaBuildInfo.IsBundleHealthy(emptyData), "Missing build info must not report healthy");
        }

        private static void TestWave3bDebugHudDefaultsAndActorSourceFormatting()
        {
            Assert(DebugHudConfig.DefaultVisible == false, "Debug HUD must default to OFF (false)");
            Assert(!DebugHudConfig.ResolvePersistedState(hasKey: false, storedValue: 1), "Fresh install (no key) must be OFF");
            Assert(DebugHudConfig.ResolvePersistedState(hasKey: true, storedValue: 1), "Persisted ON must restore true");
            Assert(!DebugHudConfig.ResolvePersistedState(hasKey: true, storedValue: 0), "Persisted OFF must restore false");
            Assert(DebugHudConfig.FormatLobbyToggleLabel(false) == "调试信息: 关", "Lobby OFF label mismatch");
            Assert(DebugHudConfig.FormatLobbyToggleLabel(true) == "调试信息: 开", "Lobby ON label mismatch");
            Assert(DebugHudConfig.FormatDockToggleLabel(false) == "调试·关", "Dock OFF label mismatch");
            Assert(DebugHudConfig.FormatDockToggleLabel(true) == "调试·开", "Dock ON label mismatch");

            string apkLine = DebugHudConfig.FormatActorSourceLine("DH_Solo_PCG_gold_SH0_v4.gsseq", "android-apk-stored-slice", false);
            Assert(apkLine == "Actor: DH_Solo_PCG_gold_SH0_v4.gsseq (APK)", $"APK actor line mismatch: {apkLine}");

            string diskLine = DebugHudConfig.FormatActorSourceLine("LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq", "streaming-assets-disk", false);
            Assert(diskLine == "Actor: LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq (OfflineBundle)", $"Disk actor line mismatch: {diskLine}");

            string fbLine = DebugHudConfig.FormatActorSourceLine("FTC1 (id01)", "fallback", true, "missing-offline-bundle-manifest");
            Assert(fbLine == "FALLBACK: FTC1 (id01) [missing-offline-bundle-manifest]", $"Fallback line mismatch: {fbLine}");
        }

        private static void TestWave3bGsseqApkRealAndAndroidUri()
        {
            // 1. Android jar:file:// URI extraction fallback
            Assert(GsseqApkSliceResolver.TryExtractApkPathFromStreamingAssetsUri(
                "jar:file:///data/app/~~MIOub/com.i3dv.luminaplayer-abc/base.apk!/assets", out string extractedApk),
                "Failed to extract APK path from Android StreamingAssets URI");
            Assert(extractedApk == "/data/app/~~MIOub/com.i3dv.luminaplayer-abc/base.apk", $"Unexpected APK path: {extractedApk}");
            Assert(!GsseqApkSliceResolver.TryExtractApkPathFromStreamingAssetsUri("C:\\StreamingAssets", out _),
                "Desktop path must not parse as jar:file:// URI");

            // 2. Real 1.58 GiB Wave 3 PICO APK zero-copy STORED slice + live Frame 0 decode check
            string picoDir = @"D:\Projects\i3DV\4D-Editing-Results\test-results\unity-pico";
            string apkPath = Path.Combine(picoDir, "LuminaPlayer-wave3-34786c1.apk");
            if (File.Exists(apkPath))
            {
                using var fs = new FileStream(apkPath, FileMode.Open, FileAccess.Read, FileShare.Read);
                Assert(fs.Length > 1_500_000_000L, $"Expected >1.5 GB APK, got {fs.Length}");

                foreach (string rel in StageActorCasting.AuthoritativeGsseqBundleRelPaths)
                {
                    string apkEntry = "assets/LuminaBundle/" + rel;
                    bool ok = GsseqApkSliceResolver.TryResolveStoredEntrySlice(fs, apkEntry, out long dataOffset, out long dataLen);
                    Assert(ok, $"Failed to resolve STORED entry in real 1.58 GiB APK: {apkEntry}");
                    Assert(dataOffset > 1_000_000L && dataLen > 100_000_000L,
                        $"Invalid slice bounds for {apkEntry}: off={dataOffset}, len={dataLen}");

                    var manifest = GsseqContainer.ParseFromStream(fs, Path.GetFileName(rel), dataOffset, dataLen);
                    Assert(manifest.Version == 4 && manifest.Codec == "chunk-4dv" && manifest.Frames.Length >= 250,
                        $"Unexpected manifest inside APK for {rel}: v{manifest.Version} {manifest.Codec} {manifest.Frames.Length}f");

                    // Decode frame 0 straight from the raw APK byte offset (proving zero-copy Android playback end-to-end!)
                    var f0Entry = manifest.Frames[0];
                    byte[] payload = new byte[f0Entry.ByteLength];
                    fs.Position = dataOffset + f0Entry.Offset;
                    int read = 0;
                    while (read < payload.Length)
                    {
                        int r = fs.Read(payload, read, payload.Length - read);
                        Assert(r > 0, "Truncated frame 0 read inside APK");
                        read += r;
                    }
                    using var decoded = GsseqContainer.DecodeFrame(manifest.Codec, payload, computeCalibration: true, usePool: true);
                    Assert(decoded.Count > 20000 && decoded.Count <= 120000,
                        $"Decoded frame 0 splat count out of range for {rel}: {decoded.Count}");
                }
            }
        }

        private static void TestWave4bPicoStereoBlackScreenPrevention(string repoRoot)
        {
            string splatFeaturePath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "Rendering", "GaussianSplatRenderFeature.cs");
            string splatFeature = File.ReadAllText(splatFeaturePath);
            Assert(splatFeature.Contains("RenderPassEvent.BeforeRenderingOpaques"),
                "GaussianSplatRenderFeature must schedule GPU compute sort at BeforeRenderingOpaques to keep Opaques+Splats+Transparents in a single Vulkan NativeRenderPass");
            Assert(splatFeature.Contains("GaussianSplatSortPass") && splatFeature.Contains("GaussianSplatDrawPass"),
                "GaussianSplatRenderFeature must split Compute sort pass from Raster draw pass");
            Assert(splatFeature.Contains("builder.EnableFoveatedRasterization("),
                "GaussianSplatDrawPass must match URP DrawObjectsPass EnableFoveatedRasterization to prevent PassBreakReason.FRStateMismatch splitting the memoryless NativeRenderPass");
            Assert(splatFeature.Contains("builder.SetRenderAttachmentDepth(resourceData.activeDepthTexture, AccessFlags.Write)"),
                "GaussianSplatDrawPass must use AccessFlags.Write on activeDepthTexture to match DrawObjectsPass/DrawSkyboxPass SubPassFlags.None");
            Assert(!splatFeature.Contains("requiresIntermediateTexture = true"),
                "GaussianSplatRenderFeature must never force requiresIntermediateTexture = true (Heisenberg capture trap)");

            string openXrAssetPath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "XR", "Settings", "OpenXRPackageSettings.asset");
            string openXrAsset = File.ReadAllText(openXrAssetPath);
            Assert(openXrAsset.Contains("m_optimizeBufferDiscards: 1"),
                "OpenXRPackageSettings.asset must keep m_optimizeBufferDiscards: 1 (paired with PreOpaqueSort single NativeRenderPass) for locked 72Hz on PICO Adreno");
            Assert(openXrAsset.Contains("m_foveatedRenderingApi: 1"),
                "OpenXRPackageSettings.asset must keep m_foveatedRenderingApi: 1 (SRPFoveation) for Adreno tile-GPU foveation efficiency");

            string urpRendererPath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Settings", "LuminaURPRenderer.asset");
            string urpRenderer = File.ReadAllText(urpRendererPath);
            Assert(urpRenderer.Contains("m_UseNativeRenderPass: 1") && urpRenderer.Contains("m_IntermediateTextureMode: 0"),
                "LuminaURPRenderer.asset must keep NativeRenderPass=1 and IntermediateTextureMode=Auto(0) for Adreno tile-GPU single-pass efficiency");

            string hwFeaturePath = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "XR", "LuminaOpenXrHardwareFeature.cs");
            string hwFeature = File.ReadAllText(hwFeaturePath);
            Assert(hwFeature.Contains("allowBlendModeReset: false"),
                "LuminaOpenXrHardwareFeature must suppress SetEnvironmentBlendMode during OnSessionDestroy/OnInstanceDestroy to avoid SIGSEGV in NativeConfig_SetEnvironmentBlendMode");
        }

        private static void TestWave45StageFusionLightingRigAndProjection()
        {
            string[] flagships =
            {
                "yangshuo-karst", "xiata-ancient-path", "heidu-mountain", "coastal-retreat",
                "madagascar-island", "seychelles-beach", "snowfield-sunrise", "basketball-arena"
            };

            foreach (string sid in flagships)
            {
                Assert(StageFusionLightingRigRegistry.HasDedicatedRig(sid), $"Missing StageFusionLightingRig for '{sid}'");
                var rig = StageFusionLightingRigRegistry.GetRig(sid, mrPassthroughMode: false);
                Assert(!rig.UseTransparentCatcher, $"Flagship '{sid}' must use inline shadow shading, not transparent catcher");
                Assert(rig.GroundBounceStrength > 0.05f && rig.GroundBounceStrength <= 0.30f, $"Invalid GroundBounceStrength on '{sid}'");
                Assert(rig.Phase2 != null && rig.Phase2.IrradianceSH9 != null && rig.Phase2.IrradianceSH9.Length == 9,
                    $"Phase 2 SH9 reserve missing on '{sid}'");
                Assert(rig.Phase2.IrradianceSH9[0].X > 0.35f && rig.Phase2.IrradianceSH9[0].X < 1.35f,
                    $"Phase 2 SH9 L0 calibrated out of range on '{sid}': {rig.Phase2.IrradianceSH9[0].X}");
                Assert(rig.Phase2.FresnelRimStrength > 0.10f && rig.Phase2.FresnelRimStrength <= 0.60f,
                    $"Phase 2 Fresnel rim calibrated out of range on '{sid}': {rig.Phase2.FresnelRimStrength}");

                // Geometric proof: head point (anchor + (0, H, 0)) and its exact ground shadow ray hit must map to identical Sun UV!
                var anchor = new Float3(0.35f, 0f, -0.42f);
                const float height = 1.62f;
                var frame = StageFusionLightingRigRegistry.ComputeProjectionFrame(anchor, 0f, height, rig, contactAoEnabled: true);
                AssertNear(frame.SunDirUnity.Length, 1.0f, 1e-4f, $"SunDirUnity unit length on '{sid}'");
                Assert(frame.SunDirUnity.Y > 0.20f, $"SunDirUnity elevation too grazing on '{sid}': y={frame.SunDirUnity.Y}");

                Float3 headPos = new Float3(anchor.X, height, anchor.Z);
                float rayT = height / frame.SunDirUnity.Y;
                Float3 groundShadowHit = new Float3(
                    headPos.X - frame.SunDirUnity.X * rayT,
                    0f,
                    headPos.Z - frame.SunDirUnity.Z * rayT);

                Float2 uvHead = frame.ProjectWorldToSunUv(headPos);
                Float2 uvGround = frame.ProjectWorldToSunUv(groundShadowHit);
                AssertNear(uvHead.X, uvGround.X, 1e-4f, $"Sun UV.u alignment on '{sid}'");
                AssertNear(uvHead.Y, uvGround.Y, 1e-4f, $"Sun UV.v alignment on '{sid}'");
                Assert(uvHead.X > 0.05f && uvHead.X < 0.95f && uvHead.Y > 0.05f && uvHead.Y < 0.95f,
                    $"Head shadow UV out of bounds on '{sid}': ({uvHead.X:F3}, {uvHead.Y:F3})");

                // Nadir AO center must map to (0.5, 0.5)
                Float2 uvNadir = frame.ProjectWorldToNadirUv(anchor);
                AssertNear(uvNadir.X, 0.5f, 1e-4f, $"Nadir center u on '{sid}'");
                AssertNear(uvNadir.Y, 0.5f, 1e-4f, $"Nadir center v on '{sid}'");
            }

            // Snowfield 4.1 deg sunrise must clamp to 13 deg projection elevation while preserving azimuth
            var snowRig = StageFusionLightingRigRegistry.GetRig("snowfield-sunrise");
            Float3 snowSun = snowRig.ResolveSunDirUnity();
            float snowElevDeg = MathF.Asin(snowSun.Y) * (180f / MathF.PI);
            AssertNear(snowElevDeg, 13.0f, 0.1f, "Snowfield clamped elevation");
            Assert(snowRig.SunBoxForwardExtent >= 5.5f, "Snowfield must use elongated forward projection box");

            // Water cutoff Y verification on river/ocean stages
            AssertNear(StageFusionLightingRigRegistry.GetRig("yangshuo-karst").WaterCutoffY, -0.35f, 1e-3f, "Yangshuo WaterCutoffY");
            AssertNear(StageFusionLightingRigRegistry.GetRig("madagascar-island").WaterCutoffY, -0.30f, 1e-3f, "Madagascar WaterCutoffY");

            // MR Passthrough dedicated rig must activate transparent catcher
            var mrRig = StageFusionLightingRigRegistry.GetRig("yangshuo-karst", mrPassthroughMode: true);
            Assert(mrRig.StageId == StageFusionLightingRigRegistry.MrPassthroughRigId && mrRig.UseTransparentCatcher,
                "MR passthrough must resolve to transparent shadow catcher rig");
        }

        private static void TestWave45ShadowQualitySwitchesAndBoundaries()
        {
            // 1. Low preset defaults to ActorFusion=true + Eco shadow (192^2, stride=6, 1 blur, no Layer B)
            var low = GraphicsQualityConfig.GetPreset(QualityPresetId.Low);
            var bal = GraphicsQualityConfig.GetPreset(QualityPresetId.Balanced);
            var high = GraphicsQualityConfig.GetPreset(QualityPresetId.High);
            Assert(low.ActorFusion && low.DynamicShadow == DynamicShadowMode.Realistic,
                "Wave 4.5 Low preset must default to ActorFusion=true with Eco auto-scaling");

            var pLow = StageFusionLightingRigRegistry.ResolveQualityProfile(low, isMobileOrXr: true);
            Assert(pLow.Tier == ActorShadowTier.Eco && pLow.SunMapSize == 192 && pLow.SunStride == 6 &&
                   pLow.BlurLevels == 1 && !pLow.EnableContactAo && !pLow.CastProps,
                "Low preset must resolve to Eco shadow profile");

            var pBal = StageFusionLightingRigRegistry.ResolveQualityProfile(bal, isMobileOrXr: true);
            Assert(pBal.Tier == ActorShadowTier.Balanced && pBal.SunMapSize == 256 && pBal.SunStride == 3 &&
                   pBal.BlurLevels == 2 && pBal.EnableContactAo && pBal.ContactAoSize == 128 && !pBal.CastProps,
                "Balanced preset must resolve to 256^2 + 2 Kawase + 128^2 Contact AO");
            Assert(pBal.EstimateVramBytes() > 300_000 && pBal.EstimateVramBytes() < 420_000,
                $"Balanced VRAM footprint expected ~0.35 MB, got {pBal.EstimateVramBytes()} B");

            var pHighPc = StageFusionLightingRigRegistry.ResolveQualityProfile(high, isMobileOrXr: false);
            var pHighPico = StageFusionLightingRigRegistry.ResolveQualityProfile(high, isMobileOrXr: true);
            Assert(pHighPc.Tier == ActorShadowTier.High && pHighPc.SunMapSize == 512 && pHighPc.SunStride == 2 &&
                   pHighPc.BlurLevels == 3 && pHighPc.UseRotatedVogel && pHighPc.ContactAoSize == 192 && pHighPc.CastProps,
                "High PC profile mismatch");
            Assert(pHighPico.SunMapSize == 384 && pHighPico.CastProps, "High PICO profile must use 384^2");

            // Phase 2 ESM/VSM RGBA16F evolution hook doubles Sun RT memory cleanly
            var pBalP2 = StageFusionLightingRigRegistry.ResolveQualityProfile(bal, isMobileOrXr: true, ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F);
            Assert(pBalP2.EstimateVramBytes() > pBal.EstimateVramBytes(), "Phase 2 RGBA16F hook must scale VRAM cleanly");

            // 2. Dual-layer zero-cost switches: Dock ActorFusion=false OR QualityPanel DynamicShadow=Off -> 0 B VRAM
            var fusionOff = bal;
            fusionOff.ActorFusion = false;
            var pFusionOff = StageFusionLightingRigRegistry.ResolveQualityProfile(fusionOff, isMobileOrXr: true);
            Assert(!pFusionOff.IsEnabled && pFusionOff.EstimateVramBytes() == 0L, "ActorFusion=false must yield 0 B VRAM");

            var shadowOff = high;
            shadowOff.DynamicShadow = DynamicShadowMode.Off;
            var pShadowOff = StageFusionLightingRigRegistry.ResolveQualityProfile(shadowOff, isMobileOrXr: false);
            Assert(!pShadowOff.IsEnabled && pShadowOff.EstimateVramBytes() == 0L, "DynamicShadow=Off must yield 0 B VRAM");

            var forcedEco = high;
            forcedEco.DynamicShadow = DynamicShadowMode.Eco;
            var pForcedEco = StageFusionLightingRigRegistry.ResolveQualityProfile(forcedEco, isMobileOrXr: false);
            Assert(pForcedEco.Tier == ActorShadowTier.Eco && pForcedEco.SunMapSize == 192, "DynamicShadow=Eco override must force Eco");

            // JSON round-trip + legacy JSON without dynamicShadow upgrades to Realistic
            string sJson = GraphicsQualityConfig.SerializeToJson(shadowOff);
            var sRestored = GraphicsQualityConfig.DeserializeFromJson(sJson);
            Assert(sRestored.DynamicShadow == DynamicShadowMode.Off, "DynamicShadow JSON round-trip failed");
            var legacyRestored = GraphicsQualityConfig.DeserializeFromJson("{\"renderScale\":1.0,\"msaa\":4,\"foveation\":\"low\",\"actorFusion\":true}");
            Assert(legacyRestored.DynamicShadow == DynamicShadowMode.Realistic, "Legacy JSON must default DynamicShadow to Realistic");

            // 3. Palm Mode smooth fade & zero-cost skip
            float wStage = StageFusionLightingRigRegistry.ComputeTargetStageShadowWeight(1.62f, 1.62f, 0f, 0f, palmModeActive: false);
            AssertNear(wStage, 1.0f, 1e-4f, "Full stage actor shadow weight must be 1.0");
            float wPalm = StageFusionLightingRigRegistry.ComputeTargetStageShadowWeight(0.28f, 1.62f, 1.1f, 0f, palmModeActive: true);
            AssertNear(wPalm, 0.0f, 1e-4f, "Palm mode target shadow weight must be 0.0");
            float wStep = 1.0f;
            for (int i = 0; i < 20; i++)
                wStep = StageFusionLightingRigRegistry.StepStageShadowWeight(wStep, 0f, 0.016f, 0.25f);
            Assert(wStep == 0f, $"Palm fade should reach exact 0.0 within 0.32s, got {wStep}");

            // 4. Dual-actor swap (fxMode 14/15) complementary optical depth conservation
            for (int pi = 0; pi <= 10; pi++)
            {
                float prog = pi * 0.1f;
                for (int yi = 0; yi <= 10; yi++)
                {
                    float y = yi * 0.1f;
                    float vOut = StageFusionLightingRigRegistry.EvaluateDualScanShadowVisibility(14, y, prog);
                    float vIn = StageFusionLightingRigRegistry.EvaluateDualScanShadowVisibility(15, y, prog);
                    AssertNear(vOut + vIn, 1.0f, 1e-4f, $"DualScan conservation at y={y:F1}, p={prog:F1}");
                }
            }

            // 5. Material receiver classifier on real GLB material names
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("yangshuo-karst", "g_yangshuo_ground_06_m", "ground", false, false, false, false, false), "Yangshuo ground must receive shadow");
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("yangshuo-karst", "r_yangshuo_shitou_01_m", "rock", false, false, false, false, false), "Yangshuo pebble rock must receive shadow");
            Assert(!StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("yangshuo-karst", "m_yangshuo_shan_07", "h_yangshuo_shan_07", false, false, false, false, false), "Yangshuo distant mountain must NOT receive shadow");
            Assert(!StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("yangshuo-karst", "h_yangshuo_sky_02_m", "sky", true, false, false, false, false), "Sky dome must NOT receive shadow");
            Assert(!StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("yangshuo-karst", "m_yangshuo_water_02", "water", false, true, false, false, false), "Water must NOT receive shadow");
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("coastal-retreat", "m_hbbs_chaji_1", "chaji", false, false, false, false, false), "Coastal Retreat coffee table must receive shadow");
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("coastal-retreat", "m_hbbs_ditan_1", "ditan", false, false, false, false, false), "Coastal Retreat carpet must receive shadow");
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("seychelles-beach", "m_saisheer_dibiao_1", "sand", false, false, false, false, false), "Seychelles sand must receive shadow");
            Assert(!StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("seychelles-beach", "m_saisheer_shadow", "dibiao_shadow1", false, false, true, false, false), "Seychelles palm flipbook must NOT receive shadow");
            Assert(StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("basketball-arena", "Maple", "Maple", false, false, false, false, false), "Basketball Maple floor must receive shadow");
            Assert(!StageFusionLightingRigRegistry.ShouldMaterialReceiveActorShadow("basketball-arena", "Truss North", "Truss North", false, false, false, false, false), "Basketball ceiling truss must NOT receive shadow");

            // 6. AutomationCommandParser Wave 4.5 actions
            var reqShadow = AutomationCommandParser.ParseActionJson("{\"action\":\"set_dynamic_shadow\",\"dynamicShadow\":\"off\"}");
            Assert(reqShadow.Action == "set_dynamic_shadow" && reqShadow.DynamicShadow == "off", "Parse set_dynamic_shadow failed");
            var reqQ = AutomationCommandParser.ParseActionJson("{\"action\":\"set_quality_option\",\"dynamicShadow\":\"eco\",\"actorFusion\":true}");
            Assert(reqQ.DynamicShadow == "eco" && reqQ.ActorFusion == true, "Parse set_quality_option dynamicShadow failed");
            var reqXray = AutomationCommandParser.ParseActionJson("{\"action\":\"set_xray\",\"xrayMode\":2}");
            Assert(reqXray.Action == "set_xray" && reqXray.XrayMode == 2, "Parse set_xray failed");
        }

        private static void TestWave5OneEuroFilterJitterAndSaccade()
        {
            var filter = new OneEuroDirectionFilter(minCutoff: 1.2f, beta: 3.5f, dCutoff: 1.0f);
            float dt = 1f / 72f;
            Float3 center = new Float3(0f, 0f, 1f);

            // Warm up on center gaze
            for (int i = 0; i < 10; i++)
                filter.Filter(center, dt);

            // Inject +/- 1.2 deg high-frequency ocular micro-tremor at 72Hz
            float jitterRad = 1.2f * (MathF.PI / 180f);
            float maxOutErrDeg = 0f;
            for (int i = 0; i < 72; i++)
            {
                float sign = (i % 2 == 0) ? 1f : -1f;
                Float3 noisy = new Float3(MathF.Sin(jitterRad * sign), MathF.Sin(jitterRad * 0.5f * -sign), MathF.Cos(jitterRad));
                Float3 smooth = filter.Filter(noisy, dt);
                float errDeg = OneEuroDirectionFilter.AngleDegrees(center, smooth);
                if (errDeg > maxOutErrDeg) maxOutErrDeg = errDeg;
            }
            Assert(maxOutErrDeg < 0.35f, $"Expected micro-jitter attenuation < 0.35 deg, got {maxOutErrDeg:F3} deg");

            // Rapid 22 deg horizontal saccade must converge quickly (< 150ms)
            float sacRad = 22f * (MathF.PI / 180f);
            Float3 saccadeTarget = new Float3(MathF.Sin(sacRad), 0f, MathF.Cos(sacRad));
            Float3 cur = center;
            for (int i = 0; i < 10; i++) // ~138ms
                cur = filter.Filter(saccadeTarget, dt);
            float remDeg = OneEuroDirectionFilter.AngleDegrees(cur, saccadeTarget);
            Assert(remDeg < 3.5f, $"Saccade lagged too far after 10 frames: remaining {remDeg:F2} deg");
        }

        private static void TestWave5BlinkHoldAndBellSpikeRejection()
        {
            var stab = new GazeStabilizer();
            float dt = 1f / 72f;
            Float3 eyeOrigin = new Float3(0f, 1.55f, -4.2f);
            Float3 gazeA = OneEuroDirectionFilter.NormalizeOrFallback(new Float3(0.18f, 0.02f, 1f), new Float3(0f, 0f, 1f));
            Float3 headDir = new Float3(0f, 0f, 1f);

            // Establish steady EyeGaze on target A
            GazeFrameOutput o = default;
            for (int i = 0; i < 10; i++)
            {
                o = stab.Step(new GazeFrameInput(
                    isXrOrSimulated: true, legacyRayEnabled: false,
                    eyeHardwareSupported: true, eyePermissionAuthorized: true, eyeTracked: true,
                    rawEyeOrigin: eyeOrigin, rawEyeDirection: gazeA,
                    headOrigin: eyeOrigin, headDirection: headDir,
                    pinchClose01: 0f, confirmPressed: false, deltaTime: dt));
                stab.ResolveStableTarget("show:yangshuo-karst", o.AimDirection, dt);
            }
            Assert(o.Mode == GazePointerMode.EyeGaze && o.EyeTrackingActive, "Should be in active EyeGaze");
            Assert(stab.StableHoveredTargetId == "show:yangshuo-karst", "Target A should be stably hovered");

            // Bell's phenomenon upward eye-roll (+28 deg jump in 1 frame) must be rejected into blink hold
            Float3 bellSpike = OneEuroDirectionFilter.NormalizeOrFallback(new Float3(0.18f, 0.55f, 0.82f), gazeA);
            o = stab.Step(new GazeFrameInput(
                isXrOrSimulated: true, legacyRayEnabled: false,
                eyeHardwareSupported: true, eyePermissionAuthorized: true, eyeTracked: true,
                rawEyeOrigin: eyeOrigin, rawEyeDirection: bellSpike,
                headOrigin: eyeOrigin, headDirection: headDir,
                pinchClose01: 0f, confirmPressed: false, deltaTime: dt));
            Assert(o.InBlinkHold && o.Mode == GazePointerMode.EyeGaze, "Bell spike must enter blink hold without dropping to HeadGaze");
            Assert(OneEuroDirectionFilter.AngleDegrees(o.AimDirection, gazeA) < 1.0f, "Bell spike must not jerk aim ray upward");

            // Full tracking dropout for 200ms (inside 250ms blink hold window): stays in EyeGaze with frozen ray!
            for (int i = 0; i < 14; i++) // 14 / 72 = 0.194s
            {
                o = stab.Step(new GazeFrameInput(
                    isXrOrSimulated: true, legacyRayEnabled: false,
                    eyeHardwareSupported: true, eyePermissionAuthorized: true, eyeTracked: false,
                    rawEyeOrigin: eyeOrigin, rawEyeDirection: default,
                    headOrigin: eyeOrigin, headDirection: headDir,
                    pinchClose01: 0f, confirmPressed: false, deltaTime: dt));
            }
            Assert(o.Mode == GazePointerMode.EyeGaze && o.InBlinkHold && o.EyeTrackingActive,
                $"200ms blink must stay in EyeGaze blink hold, got mode={o.Mode}, hold={o.InBlinkHold}");
            Assert(OneEuroDirectionFilter.AngleDegrees(o.AimDirection, gazeA) < 1.0f, "Blink hold must preserve last valid aim ray");
        }

        private static void TestWave5PrePinchFocusLockAndHysteresis()
        {
            var stab = new GazeStabilizer();
            float dt = 1f / 72f;
            Float3 origin = new Float3(0f, 1.55f, -4.2f);
            Float3 dirBtnA = OneEuroDirectionFilter.NormalizeOrFallback(new Float3(-0.15f, -0.05f, 1f), new Float3(0f, 0f, 1f));
            Float3 dirAway = OneEuroDirectionFilter.NormalizeOrFallback(new Float3(0.45f, 0.20f, 1f), new Float3(0f, 0f, 1f));

            // Settle EyeGaze on button A
            GazeFrameOutput o = default;
            for (int i = 0; i < 12; i++)
            {
                o = stab.Step(new GazeFrameInput(
                    true, false, true, true, true,
                    origin, dirBtnA, origin, dirBtnA,
                    pinchClose01: 0f, confirmPressed: false, deltaTime: dt));
                stab.ResolveStableTarget("dock:play", o.AimDirection, dt);
            }
            Assert(stab.StableHoveredTargetId == "dock:play", "Button A must be hovered");

            // 1. Target hysteresis: brief 60ms micro-drift off border (< 120ms) keeps dock:play hovered
            for (int i = 0; i < 4; i++)
            {
                string stable = stab.ResolveStableTarget(null, dirBtnA, dt);
                Assert(stable == "dock:play", $"Hysteresis grace failed at frame {i}: got '{stable}'");
            }

            // 2. Pre-pinch focus lock: user begins pinching (pinchClose01=0.45) and eyes flick away toward dirAway
            o = stab.Step(new GazeFrameInput(
                true, false, true, true, true,
                origin, dirAway, origin, dirBtnA,
                pinchClose01: 0.45f, confirmPressed: false, deltaTime: dt));
            Assert(o.PrePinchLocked, "Pre-pinch lock must engage when pinchClose01 >= 0.35");
            Assert(OneEuroDirectionFilter.AngleDegrees(o.AimDirection, dirBtnA) < 1.5f,
                "Pre-pinch lock must hold button A direction even after eyes glance away");
            string lockedTarget = stab.ResolveStableTarget("dock:exit", o.AimDirection, dt);
            Assert(lockedTarget == "dock:play", $"Pre-pinch lock must hold dock:play, got '{lockedTarget}'");

            // Release pinch and verify lock expires after ~110ms window
            for (int i = 0; i < 12; i++) // 166ms > 110ms
            {
                o = stab.Step(new GazeFrameInput(
                    true, false, true, true, true,
                    origin, dirAway, origin, dirAway,
                    pinchClose01: 0f, confirmPressed: false, deltaTime: dt));
            }
            Assert(!o.PrePinchLocked, "Pre-pinch lock must release after 110ms window when fingers open");
        }

        private static void TestWave5GazeModeFallbackAndZeroRayPolicy()
        {
            // 1. Persisted LegacyRay default OFF + zero-ray subtle reticle rules
            Assert(GazePointerConfig.DefaultLegacyRayEnabled == false, "Legacy ray must default OFF");
            Assert(!GazePointerConfig.ResolvePersistedLegacyRay(hasKey: false, storedValue: 1), "Fresh install must keep legacy ray OFF");
            Assert(GazePointerConfig.ResolvePersistedLegacyRay(hasKey: true, storedValue: 1), "Persisted ON must restore true");
            Assert(!GazePointerConfig.ResolvePersistedLegacyRay(hasKey: true, storedValue: 0), "Persisted OFF must restore false");

            Assert(!GazePointerConfig.ShouldShowSubtleReticle(GazePointerMode.EyeGaze, hasInteractiveHit: true),
                "EyeGaze MUST have 0 reticle dot even when hitting UI (pure spatial highlight)");
            Assert(!GazePointerConfig.ShouldShowSubtleReticle(GazePointerMode.EyeGaze, hasInteractiveHit: false),
                "EyeGaze watching stage must hide reticle");
            Assert(GazePointerConfig.ShouldShowSubtleReticle(GazePointerMode.HeadGaze, hasInteractiveHit: true),
                "HeadGaze fallback must show subtle reticle when hitting interactive UI");
            Assert(!GazePointerConfig.ShouldShowSubtleReticle(GazePointerMode.HeadGaze, hasInteractiveHit: false),
                "HeadGaze watching stage/dancer MUST hide reticle");
            Assert(!GazePointerConfig.ShouldShowSubtleReticle(GazePointerMode.DesktopMouse, hasInteractiveHit: true),
                "DesktopMouse must not show XR reticle");

            // 2. EyeGaze -> HeadGaze seamless fallback (>0.60s tracking loss) and 3-frame recovery
            var stab = new GazeStabilizer();
            float dt = 0.05f;
            Float3 origin = new Float3(0f, 1.55f, -4.2f);
            Float3 eyeDir = OneEuroDirectionFilter.NormalizeOrFallback(new Float3(0.2f, 0f, 1f), new Float3(0f, 0f, 1f));
            Float3 headDir = new Float3(0f, 0f, 1f);

            var o = stab.Step(new GazeFrameInput(true, false, true, true, true, origin, eyeDir, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.EyeGaze && o.EyeTrackingActive, "Initial valid eye sample must be EyeGaze");

            // Lose eye tracking for 0.70s (> 0.60s fallback timeout)
            for (int i = 0; i < 14; i++)
                o = stab.Step(new GazeFrameInput(true, false, true, true, false, origin, default, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.HeadGaze && !o.EyeTrackingActive, "Prolonged eye loss must auto-fallback to HeadGaze");

            // 1st & 2nd recovered frame stay HeadGaze; 3rd consecutive valid frame recovers seamlessly to EyeGaze
            o = stab.Step(new GazeFrameInput(true, false, true, true, true, origin, eyeDir, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.HeadGaze, "1st recovery frame must wait for stability");
            o = stab.Step(new GazeFrameInput(true, false, true, true, true, origin, eyeDir, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.HeadGaze, "2nd recovery frame must wait for stability");
            o = stab.Step(new GazeFrameInput(true, false, true, true, true, origin, eyeDir, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.EyeGaze && o.EyeTrackingActive, "3rd valid frame must recover to EyeGaze");

            // Manual LegacyRay toggle overrides cleanly; turning OFF returns to EyeGaze
            o = stab.Step(new GazeFrameInput(true, true, true, true, true, origin, eyeDir, origin, headDir, 0f, false, dt));
            Assert(o.Mode == GazePointerMode.LegacyRay, "LegacyRay debug toggle must switch mode to LegacyRay");

            // PICO 4 Ultra (eyeHardwareSupported=false) immediately runs HeadGaze with zero error
            var stab4u = new GazeStabilizer();
            var o4u = stab4u.Step(new GazeFrameInput(true, false, eyeHardwareSupported: false, eyePermissionAuthorized: false, eyeTracked: false,
                origin, default, origin, headDir, 0f, false, dt));
            Assert(o4u.Mode == GazePointerMode.HeadGaze && !o4u.EyeTrackingActive, "Unsupported HMD must run HeadGaze");

            // Non-XR desktop mode runs DesktopMouse
            var oDesk = stab4u.Step(new GazeFrameInput(false, false, false, false, false, origin, default, origin, headDir, 0f, false, dt));
            Assert(oDesk.Mode == GazePointerMode.DesktopMouse, "Desktop non-XR must be DesktopMouse");
        }

        private static void TestWave5LookPinchMoveAndAutomationParser()
        {
            // Look-Pinch-Move indirect displacement: hand moves +0.20m right & +0.10m up -> prop follows with 1.45x gain
            Float3 eye = new Float3(0f, 1.55f, -4.2f);
            Float3 objStart = new Float3(-0.78f, 0.062f, -1.22f);
            Float3 handStart = new Float3(0.20f, 1.10f, -3.70f);
            Float3 handMoved = new Float3(0.40f, 1.25f, -3.50f);

            Float3 nextObj = LookPinchMoveCalculator.ComputeTargetPosition(objStart, handStart, handMoved, eye, 1.5f);
            AssertNear(nextObj.X, objStart.X + 0.30f, 0.01f, "Look-Pinch-Move X");
            AssertNear(nextObj.Y, objStart.Y + 0.225f, 0.01f, "Look-Pinch-Move Y");
            AssertNear(nextObj.Z, objStart.Z + 0.30f, 0.01f, "Look-Pinch-Move Z");

            // Throw velocity clamps safely and gives gentle forward arc if hand velocity is near zero
            Float3 gentleThrow = LookPinchMoveCalculator.ComputeThrowVelocity(new Float3(0f, 0f, 0f), new Float3(0f, 0f, 1f));
            Assert(gentleThrow.Z > 1.0f && gentleThrow.Y > 0.5f, "Zero-flick release should produce gentle forward arc");
            Float3 fastThrow = LookPinchMoveCalculator.ComputeThrowVelocity(new Float3(0f, 2f, 10f), new Float3(0f, 0f, 1f), maxSpeed: 5.5f);
            float fastMag = MathF.Sqrt(fastThrow.X * fastThrow.X + fastThrow.Y * fastThrow.Y + fastThrow.Z * fastThrow.Z);
            Assert(fastMag <= 5.51f, $"Throw velocity exceeded clamp: {fastMag:F2}");

            // AutomationCommandParser Wave 5 actions
            var req = AutomationCommandParser.ParseActionJson(
                "{\"action\":\"set_gaze_sim\",\"mode\":\"eye\",\"target\":\"show:yangshuo-karst\",\"eyeTracked\":true,\"pinchClose\":0.42,\"confirm\":true,\"hand\":\"left\"}");
            Assert(req.Action == "set_gaze_sim", "Action mismatch");
            Assert(req.GazeMode == "eye", "GazeMode mismatch");
            Assert(req.TargetId == "show:yangshuo-karst", "TargetId mismatch");
            Assert(req.EyeTracked == true, "EyeTracked mismatch");
            AssertNear(req.PinchClose01 ?? 0f, 0.42f, 0.001f, "PinchClose01");
            Assert(req.Confirm == true && req.Hand == "left", "Confirm/Hand mismatch");
        }

        private static void TestWave5Phase2DockErgonomicsAndHitSlop()
        {
            // Verify all 3 rows have balanced total width (~1.03m - 1.06m) so 16:9 PC and VR FOV stay clean
            float w0 = DockErgonomicsSpec.SumRowWidth(DockErgonomicsSpec.Row0);
            float w1 = DockErgonomicsSpec.SumRowWidth(DockErgonomicsSpec.Row1);
            float w2 = DockErgonomicsSpec.SumRowWidth(DockErgonomicsSpec.Row2);
            Assert(w0 >= 1.00f && w0 <= 1.08f, $"Row0 width out of balance: {w0:F3}m");
            Assert(w1 >= 1.00f && w1 <= 1.08f, $"Row1 width out of balance: {w1:F3}m");
            Assert(w2 >= 1.00f && w2 <= 1.08f, $"Row2 width out of balance: {w2:F3}m");
            Assert(DockErgonomicsSpec.Row1.Length + DockErgonomicsSpec.Row2.Length == 13,
                "All 13 expanded Dock buttons must be preserved across Row1 + Row2");

            // Every interactive button across Row0, Row1, Row2 must guarantee >= 5.8 deg effective angular width at 0.98m
            var allRows = new[] { (0, DockErgonomicsSpec.Row0), (1, DockErgonomicsSpec.Row1), (2, DockErgonomicsSpec.Row2) };
            int interactiveCount = 0;
            foreach (var (rowIdx, cells) in allRows)
            {
                for (int i = 0; i < cells.Length; i++)
                {
                    var c = cells[i];
                    if (c.Id == "title") continue;
                    interactiveCount++;
                    float visualDeg = DockErgonomicsSpec.ComputeAngularWidthDeg(c.WidthMeters);
                    float colW = DockErgonomicsSpec.ComputeEffectiveColliderWidth(c.WidthMeters, rowIdx);
                    float colDeg = DockErgonomicsSpec.ComputeAngularWidthDeg(colW);
                    float gapMeters = c.WidthMeters - colW;

                    Assert(visualDeg >= DockErgonomicsSpec.MinComfortableAngularWidthDeg,
                        $"Cell '{c.Id}' visual width {visualDeg:F2} deg < 5.8 deg");
                    Assert(colDeg >= DockErgonomicsSpec.MinComfortableAngularWidthDeg,
                        $"Cell '{c.Id}' collider width {colDeg:F2} deg < 5.8 deg");
                    Assert(gapMeters >= 0.006f,
                        $"Cell '{c.Id}' anti-crosstalk gap too small: {gapMeters * 1000f:F1}mm");
                }
            }
            Assert(interactiveCount == 19, $"Expected 19 interactive Dock cells, got {interactiveCount}");
            Assert(DockErgonomicsSpec.ComputeEffectiveColliderHeight("seek") >= 0.13f,
                "Seek bar must have >= 0.13m ergonomic vertical hit-slop");
            Assert(DockErgonomicsSpec.ComputeEffectiveColliderHeight("play") > DockErgonomicsSpec.RowVisualHeightMeters,
                "Buttons must have invisible vertical hit-slop taller than visual pill");
        }

        private static void TestWave5Phase2ProceduralUiAudioAndFeedbackGate()
        {
            // 1. Procedural UI audio clips are valid non-silent bounded 48kHz stereo PCM
            var clips = new[]
            {
                ("hover", OggOpusDecoder.SynthesizeUiHoverTick()),
                ("confirm", OggOpusDecoder.SynthesizeUiConfirmClick()),
                ("scrub", OggOpusDecoder.SynthesizeUiScrubTick())
            };
            foreach (var (name, pcm) in clips)
            {
                Assert(pcm.SampleRate == 48000 && pcm.Channels == 2 && pcm.Samples != null && pcm.Samples.Length > 200,
                    $"Invalid procedural PCM for {name}");
                float peak = 0f;
                for (int i = 0; i < pcm.Samples.Length; i++)
                {
                    float a = MathF.Abs(pcm.Samples[i]);
                    if (a > peak) peak = a;
                }
                Assert(peak > 0.05f && peak <= 0.90f, $"Procedural PCM '{name}' peak out of range: {peak:F3}");
            }

            // 2. UiFeedbackGate cooldown, target-dedup, mute suppression & controller haptics
            var gate = new UiFeedbackGate();
            var e1 = gate.EvaluateHover("dock:play", nowSec: 1.000, muted: false, hapticsAvailable: true);
            Assert(e1.PlayAudio && e1.TriggerHaptic, "First hover must emit audio + light haptic");
            Assert(e1.HapticAmplitude >= 0.08f && e1.HapticAmplitude <= 0.12f, "Hover haptic amplitude out of [0.08,0.12]");
            Assert(e1.HapticDurationSec >= 0.012f && e1.HapticDurationSec <= 0.018f, "Hover haptic duration out of [12,18ms]");

            // Staying on same button must NOT re-fire
            var eSame = gate.EvaluateHover("dock:play", nowSec: 1.500, muted: false, hapticsAvailable: true);
            Assert(!eSame.PlayAudio && !eSame.TriggerHaptic, "Staying on same target must not re-fire hover feedback");

            // Fast saccade within 80ms cooldown (1.040s) must be suppressed
            var eFast = gate.EvaluateHover("dock:mute", nowSec: 1.040, muted: false, hapticsAvailable: true);
            Assert(!eFast.PlayAudio && !eFast.TriggerHaptic, "Saccade inside 80ms cooldown must be suppressed");

            // New button after cooldown (>80ms) fires cleanly
            var eNext = gate.EvaluateHover("dock:more", nowSec: 1.120, muted: false, hapticsAvailable: true);
            Assert(eNext.PlayAudio && gate.HoverSoundCount == 2, "Hover after cooldown should fire");

            // Confirm feedback + controller haptic range
            var c1 = gate.EvaluateConfirm(nowSec: 1.130, muted: false, hapticsAvailable: true);
            Assert(c1.PlayAudio && c1.TriggerHaptic && gate.ConfirmSoundCount == 1, "Confirm must fire audio + haptic");
            Assert(c1.HapticAmplitude >= 0.22f && c1.HapticAmplitude <= 0.28f, "Confirm haptic amplitude out of [0.22,0.28]");
            Assert(c1.HapticDurationSec >= 0.025f && c1.HapticDurationSec <= 0.035f, "Confirm haptic duration out of [25,35ms]");

            // Muted state MUST strictly block audio (0 sounds emitted, mutedSuppressed increments)
            int prevHover = gate.HoverSoundCount;
            int prevConfirm = gate.ConfirmSoundCount;
            var mHover = gate.EvaluateHover("dock:exit", nowSec: 1.500, muted: true, hapticsAvailable: false);
            var mConfirm = gate.EvaluateConfirm(nowSec: 1.520, muted: true, hapticsAvailable: false);
            Assert(!mHover.PlayAudio && !mConfirm.PlayAudio, "Muted state must silence UI hover & confirm audio");
            Assert(gate.HoverSoundCount == prevHover && gate.ConfirmSoundCount == prevConfirm, "Muted state must not increment sound counts");
            Assert(gate.MutedSuppressedCount == 2, $"Expected 2 muted suppressions, got {gate.MutedSuppressedCount}");

            // Scrub detent ticks respect 2.5% step & cooldown
            gate.EvaluateScrubStep(0.20f, 2.000, muted: false, hapticsAvailable: false);
            var sSmall = gate.EvaluateScrubStep(0.21f, 2.100, muted: false, hapticsAvailable: false);
            Assert(!sSmall.PlayAudio, "Tiny scrub delta (<2.5%) must not tick");
            var sStep = gate.EvaluateScrubStep(0.26f, 2.120, muted: false, hapticsAvailable: false);
            Assert(sStep.PlayAudio && gate.ScrubTickSoundCount == 1, "Scrub delta >= 2.5% must emit scrub tick");
        }

        private static void TestWave5Phase2LookPinchScrubAndParser()
        {
            var scrub = new LookPinchScrubStateMachine();
            Assert(!scrub.IsScrubbing, "Should start Idle");

            // Begin scrub at 20% with right hand at x=0, horizontal axis +X
            scrub.BeginScrub(0.20f, heldByLeftHand: false, hasHandPose: true,
                handStartPos: new Float3(0f, 1.1f, -3.7f),
                horizontalAxis: new Float3(1f, 0f, 0f));
            Assert(scrub.IsScrubbing && scrub.UsedHandDisplacement, "Scrub must enter active hand-displacement state");

            // Move hand +0.21m right (= half of 0.42m full bar -> +50% -> 0.70)
            float mid = scrub.UpdateHandScrub(new Float3(0.21f, 1.15f, -3.68f));
            AssertNear(mid, 0.70f, 0.005f, "Look-Pinch-Scrub +0.21m fraction");

            // Overshoot clamped cleanly to MaxSeekFraction (0.995) and lower bound 0.0
            float hi = scrub.UpdateHandScrub(new Float3(1.50f, 1.1f, -3.7f));
            AssertNear(hi, LookPinchScrubStateMachine.MaxSeekFraction, 0.001f, "Upper scrub clamp");
            float lo = scrub.UpdateHandScrub(new Float3(-1.50f, 1.1f, -3.7f));
            AssertNear(lo, 0f, 0.001f, "Lower scrub clamp");

            // Return to 0.62 and release
            scrub.UpdateHandScrub(new Float3(0.42f * 0.42f, 1.1f, -3.7f));
            float committed = scrub.EndScrub();
            Assert(!scrub.IsScrubbing, "EndScrub must exit Scrubbing state");
            AssertNear(committed, 0.62f, 0.005f, "Committed scrub fraction");

            // AutomationCommandParser scrub_timeline JSON
            var req = AutomationCommandParser.ParseActionJson(
                "{\"action\":\"scrub_timeline\",\"startFraction\":0.15,\"targetFraction\":0.72,\"steps\":10}");
            Assert(req.Action == "scrub_timeline", "Action mismatch");
            AssertNear(req.StartFraction ?? 0f, 0.15f, 0.001f, "StartFraction");
            AssertNear(req.TargetFraction ?? 0f, 0.72f, 0.001f, "TargetFraction");
            Assert(req.Steps == 10, "Steps mismatch");
        }

        private static void TestXrayLensAndPalmGestureTolerances()
        {
            var rec = new HandGestureRecognizer();
            var eye = new Float3(0f, 1.55f, -4.2f);
            var fwd = new Float3(0f, 0f, 1f);
            var rightAxis = new Float3(1f, 0f, 0f);
            var empty = default(HandFrame21);

            // 1. Relaxed PICO optical aperture (tips ~10.5cm apart, knuckles 20cm apart) triggers cleanly
            var lRelax = MakeSyntheticHand(false, new Float3(-0.10f, 1.46f, -3.72f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            var rRelax = MakeSyntheticHand(true, new Float3(0.10f, 1.46f, -3.72f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            lRelax.Joints[4] = new Float3(-0.052f, 1.38f, -3.72f);
            rRelax.Joints[4] = new Float3(0.052f, 1.38f, -3.72f);
            lRelax.Joints[3] = new Float3(-0.068f, 1.37f, -3.72f);
            rRelax.Joints[3] = new Float3(0.068f, 1.37f, -3.72f);
            lRelax.Joints[8] = new Float3(-0.052f, 1.56f, -3.72f);
            rRelax.Joints[8] = new Float3(0.052f, 1.56f, -3.72f);
            lRelax.Joints[7] = new Float3(-0.070f, 1.54f, -3.72f);
            rRelax.Joints[7] = new Float3(0.070f, 1.54f, -3.72f);
            lRelax.Joints[5] = new Float3(-0.105f, 1.47f, -3.72f);
            rRelax.Joints[5] = new Float3(0.105f, 1.47f, -3.72f);

            var r1 = rec.Update(lRelax, rRelax, eye, fwd, rightAxis, 10.00, 0.016f);
            Assert(r1.TwoHandLensActive && r1.OwnerPriority == 4, "Relaxed PICO 10.4cm aperture must trigger TwoHandLensActive");
            Assert(r1.LensNormal.Z < -0.5f, "Lens normal must face viewer (-Z)");
            Assert(r1.LensRadius >= 0.06f && r1.LensRadius <= 0.185f, $"Lens radius out of expected range: {r1.LensRadius}");

            // 2. Hold hysteresis keeps lens locked at 13.4cm bridge and survives a 220ms optical dropout
            lRelax.Joints[8] = new Float3(-0.067f, 1.56f, -3.72f);
            rRelax.Joints[8] = new Float3(0.067f, 1.56f, -3.72f);
            lRelax.Joints[7] = new Float3(-0.080f, 1.54f, -3.72f);
            rRelax.Joints[7] = new Float3(0.080f, 1.54f, -3.72f);
            var rHold = rec.Update(lRelax, rRelax, eye, fwd, rightAxis, 10.05, 0.05f);
            Assert(rHold.TwoHandLensActive, "Hold hysteresis must keep lens active up to 13.4cm gap");

            var rGrace = rec.Update(empty, empty, eye, fwd, rightAxis, 10.27, 0.22f);
            Assert(rGrace.TwoHandLensActive, "300ms tracking grace must survive brief 220ms optical occlusion");

            var rExit = rec.Update(empty, empty, eye, fwd, rightAxis, 10.40, 0.13f);
            Assert(!rExit.TwoHandLensActive, "Lens must exit cleanly after 300ms grace expires");

            // 3. Zero false conflict with upright flat palms (Reality Rip prime pose, 9cm apart facing each other)
            rec.Reset();
            var lRip = MakeSyntheticHand(false, new Float3(-0.045f, 1.45f, -3.70f), new Float3(1, 0, 0), new Float3(0, 1, 0));
            var rRip = MakeSyntheticHand(true, new Float3(0.045f, 1.45f, -3.70f), new Float3(-1, 0, 0), new Float3(0, 1, 0));
            // Force tips to 9cm apart (same width as knuckles) simulating real vertical prayer/rip hands
            lRip.Joints[4] = new Float3(-0.045f, 1.42f, -3.72f);
            rRip.Joints[4] = new Float3(0.045f, 1.42f, -3.72f);
            lRip.Joints[8] = new Float3(-0.045f, 1.56f, -3.70f);
            rRip.Joints[8] = new Float3(0.045f, 1.56f, -3.70f);
            lRip.Joints[5] = new Float3(-0.045f, 1.48f, -3.70f);
            rRip.Joints[5] = new Float3(0.045f, 1.48f, -3.70f);
            var ripNoLens = rec.Update(lRip, rRip, eye, fwd, rightAxis, 20.00, 0.08f);
            Assert(!ripNoLens.TwoHandLensActive, "Flat upright Reality Rip prime palms must NEVER falsely trigger X-Ray Lens");
            rec.Update(lRip, rRip, eye, fwd, rightAxis, 20.16, 0.16f);
            var lRipPull = MakeSyntheticHand(false, new Float3(-0.27f, 1.45f, -3.70f), new Float3(1, 0, 0), new Float3(0, 1, 0));
            var rRipPull = MakeSyntheticHand(true, new Float3(0.27f, 1.45f, -3.70f), new Float3(-1, 0, 0), new Float3(0, 1, 0));
            var ripDone = rec.Update(lRipPull, rRipPull, eye, fwd, rightAxis, 20.34, 0.18f);
            Assert(ripDone.RipTriggered, "Reality Rip must still trigger cleanly without X-Ray Lens interference");

            // 4. Natural cupped Joined Palms (slightly curled fingers ext~0.70, pinky edge 6.2cm, waist height eye.Y-0.62)
            rec.Reset();
            var lPalm = MakeSyntheticHand(false, new Float3(-0.085f, 0.93f, -3.70f), new Float3(0.25f, 0.96f, 0f).Normalized(), fwd, fingerCurl: 0.42f);
            var rPalm = MakeSyntheticHand(true, new Float3(0.085f, 0.93f, -3.70f), new Float3(-0.25f, 0.96f, 0f).Normalized(), fwd, fingerCurl: 0.42f);
            // Bring pinky edges within 6.2cm (natural cupped bowl) while thumbs sit outward ~22cm apart
            lPalm.Joints[17] = new Float3(-0.031f, 0.93f, -3.68f);
            rPalm.Joints[17] = new Float3(0.031f, 0.93f, -3.68f);
            lPalm.Joints[4] = new Float3(-0.14f, 0.95f, -3.65f);
            rPalm.Joints[4] = new Float3(0.14f, 0.95f, -3.65f);
            var jp0 = rec.Update(lPalm, rPalm, eye, fwd, rightAxis, 30.00, 0.12f);
            Assert(!jp0.TwoHandLensActive && !jp0.JoinedPalmsActive, "Joined Palms requires 240ms dwell before activating and never triggers Lens");
            var jp1 = rec.Update(lPalm, rPalm, eye, fwd, rightAxis, 30.15, 0.15f);
            Assert(jp1.JoinedPalmsActive && jp1.OwnerPriority == 4, "Cupped Joined Palms must activate after >=240ms dwell");

            // 5. Passive UI hover (allowTwoHandDuringUiHover=true) allows Two-Hand Lens but blocks single-hand Snap/Wave
            rec.Reset();
            var lHoverLens = MakeSyntheticHand(false, new Float3(-0.09f, 1.45f, -3.70f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            var rHoverLens = MakeSyntheticHand(true, new Float3(0.09f, 1.45f, -3.70f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            lHoverLens.Joints[4] = new Float3(-0.015f, 1.38f, -3.70f);
            rHoverLens.Joints[4] = new Float3(0.015f, 1.38f, -3.70f);
            lHoverLens.Joints[8] = new Float3(-0.015f, 1.54f, -3.70f);
            rHoverLens.Joints[8] = new Float3(0.015f, 1.54f, -3.70f);
            lHoverLens.Joints[5] = new Float3(-0.095f, 1.46f, -3.70f);
            rHoverLens.Joints[5] = new Float3(0.095f, 1.46f, -3.70f);
            var passHover = rec.Update(lHoverLens, rHoverLens, eye, fwd, rightAxis, 40.00, 0.02f,
                externalUiOrPropClaimed: true, inStandby: false, allowActorSwap: true, allowTwoHandDuringUiHover: true);
            Assert(passHover.TwoHandLensActive, "Passive dock hover must NOT kill deliberate Two-Hand X-Ray Lens");
            var modalBlock = rec.Update(lHoverLens, rHoverLens, eye, fwd, rightAxis, 40.04, 0.02f,
                externalUiOrPropClaimed: true, inStandby: false, allowActorSwap: true, allowTwoHandDuringUiHover: false);
            Assert(!modalBlock.TwoHandLensActive && modalBlock.OwnerPriority == 1, "Open modal must still block Two-Hand X-Ray Lens");

            // Single-hand wave while hovering dock must stay blocked
            rec.Reset();
            var rWave = MakeSyntheticHand(true, new Float3(0.2f, 1.4f, -3.7f), new Float3(0, 0, -1), new Float3(0, 1, 0));
            rWave.PalmVelocity = new Float3(3.5f, 0f, 0f);
            var blockedWave = rec.Update(empty, rWave, eye, fwd, rightAxis, 41.00, 0.02f,
                externalUiOrPropClaimed: true, inStandby: false, allowActorSwap: true, allowTwoHandDuringUiHover: true);
            Assert(!blockedWave.WaveRippleTriggered && blockedWave.OwnerPriority == 1, "Passive dock hover must still block single-hand Wave");

            // 6. BareHandGestureSession forwards LensNormal cleanly
            var sess = new BareHandGestureSession();
            var rawLens = new HandGestureResult
            {
                TwoHandLensActive = true,
                LensCenter = new Float3(0f, 1.45f, -3.7f),
                LensNormal = new Float3(0f, 0.1f, -0.995f),
                LensRadius = 0.11f
            };
            var act = sess.Evaluate(rawLens, new ShowInteractionsConfig(), false, 0, new ActorPoseSnapshot(default, new Float4(0, 0, 0, 1), 1.6f));
            Assert(act.ApplyTwoHandLens && act.LensNormal.Z < -0.9f, "BareHandGestureSession must forward LensNormal");
        }

        private static void TestPalmDancerTransitionStateMachine()
        {
            var sm = new PalmDancerTransitionStateMachine();
            var stagePose = new ActorPoseSnapshot(
                new Float3(0.15f, 0f, -0.25f),
                new Float4(0f, 0.258819f, 0f, 0.9659258f),
                1.62f);

            // 0. Initial idle state
            var s0 = sm.Update(wantPalm: false, dtSec: 0.016, stagePose, 0.28f);
            Assert(s0.Phase == PalmDancerPhase.StageIdle && !s0.IsAtPalm && s0.IsVisible && s0.OpacityMultiplier == 1f && s0.ShaderFxMode == 0,
                "Initial state must be StageIdle full opacity");

            // 1. Enter -> EnteringVanish (0.36s): stays on STAGE (never moves toward palm!), dissolves 1->0
            var ev1 = sm.Update(wantPalm: true, dtSec: 0.18, stagePose, 0.28f);
            Assert(ev1.Phase == PalmDancerPhase.EnteringVanish, $"Expected EnteringVanish, got {ev1.Phase}");
            Assert(!ev1.IsAtPalm && !ev1.RelocateToPalmNow && ev1.IsVisible, "EnteringVanish must keep dancer on stage while dissolving");
            Assert(ev1.ShaderFxMode == PalmDancerTransitionStateMachine.FxModeVanish, "EnteringVanish must use vanish shader mode 16");
            Assert(ev1.OpacityMultiplier > 0.1f && ev1.OpacityMultiplier < 0.95f, $"Mid-vanish opacity unexpected: {ev1.OpacityMultiplier}");
            AssertNear(ev1.TargetHeightMeters, 1.62f, 1e-4f, "Stage height preserved during EnteringVanish");

            // 2. Cross 0.36s -> EnteringGap (0.10s): invisible beat + exact single-frame relocate onto palm!
            var eg1 = sm.Update(wantPalm: true, dtSec: 0.20, stagePose, 0.28f);
            Assert(eg1.Phase == PalmDancerPhase.EnteringGap, $"Expected EnteringGap, got {eg1.Phase}");
            Assert(eg1.RelocateToPalmNow && eg1.IsAtPalm && !eg1.IsVisible && eg1.OpacityMultiplier == 0f,
                "RelocateToPalmNow must happen strictly during invisible EnteringGap with opacity=0");
            AssertNear(eg1.TargetHeightMeters, 0.28f, 1e-4f, "Palm target height applied during invisible gap");
            Assert(eg1.ShowArrivalHalo && eg1.ArrivalHaloAtPalm, "Palm arrival halo should shimmer during EnteringGap");

            // 3. Cross 0.10s gap -> EnteringAppear (0.40s): materializes on palm from 0->1 with landing settle
            var shrunkPose = new ActorPoseSnapshot(new Float3(0f, 1.25f, -3.5f), new Float4(0, 1, 0, 0), 0.28f);
            var ea1 = sm.Update(wantPalm: true, dtSec: 0.22, shrunkPose, 0.28f);
            Assert(ea1.Phase == PalmDancerPhase.EnteringAppear, $"Expected EnteringAppear, got {ea1.Phase}");
            Assert(ea1.IsAtPalm && ea1.IsVisible && !ea1.RelocateToPalmNow, "EnteringAppear must render visibly on palm");
            Assert(ea1.ShaderFxMode == PalmDancerTransitionStateMachine.FxModeAppear, "EnteringAppear must use materialize shader mode 17");
            Assert(ea1.OpacityMultiplier > 0.1f && ea1.OpacityMultiplier < 1f, $"Mid-appear opacity unexpected: {ea1.OpacityMultiplier}");
            Assert(ea1.PalmVerticalSettleOffsetMeters > 0f, "EnteringAppear should include subtle vertical landing settle");

            // 4. Finish EnteringAppear -> PalmActive
            var pa = sm.Update(wantPalm: true, dtSec: 0.35, shrunkPose, 0.28f);
            Assert(pa.Phase == PalmDancerPhase.PalmActive && pa.IsAtPalm && pa.IsVisible && !pa.IsTransitioning,
                "Must settle cleanly in PalmActive");
            Assert(pa.OpacityMultiplier == 1f && pa.ShaderFxMode == 0 && pa.AcousticPalmMode, "PalmActive full opacity & acoustic palm mode");

            // 5. Symmetric Exit: PalmActive -> ExitingVanish (0.34s, stays on palm!)
            var xv1 = sm.Update(wantPalm: false, dtSec: 0.17, shrunkPose, 0.28f);
            Assert(xv1.Phase == PalmDancerPhase.ExitingVanish && xv1.IsAtPalm && !xv1.RestoreToStageNow && xv1.IsVisible,
                "ExitingVanish must dissolve IN PLACE on palm");
            Assert(xv1.ShaderFxMode == PalmDancerTransitionStateMachine.FxModeVanish && xv1.OpacityMultiplier < 0.95f,
                "ExitingVanish must use vanish shader mode 16");

            // 6. Cross 0.34s -> ExitingGap (0.10s): invisible beat + exact single-frame restore to saved stage pose!
            var xg1 = sm.Update(wantPalm: false, dtSec: 0.19, shrunkPose, 0.28f);
            Assert(xg1.Phase == PalmDancerPhase.ExitingGap && !xg1.IsAtPalm && !xg1.IsVisible && xg1.OpacityMultiplier == 0f,
                "ExitingGap must be completely invisible off palm");
            Assert(xg1.RestoreToStageNow, "RestoreToStageNow must fire strictly on entering invisible ExitingGap");
            AssertNear(xg1.SavedStagePose.Position.X, 0.15f, 1e-5f, "Restored stage pos X");
            AssertNear(xg1.SavedStagePose.Position.Z, -0.25f, 1e-5f, "Restored stage pos Z");
            AssertNear(xg1.SavedStagePose.TargetHeightMeters, 1.62f, 1e-5f, "Restored stage height");
            Assert(xg1.ShowArrivalHalo && !xg1.ArrivalHaloAtPalm, "Stage floor halo should shimmer during ExitingGap");

            // 7. Cross 0.10s -> ExitingAppear (0.38s) -> StageIdle
            var xa1 = sm.Update(wantPalm: false, dtSec: 0.20, stagePose, 0.28f);
            Assert(xa1.Phase == PalmDancerPhase.ExitingAppear && !xa1.IsAtPalm && xa1.IsVisible && xa1.ShaderFxMode == PalmDancerTransitionStateMachine.FxModeAppear,
                "ExitingAppear must materialize back on stage");
            var done = sm.Update(wantPalm: false, dtSec: 0.35, stagePose, 0.28f);
            Assert(done.Phase == PalmDancerPhase.StageIdle && !done.IsTransitioning && done.OpacityMultiplier == 1f && !sm.HasSavedStagePose,
                "ExitingAppear must finish cleanly in StageIdle and clear saved pose cache");

            // 8. Mid-transition reversal: cancel halfway through EnteringVanish -> smoothly re-materializes on stage (never teleports)
            sm.Update(wantPalm: true, dtSec: 0.18, stagePose, 0.28f);
            Assert(sm.Phase == PalmDancerPhase.EnteringVanish, "Should be in EnteringVanish before cancel");
            var revStage = sm.Update(wantPalm: false, dtSec: 0.02, stagePose, 0.28f);
            Assert(revStage.Phase == PalmDancerPhase.ExitingAppear && !revStage.IsAtPalm && !revStage.RelocateToPalmNow,
                "Cancelling mid-EnteringVanish must reverse smoothly into ExitingAppear on stage");
            sm.Update(wantPalm: false, dtSec: 0.50, stagePose, 0.28f);
            Assert(sm.Phase == PalmDancerPhase.StageIdle, "Reversed vanish must settle back to StageIdle");

            // 9. DebugHold deterministic E2E freeze + clean Reset on stage switch / return to standby
            sm.SetDebugHold(PalmDancerPhase.EnteringVanish, 0.55f);
            var held1 = sm.Update(wantPalm: true, dtSec: 1.0, stagePose, 0.28f);
            Assert(held1.Phase == PalmDancerPhase.EnteringVanish && MathF.Abs(held1.PhaseProgress - 0.55f) < 1e-3f,
                "DebugHold must freeze deterministically at EnteringVanish@0.55");
            sm.SetDebugHold(PalmDancerPhase.EnteringGap, 0.50f);
            var heldGap = sm.Update(wantPalm: true, dtSec: 1.0, stagePose, 0.28f);
            Assert(heldGap.Phase == PalmDancerPhase.EnteringGap && !heldGap.IsVisible && heldGap.OpacityMultiplier == 0f,
                "DebugHold must freeze deterministically inside invisible EnteringGap");

            var resetNoRestore = sm.Reset(restoreSavedStagePose: false);
            Assert(resetNoRestore.Phase == PalmDancerPhase.StageIdle && !resetNoRestore.RestoreToStageNow && !sm.HasSavedStagePose,
                "Stage-switch Reset(false) must drop saved pose cleanly without cross-show leakage");

            sm.Update(wantPalm: true, dtSec: 1.0, stagePose, 0.28f);
            Assert(sm.Phase == PalmDancerPhase.PalmActive, "Should reach PalmActive");
            var resetRestore = sm.Reset(restoreSavedStagePose: true);
            Assert(resetRestore.Phase == PalmDancerPhase.StageIdle && resetRestore.RestoreToStageNow &&
                   MathF.Abs(resetRestore.SavedStagePose.TargetHeightMeters - 1.62f) < 1e-5f && !sm.HasSavedStagePose,
                "Same-show Reset(true) must restore saved stage pose immediately and clear cache");
        }

        private static void TestAutomationVfxLensPalmParsing()
        {
            var rLens = AutomationCommandParser.ParseActionJson("{\"action\":\"set_xray_lens\",\"lensMode\":1,\"source\":\"hand\",\"radius\":0.095}");
            Assert(rLens.Action == "set_xray_lens" && rLens.XrayMode == 1 && rLens.Source == "hand" && MathF.Abs(rLens.Radius.Value - 0.095f) < 1e-5f,
                "set_xray_lens JSON parse failed");

            var rPalm = AutomationCommandParser.ParseActionJson("{\"action\":\"set_palm_mode\",\"enabled\":true}");
            Assert(rPalm.Action == "set_palm_mode" && rPalm.Enabled == true, "set_palm_mode JSON parse failed");

            var rFreeze = AutomationCommandParser.ParseActionJson("{\"action\":\"freeze_palm_at\",\"phase\":\"EnteringVanish\",\"holdProgress\":0.55}");
            Assert(rFreeze.Action == "freeze_palm_at" && rFreeze.HoldPhase == "EnteringVanish" && MathF.Abs(rFreeze.HoldProgress.Value - 0.55f) < 1e-5f,
                "freeze_palm_at JSON parse failed");

            Assert(PalmDancerTransitionStateMachine.TryParsePhase("EnteringVanish", out var p1) && p1 == PalmDancerPhase.EnteringVanish, "TryParsePhase EnteringVanish");
            Assert(PalmDancerTransitionStateMachine.TryParsePhase("EnteringGap", out var p2) && p2 == PalmDancerPhase.EnteringGap, "TryParsePhase EnteringGap");
            Assert(PalmDancerTransitionStateMachine.TryParsePhase("EnteringAppear", out var p3) && p3 == PalmDancerPhase.EnteringAppear, "TryParsePhase EnteringAppear");
        }

        private static void TestUnifiedIntegrationRedlines(string repoRoot)
        {
            // 1. Palm Dancer <-> Wave 4.5 Dynamic Shadow linkage across all 8 phases
            float w = 1f;
            w = StageFusionLightingRigRegistry.StepPalmLinkedStageShadowWeight(w, 0f, PalmDancerPhase.EnteringVanish, 0.50f, 0.05f);
            Assert(w > 0f && w <= 0.501f, $"EnteringVanish mid-progress must smoothly fade shadow <= 0.50, got {w:F3}");
            w = StageFusionLightingRigRegistry.StepPalmLinkedStageShadowWeight(w, 0f, PalmDancerPhase.EnteringVanish, 1.0f, 0.05f);
            Assert(w == 0f, $"EnteringVanish completion must reach 0 shadow weight, got {w:F4}");

            foreach (PalmDancerPhase zeroPhase in new[]
            {
                PalmDancerPhase.EnteringGap,
                PalmDancerPhase.EnteringAppear,
                PalmDancerPhase.PalmActive,
                PalmDancerPhase.ExitingVanish,
                PalmDancerPhase.ExitingGap
            })
            {
                float zw = StageFusionLightingRigRegistry.StepPalmLinkedStageShadowWeight(0.85f, 1.0f, zeroPhase, 0.5f, 0.016f);
                Assert(zw == 0f, $"Phase {zeroPhase} must force stageShadowWeight=0f (0.00ms shadow pass skip), got {zw:F4}");
            }

            float restoreW = StageFusionLightingRigRegistry.StepPalmLinkedStageShadowWeight(0f, 0.7f, PalmDancerPhase.ExitingAppear, 0.7f, 0.10f);
            Assert(restoreW > 0.1f && restoreW <= 0.7f, $"ExitingAppear must smoothly restore stage shadow, got {restoreW:F3}");

            // 2. QualitySettingsPanel coexistence: Dynamic Shadow row + Bottom Legacy Ray toggle
            string qPanel = File.ReadAllText(Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "Cinema", "QualitySettingsPanel.cs"));
            Assert(qPanel.Contains("shadow:realistic") && qPanel.Contains("shadow:eco") && qPanel.Contains("shadow:off"),
                "QualitySettingsPanel must retain Wave 4.5 Dynamic Shadow mode controls");
            Assert(qPanel.Contains("debug:legacy_ray") && qPanel.Contains("传统射线（调试）"),
                "QualitySettingsPanel must retain Wave 5 Legacy Ray debug toggle at bottom");

            // 3. GaussianSplatRender.shader + Common coexistence: Ground Bounce + _LensNormalWS + fxMode 16/17
            string gsShader = File.ReadAllText(Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Shaders", "GaussianSplatRender.shader"));
            string gsCommon = File.ReadAllText(Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Shaders", "GaussianSplatCommon.hlsl"));
            Assert(gsShader.Contains("ApplyLuminaGroundBounce") && gsShader.Contains("_LensNormalWS"),
                "GaussianSplatRender.shader must keep BOTH Wave 4.5 Ground Bounce and VFX _LensNormalWS");
            Assert(gsCommon.Contains("fxMode == 16u || fxMode == 17u"),
                "GaussianSplatCommon.hlsl must keep Palm Dancer fxMode 16/17 stardust transition");

            // 4. LuminaActorShadowFeature single-NativeRenderPass guard
            string shadowFeat = File.ReadAllText(Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "Rendering", "LuminaActorShadowFeature.cs"));
            Assert(shadowFeat.Contains("RenderPassEvent.BeforeRenderingOpaques") && !shadowFeat.Contains("requiresIntermediateTexture = true"),
                "LuminaActorShadowFeature must remain BeforeRenderingOpaques mono offscreen without requiresIntermediateTexture");
        }

        private static void TestWave6bSphericalHarmonicsAndFusionPresets()
        {
            // 1. StudioBaseSH9 positivity across 26 sphere directions (axes, edge diagonals, corners)
            var dirs = new System.Collections.Generic.List<Float3>(26);
            for (int x = -1; x <= 1; x++)
                for (int y = -1; y <= 1; y++)
                    for (int z = -1; z <= 1; z++)
                    {
                        if (x == 0 && y == 0 && z == 0) continue;
                        dirs.Add(new Float3(x, y, z).Normalized());
                    }

            var studioLh = StageFusionLightingRigRegistry.StudioBaseSH9;
            Assert(studioLh != null && studioLh.Length == SphericalHarmonicsBuilder.BandCount, "StudioBaseSH9 must have 9 bands");
            AssertNear(studioLh[0].X, 0.88f, 1e-4f, "StudioBaseSH9 L0.r");
            AssertNear(studioLh[0].Y, 0.87f, 1e-4f, "StudioBaseSH9 L0.g");
            AssertNear(studioLh[0].Z, 0.86f, 1e-4f, "StudioBaseSH9 L0.b");
            AssertNear(studioLh[1].X, 0.14f, 1e-4f, "StudioBaseSH9 L1_y.r");
            AssertNear(studioLh[2].X, -0.08f, 1e-4f, "StudioBaseSH9 LH L1_z flips sign for Unity camera-facing -Z");
            AssertNear(studioLh[6].X, 0.04f, 1e-4f, "StudioBaseSH9 L2_0.r");

            foreach (var d in dirs)
            {
                Float3 e = SphericalHarmonicsBuilder.EvalIrradiance(studioLh, d);
                Assert(e.X >= 0.50f && e.Y >= 0.50f && e.Z >= 0.50f,
                    $"StudioBaseSH9 must stay strictly positive & smooth across sphere: dir=({d.X:F2},{d.Y:F2},{d.Z:F2}) -> ({e.X:F3},{e.Y:F3},{e.Z:F3})");
            }

            // 2. All 8 flagship stages + MR + minimalist-black: exact L0 table parity, positivity, directionality & soft clamp
            var expectedL0 = new (string Id, Float3 L0, float Relight, float CMin, float CMax, float RimStr)[]
            {
                ("yangshuo-karst",    new Float3(0.86f, 0.90f, 0.88f), 0.65f, 0.45f, 1.75f, 0.24f),
                ("snowfield-sunrise", new Float3(0.68f, 0.74f, 0.92f), 0.82f, 0.38f, 2.15f, 0.46f),
                ("coastal-retreat",   new Float3(0.88f, 0.86f, 0.82f), 0.55f, 0.50f, 1.55f, 0.18f),
                ("seychelles-beach",  new Float3(1.04f, 1.06f, 1.02f), 0.72f, 0.45f, 2.00f, 0.28f),
                ("heidu-mountain",    new Float3(0.66f, 0.66f, 0.72f), 0.74f, 0.38f, 1.85f, 0.30f),
                ("xiata-ancient-path",new Float3(0.90f, 0.94f, 0.96f), 0.68f, 0.42f, 1.85f, 0.26f),
                ("madagascar-island", new Float3(0.86f, 0.72f, 0.64f), 0.80f, 0.40f, 2.05f, 0.38f),
                ("basketball-arena",  new Float3(0.96f, 0.93f, 0.88f), 0.58f, 0.52f, 1.60f, 0.20f),
                ("minimalist-black",  new Float3(0.46f, 0.48f, 0.56f), 0.78f, 0.35f, 1.90f, 0.42f)
            };

            foreach (var spec in expectedL0)
            {
                var rig = StageFusionLightingRigRegistry.GetRig(spec.Id, mrPassthroughMode: false);
                var p2 = rig.Phase2;
                Assert(p2 != null && p2.IrradianceSH9 != null && p2.IrradianceSH9.Length == 9, $"Missing SH9 on {spec.Id}");
                AssertNear(p2.IrradianceSH9[0].X, spec.L0.X, 1e-3f, $"{spec.Id} SH9 L0.r");
                AssertNear(p2.IrradianceSH9[0].Y, spec.L0.Y, 1e-3f, $"{spec.Id} SH9 L0.g");
                AssertNear(p2.IrradianceSH9[0].Z, spec.L0.Z, 1e-3f, $"{spec.Id} SH9 L0.b");
                AssertNear(p2.RelightStrength, spec.Relight, 1e-3f, $"{spec.Id} RelightStrength");
                AssertNear(p2.RelightClampMin, spec.CMin, 1e-3f, $"{spec.Id} RelightClampMin");
                AssertNear(p2.RelightClampMax, spec.CMax, 1e-3f, $"{spec.Id} RelightClampMax");
                AssertNear(p2.FresnelRimStrength, spec.RimStr, 1e-3f, $"{spec.Id} FresnelRimStrength");

                // Positive-definiteness & clamped ratio conservation over the entire unit sphere
                foreach (var d in dirs)
                {
                    Float3 e = SphericalHarmonicsBuilder.EvalIrradiance(p2.IrradianceSH9, d);
                    Assert(e.X >= 0.02f && e.Y >= 0.02f && e.Z >= 0.02f, $"{spec.Id} negative SH9 irradiance");
                    Float3 ratio = SphericalHarmonicsBuilder.EvaluateRelightRatio(
                        p2.IrradianceSH9, studioLh, d, p2.RelightStrength, p2.RelightClampMin, p2.RelightClampMax);
                    Assert(ratio.X >= p2.RelightClampMin - 1e-3f && ratio.X <= p2.RelightClampMax + 1e-3f,
                        $"{spec.Id} relight ratio.r out of clamp [{p2.RelightClampMin},{p2.RelightClampMax}]: {ratio.X}");
                    Assert(ratio.Y >= p2.RelightClampMin - 1e-3f && ratio.Y <= p2.RelightClampMax + 1e-3f,
                        $"{spec.Id} relight ratio.g out of clamp");
                    Assert(ratio.Z >= p2.RelightClampMin - 1e-3f && ratio.Z <= p2.RelightClampMax + 1e-3f,
                        $"{spec.Id} relight ratio.b out of clamp");
                }

                // Directional consistency: normal pointing toward Unity LH sun receives strictly more energy than opposite side
                Float3 sunLh = SphericalHarmonicsBuilder.ConvertDirectionRhToUnityLh(rig.SunDirRh);
                Float3 eSun = SphericalHarmonicsBuilder.EvalIrradiance(p2.IrradianceSH9, sunLh);
                Float3 eOpp = SphericalHarmonicsBuilder.EvalIrradiance(p2.IrradianceSH9, new Float3(-sunLh.X, -sunLh.Y, -sunLh.Z));
                float lumaSun = eSun.X * 0.2126f + eSun.Y * 0.7152f + eSun.Z * 0.0722f;
                float lumaOpp = eOpp.X * 0.2126f + eOpp.Y * 0.7152f + eOpp.Z * 0.0722f;
                Assert(lumaSun > lumaOpp, $"{spec.Id} SH9 directional peak mismatch (sun={lumaSun:F3} <= opp={lumaOpp:F3})");
            }

            // Snowfield Sunrise RH->LH Z-flip check: sun is at RH (-0.173, 0.071, -0.982) -> Unity LH (+Z)
            var snowP2 = StageFusionLightingRigRegistry.GetRig("snowfield-sunrise").Phase2;
            Float3 eSnowPosZ = SphericalHarmonicsBuilder.EvalIrradiance(snowP2.IrradianceSH9, new Float3(0f, 0f, 1f));
            Float3 eSnowNegZ = SphericalHarmonicsBuilder.EvalIrradiance(snowP2.IrradianceSH9, new Float3(0f, 0f, -1f));
            Assert(eSnowPosZ.X > eSnowNegZ.X + 0.35f,
                $"Snowfield Sunrise warm red sunrise must peak on Unity +Z (LH flipped from RH -Z): +Z.r={eSnowPosZ.X:F3}, -Z.r={eSnowNegZ.X:F3}");

            // Seychelles bidirectional palm shadow must be enabled
            var seyP2 = StageFusionLightingRigRegistry.GetRig("seychelles-beach").Phase2;
            Assert(seyP2.BidirectionalMeshShadowEnabled && seyP2.BidirectionalShadowStrength > 0.2f,
                "Seychelles Beach must enable bidirectional palm flipbook shadow");

            // MR Passthrough calibrated neutral SH9
            var mrP2 = StageFusionLightingRigRegistry.GetRig("yangshuo-karst", mrPassthroughMode: true).Phase2;
            Assert(mrP2.RelightStrength > 0.2f && mrP2.FresnelRimStrength > 0.05f, "MR Passthrough Phase 2 rig must be populated");

            // 3. Three-tier ActorFusionMode quality linkage (PC vs PICO 72 FPS budget)
            var low = GraphicsQualityConfig.GetPreset(QualityPresetId.Low);
            var bal = GraphicsQualityConfig.GetPreset(QualityPresetId.Balanced);
            var high = GraphicsQualityConfig.GetPreset(QualityPresetId.High);

            Assert(low.FusionMode == ActorFusionMode.Phase1And2 && bal.FusionMode == ActorFusionMode.Phase1And2 && high.FusionMode == ActorFusionMode.Phase1And2,
                "All 3 quality presets must default to Phase1And2 with tier-appropriate feature scaling");

            var rLow = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(low, isMobileOrXr: true);
            Assert(rLow.Sh9Active && !rLow.RimActive && !rLow.RibbonSoftCurveEnabled && rLow.VolumeMode == ShadowVolumeEvolutionMode.Phase1DualChannelRg16F,
                "Low preset: light 9-SH ON, Rim OFF, RG16F");

            var rBalPico = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(bal, isMobileOrXr: true);
            Assert(rBalPico.Sh9Active && rBalPico.RimActive && rBalPico.RimStrengthScale < 0.85f &&
                   rBalPico.RibbonSoftCurveEnabled && !rBalPico.BidirectionalShadowEnabled &&
                   rBalPico.VolumeMode == ShadowVolumeEvolutionMode.Phase1DualChannelRg16F,
                "Balanced (PICO default): 9-SH ON, light Rim ON, ribbon curve ON, strictly RG16F for 72 FPS");

            var rHighPc = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(high, isMobileOrXr: false);
            var rHighPico = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(high, isMobileOrXr: true);
            Assert(rHighPc.Sh9Active && rHighPc.RimActive && rHighPc.RimStrengthScale == 1.0f &&
                   rHighPc.RibbonSoftCurveEnabled && rHighPc.BidirectionalShadowEnabled &&
                   rHighPc.VolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F,
                "High PC: full 9-SH + full Rim + ribbon + bidirectional + RGBA16F Beer-Lambert+VSM");
            Assert(rHighPico.VolumeMode == ShadowVolumeEvolutionMode.Phase1DualChannelRg16F,
                "High PICO must remain on RG16F (zero 2x RT bandwidth hit on Adreno TBDR)");

            var pHighPc = StageFusionLightingRigRegistry.ResolveQualityProfile(high, isMobileOrXr: false);
            var pHighPico = StageFusionLightingRigRegistry.ResolveQualityProfile(high, isMobileOrXr: true);
            Assert(pHighPc.VolumeMode == ShadowVolumeEvolutionMode.Phase2EsmVsmRgba16F && pHighPc.SunMapSize == 512,
                "High PC auto-resolves 512^2 RGBA16F VSM");
            Assert(pHighPico.VolumeMode == ShadowVolumeEvolutionMode.Phase1DualChannelRg16F && pHighPico.SunMapSize == 384,
                "High PICO auto-resolves 384^2 RG16F");

            // Phase 1 mode disables SH9/Rim/Ribbon/VSM while keeping Phase 1 dynamic shadows ON
            var p1Settings = high;
            p1Settings.FusionMode = ActorFusionMode.Phase1;
            var rP1 = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(p1Settings, isMobileOrXr: false);
            var sP1 = StageFusionLightingRigRegistry.ResolveQualityProfile(p1Settings, isMobileOrXr: false);
            Assert(!rP1.Sh9Active && !rP1.RimActive && !rP1.RibbonSoftCurveEnabled && !rP1.BidirectionalShadowEnabled &&
                   sP1.IsEnabled && sP1.VolumeMode == ShadowVolumeEvolutionMode.Phase1DualChannelRg16F,
                "Phase 1 mode must run RG16F shadow+bounce only with Phase 2 relighting OFF");

            // Off mode guarantees 0.00 ms / 0 B VRAM
            var offSettings = high;
            offSettings.FusionMode = ActorFusionMode.Off;
            var rOff = StageFusionLightingRigRegistry.ResolvePhase2RuntimeProfile(offSettings, isMobileOrXr: false);
            var sOff = StageFusionLightingRigRegistry.ResolveQualityProfile(offSettings, isMobileOrXr: false);
            Assert(!offSettings.ActorFusion && !rOff.Sh9Active && !rOff.RimActive && !sOff.IsEnabled && sOff.EstimateVramBytes() == 0L,
                "Off mode must guarantee ActorFusion=false, SH9/Rim OFF, and 0 B shadow VRAM");

            // 4. Persistence & backward compatibility + Dock labels & cycle + Automation parser
            string p1Json = GraphicsQualityConfig.SerializeToJson(p1Settings);
            Assert(p1Json.Contains("\"fusionMode\":\"phase1\""), $"Serialized JSON missing fusionMode: {p1Json}");
            var p1Restored = GraphicsQualityConfig.DeserializeFromJson(p1Json);
            Assert(p1Restored.FusionMode == ActorFusionMode.Phase1 && p1Restored.ActorFusion, "fusionMode JSON round-trip failed");

            var legacyFalse = GraphicsQualityConfig.DeserializeFromJson("{\"renderScale\":1.0,\"msaa\":4,\"actorFusion\":false}");
            Assert(legacyFalse.FusionMode == ActorFusionMode.Off && !legacyFalse.ActorFusion, "Legacy actorFusion=false must map to Off");
            var legacyTrue = GraphicsQualityConfig.DeserializeFromJson("{\"renderScale\":1.0,\"msaa\":4,\"actorFusion\":true}");
            Assert(legacyTrue.FusionMode == ActorFusionMode.Phase1And2 && legacyTrue.ActorFusion, "Legacy actorFusion=true must map to Phase1And2");

            Assert(GraphicsQualityConfig.CycleFusionMode(ActorFusionMode.Phase1And2) == ActorFusionMode.Off, "Cycle Phase1And2->Off");
            Assert(GraphicsQualityConfig.CycleFusionMode(ActorFusionMode.Off) == ActorFusionMode.Phase1, "Cycle Off->Phase1");
            Assert(GraphicsQualityConfig.CycleFusionMode(ActorFusionMode.Phase1) == ActorFusionMode.Phase1And2, "Cycle Phase1->Phase1And2");
            Assert(GraphicsQualityConfig.GetFusionModeDockLabel(ActorFusionMode.Phase1And2) == "融合·全" &&
                   GraphicsQualityConfig.GetFusionModeDockLabel(ActorFusionMode.Phase1) == "融合·影" &&
                   GraphicsQualityConfig.GetFusionModeDockLabel(ActorFusionMode.Off) == "融合·关",
                "Dock fusion labels mismatch");

            var reqF = AutomationCommandParser.ParseActionJson("{\"action\":\"set_fusion_mode\",\"fusionMode\":\"phase1\"}");
            Assert(reqF.Action == "set_fusion_mode" && reqF.FusionMode == "phase1", "Parse set_fusion_mode failed");
            var reqF2 = AutomationCommandParser.ParseActionJson("{\"action\":\"set_fusion_mode\",\"mode\":\"off\"}");
            Assert(reqF2.Action == "set_fusion_mode" && reqF2.SnapMode == "off", "Parse set_fusion_mode(mode) failed");
        }

        private static void TestWave6bNativeRenderPassIntegrity(string repoRoot)
        {
            string renderingDir = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "Rendering");
            string shadersDir = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Shaders");
            string settingsDir = Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Settings");

            // Redline 1 (FRStateMismatch prevention): GaussianSplatDrawPass MUST keep EnableFoveatedRasterization & AccessFlags.Write depth
            string gsFeat = File.ReadAllText(Path.Combine(renderingDir, "GaussianSplatRenderFeature.cs"));
            Assert(gsFeat.Contains("builder.EnableFoveatedRasterization("),
                "Redline 1: GaussianSplatDrawPass must call builder.EnableFoveatedRasterization(...)");
            Assert(gsFeat.Contains("builder.SetRenderAttachmentDepth(resourceData.activeDepthTexture, AccessFlags.Write)"),
                "Redline 1: GaussianSplatDrawPass must bind activeDepthTexture with AccessFlags.Write");

            // Redline 2 (Zero split of stereo main pass): SortPass & ShadowFeature at BeforeRenderingOpaques; no offscreen feature after opaques
            string shadowFeat = File.ReadAllText(Path.Combine(renderingDir, "LuminaActorShadowFeature.cs"));
            Assert(gsFeat.Contains("renderPassEvent = RenderPassEvent.BeforeRenderingOpaques"),
                "Redline 2: GaussianSplatSortPass must stay at BeforeRenderingOpaques");
            Assert(shadowFeat.Contains("injectionPoint = RenderPassEvent.BeforeRenderingOpaques"),
                "Redline 2: LuminaActorShadowFeature must stay at BeforeRenderingOpaques");

            string urpRenderer = File.ReadAllText(Path.Combine(settingsDir, "LuminaURPRenderer.asset"));
            Assert(urpRenderer.Contains("m_Name: LuminaActorShadowFeature") && urpRenderer.Contains("injectionPoint: 250"),
                "Redline 2: LuminaURPRenderer.asset must keep LuminaActorShadowFeature at BeforeRenderingOpaques (250)");
            Assert(urpRenderer.Contains("m_Name: GaussianSplatRenderFeature") && urpRenderer.Contains("injectionPoint: 450"),
                "Redline 2: LuminaURPRenderer.asset must keep GaussianSplatRenderFeature at BeforeRenderingTransparents (450)");

            // Redline 3 (Zero Memoryless 4x MSAA destruction): URP Asset + Renderer settings + zero requiresIntermediateTexture=true
            string urpAsset = File.ReadAllText(Path.Combine(settingsDir, "LuminaURPAsset.asset"));
            Assert(urpAsset.Contains("m_RequireDepthTexture: 0"), "Redline 3: LuminaURPAsset must keep m_RequireDepthTexture: 0");
            Assert(urpAsset.Contains("m_RequireOpaqueTexture: 0"), "Redline 3: LuminaURPAsset must keep m_RequireOpaqueTexture: 0");
            Assert(urpAsset.Contains("m_ShadowDistance: 0"), "Redline 3: LuminaURPAsset must keep m_ShadowDistance: 0");
            Assert(urpAsset.Contains("m_MSAA: 4"), "Redline 3: LuminaURPAsset must keep m_MSAA: 4");
            Assert(urpRenderer.Contains("m_UseNativeRenderPass: 1") && urpRenderer.Contains("m_IntermediateTextureMode: 0"),
                "Redline 3: LuminaURPRenderer must keep m_UseNativeRenderPass: 1 and m_IntermediateTextureMode: 0");

            foreach (string csFile in Directory.GetFiles(renderingDir, "*.cs"))
            {
                string src = File.ReadAllText(csFile);
                Assert(!src.Contains("requiresIntermediateTexture = true"),
                    $"Redline 3: {Path.GetFileName(csFile)} must NEVER set requiresIntermediateTexture = true");
            }

            // Redline 4 (Phase 2 ZERO _CameraDepthTexture sampling): forbids depth resolve back to DDR on PICO Memoryless MSAA
            foreach (string shFile in new[] { "GaussianSplatRender.shader", "GaussianSplatCommon.hlsl", "LuminaActorShadowCommon.hlsl" })
            {
                string shSrc = File.ReadAllText(Path.Combine(shadersDir, shFile));
                // Strip comment lines before checking so explanatory comments don't trigger false positives
                var codeLines = new StringBuilder();
                foreach (string line in shSrc.Split('\n'))
                {
                    int idx = line.IndexOf("//", StringComparison.Ordinal);
                    codeLines.AppendLine(idx >= 0 ? line.Substring(0, idx) : line);
                }
                string codeOnly = codeLines.ToString();
                Assert(!codeOnly.Contains("_CameraDepthTexture") &&
                       !codeOnly.Contains("DeclareDepthTexture") &&
                       !codeOnly.Contains("SampleSceneDepth"),
                    $"Redline 4: {shFile} must NEVER include or sample _CameraDepthTexture");
            }

            // Bonus Wave 4c exit-crash guard
            string hwFeat = File.ReadAllText(Path.Combine(repoRoot, "unity", "LuminaPlayer", "Assets", "Scripts", "XR", "LuminaOpenXrHardwareFeature.cs"));
            Assert(hwFeat.Contains("allowBlendModeReset: false"),
                "Wave 4c exit guard: LuminaOpenXrHardwareFeature must preserve allowBlendModeReset: false (0 SIGSEGV)");
        }

        private static void TestWave7Radix16BitQuantizationAnd2PassSort()
        {
            // 1. Mode metadata, pass counts (-50% sort passes vs 4-pass 32-bit) & parser round-trip
            Assert(RadixSortReference.GetPassCount(GaussianSortBitMode.Radix16Bit2Pass) == 2, "16-bit mode must use 2 passes");
            Assert(RadixSortReference.GetPassCount(GaussianSortBitMode.Radix32Bit4Pass) == 4, "32-bit mode must use 4 passes");
            Assert(RadixSortReference.GetModeKey(GaussianSortBitMode.Radix16Bit2Pass) == "16bit", "16-bit mode key mismatch");
            Assert(RadixSortReference.GetModeKey(GaussianSortBitMode.Radix32Bit4Pass) == "32bit", "32-bit mode key mismatch");
            Assert(RadixSortReference.TryParseSortBitMode("16bit", out var m16) && m16 == GaussianSortBitMode.Radix16Bit2Pass, "Parse 16bit failed");
            Assert(RadixSortReference.TryParseSortBitMode("32bit", out var m32) && m32 == GaussianSortBitMode.Radix32Bit4Pass, "Parse 32bit failed");
            Assert(!RadixSortReference.TryParseSortBitMode("8bit", out _), "Unsupported 8bit mode must be rejected");

            // 2. Boundary endpoints & 16-bit range guarantee
            Assert(RadixSortReference.EncodeBackToFrontDepthKey16Bit(0.02f) == 65535u, "Near boundary 0.02m must map to 65535 (drawn last)");
            Assert(RadixSortReference.EncodeBackToFrontDepthKey16Bit(256.0f) == 0u, "Far boundary 256m must map to 0 (drawn first)");

            // 3. Strict back-to-front monotonicity across 0.1m..20.0m (0 inversions) & <0.5mm resolution across 0.1m..12.0m actor zone
            uint prevKey = RadixSortReference.EncodeBackToFrontDepthKey16Bit(0.10f);
            for (int step = 1; step <= 39800; step++)
            {
                float z = 0.10f + step * 0.0005f; // 0.5mm steps from 0.10m to 20.0m
                uint k = RadixSortReference.EncodeBackToFrontDepthKey16Bit(z);
                Assert(k <= 65535u, $"16-bit key overflow at z={z}: {k}");
                Assert(k <= prevKey, $"Monotonicity inversion at z={z:F4}m: key {k} > prevKey {prevKey}");
                if (z <= 12.00f)
                {
                    Assert(k < prevKey, $"Actor-zone resolution <0.5mm violated at z={z:F4}m: key {k} == prevKey {prevKey}");
                }
                prevKey = k;
            }
            // Far segment [12m, 20m] also maintains crisp cm-level separation
            uint prevFarKey = RadixSortReference.EncodeBackToFrontDepthKey16Bit(12.0f);
            for (int cm = 1; cm <= 800; cm++)
            {
                float z = 12.0f + cm * 0.01f;
                uint k = RadixSortReference.EncodeBackToFrontDepthKey16Bit(z);
                Assert(k < prevFarKey, $"Far-zone 1cm separation violated at z={z:F2}m: {k} >= {prevFarKey}");
                prevFarKey = k;
            }

            // 4. 2-pass 8-bit Radix Sort on 70,000 splats across [0.1m, 20m] matches standard descending sort
            const int n = 70000;
            var rng = new Random(707);
            var depths = new float[n];
            var keys16 = new uint[n];
            var vals16 = new uint[n];
            var refOrder = new int[n];
            for (int i = 0; i < n; i++)
            {
                // Concentrate 80% in actor zone [0.1m, 12m] + 20% in [12m, 20m], with deliberate duplicates
                float d = (i % 40 == 0) ? 3.5f : (i % 5 == 0 ? (12.0f + (float)rng.NextDouble() * 8.0f) : (0.1f + (float)rng.NextDouble() * 11.9f));
                depths[i] = d;
                keys16[i] = RadixSortReference.EncodeBackToFrontDepthKey16Bit(d);
                vals16[i] = (uint)i;
                refOrder[i] = i;
            }

            RadixSortReference.Sort2Pass8Bit(keys16, vals16, n);

            // Standard reference sort by ascending 16-bit key (stable by original index)
            var refKeys = new uint[n];
            for (int i = 0; i < n; i++) refKeys[i] = RadixSortReference.EncodeBackToFrontDepthKey16Bit(depths[i]);
            Array.Sort(refOrder, (a, b) =>
            {
                int cmp = refKeys[a].CompareTo(refKeys[b]);
                return cmp != 0 ? cmp : a.CompareTo(b);
            });

            var seen = new bool[n];
            for (int i = 0; i < n; i++)
            {
                uint idx = vals16[i];
                Assert(idx < (uint)n && !seen[idx], $"Duplicate or OOB index at {i}: {idx}");
                seen[idx] = true;
                Assert(idx == (uint)refOrder[i], $"2-pass stable radix output mismatch at {i}: got {idx}, expected {refOrder[i]}");
                if (i > 0)
                {
                    Assert(keys16[i - 1] <= keys16[i], $"2-pass key order violated at {i}");
                    // Any two elements with distinct keys must be strictly descending in raw depth
                    if (keys16[i - 1] < keys16[i])
                    {
                        Assert(depths[vals16[i - 1]] > depths[idx],
                            $"Back-to-front depth order violated at {i}: {depths[vals16[i - 1]]} <= {depths[idx]}");
                    }
                }
            }
        }

        private static void TestWave7OpacityCutoffRadiusMath()
        {
            // 1. Sub-threshold & boundary culling (alpha <= 1/255 -> 0 sigma, culled in VS)
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0f), 0f, 1e-6f, "alpha=0 culled");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(-0.1f), 0f, 1e-6f, "negative alpha culled");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(1f / 255f), 0f, 1e-6f, "alpha=1/255 culled");
            Assert(GaussianOpacityCutoffMath.ShouldCullInVertexShader(1f / 255f, 10f), "alpha=1/255 must cull in VS");
            Assert(GaussianOpacityCutoffMath.ShouldCullInVertexShader(0.5f, 0.01f), "subpixel half-extent (<0.05px) must cull in VS");
            Assert(!GaussianOpacityCutoffMath.ShouldCullInVertexShader(0.5f, 1.0f), "normal visible splat must not cull");

            // 2. Exact analytical values: cutoffSigma = min(3.0, sqrt(2 * ln(255 * alpha)))
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(1.00f), 3.0000f, 1e-4f, "alpha=1.0 -> 3.0 sigma");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0.50f), 3.0000f, 1e-4f, "alpha=0.5 -> clamped 3.0 sigma (raw 3.114)");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0.30f), 2.9453f, 1e-3f, "alpha=0.3 -> ~2.945 sigma");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0.10f), 2.5451f, 1e-3f, "alpha=0.1 -> ~2.545 sigma");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0.05f), 2.2563f, 1e-3f, "alpha=0.05 -> ~2.256 sigma");
            AssertNear(GaussianOpacityCutoffMath.ComputeCutoffSigma(0.02f), 1.8051f, 1e-3f, "alpha=0.02 -> ~1.805 sigma");

            // 3. Monotonicity & boundary contribution < 1/255 across opacity-limited regime
            float prevSigma = 0f;
            for (int step = 2; step <= 255; step++)
            {
                float a = step / 255f;
                float c = GaussianOpacityCutoffMath.ComputeCutoffSigma(a);
                Assert(c >= prevSigma && c <= 3.0001f, $"Monotonicity/cap violated at alpha={a:F4}: {c} vs {prevSigma}");
                if (c < 2.9999f)
                {
                    float contribJustOutside = GaussianOpacityCutoffMath.EvaluateGaussianContributionAtSigma(a, c + 1e-3f);
                    Assert(contribJustOutside < (1f / 255f),
                        $"Contribution outside tight cutoff must be < 1/255 at alpha={a:F4}, c={c:F4}: got {contribJustOutside:F6}");
                }
                prevSigma = c;
            }

            // 4. Tight oriented quad area <= legacy fixed 3-sigma square AABB everywhere, strictly smaller for anisotropic / semi-transparent
            float[] alphas = { 0.02f, 0.05f, 0.10f, 0.25f, 0.50f, 1.00f };
            float[] aspects = { 1.0f, 1.5f, 2.5f, 4.0f, 8.0f }; // sigma1 / sigma2
            double totalTightArea = 0.0;
            double totalLegacyArea = 0.0;
            foreach (float a in alphas)
            {
                foreach (float aspect in aspects)
                {
                    float sigma1 = 6.0f;
                    float sigma2 = sigma1 / aspect;
                    float l1 = sigma1 * sigma1;
                    float l2 = sigma2 * sigma2;
                    float tightArea = GaussianOpacityCutoffMath.ComputeTightOrientedQuadAreaPx(a, l1, l2);
                    float legacyArea = GaussianOpacityCutoffMath.ComputeLegacyFixed3SigmaSquareAreaPx(l1);
                    Assert(tightArea <= legacyArea + 1e-4f,
                        $"Tight quad area ({tightArea}) exceeded legacy 3-sigma square ({legacyArea}) for alpha={a}, aspect={aspect}");
                    if (aspect > 1.01f || a < 0.35f)
                    {
                        Assert(tightArea < legacyArea,
                            $"Tight quad must strictly shrink area for alpha={a}, aspect={aspect}: {tightArea} vs {legacyArea}");
                    }
                    totalTightArea += tightArea;
                    totalLegacyArea += legacyArea;
                }
            }
            double reductionPct = (1.0 - totalTightArea / totalLegacyArea) * 100.0;
            Assert(reductionPct > 50.0, $"Expected >50% screen pixel area reduction across anisotropic/semi-transparent matrix, got {reductionPct:F1}%");
            Console.WriteLine($"         Tight opacity-cutoff oriented quad matrix area reduction: -{reductionPct:F1}% vs fixed 3-sigma square");
        }

        private static void TestWave7AutomationCommandParsing()
        {
            var r16 = AutomationCommandParser.ParseActionJson("{\"action\":\"set_sort_mode\",\"mode\":\"16bit\"}");
            Assert(r16.Action == "set_sort_mode" && RadixSortReference.TryParseSortBitMode(r16.SortMode, out var m16) && m16 == GaussianSortBitMode.Radix16Bit2Pass,
                "set_sort_mode 16bit parse failed");

            var r32 = AutomationCommandParser.ParseActionJson("{\"action\":\"set_sort_mode\",\"sortMode\":\"32bit\"}");
            Assert(r32.Action == "set_sort_mode" && RadixSortReference.TryParseSortBitMode(r32.SortMode, out var m32) && m32 == GaussianSortBitMode.Radix32Bit4Pass,
                "set_sort_mode 32bit parse failed");

            var rCutOff = AutomationCommandParser.ParseActionJson("{\"action\":\"set_tight_cutoff\",\"mode\":\"off\"}");
            Assert(rCutOff.Action == "set_tight_cutoff" && AutomationCommandParser.TryParseOnOff(rCutOff.TightCutoff, out bool vOff) && !vOff,
                "set_tight_cutoff off parse failed");

            var rCutOn = AutomationCommandParser.ParseActionJson("{\"action\":\"set_tight_cutoff\",\"enabled\":true}");
            Assert(rCutOn.Action == "set_tight_cutoff" && rCutOn.Enabled == true,
                "set_tight_cutoff enabled:true parse failed");

            Assert(AutomationCommandParser.TryParseOnOff("on", out bool bOn) && bOn, "TryParseOnOff on failed");
            Assert(AutomationCommandParser.TryParseOnOff("off", out bool bOff) && !bOff, "TryParseOnOff off failed");
            Assert(!AutomationCommandParser.TryParseOnOff("maybe", out _), "TryParseOnOff invalid token must fail");
        }
    }
}
