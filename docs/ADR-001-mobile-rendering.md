# ADR-001: Mobile WebGL2 rendering and LAN hosting

Status: Accepted for the user's requested iPhone and Android trial, 2026-11-05.

Update: the same host now also serves an isolated cube AR prototype over LAN TLS
port 8443; the original player remains on port 8765. See ADR-003 for certificate
trust, AR validation and the remaining physical-tracking acceptance work.

The standalone player now has independent model and render quality settings.
See [4DV viewer effects and quality](4dv-viewer-effects.md) for the current settings.

## Context

The standalone export contains five two-second FTC clips. The user requires a
local Wi-Fi server, mobile quality presets, less sorting prewarm work, and GPU
rendering. Terminals access a plain HTTP LAN IP without installing a certificate.

## Decision

Architecture: phone browser → this machine's read-only HTTP host → HTML + FTC.
The phone GPU executes temporal motion/opacity, clipping, projection, covariance,
spherical harmonics, rasterization and alpha blending. Loading performs gzip,
dequantization, quaternion normalization and constant scale exponentiation once.
A Worker computes only draw order; the main thread schedules work and updates UI.

Use WebGL2 across the target browsers. WebGPU compute requires a secure context;
HTTP on another machine's LAN IP is not one. A forced WebGL2 fragment-based GPU
sort would add many full-texture passes and does not establish a performance win.
Keep exact float32 radix ordering in a Worker and do not claim an all-GPU sorter.
An optional WebGPU backend would be separate work requiring trusted HTTPS and
device profiling. GPU timer queries are optional and read asynchronously.

Cache temporal bins and radix scratch per clip. Reproject depths only when camera
back changes: translation adds a common depth offset and roll does not change
depth order. Let the GPU reject off-screen and behind-camera splats. A conservative
150 ms temporal window retains points for asynchronous display; full warm orders
cover arbitrary seeks. Display uses the current pose and time rather than waiting
for an asynchronous sort result; small temporary ordering differences during fast
motion are possible. Only the next clip prewarms after 180 ms of settled view,
with at least 500 ms between warm requests. Initial loading still prepares all
five clips, retaining the original seamless-loop and offline behavior.

Quality presets retain all model entries and SH coefficients. Mobile limits DPR
to 1, long side to 1440 and area to 1.2 million pixels, sorting at up to 30 Hz.
Fast limits DPR to 0.8, long side to 960 and area to 650,000 pixels, sorting at
24 Hz. High allows DPR 2, long side 2560 and area 4 million pixels, sorting at
60 Hz. Display targets 60 FPS subject to actual browser/GPU throughput. Auto starts
with Mobile on a coarse-pointer/mobile device and adjusts render scale from
0.6 to 1.0 based on measured throughput. Fixed presets do not adapt.

Host only the HTML, FTC and health endpoint on IPv4 port 8765. Do not expose the
workspace, source, backups or test results. The standard-library threaded server
supports byte ranges, ETags and concurrent readers. No uploads, auth service or
GPU backend is necessary for this trial. Existing Windows Python inbound allow
rules cover the current Wi-Fi profile; no firewall rules were changed.

## Consequences and validation

Lower mobile render resolution trades detail for fill-rate headroom. Conservative
sort windows send some currently invisible splats to the GPU. All five clips
remain resident (approximately 63.3 MiB model textures plus CPU/driver buffers),
so this change does not claim reduced startup download or bounded streaming memory.
CPU sorting and GPU consumption of a slightly older order remain asynchronous.

Validation includes signed radix sorting, temporal-window coverage, scratch reuse,
camera cache behavior, actual Chrome playback, mobile viewport/preset changes,
seek/loop boundaries, landscape, offline file input, original-image comparison,
and confirming only the active/next clips receive additional sort jobs on orbit.
Desktop Chrome emulation is not an iPhone/Android hardware performance test.

## References

- https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API
- https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices
- https://webkit.org/blog/13966/webkit-features-in-safari-16-4/
