using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Lumina.Cinema;
using Lumina.Core;
using Lumina.Interaction;
using Lumina.Playback;
using Lumina.Rendering;
using Lumina.Stages;
using Lumina.Vfx;
using Lumina.XR;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEditor.XR.Management;
using UnityEditor.XR.Management.Metadata;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.SceneManagement;
using UnityEngine.XR.Management;
using UnityEngine.XR.OpenXR;

namespace Lumina.Editor
{
    public static class LuminaBuildTools
    {
        private const string ScenePath = "Assets/Scenes/LuminaMain.unity";
        private const string UrpAssetPath = "Assets/Settings/LuminaURPAsset.asset";
        private const string UrpRendererPath = "Assets/Settings/LuminaURPRenderer.asset";

        [MenuItem("Lumina/1. Setup URP, PICO OpenXR & Main Scene")]
        public static void SetupProjectAndScene()
        {
            ConfigurePlayerAndGraphics();
            ConfigureOpenXrForAndroid();
            EnsureUrpPipelineWithGaussianFeature();
            CreateMainScene(defaultLanUrl: "http://127.0.0.1:8765");
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            Debug.Log("[LuminaBuildTools] Project setup, OpenXR Android loader, and main scene complete.");
        }

        [MenuItem("Lumina/2. Build Windows x64 Player")]
        public static void BuildWindowsPlayer()
        {
            SyncFlagshipOfflineBundle();
            StampBuildInfo(BuildTarget.StandaloneWindows64);
            ConfigurePlayerAndGraphics();
            EnsureUrpPipelineWithGaussianFeature(enableHdr: true);
            CreateMainScene(defaultLanUrl: "http://127.0.0.1:8765", mobileProfile: false);
            AssetDatabase.SaveAssets();

            string outDir = Path.GetFullPath(Path.Combine(Application.dataPath, "..", "Builds", "Windows"));
            Directory.CreateDirectory(outDir);
            string exePath = Path.Combine(outDir, "LuminaPlayer.exe");

            var opts = new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = exePath,
                target = BuildTarget.StandaloneWindows64,
                options = BuildOptions.None
            };
            BuildReport report = BuildPipeline.BuildPlayer(opts);
            ReportBuildResult("Windows64", exePath, report);
        }

        [MenuItem("Lumina/3. Build PICO Android ARM64 Vulkan APK")]
        public static void BuildPicoApk()
        {
            SyncFlagshipOfflineBundle();
            StampBuildInfo(BuildTarget.Android);
            ConfigurePlayerAndGraphics();
            ConfigureOpenXrForAndroid();
            EnsureUrpPipelineWithGaussianFeature(enableHdr: false);

            string lanUrl = Environment.GetEnvironmentVariable("LUMINA_LAN_URL");
            if (string.IsNullOrWhiteSpace(lanUrl))
            {
                string ip = DetectLocalLanIpv4();
                lanUrl = !string.IsNullOrEmpty(ip) ? $"http://{ip}:8765" : "http://192.168.0.100:8765";
            }
            Debug.Log($"[LuminaBuildTools] Stamping PICO default LAN server URL: {lanUrl}");
            CreateMainScene(defaultLanUrl: lanUrl, mobileProfile: true);
            AssetDatabase.SaveAssets();

            string outDir = Path.GetFullPath(Path.Combine(Application.dataPath, "..", "Builds"));
            Directory.CreateDirectory(outDir);
            string apkPath = Path.Combine(outDir, "LuminaPlayer-pico.apk");

            EditorUserBuildSettings.SwitchActiveBuildTarget(BuildTargetGroup.Android, BuildTarget.Android);
            var opts = new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = apkPath,
                target = BuildTarget.Android,
                options = BuildOptions.None
            };
            BuildReport report = BuildPipeline.BuildPlayer(opts);
            ReportBuildResult("Android/PICO", apkPath, report);
        }

        private static void SyncFlagshipOfflineBundle()
        {
            string unityDir = Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
            string repoRoot = Path.GetFullPath(Path.Combine(unityDir, ".."));
            string scriptPath = Path.Combine(unityDir, "sync-lumina-bundle.ps1");
            string manifestPath = Path.Combine(Application.streamingAssetsPath, "LuminaBundle", "bundle-manifest.json");

            if (!File.Exists(scriptPath))
            {
                Debug.LogWarning($"[LuminaBuildTools] sync-lumina-bundle.ps1 not found at {scriptPath}");
                return;
            }

            try
            {
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = $"-NoProfile -ExecutionPolicy Bypass -File \"{scriptPath}\" -RepoRoot \"{repoRoot}\"",
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };
                using var proc = System.Diagnostics.Process.Start(psi);
                string stdout = proc.StandardOutput.ReadToEnd();
                string stderr = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                if (!string.IsNullOrWhiteSpace(stdout))
                    Debug.Log($"[LuminaBuildTools] {stdout.Trim()}");
                if (proc.ExitCode != 0)
                {
                    Debug.LogError($"[LuminaBuildTools] sync-lumina-bundle.ps1 failed (exit={proc.ExitCode}): {stderr}");
                    if (Application.isBatchMode) EditorApplication.Exit(1);
                }
                else if (File.Exists(manifestPath))
                {
                    Debug.Log($"[LuminaBuildTools] Verified offline bundle manifest at {manifestPath}");
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[LuminaBuildTools] Bundle sync invocation note: {ex.Message}");
            }
        }

        private static void ConfigurePlayerAndGraphics()
        {
            PlayerSettings.companyName = "i3DV";
            PlayerSettings.productName = "Lumina Native Player";
            PlayerSettings.colorSpace = ColorSpace.Linear;
            PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.Android, "com.i3dv.luminaplayer");

            // Android / PICO: Vulkan only, IL2CPP, ARM64, API 29+, standard UnityPlayerActivity (rock-solid PICO OpenXR)
            PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.Android, false);
            PlayerSettings.SetGraphicsAPIs(BuildTarget.Android, new[] { GraphicsDeviceType.Vulkan });
            PlayerSettings.SetScriptingBackend(NamedBuildTarget.Android, ScriptingImplementation.IL2CPP);
            PlayerSettings.Android.targetArchitectures = AndroidArchitecture.ARM64;
            PlayerSettings.Android.minSdkVersion = AndroidSdkVersions.AndroidApiLevel29;
            PlayerSettings.Android.targetSdkVersion = AndroidSdkVersions.AndroidApiLevel34;
            PlayerSettings.Android.applicationEntry = AndroidApplicationEntry.Activity;
            PlayerSettings.stereoRenderingPath = StereoRenderingPath.Instancing;
            PlayerSettings.defaultInterfaceOrientation = UIOrientation.LandscapeLeft;
            PlayerSettings.insecureHttpOption = InsecureHttpOption.AlwaysAllowed;

            // Enable GPU FrameTimingManager stats & crisp hardware anisotropic filtering
            PlayerSettings.enableFrameTimingStats = true;
            PlayerSettings.runInBackground = true;
            QualitySettings.anisotropicFiltering = AnisotropicFiltering.ForceEnable;
            PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.StandaloneWindows64, true);

            // PC Standalone preview window: large comfortable windowed default, free resize, titlebar maximize, Alt+Enter/F11 fullscreen
            PlayerSettings.resizableWindow = true;
            PlayerSettings.allowFullscreenSwitch = true;
            PlayerSettings.fullScreenMode = FullScreenMode.Windowed;
            PlayerSettings.defaultIsNativeResolution = false;
            PlayerSettings.defaultScreenWidth = 1600;
            PlayerSettings.defaultScreenHeight = 900;

            EnsureAlwaysIncludedShaders();
        }

        private static void EnsureAlwaysIncludedShaders()
        {
            // Keep ONLY ultra-lean custom shaders (1-2 variants each) and Skybox/6 Sided here.
            // Never add URP uber-shaders (URP/Lit has 500k+ variants if variant stripping is disabled).
            string[] requiredShaders =
            {
                "Lumina/GltfPbr",
                "Lumina/SimpleColor",
                "Lumina/ParticleMote",
                "Lumina/AmbientMote",
                "Lumina/CinemaDome",
                "Lumina/CinemaFloor",
                "Lumina/WormholeTunnel",
                "Lumina/WormholeNebula",
                "Lumina/WormholeStreaks",
                "Lumina/WormholeSparkles",
                "Lumina/GrottoRock",
                "Lumina/GrottoAperture",
                "Lumina/GrottoSunbeam",
                "Lumina/GrottoMist",
                "Lumina/GrottoCrystal",
                "Lumina/VirtualHand",
                "Lumina/GaussianSplatRender",
                "Lumina/TwilightSky",
                "Lumina/FollowShaft",
                "Lumina/FloorSigil",
                "Lumina/LotusMetal",
                "Lumina/Console",
                "Lumina/Plaque",
                "Lumina/HologramRing",
                "Lumina/PavilionDeck",
                "Lumina/PavilionSky",
                "Lumina/PavilionWater",
                "Lumina/AbyssDeck",
                "Lumina/AbyssSky",
                "Lumina/StageGlow",
                "Lumina/PrismDeck",
                "Lumina/PrismWall",
                "Lumina/PrismWell",
                "Lumina/PrismSky",
                "Lumina/ObservatoryDeck",
                "Lumina/ObservatorySky",
                "Lumina/DunhuangSurface",
                "Lumina/SnowBakeMountain",
                "Lumina/SnowBakeCirrus",
                "Lumina/SnowSurface",
                "Lumina/SnowSky",
                "Lumina/SteppeBakeHorizon",
                "Lumina/SteppeBakeClouds",
                "Lumina/SteppeSurface",
                "Lumina/SteppeSky",
                "Lumina/NeonDeck",
                "Lumina/NeonSky",
                "Lumina/SpatialEnvUnlit",
                "Lumina/SpatialEnvWater",
                "Lumina/SpatialEnvFlipbook",
                "Lumina/SpatialEnvContactShadow",
                "Lumina/ActorShadowCaster",
                "Lumina/ActorShadowBlur",
                "Lumina/ActorShadowCatcher",
                "Lumina/SponzaDualUv",
                "Lumina/XiataTerrain",
                "Lumina/XiataFoliage",
                "Lumina/PanoramaMeadowSky",
                "Lumina/HybridGrass",
                "Lumina/PointerRaySoft",
                "Skybox/6 Sided",
                "UI/Default"
            };

            var gsObj = AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/GraphicsSettings.asset").FirstOrDefault();
            if (gsObj == null) return;

            var so = new SerializedObject(gsObj);
            var prop = so.FindProperty("m_AlwaysIncludedShaders");
            if (prop == null || !prop.isArray) return;

            bool changed = false;
            foreach (string shaderName in requiredShaders)
            {
                Shader sh = Shader.Find(shaderName);
                if (sh == null) continue;

                bool exists = false;
                for (int i = 0; i < prop.arraySize; i++)
                {
                    if (prop.GetArrayElementAtIndex(i).objectReferenceValue == sh)
                    {
                        exists = true;
                        break;
                    }
                }
                if (!exists)
                {
                    int idx = prop.arraySize;
                    prop.InsertArrayElementAtIndex(idx);
                    prop.GetArrayElementAtIndex(idx).objectReferenceValue = sh;
                    changed = true;
                }
            }

            if (changed)
            {
                so.ApplyModifiedPropertiesWithoutUndo();
                AssetDatabase.SaveAssets();
            }
        }

        private static void ConfigureOpenXrForAndroid()
        {
            try
            {
                var generalSettings = XRGeneralSettingsPerBuildTarget.XRGeneralSettingsForBuildTarget(BuildTargetGroup.Android);
                if (generalSettings == null)
                {
                    var perTarget = ScriptableObject.CreateInstance<XRGeneralSettingsPerBuildTarget>();
                    generalSettings = ScriptableObject.CreateInstance<XRGeneralSettings>();
                    generalSettings.Manager = ScriptableObject.CreateInstance<XRManagerSettings>();
                    perTarget.SetSettingsForBuildTarget(BuildTargetGroup.Android, generalSettings);
                    Directory.CreateDirectory(Path.Combine(Application.dataPath, "XR"));
                    AssetDatabase.CreateAsset(perTarget, "Assets/XR/XRGeneralSettingsPerBuildTarget.asset");
                    AssetDatabase.AddObjectToAsset(generalSettings, perTarget);
                    AssetDatabase.AddObjectToAsset(generalSettings.Manager, perTarget);
                    EditorBuildSettings.AddConfigObject(XRGeneralSettings.k_SettingsKey, perTarget, true);
                }

                generalSettings.InitManagerOnStart = true;
                XRPackageMetadataStore.AssignLoader(
                    generalSettings.Manager,
                    typeof(OpenXRLoader).FullName,
                    BuildTargetGroup.Android);

                var openXrSettings = OpenXRSettings.GetSettingsForBuildTargetGroup(BuildTargetGroup.Android);
                if (openXrSettings != null)
                {
                    openXrSettings.renderMode = OpenXRSettings.RenderMode.SinglePassInstanced;
                    openXrSettings.depthSubmissionMode = OpenXRSettings.DepthSubmissionMode.Depth24Bit;
                    // Keep SRPFoveation + optimizeBufferDiscards=true for locked 72Hz on PICO Adreno Vulkan (~7.5ms/frame faster
                    // than non-memoryless 4x MSAA). Safe because GaussianSplatRenderFeature schedules Compute sort at
                    // BeforeRenderingOpaques so Opaques+Skybox+Splats+Transparents stay inside one unbroken NativeRenderPass.
                    openXrSettings.foveatedRenderingApi = OpenXRSettings.BackendFovationApi.SRPFoveation;
                    openXrSettings.optimizeBufferDiscards = true;
                    openXrSettings.spacewarpMotionVectorTextureFormat = OpenXRSettings.SpaceWarpMotionVectorTextureFormat.RGBA16f;

                    // Filter by exact CLR type name so MicrosoftHandInteraction (which shares featureId with XR Hands!)
                    // is NEVER enabled on PICO (eliminating XR_ERROR_PATH_UNSUPPORTED).
                    string[] enableTypeNames =
                    {
                        "UnityEngine.XR.OpenXR.Features.Interactions.OculusTouchControllerProfile",
                        "UnityEngine.XR.OpenXR.Features.Interactions.KHRSimpleControllerProfile",
                        "UnityEngine.XR.OpenXR.Features.Interactions.HandInteractionProfile",
                        "UnityEngine.XR.OpenXR.Features.Interactions.HandCommonPosesInteraction",
                        "UnityEngine.XR.OpenXR.Features.Interactions.EyeGazeInteraction",
                        "UnityEngine.XR.Hands.OpenXR.HandTracking",
                        "UnityEngine.XR.OpenXR.Features.FoveatedRenderingFeature",
                        "UnityEngine.XR.OpenXR.Features.Extensions.PerformanceSettings.XrPerformanceSettingsFeature",
                        "Lumina.XR.LuminaOpenXrHardwareFeature"
                    };
                    var allFeatures = openXrSettings.GetFeatures();
                    if (allFeatures != null)
                    {
                        foreach (var feat in allFeatures)
                        {
                            if (feat == null) continue;
                            string typeName = feat.GetType().FullName ?? "";
                            bool want = Array.IndexOf(enableTypeNames, typeName) >= 0;
                            if (feat.enabled != want)
                            {
                                feat.enabled = want;
                                EditorUtility.SetDirty(feat);
                            }
                        }
                    }
                    EditorUtility.SetDirty(openXrSettings);
                }
                EditorUtility.SetDirty(generalSettings);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[LuminaBuildTools] OpenXR auto-configuration note: {ex.Message}");
            }
        }

        private static void EnsureUrpPipelineWithGaussianFeature(bool enableHdr = true)
        {
            Directory.CreateDirectory(Path.Combine(Application.dataPath, "Settings"));

            var rendererData = AssetDatabase.LoadAssetAtPath<UniversalRendererData>(UrpRendererPath);
            if (rendererData == null)
            {
                rendererData = ScriptableObject.CreateInstance<UniversalRendererData>();
                AssetDatabase.CreateAsset(rendererData, UrpRendererPath);
            }

            bool hasGaussianFeature = false;
            bool hasActorShadowFeature = false;
            foreach (var f in rendererData.rendererFeatures)
            {
                if (f is GaussianSplatRenderFeature) hasGaussianFeature = true;
                if (f is LuminaActorShadowFeature) hasActorShadowFeature = true;
            }
            if (!hasActorShadowFeature)
            {
                var shadowFeature = ScriptableObject.CreateInstance<LuminaActorShadowFeature>();
                shadowFeature.name = "LuminaActorShadowFeature";
                shadowFeature.injectionPoint = RenderPassEvent.BeforeRenderingOpaques;
                AssetDatabase.AddObjectToAsset(shadowFeature, rendererData);
                rendererData.rendererFeatures.Insert(0, shadowFeature);
                rendererData.SetDirty();
                EditorUtility.SetDirty(rendererData);
            }
            if (!hasGaussianFeature)
            {
                var feature = ScriptableObject.CreateInstance<GaussianSplatRenderFeature>();
                feature.name = "GaussianSplatRenderFeature";
                feature.injectionPoint = RenderPassEvent.BeforeRenderingTransparents;
                AssetDatabase.AddObjectToAsset(feature, rendererData);
                rendererData.rendererFeatures.Add(feature);
                rendererData.SetDirty();
                EditorUtility.SetDirty(rendererData);
            }

            // Eliminate redundant URP tile-GPU offscreen MSAA resolve + blit
            if (!rendererData.useNativeRenderPass || rendererData.intermediateTextureMode != IntermediateTextureMode.Auto)
            {
                rendererData.useNativeRenderPass = true;
                rendererData.intermediateTextureMode = IntermediateTextureMode.Auto;
                rendererData.SetDirty();
                EditorUtility.SetDirty(rendererData);
            }

            var pipelineAsset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(UrpAssetPath);
            if (pipelineAsset == null)
            {
                pipelineAsset = UniversalRenderPipelineAsset.Create(rendererData);
                pipelineAsset.msaaSampleCount = 4;
                pipelineAsset.supportsHDR = enableHdr;
                pipelineAsset.shadowDistance = 0f;
                AssetDatabase.CreateAsset(pipelineAsset, UrpAssetPath);
            }
            else
            {
                // Keep 4x MSAA on all targets; disable HDR & real-time shadow map on mobile PICO
                pipelineAsset.msaaSampleCount = 4;
                pipelineAsset.supportsHDR = enableHdr;
                pipelineAsset.shadowDistance = 0f;
                EditorUtility.SetDirty(pipelineAsset);
            }

            GraphicsSettings.defaultRenderPipeline = pipelineAsset;
            for (int q = 0; q < QualitySettings.names.Length; q++)
            {
                QualitySettings.SetQualityLevel(q, false);
                QualitySettings.renderPipeline = pipelineAsset;
            }
        }

        public static void CreateMainScene(string defaultLanUrl = "http://127.0.0.1:8765", bool mobileProfile = false)
        {
            Directory.CreateDirectory(Path.Combine(Application.dataPath, "Scenes"));
            Scene scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            // 6DoF XR Origin Rig -> Camera Offset -> Main Camera (+ Desktop Orbit fallback when non-XR)
            var xrOriginGo = new GameObject("XR Origin");
            var xrOrigin = xrOriginGo.AddComponent<XrOriginRig>();
            var camOffsetGo = new GameObject("Camera Offset");
            camOffsetGo.transform.SetParent(xrOriginGo.transform, false);

            var camGo = new GameObject("Main Camera");
            camGo.tag = "MainCamera";
            camGo.transform.SetParent(camOffsetGo.transform, false);
            var cam = camGo.AddComponent<Camera>();
            cam.clearFlags = CameraClearFlags.Skybox;
            cam.backgroundColor = new Color(0.02f, 0.03f, 0.06f, 1f);
            cam.nearClipPlane = OpenXrCompositionPolicy.MainCameraNearClipPlaneMeters;
            cam.farClipPlane = 220f;
            cam.fieldOfView = 49f;
            camGo.transform.position = new Vector3(0f, 1.55f, -4.2f);
            camGo.transform.LookAt(new Vector3(0f, 1.25f, 0f));
            camGo.AddComponent<AudioListener>();
            cam.allowHDR = !mobileProfile;
            var camData = camGo.AddComponent<UniversalAdditionalCameraData>();
            camData.renderPostProcessing = !mobileProfile;
            camData.antialiasing = mobileProfile ? AntialiasingMode.None : AntialiasingMode.SubpixelMorphologicalAntiAliasing;
            camData.antialiasingQuality = AntialiasingQuality.High;
            var orbitCam = camGo.AddComponent<DesktopOrbitCamera>();
            xrOrigin.cameraOffset = camOffsetGo.transform;
            xrOrigin.xrCamera = cam;
            xrOrigin.EnsureHierarchy();

            // Global URP Post-Processing Volume: enabled on Desktop HDR, disabled on Mobile PICO (no full-screen Bloom cost)
            var volGo = new GameObject("GlobalPostVolume");
            var vol = volGo.AddComponent<Volume>();
            vol.isGlobal = true;
            vol.enabled = !mobileProfile;
            var profile = AssetDatabase.LoadAssetAtPath<VolumeProfile>("Assets/Settings/LuminaPostProfile.asset");
            if (profile == null)
            {
                profile = ScriptableObject.CreateInstance<VolumeProfile>();
                AssetDatabase.CreateAsset(profile, "Assets/Settings/LuminaPostProfile.asset");
            }
            if (!profile.TryGet<Bloom>(out var bloom))
            {
                bloom = profile.Add<Bloom>(true);
            }
            bloom.threshold.Override(1.08f);
            bloom.intensity.Override(0.26f);
            bloom.scatter.Override(0.60f);
            bloom.highQualityFiltering.Override(false);
            EditorUtility.SetDirty(profile);
            vol.sharedProfile = profile;

            // Key light for stage.glb PBR meshes (no real-time shadow map pass needed on mobile/stages)
            var lightGo = new GameObject("Directional Light");
            var light = lightGo.AddComponent<Light>();
            light.type = LightType.Directional;
            light.intensity = 1.2f;
            light.shadows = LightShadows.None;
            lightGo.transform.rotation = Quaternion.Euler(45f, -30f, 0f);

            // Stage root
            var stageGo = new GameObject("StageRoot");

            // Lead Gaussian Actor
            var actorGo = new GameObject("LeadGaussianActor");
            var preCs = AssetDatabase.LoadAssetAtPath<ComputeShader>("Assets/Shaders/GaussianPreprocess.compute");
            var radixCs = AssetDatabase.LoadAssetAtPath<ComputeShader>("Assets/Shaders/GaussianRadixSort.compute");
            var renderSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/GaussianSplatRender.shader");
            var skySh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaTwilightSky.shader");
            var shaftSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaFollowShaft.shader");
            var sigilSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaFloorSigil.shader");
            var gltfPbrSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaGltfPbr.shader");
            var cinemaDomeSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaCinemaDome.shader");
            var cinemaFloorSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaCinemaFloor.shader");
            var particleMoteSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaParticleMote.shader");
            var simpleColorSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaSimpleColor.shader");
            var wormholeSh = AssetDatabase.LoadAssetAtPath<Shader>("Assets/Shaders/LuminaWormholeTunnel.shader");

            var splatRenderer = actorGo.AddComponent<GaussianSplatRenderer>();
            splatRenderer.shadowCasterRole = ShadowCasterRole.PrimaryActor;
            splatRenderer.preprocessShader = preCs;
            splatRenderer.radixSortShader = radixCs;
            splatRenderer.renderShader = renderSh;

            // OpenXR bootstrap + Stages + Spectacle VFX + 3DGS Props + Interactions + Audio + Bench + HUD
            var appGo = new GameObject("LuminaApp");
            var xrBoot = appGo.AddComponent<PicoOpenXrBootstrap>();
            var audioCtrl = appGo.AddComponent<ShowAudioController>();

            var stageMgr = appGo.AddComponent<StageManager>();
            stageMgr.stageRoot = stageGo.transform;
            stageMgr.keyLight = light;
            stageMgr.twilightSkyShader = skySh;
            stageMgr.gltfPbrShader = gltfPbrSh;

            var spectacle = appGo.AddComponent<ShowSpectacleController>();
            spectacle.stageRoot = stageGo.transform;
            spectacle.actorRenderer = splatRenderer;
            spectacle.followShaftShader = shaftSh;
            spectacle.floorSigilShader = sigilSh;

            var propMgr = appGo.AddComponent<ShowPropManager>();
            propMgr.stageRoot = stageGo.transform;
            propMgr.preprocessShader = preCs;
            propMgr.radixSortShader = radixCs;
            propMgr.renderShader = renderSh;

            var interactCtrl = appGo.AddComponent<ShowInteractionController>();
            interactCtrl.actorRenderer = splatRenderer;
            interactCtrl.spectacle = spectacle;
            interactCtrl.propManager = propMgr;

            var benchRec = appGo.AddComponent<LuminaBenchRecorder>();
            benchRec.actorRenderer = splatRenderer;
            benchRec.xrBootstrap = xrBoot;
            var worldHud = appGo.AddComponent<WorldSpaceHud>();

            var cinemaLobby = appGo.AddComponent<CinemaLobbyController>();
            cinemaLobby.cinemaDomeShader = cinemaDomeSh;
            cinemaLobby.cinemaFloorShader = cinemaFloorSh;
            cinemaLobby.particleMoteShader = particleMoteSh;
            cinemaLobby.simpleColorShader = simpleColorSh;

            var stageDock = appGo.AddComponent<StageDockController>();
            var interactionGuide = appGo.AddComponent<InteractionGuideOverlay>();
            var viewingGuide = appGo.AddComponent<ViewingZoneGuide>();
            var openingCeremony = appGo.AddComponent<OpeningCeremonyController>();
            openingCeremony.wormholeShader = wormholeSh;
            openingCeremony.simpleColorShader = simpleColorSh;

            var handsBridge = appGo.AddComponent<OpenXrHandsBridge>();
            handsBridge.xrOrigin = xrOrigin;
            var eyeGazeBridge = appGo.AddComponent<OpenXrEyeGazeBridge>();
            eyeGazeBridge.xrOrigin = xrOrigin;
            var pointerRay = appGo.AddComponent<XrPointerRayVisual>();
            var nativeAtmosphere = appGo.AddComponent<NativeStageAtmosphere>();
            xrBoot.xrOrigin = xrOrigin;
            xrBoot.handsBridge = handsBridge;

            var gestureVfx = appGo.AddComponent<GestureVfxAndConsole>();
            var lotusRelic = appGo.AddComponent<LotusRelicController>();
            lotusRelic.actorTransform = actorGo.transform;
            var autoServer = appGo.AddComponent<LuminaAutomationServer>();
            var directorClient = appGo.AddComponent<RemoteDirectorClient>();

            var controller = appGo.AddComponent<ShowPlayerController>();
            autoServer.controller = controller;
            controller.automationServer = autoServer;
            directorClient.controller = controller;
            controller.directorClient = directorClient;
            controller.actorRenderer = splatRenderer;
            controller.stageContainer = stageGo.transform;
            controller.stageManager = stageMgr;
            controller.spectacleController = spectacle;
            controller.propManager = propMgr;
            controller.interactionController = interactCtrl;
            controller.cinemaLobby = cinemaLobby;
            controller.stageDock = stageDock;
            controller.interactionGuide = interactionGuide;
            controller.viewingZoneGuide = viewingGuide;
            controller.openingCeremony = openingCeremony;
            controller.handsBridge = handsBridge;
            controller.eyeGazeBridge = eyeGazeBridge;
            controller.xrOrigin = xrOrigin;
            controller.pointerRay = pointerRay;
            controller.nativeAtmosphere = nativeAtmosphere;
            controller.gestureVfx = gestureVfx;
            controller.lotusRelic = lotusRelic;
            controller.orbitCamera = orbitCam;
            controller.xrBootstrap = xrBoot;
            controller.audioController = audioCtrl;
            controller.benchRecorder = benchRec;
            controller.worldHud = worldHud;
            controller.lanServerUrl = defaultLanUrl;

            EditorSceneManager.SaveScene(scene, ScenePath);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(ScenePath, true) };
        }

        private static string DetectLocalLanIpv4()
        {
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (var ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = ua.Address.ToString();
                        if (ip.StartsWith("192.168.") || ip.StartsWith("10."))
                            return ip;
                    }
                }
            }
            catch { }
            return null;
        }

        public static void StampBuildInfo(BuildTarget target)
        {
            string unityDir = Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
            string repoRoot = Path.GetFullPath(Path.Combine(unityDir, ".."));

            string branch = RunGitCapture(repoRoot, "rev-parse --abbrev-ref HEAD") ?? "unknown";
            string commit = RunGitCapture(repoRoot, "rev-parse --short=7 HEAD") ?? "0000000";
            string porcelain = RunGitCapture(repoRoot, "status --porcelain") ?? "";
            bool dirty = false;
            foreach (string rawLine in porcelain.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (rawLine.IndexOf("LuminaBuildInfo.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    rawLine.IndexOf("Assets/Scenes/LuminaMain.unity", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    rawLine.IndexOf("Assets/Settings/LuminaURPAsset.asset", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    rawLine.IndexOf("ProjectSettings/GraphicsSettings.asset", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    rawLine.IndexOf("ProjectSettings/ProjectSettings.asset", StringComparison.OrdinalIgnoreCase) >= 0)
                    continue;
                dirty = true;
                break;
            }

            string manifestPath = Path.Combine(Application.streamingAssetsPath, LuminaBundleManifest.BundleFolderName, LuminaBundleManifest.ManifestFileName);
            int showCount = 0;
            int gsseqCount = 0;
            string bundleHash = "";
            if (File.Exists(manifestPath))
            {
                try
                {
                    var manifest = LuminaBundleManifest.ParseJson(File.ReadAllText(manifestPath));
                    showCount = manifest.Shows != null ? manifest.Shows.Count : 0;
                    gsseqCount = LuminaBuildInfo.CountGsseqFiles(manifest);
                    bundleHash = LuminaBuildInfo.FormatShortHash(manifest.ManifestHash);
                }
                catch (Exception ex)
                {
                    Debug.LogWarning($"[LuminaBuildTools] Failed to parse offline bundle-manifest.json for build stamp: {ex.Message}");
                }
            }

            string platformLabel = target == BuildTarget.Android ? "PICO"
                : (target == BuildTarget.StandaloneWindows64 || target == BuildTarget.StandaloneWindows ? "PC" : target.ToString());

            var info = new LuminaBuildInfoData
            {
                Version = LuminaBuildInfo.DefaultVersion,
                Branch = branch,
                Commit = commit,
                Dirty = dirty,
                BuiltAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm"),
                Platform = platformLabel,
                BundleShowCount = showCount,
                BundleGsseqCount = gsseqCount,
                BundleHash = bundleHash,
                BundleSummary = LuminaBuildInfo.BuildBundleSummary(showCount, gsseqCount, bundleHash)
            };

            string resDir = Path.Combine(Application.dataPath, "Resources");
            Directory.CreateDirectory(resDir);
            string outFile = Path.Combine(resDir, "LuminaBuildInfo.json");
            File.WriteAllText(outFile, LuminaBuildInfo.ToJson(info), new System.Text.UTF8Encoding(false));
            AssetDatabase.ImportAsset(LuminaBuildInfo.AssetRelPath, ImportAssetOptions.ForceSynchronousImport);

            if (showCount <= 0 || gsseqCount <= 0)
            {
                Debug.LogWarning($"[LuminaBuildTools] WARNING: Build stamped WITHOUT complete offline .gsseq bundle ({info.BundleSummary}). Run unity/sync-lumina-bundle.ps1 before building!");
            }
            Debug.Log($"[LuminaBuildTools] Stamped {LuminaBuildInfo.AssetRelPath}: {LuminaBuildInfo.FormatLobbyBanner(info)}");
        }

        private static string RunGitCapture(string workingDir, string args)
        {
            try
            {
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "git",
                    Arguments = args,
                    WorkingDirectory = workingDir,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };
                using var proc = System.Diagnostics.Process.Start(psi);
                string stdout = proc.StandardOutput.ReadToEnd();
                proc.WaitForExit(5000);
                return proc.ExitCode == 0 ? stdout.Trim() : null;
            }
            catch
            {
                return null;
            }
        }

        private static void ReportBuildResult(string label, string outPath, BuildReport report)
        {
            if (report.summary.result == BuildResult.Succeeded)
            {
                Debug.Log($"[LuminaBuildTools] {label} build SUCCEEDED -> {outPath} ({report.summary.totalSize / (1024f * 1024f):F2} MiB)");
            }
            else
            {
                Debug.LogError($"[LuminaBuildTools] {label} build FAILED: {report.summary.result} (errors={report.summary.totalErrors})");
                if (Application.isBatchMode) EditorApplication.Exit(1);
            }
        }
    }

    /// <summary>
    /// Ensures direct Unity Editor builds (File -> Build Settings -> Build) ALSO auto-refresh
    /// Resources/LuminaBuildInfo.json with current git branch, commit, timestamp, and offline bundle status.
    /// </summary>
    public sealed class LuminaBuildInfoPreprocessor : IPreprocessBuildWithReport
    {
        public int callbackOrder => -100;

        public void OnPreprocessBuild(BuildReport report)
        {
            LuminaBuildTools.StampBuildInfo(report.summary.platform);
        }
    }
}
