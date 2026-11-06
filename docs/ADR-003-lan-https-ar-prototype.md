# ADR-003: LAN HTTPS and an isolated 8th Wall cube prototype

Status: Implemented for trial on 2026-11-05. Physical ground placement and walkaround acceptance remain pending.

Update 2026-11-06: the strict surface-hit gate below blocked actual FEATURE_POINT
output and is superseded by ADR-004. The user accepted estimated-ground placement
with added printed-sheet texture for the first functional stage. Near-distance
drift remains open.

## Decision

Keep the original 4DGS player at HTTP port 8765. Extend the same read-only Python
host with TLS port 8443 and an isolated `/ar/` application. A public HTTP setup
page distributes only the project's CA certificate and iPhone profile. Use no
public tunnel, external runtime CDN or new native app.

The Windows user and the connected OPPO Find N5 trust the project CA. Other
devices need a one-time normal CA installation. iPhone also requires explicit
full SSL trust in Settings. This is the cost of a private LAN test origin;
the solution does not claim certificate-free onboarding.

```text
Windows PC (HTTP setup / HTTPS static files)
             | Wi-Fi
             v
Safari / Chrome -> local 8th Wall SLAM -> camera pose + hit tests
             -> shared WebGL2 camera background + fixed cube
             -> explicit Save action -> local JSON test report
```

The CA key and TLS private key live only in `.tls/`, with local filesystem access
restricted to the current Windows user and SYSTEM. The server cannot route into
that directory. Certificates use RSA/SHA-256, SANs for the active LAN IP and
localhost, a 90-day leaf validity and server-auth EKU. A setup script reissues
the leaf for a changed IP while retaining the CA. Its fingerprint is published
on the setup page and in AR-TESTING.txt. Root removal is documented.

The server's process-scoped Windows execution-state request prevents automatic
system sleep while serving; it does not keep the display on or change persistent
power-plan settings. The service is not registered for automatic startup.

## Runtime and rendering

Use the official `@8thwall/engine-binary` 1.0.0 runtime, downloaded from npm and
checked against its SHA-512 metadata. Preserve runtime files, both original
license notices and a file-hash manifest. No package installation scripts run.
The production app loads the SLAM chunk from the same LAN origin.

Use `GlTextureRenderer.pipelineModule()` for the real camera background,
`XrController.pipelineModule()` for pose/hit tests and a small custom WebGL2 cube
renderer. Do not pull camera pixels back to JavaScript. Accept SDK camera
position, quaternion and the full projection matrix. Request absolute scale
and the rear camera. Do not integrate the 4DGS decoder in this prototype.

On user confirmation, save a world-space anchor; subsequent camera movement
changes the view matrix, not that anchor. Accept detected/estimated surfaces,
reject feature-point-only hits, and reject a clearly non-horizontal normal when
the hit contains an orientation. Ask the user to confirm that the reticle is on
the floor; a horizontal table is not automatically a semantic floor. Hide the
cube while tracking is LIMITED, retain its anchor, and resume display on NORMAL.
Estimated surfaces remain labeled as estimates.

Camera and iOS motion requests originate from the Start action. Startup timeout,
camera failure, reset, stop, visibility pause/resume, diagnostics and user-marked
return poses are implemented. A separate desktop preview is explicitly labeled
as having no camera, plane detection or spatial tracking. A saved return-camera
offset is not an automatically measured anchor-drift value.

The AR page permits only same-origin HTTP requests plus the runtime's embedded
data/blob WASM fetches. It retains WASM compilation permission without enabling
general script eval. Test reports are bounded to 64 KiB, restricted to the task
endpoint with Origin checking, and written outside the public tree. The web app
does not include camera frames in reports. Debug screenshots are local test
artifacts rather than report payloads.

## Validation and limits

PC Chrome: normal certificate verification passed at the LAN IP without
ignore-certificate flags. Preview renders; save endpoint works; runtime, profile
and public CA assets load; private and traversal paths return 404.

Synthetic-provider test: feature points and vertical planes are rejected; a
confirmed anchor remains fixed under camera motion; reset/replacement, tracking
loss and return marking behave correctly. This does not validate SLAM accuracy.

Connected hardware: OPPO Find N5 PKH120, Android 16, Chrome 138. The normal system
UI was used to grant Chrome camera access while in use and to install the CA;
ADB direct permission mutation was denied by the device and was not bypassed.
The device reached the server over Wi-Fi (`192.168.0.60` to `192.168.0.100`),
accepted the TLS chain, opened the rear camera and ran the actual engine frame
loop at about 60 updates/second during initialization. No page script errors or
external HTTP origins were captured during that smoke test. This is not a
sustained placed-cube rendering benchmark or a privacy audit of browser services.

The device was not physically moved during automation. Tracking remained
LIMITED / INITIALIZING; no real plane placement or walkaround stability claim is
made. Full iPhone testing, plane acquisition, one-circle drift, lifecycle and
sustained performance remain for the user's 2026-11-06 trial.

## References

- https://8thwall.org/docs/engine/overview
- https://8thwall.org/docs/api/engine/camerapipelinemodule
- https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule
- https://8thwall.org/docs/api/engine/xrcontroller/configure
- https://8thwall.org/docs/api/engine/xrcontroller/hittest
- https://support.apple.com/en-us/102390
- Local test results: `test-results/ar-pc.json`, `ar-placement.json`, `ar-android.json`.
