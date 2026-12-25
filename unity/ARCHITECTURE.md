# Lumina Native Player (Unity 6 + OpenXR + Vulkan)

## Goal

Provide a high-capacity native XR and desktop 3DGS/4DGS player in Unity 6 LTS (`6000.0.85f2`) that shares the existing binary asset formats (`.gsseq` v1/v2/v4, `FTC1`, `.ply`, `stage.glb`, `house.hdr`, `objects/catalog.json`, `audio/main.ogg` + `phrase-*.ogg`) and `ShowBlueprint v2` LAN API (`serve.py`), aligned end-to-end with Web Star Dome Premiere (`/ar/xr/premiere.html?profile=v2`) and WebXR hand gestures (`/ar/xr/objects/`).

## Architecture

- **Authoring and Server stay on Web**: PC Show Editor (`/ar/xr/editor/`) and `serve.py` remain the single source of truth for shows, local sequences, images, and audio.
- **Pure C# Core (`Assets/Scripts/Core/`)**: Zero `UnityEngine` dependency, C# 9.0 strict.
  - Binary decoders: `PlyDecoder`, `GsseqContainer`, `Sog2Decoder` (with isolated-splat filter), `Chunk4dvDecoder`, `FtcDecoder`, `HdrReader` (Radiance RGBE `.hdr`), `AudioPcmDecoder` (48 kHz stereo int16 LE), `OggOpusDecoder` (RFC 3533 Ogg + RFC 7845 Opus backed by pure-C# `Concentus.dll`, plus procedural SFX synthesizers).
  - Evaluators & registries: `ShowBlueprint` (`ShowBlueprint v2`, anchors, `PresentationLine`, `SampleCue`, curves, 3-track audio, `actionCues[]`, widgets, effects, interactions), `OpeningChoreography` (standby plaque, 18/20/24s prologues, all 6 `entryMode`s, Jade Sign), `ActionCuesEvaluator` (`lift`/`sleeve`/`low`/`open`, `abyssal-aurora` `tideAt()`, `cyber-observatory` `alignmentAt()`), `HandGestureRecognizer` (21-joint 6-tier priority stack), `ActorCatalog` (`performanceCenter` RH→LH), `ObjectCatalog`, `ArrayPool`-backed zero-GC frame recycling, `RadixSortReference`, and calibration math.
- **GPU Compute Splatting & Actor FX (`Assets/Shaders/` + `Assets/Scripts/Rendering/`)**:
  1. `GaussianPreprocess.compute`: Evaluates FTC continuous-time trajectories (`pos + vel * dt`, Gaussian pulse + marginal gate) on GPU, applies RH→LH actor calibration, runs actor GPU FX deformations (`Scan`, `Stardust`, `Portal`, `Statue`, `Awaken`, `Gather`, `Ascend`) and hem brush ripples before sorting, performs conservative frustum culling, emits sortable back-to-front depth keys (`~asuint(viewDepth)`), and writes indirect draw instance counts.
  2. `GaussianRadixSort.compute`: 4-pass 8-bit (256-bucket) GPU radix sort using HLSL Compute Shader 5.0 primitives (D3D11, Vulkan on PICO Adreno 840, Metal).
  3. `GaussianSplatRender.shader` + `GaussianSplatRenderFeature.cs`: Single-pass stereo instanced `DrawProceduralIndirect` injected into URP 17 RenderGraph after opaque geometry, supporting depth testing against `stage.glb`, EWA Jacobian + 0.3px low-pass filter, Mip-Splatting antialiasing, SH0–SH3 view-dependent color, dual-color theatrical stage rim lighting, and global world-space X-Ray Dissection Lens (3 modes: `Core`, `Spectral Depth`, `Cyber Voxel`).
- **3D Star Dome Cinema, Opening Ceremony & World-Space Dock (`Assets/Scripts/Cinema/`)**:
  - `CinemaLobbyController` + `LuminaCinemaDome.shader` + `LuminaCinemaFloor.shader`: Launch-to-cinema 3D dome with 6 gilded pilasters, overhead oculus, 56 drifting motes, curved 3:4 show poster arc, marquee, and utility bar (`SEAT=(0,1.55,-4.2)`, `FOV=49°`).
  - `OpeningCeremonyController` + `LuminaWormholeTunnel.shader`: Curtain-raise Standby Plaque (0.75s dissolve), 18s (`antigravity`) / 20s (`default`) / 24s (`codex`) prologues + `wormhole-express`, Nebula Wormhole Tunnel, flippable Holographic Artist Folio Card, Prologue Title, Jade Sign, and Theater Blackout Veil covering all 6 `entryMode`s (`statue-awaken`, `blackout-drop`, `spotlight-reveal`, `wormhole-arrive`, `theatre-lights`, `first-light`).
  - `StageDockController`: 2-row frosted glass world-space `StagePillV2` dock (VR gaze-down hysteresis `>18.7°` / hold `>8°`, desktop bottom pill, dynamic `"跳过序章"` during prologues, `"流金莲灯"` toggle).
  - `ViewingZoneGuide`: `r = 1.35 m` circular viewing comfort boundary.
- **Stages, HDR Lighting, Web-Parity Stage Shaders & Dynamic Widgets (`Assets/Scripts/Stages/`)**:
  - `StageManager`: Loads all 9 LUMINA stages — 7 `premiere/stage.glb` (`EXT_meshopt_compression` + `KHR_texture_basisu` KTX2 via `glTFast` + `com.unity.cloud.ktx` + `com.unity.meshopt.decompress`, 180° Y-aligned so hero fronts face the audience) + `premiere/house.hdr` equirectangular panoramas, `snow-sunrise-16k` 6-face cubemap, and 3-tier procedural `neon-arena` — with `LightIntensityCurve`-driven lighting, URP HDR + subtle Bloom (`LuminaPostProfile.asset`), and MR Passthrough toggle.
  - `StageDressingController`: Applies 1:1 Web Premiere custom HLSL stage shaders, sky domes, and procedural dressing across all stages — `celestial-pavilion` (Moon/Mountains Sky, Opaque Moonlit Water, 18 Silk Lanterns, Celadon-Gold Deck, Under-Eave Coat), `abyssal-aurora` (Aurora+Beam Sky, 12-Sector Brass Star-Chart Deck, Glow Runes), `prism-nova` (Glossy Mirror Deck, LED Silk Ribbon Wall, Concave Cosmic NovaWell, Indigo Sky), `cyber-observatory` (Crystal Planisphere + 24h Brass Deck, Ray-Traced Sunlit Crescent Planet + Milky Way Sky), `dunhuang-grotto` (Seamless Sandstone Deck+Pavement with 32-Petal Carved Lotus Ring, Sanctuary Niche Mandorla, Painted Vault Caisson Roof, Upright Mural Frescos, 12 Flickering Oil Lamps), `snowfield-sunrise` (Seamless Cracked Glacier Pond + Sunlit Snow Drifts, Snow-Dusted Slate Basalt Coat, Pastel Sunrise + 22° Ice Halo + Alpine Peaks Sky), `steppe-horizon` (Seamless Packed-Earth Clearing + Sunlit Rolling Meadow Hills, Golden Grass, Stone Ovoo & Gilt Prayer Wheel, Cerulean Cumulus Sky), and `neon-arena` (Glossy Neon Mirror Dais + 360° Diamond Laser-Grid Arena Sky).
  - `StageWidgetsBuilder`: Builds and animates all 6 `ShowBlueprint v2` dynamic stage widgets (`halo-ring`, `top-light-rig`, glass `scoreboard`, faceted `crystal-shards`, pearlescent `balloon-cluster`, frosted-glass `basketball-hoop`).
  - 35 lean URP shaders in `AlwaysIncludedShaders` (all verified compile-error-free in EditMode tests) guarantee zero URP/glTFast shader stripping and Single-Pass Instanced Stereo support.
- **Stage Spectacle VFX (`Assets/Scripts/Vfx/`)**:
  - `ShowSpectacleController`: Interactive Star Core ignition orb, volumetric Follow Shaft spotlight cone, Floor Sigil with interactive radial Wave Ripples, and orbiting Particle Swarm coupled to `curves.particleDensity`, `actionCues[]`, `tideAt()`, and `alignmentAt()`.
- **OpenXR Hands, Gestures, Reality Console, Lotus Relic & 3DGS Props (`Assets/Scripts/XR/`, `Assets/Scripts/Interaction/`)**:
  - `OpenXrHandsBridge`: `com.unity.xr.hands` 21-joint `XRHandSubsystem` bridge + articulated 3-skin Virtual Hands (`Titanium`, `Frosted`, `Ghost`).
  - `GestureVfxAndConsole`: Physical Reality Console pedestal (`0.92 m`, `16°` deck, `0.078 m` glowing push button for VR/MR toggle), Snap Charge Orb + expanding Floor Shockwave Ring, Reality Rip Plasma Seam, Telekinesis Floor Compass Ring, and Left Palm Menu holographic button.
  - `LotusRelicController`: Procedural 12+8 petal golden-lacquer Lotus Relic Lamp with grab/throw physics, Performer Shield capsule deflection (`r = 0.435 m`) + mid-air torus ripple + shield bell SFX, and 4.2s auto-return arc.
  - `ShowPropManager` & `ShowInteractionController`: `ShowBlueprint` tables/props, on-demand Showcase Table (`display-table.ply` + 5 grabbable static 3DGS props), VR/Desktop Star Core ignition, X-Ray Dissection Lens, Palm Miniature mode (`1.6 m ↔ 0.15 m / 0.28 m`), Floor Wave Ripples, actor hem brush, and Actor FX preview.
- **Playback, Native Ogg Opus Audio & Telemetry (`Assets/Scripts/Playback/`)**:
  - `LuminaLanClient`: Proxy-proof LAN client (`UseProxy = false`) fetching `/api/shows`, `/api/shows/<id>`, `/api/local-media`, `model.ftc`, `stage.glb`, `house.hdr`, `objects/catalog.json`, `audio/*.ogg`, local PCM audio, and HTTP `Range`-streamed `.gsseq` frames.
  - `ShowAudioController`: Native pure-C# Ogg Opus decoding (`Concentus.dll`, 317 KiB, works on Windows & PICO ARM64 IL2CPP) for all stage `main.ogg` + `phrase-01..02.ogg`, 48 kHz stereo PCM `local-media` tracks, 3-track programme sync (`introTrack` + `TransitionSec` glass chime + `mainTrack` with `blackout-drop` volume dip), procedural SFX bank (Snap, Console Press, Glass Chime, Shield Bell), and Palm Mode 280 Hz `AudioHighPassFilter`.
  - `SequenceStreamer`, `LuminaBenchRecorder`, `WorldSpaceHud`, `XrInputAdapter`, and `PicoOpenXrBootstrap` (Vulkan Single-Pass Instanced Stereo + hardware FFR).

## Controls (VR, XR Hands & Desktop)

| Action | Desktop | PICO / OpenXR Controllers & XR Hands |
|---|---|---|
| Enter Show / Flip Prologue Card / Ignite | Left Click | Point + Right Trigger / Index Pinch |
| Snap (Curtain-Raise / Return to Standby) | `S` | Thumb–Middle Snap (Quick or Charged) |
| Toggle VR ↔ MR Passthrough | `V` or Click Console / Dock | Poke Physical Reality Console / Two-Hand Reality Rip |
| Toggle Golden Lotus Relic Lamp | `L` or Dock `"流金莲灯"` | Dock `"流金莲灯"` (Grab & Throw into Performer Shield) |
| Toggle Palm Miniature Mode (`1.6m ↔ 0.15m`) | `P` or Dock `"掌上"` | Left Grip / Two-Hand Joined Palms |
| Cycle X-Ray Dissection Lens | `X` or Dock `"透视镜"` | Left Trigger / Two-Hand Aperture Frame |
| Right-Hand Telekinesis (Move/Rotate Actor) | `T` (visual preview) | Right-Hand Cupped-Claw (200 ms dwell) |
| Cycle Virtual Hand Skin (`Titanium`/`Frosted`/`Ghost`) | `K` | — |
| Expand/Collapse StagePillV2 Dock | Click `"更多"` | Look Down (`>18.7°`) / Left Palm-Up Pinch |
| Play / Pause | `Space` | Right Primary (`A`) |
| Restart / Skip Prologue | `R` / Dock `"跳过序章"` | Dock `"重播"` / `"跳过序章"` |
| Next Show / Return to Cinema Lobby | `N` / `Esc` | Right Secondary (`B`) / Dock `"影院"` |
| Ignite Star Core / Wave Ripple / Grab Prop | `I` / Left Click & Drag | Point + Right Trigger / Open-Palm Sweep |
| Spawn Showcase Table (5 Grabbable 3DGS Props) | `G` | HUD Button |
| Cycle Actor GPU FX / Mute / HUD / Bench / FFR | `E` / `M` / `H` / `B` / `F` | HUD / Right Grip / Left Menu |
| Orbit / Pan / Zoom | Right-Drag / Middle-Drag / Scroll | Left Stick Move / Right Stick Turn |

## Coordinate Convention

Source assets (`StageRoot`, `.gsseq`, `FTC1`, `.ply`) are right-handed Y-up (+Z toward viewer). Unity is left-handed Y-up (+Z away from viewer).
- `glTFast` imports glTF RH `(x,y,z)` as Unity LH `(-x,y,+z)`; rotating `_loadedStageInstance` by `180°` around Y converts it to `(+x,y,-z)`, matching `MathUtil.StageRhToUnityLh`, audience `SEAT=(0,1.55,-4.2)` looking `+Z` at `FOCUS=(0,1.25,0)` (`FOV=49°`), and `LuminaTwilightSky.shader` longitude `atan2(d.x, d.z)`.
- Actor calibration applies `M_model = M_world_unity * diag(1, 1, -1) * M_calibration_rh`. Because projected covariance is `A * A^T` with `A = mat3(MV) * R * diag(scale)`, the determinant sign cancels cleanly, and transforming camera eye position by `inv(M_model)` keeps spherical harmonics view vectors in exact source right-handed space.

## Build & Deploy Commands

```powershell
# 1. Pure C# Core + Ogg Opus + ActionCues + Gestures + Opening + live LAN tests (20 checks)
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
