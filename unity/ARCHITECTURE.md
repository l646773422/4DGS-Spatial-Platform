# Lumina Native Player (Unity 6 + OpenXR + Vulkan)

## Goal

Provide a high-capacity native XR and desktop 3DGS/4DGS player in Unity 6 LTS (`6000.0.85f2`) that shares the existing binary asset formats (`.gsseq` v1/v2/v4, `FTC1`, `.ply`, `stage.glb`) and `ShowBlueprint v2` LAN API (`serve.py`) without duplicating the web authoring pipeline.

## Architecture

- **Authoring and Server stay on Web**: PC Show Editor (`/ar/xr/editor/`) and `serve.py` remain the single source of truth for shows, local sequences, and audio.
- **Pure C# Core (`Assets/Scripts/Core/`)**: Zero `UnityEngine` dependency, C# 9.0 strict. Holds binary decoders (`PlyDecoder`, `GsseqContainer`, `Sog2Decoder` with isolated-splat filter, `Chunk4dvDecoder`, `FtcDecoder`), `ArrayPool`-backed zero-GC frame recycling, `AudioPcmDecoder` (48 kHz stereo int16 LE), `RadixSortReference`, calibration math, and the `ShowBlueprint v2` evaluator.
- **GPU Compute Splatting (`Assets/Shaders/` + `Assets/Scripts/Rendering/`)**:
  1. `GaussianPreprocess.compute`: Evaluates FTC continuous-time trajectories (`pos + vel * dt`, Gaussian pulse + marginal gate) on GPU, applies right-handed to Unity left-handed actor calibration, performs conservative frustum culling, emits sortable back-to-front depth keys (`~asuint(viewDepth)`), and writes indirect draw instance counts.
  2. `GaussianRadixSort.compute`: 4-pass 8-bit (256-bucket) GPU radix sort using standard HLSL Compute Shader 5.0 primitives (compatible with D3D11, Vulkan on PICO Adreno 840, and Metal).
  3. `GaussianSplatRender.shader` + `GaussianSplatRenderFeature.cs`: Single-pass stereo instanced `DrawProceduralIndirect` injected into URP 17 RenderGraph after opaque geometry (with depth testing against `stage.glb` meshes, EWA Jacobian + 0.3px low-pass filter, optional Mip-Splatting antialiasing, near-camera radius clamp, and SH0-SH3 view-dependent color).
- **Playback, Audio, Telemetry & XR (`Assets/Scripts/Playback/`, `Assets/Scripts/XR/`)**:
  - `LuminaLanClient`: Connects to `serve.py` (`:8765` / `:8443`), fetches `/api/shows`, `/api/shows/<id>`, `/api/local-media`, `model.ftc`, `stage.glb`, stage OGG audio, local PCM audio, and HTTP `Range`-streams `.gsseq` frames.
  - `SequenceStreamer`: Background-thread frame prefetch ring buffer with pooled `DecodedGaussianFrame` recycling.
  - `ShowAudioController`: Syncs stage `.ogg` and local 48 kHz stereo int16 `track.pcm` tracks to the show clock.
  - `LuminaBenchRecorder`: Captures `FrameTimingManager` CPU/GPU ms and frame interval P50/P95/P99 into JSON reports (`persistentDataPath/lumina-native-bench-*.json`) for direct PICO Native vs WebGL2 comparison.
  - `WorldSpaceHud` + `XrInputAdapter` + `PicoOpenXrBootstrap`: In-VR world-space HUD, unified Legacy/New Input System + OpenXR controller bindings, Vulkan Single-Pass Instanced Stereo, and hardware Fixed Foveated Rendering (FFR).

## Coordinate Convention

Source assets (`StageRoot`, `.gsseq`, `FTC1`, `.ply`) are right-handed Y-up (+Z toward viewer). Unity is left-handed Y-up (+Z away from viewer).
The calibration transform applies `M_model = M_world_unity * diag(1, 1, -1) * M_calibration_rh`. Because projected covariance is `A * A^T` with `A = mat3(MV) * R * diag(scale)`, the determinant sign of `diag(1, 1, -1)` cancels cleanly, and transforming camera eye position by `inv(M_model)` keeps spherical harmonics view vectors in exact source right-handed space.

## Morning Quickstart (After UAC + Unity Hub Sign-In)

1. Approve the pending Windows UAC dialog (or resume install from the already-downloaded local cache):
   ```powershell
   & "$env:LOCALAPPDATA\Unity\bin\unity.exe" install 6000.0.85f2 -m android --cm --accept-eula --yes --resume --set-default
   ```
2. Open **Unity Hub** once and sign in with a Unity account to activate the Personal license.
3. Build Windows player or build and deploy directly to the connected PICO headset:
   ```powershell
   .\unity\build-lumina.ps1 -Action setup
   .\unity\build-lumina.ps1 -Action windows
   .\unity\build-lumina.ps1 -Action deploy-pico
   ```

## Headless Verification Commands (No Unity License Required)

```powershell
# 1. Pure C# Core + SequenceStreamer + live LAN tests (12 checks)
.\unity\build-lumina.ps1 -Action test

# 2. HLSL shader compilation check via Windows SDK FXC SM 5.0 + DXC SM 6.0 (16 checks)
.\unity\verify-shaders.ps1

# 3. Cross-language JS <-> C# parity verification on real assets & ShowBlueprint v2
node .\unity\verify-parity.mjs
```
