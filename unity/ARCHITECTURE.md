# Lumina Native Player (Unity 6 + OpenXR + Vulkan)

## Goal

Provide a high-capacity native XR and desktop 3DGS/4DGS player in Unity 6 LTS (`6000.0.85f2`) that shares the existing binary asset formats (`.gsseq` v1/v2/v4, `FTC1`, `.ply`, `stage.glb`, `house.hdr`, `objects/catalog.json`) and `ShowBlueprint v2` LAN API (`serve.py`) without duplicating the web authoring pipeline.

## Architecture

- **Authoring and Server stay on Web**: PC Show Editor (`/ar/xr/editor/`) and `serve.py` remain the single source of truth for shows, local sequences, images, and audio.
- **Pure C# Core (`Assets/Scripts/Core/`)**: Zero `UnityEngine` dependency, C# 9.0 strict. Holds binary decoders (`PlyDecoder`, `GsseqContainer`, `Sog2Decoder` with isolated-splat filter, `Chunk4dvDecoder`, `FtcDecoder`), `HdrReader` (Radiance RGBE `.hdr`), `ObjectCatalog` (`ar/content/objects/catalog.json`), `ArrayPool`-backed zero-GC frame recycling, `AudioPcmDecoder` (48 kHz stereo int16 LE), `RadixSortReference`, calibration math, and the full `ShowBlueprint v2` evaluator (cues, curves, audio, widgets, effects, and interactions).
- **GPU Compute Splatting & Actor FX (`Assets/Shaders/` + `Assets/Scripts/Rendering/`)**:
  1. `GaussianPreprocess.compute`: Evaluates FTC continuous-time trajectories (`pos + vel * dt`, Gaussian pulse + marginal gate) on GPU, applies right-handed to Unity left-handed actor calibration, runs actor GPU FX deformations (`Scan`, `Stardust`, `Portal`, `Statue`, `Awaken`, `Gather`, `Ascend`) and hem brush ripples before sorting, performs conservative frustum culling, emits sortable back-to-front depth keys (`~asuint(viewDepth)`), and writes indirect draw instance counts.
  2. `GaussianRadixSort.compute`: 4-pass 8-bit (256-bucket) GPU radix sort using standard HLSL Compute Shader 5.0 primitives (D3D11, Vulkan on PICO Adreno 840, Metal).
  3. `GaussianSplatRender.shader` + `GaussianSplatRenderFeature.cs`: Single-pass stereo instanced `DrawProceduralIndirect` injected into URP 17 RenderGraph after opaque geometry, supporting depth testing against `stage.glb`, EWA Jacobian + 0.3px low-pass filter, Mip-Splatting antialiasing, SH0-SH3 view-dependent color, dual-color theatrical stage rim lighting, and global world-space X-Ray Dissection Lens (3 modes: `Core`, `Spectral Depth`, `Cyber Voxel`).
- **Stages, HDR Lighting & Dynamic Widgets (`Assets/Scripts/Stages/`)**:
  - `StageManager`: Loads all 9 LUMINA stages — 7 `premiere/stage.glb` (`EXT_meshopt_compression` + `KHR_texture_basisu` KTX2 via `glTFast` + `com.unity.cloud.ktx` + `com.unity.meshopt.decompress`) + `premiere/house.hdr` equirectangular panoramas, `snow-sunrise-16k` 6-face cubemap, and procedural `neon-arena` — with `LightIntensityCurve`-driven ambient/key lighting.
  - `StageWidgetsBuilder`: Builds and animates all 6 `ShowBlueprint v2` dynamic stage widgets (`halo-ring`, `top-light-rig`, `scoreboard`, `crystal-shards`, `balloon-cluster`, `basketball-hoop`).
  - Dedicated URP shaders (`LuminaGltfPbr.shader` + `LuminaGltfMaterialGenerator`, `LuminaTwilightSky.shader`, `LuminaFollowShaft.shader`, `LuminaFloorSigil.shader`, `LuminaParticleMote.shader`, `LuminaSimpleColor.shader`) prevent URP/glTFast ShaderGraph stripping (magenta materials) and keep build shader variants minimal while supporting Single-Pass Instanced Stereo and HDR IBL reflections.
- **Stage Spectacle VFX (`Assets/Scripts/Vfx/`)**:
  - `ShowSpectacleController`: Interactive Star Core ignition orb (3 counter-rotating rings + launch flight), volumetric Follow Shaft spotlight cone, Floor Sigil with interactive radial Wave Ripples, and 420-mote orbiting Particle Swarm driven by `curves.particleDensity` and effect motif.
- **XR / Desktop Interactions & Grabbable 3DGS Props (`Assets/Scripts/Interaction/`)**:
  - `ShowPropManager`: Spawns `ShowBlueprint` tables/props and on-demand Showcase Table (`display-table.ply` + 5 grabbable static 3DGS props: `shiba`, `squirtle`, `jake`, `kunkun`, `yes_hand`) with physics throw & floor bounce.
  - `ShowInteractionController`: OpenXR 6DoF controllers + Desktop mouse/keyboard support for VR laser pointer, Star Core ignition, X-Ray Dissection Lens + holographic ring, Palm Miniature mode (1.6 m ↔ 0.28 m), 3DGS prop grab & toss, Floor Wave Ripples, actor hem brush, and manual Actor FX preview cycling.
- **Playback, Audio, Telemetry & XR (`Assets/Scripts/Playback/`, `Assets/Scripts/XR/`)**:
  - `LuminaLanClient`: Proxy-proof LAN client (`UseProxy = false`) fetching `/api/shows`, `/api/shows/<id>`, `/api/local-media`, `model.ftc`, `stage.glb`, `house.hdr`, `objects/catalog.json`, local PCM audio, and HTTP `Range`-streamed `.gsseq` frames.
  - `SequenceStreamer`, `ShowAudioController` (native 48 kHz stereo int16 PCM + Ogg Vorbis; cleanly skips browser-targeted Ogg Opus), `LuminaBenchRecorder`, `WorldSpaceHud`, `XrInputAdapter`, and `PicoOpenXrBootstrap` (Vulkan Single-Pass Instanced Stereo + hardware FFR).

## Controls (VR & Desktop)

| Action | Desktop | PICO / OpenXR Controllers |
|---|---|---|
| Play / Pause | `Space` | Right Primary (`A`) |
| Next Show | `N` | Right Secondary (`B`) |
| Ignite Star Core | `I` or Click Star Core | Point + Right Trigger |
| Cycle X-Ray Dissection Lens (Off / Core / Spectral / Voxel) | `X` | Left Trigger |
| Toggle Palm Miniature Mode (1.6m ↔ 0.28m) | `P` | Left Grip |
| Cycle Actor GPU FX Preview (Scan / Stardust / Portal / Statue / Awaken / Gather / Ascend) | `E` | HUD Button |
| Spawn / Clear Showcase Table & 5 Grabbable 3DGS Props | `G` | HUD Button |
| Grab / Toss 3DGS Prop / Floor Wave Ripple | Left Click & Hold / Release | Point + Right Trigger |
| Toggle HUD | `H` | Right Grip |
| Toggle Native Bench Recording | `B` | Left Menu |
| Orbit / Pan / Zoom | Right-Drag / Middle-Drag / Scroll | Left Stick Move / Right Stick Turn |

## Coordinate Convention

Source assets (`StageRoot`, `.gsseq`, `FTC1`, `.ply`) are right-handed Y-up (+Z toward viewer). Unity is left-handed Y-up (+Z away from viewer).
The calibration transform applies `M_model = M_world_unity * diag(1, 1, -1) * M_calibration_rh`. Because projected covariance is `A * A^T` with `A = mat3(MV) * R * diag(scale)`, the determinant sign of `diag(1, 1, -1)` cancels cleanly, and transforming camera eye position by `inv(M_model)` keeps spherical harmonics view vectors in exact source right-handed space.

## Build & Deploy Commands

```powershell
# 1. Pure C# Core + SequenceStreamer + HDR + ObjectCatalog + live LAN tests (15 checks)
.\unity\build-lumina.ps1 -Action test

# 2. HLSL shader compilation check via Windows SDK FXC SM 5.0 + DXC SM 6.0 (16 checks)
.\unity\verify-shaders.ps1

# 3. Cross-language JS <-> C# parity verification on real assets & ShowBlueprint v2 (6 checks)
node .\unity\verify-parity.mjs

# 4. Unity 6 scene setup, Windows x64 build, or PICO ARM64 Vulkan APK build & ADB deploy
.\unity\build-lumina.ps1 -Action setup
.\unity\build-lumina.ps1 -Action windows
.\unity\build-lumina.ps1 -Action deploy-pico
```
