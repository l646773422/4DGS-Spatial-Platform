# M1 旧功能与离线发布回归

**最终 60/60 通过。** 初跑 58/60，两个测试环境问题修复后均原样复测通过。独立发布构建执行两次，均通过三条静态路径检查，每个文件的字节数和 SHA-256 均与各自发布清单相符。

2026-12-14 在 Windows x64 运行 [M0 已归档的 60 项非 ADB 测试](evidence/regressions.json)。测试名单固定取 `post` 的键，旧脚本与断言全部保留。结果按测试脚本进程退出码统计，构建命令和新增的舞台专项另计。没有连接手机或头显。

## 运行环境和复现

- Node.js 24.22.1、Python 3.15.2、Playwright 1.62.1、Windows Chrome 159.0.8154.59 和已安装的 Playwright WebKit。部分旧脚本固定使用本机 Chrome 和 Playwright 绝对路径，支持环境变量的脚本可用 `PLAYWRIGHT_MODULE`、`CHROME_EXECUTABLE` 指定本地路径。地图相机使用 `MAP_CAMERA_FIXTURE`，默认读取 `test-results/web-slam-stage/real-case1/live-case1.y4m`。
- 回归脚本为每次运行复制所需的源码和素材，启动仅绑定回环地址的临时 `serve.Handler`。使用 `TEST_CONTENT=id01`，仅为上传 UI 启用独立的临时本地存储。原有 `test-package-ar.py` 需要验证仓库的 `.git` 保护边界，因此在项目根目录运行，其临时目录由测试自行管理。
- 通过独立目录保留每项日志、`index.jsonl`、`run.json`、`artifacts/` 和本轮生成的 `release/`。旧 `dist/4dgs`、已有截图、上传文件和 M0 证据均保持原样。回归脚本不会启动 ADB。
- 在仓库根目录执行以下命令可依次复现两组测试。也可不加 `--phase` 一次完成 60 项，或使用 `--only test-xr-objects-ui.cjs test-ar-release.cjs` 复测选定项。每次运行均使用新的 UTC 目录。

```powershell
python -B -u tools/stages/regress.py --phase unit
python -B -u tools/stages/regress.py --phase browser
```

## 证据与边界

本次分组运行保存在 `test-results/stage-upgrade/m1-regress/` 下。初跑两组 `run.json` 中的 `arSHA256` 均为 `1c49485db21c57a0f4d8ace09e86a7e83551143a9dd2ca49e5c8d522cf419196`。该值按相对路径排序，对路径、空字节及文件内容连续取 SHA-256。回归基于有既存本地修改的工作树。

| 目录 | 覆盖内容 |
| --- | --- |
| `20261214T053543088685Z-unit` | 32 项 Python 和 Node.js 测试 |
| `20261214T053555315539Z-browser` | 28 项浏览器测试，另含 `package-ar.py` |
| `20261214T054603383238Z-browser` | 系统 CA、旧版播放器对照复测，另含更新后的独立发布校验 |

- XR 播放器实测真实 FTC 资产和 WebGL2，XR 会话、双目视口及输入为模拟。XR 交互脚本全流程通过，保留 `#entrance-effect option` 恰好为 8、新会话零 GLB、虚拟手按需加载、展示桌、抓握、暂停恢复、预设持久化和重播等断言。截图位于浏览器结果的 `artifacts/xr-player/` 与 `artifacts/xr-assets/`。
- 手机 AR 路径以桌面浏览器模拟。v1 PLY、v2 SOG、v3 Anchor GPU MLP 三条路径均记录 `glErr=0`。v3 视口与绘图缓冲均为 402×684，脚本报告演员 GPU 纹理 77.4 MiB。地图测试用已有 Y4M 回放。原始 PLY 文件夹缺失时，旧脚本使用内置目录样本，序列播放与像素验证用真实 `.gsseq` 文件。
- `test-bench-kernel.cjs` 的五项自检通过。A/A 对照结果为 `INCONCLUSIVE`，降排序频率、限制上传与着色器劣化三种人为故障均正确报出 `REGRESS`。静态微基准随 540p、1080p、1620p、2160p 分别为 0.0609、0.113、0.1889、0.2796 ms。该组数据只用于验证测量工具。
- 初跑发布包 `4dgs-ccc9b7baab08` 含 239 个文件，共 245,890,971 B。复测包 `4dgs-6dc9bcdef4b0` 含 239 个文件，共 245,898,678 B，包含半浮点附件降级。两次包均对应各自的 `run.json`，复测包只复跑了表内列出的三项。根路径、`/ar/`、`/4dgs/` 均完成预览、SLAM 载入和 XR 入口检查，无意外外部请求或普通 AR 加载 Three.js、舞台资产的情况。另开页面验证了本地 Three r170、加载器、Meshopt 与 Basis WASM。纯静态服务器不实现诊断 POST，三条路径分别记录 HTTP 405。回环服务器还记录到浏览器导航时连接中止，相关测试没有断言失败。
- 两项原始脚本 `test-ar.cjs` 和 `test-ar-human.cjs` 写死了本机 `https://192.168.0.100:8443`，需本机服务已启动且本机 CA 受信任。它们访问当时的本机工作树。初跑 `test-ar.cjs` 在第 21 行的 Node API 请求遇到证书链不受信任。为该进程设置 `NODE_USE_SYSTEM_CA=1` 后重跑，仍要求 HTTPS 可信，不忽略证书错误。复核该服务上 `ar/app.js`、`ar/actor.js` 和 `ar/xr/objects/scene.js` 与本机对应文件逐字节相同。
- 初跑 `test-player.cjs` 时，隔离副本缺少原始播放器基准页面，导致 `ENOENT`。回归脚本现只复制所需的 `backup/4D-Editing-Results.original.html` 作为原版对照，未调整图像比较或播放断言。复测原版与优化版的平均绝对误差为 0.00003255，最大单通道误差为 1。
- 头显双目体验、72 Hz 预算、真实移动追踪以及 `test-ar-adb.cjs`、`test-ar-human-adb.cjs`、`test-ar-ui-adb.cjs` 均未验收。新增的舞台选择、时钟、资产、深度和看片台测试在 M1 专项中单列。

## 逐项结果

时长为单个脚本的墙钟时间，单位为秒，包含浏览器启动及断言执行。破折号表示未重跑。独立构建命令 `package-ar.py` 的两次耗时为 0.88 s 和 0.78 s。

### Python 和 Node.js · 32 项

| 脚本 | 初跑 | 初跑耗时 | 复测 | 复测耗时 |
| --- | --- | ---: | --- | ---: |
| `test-xr-scene-preset.cjs` | 通过 | 0.13 | — | — |
| `test-xr-vr-environment.cjs` | 通过 | 0.24 | — | — |
| `test-content-catalog.cjs` | 通过 | 0.04 | — | — |
| `test-cos-storage.py` | 通过 | 1.33 | — | — |
| `test-decode.cjs` | 通过 | 9.90 | — | — |
| `test-experience.cjs` | 通过 | 0.06 | — | — |
| `test-ground.cjs` | 通过 | 0.09 | — | — |
| `test-load-progress.cjs` | 通过 | 0.06 | — | — |
| `test-load-retry.cjs` | 通过 | 0.60 | — | — |
| `test-local-ftc.cjs` | 通过 | 0.10 | — | — |
| `test-mobile-objects.cjs` | 通过 | 0.35 | — | — |
| `test-package-ar.py` | 通过 | 0.18 | — | — |
| `test-ply-sequence.cjs` | 通过 | 2.85 | — | — |
| `test-pose-stabilizer.cjs` | 通过 | 0.08 | — | — |
| `test-serve.py` | 通过 | 0.97 | — | — |
| `test-sort.cjs` | 通过 | 0.07 | — | — |
| `test-startup-status.cjs` | 通过 | 0.05 | — | — |
| `test-surface-discovery.cjs` | 通过 | 0.08 | — | — |
| `test-surfaces.cjs` | 通过 | 0.08 | — | — |
| `test-task-scheduler.cjs` | 通过 | 0.64 | — | — |
| `test-upload-progress.py` | 通过 | 1.44 | — | — |
| `test-uploads-paused.py` | 通过 | 1.57 | — | — |
| `test-uploads.py` | 通过 | 4.88 | — | — |
| `test-xr-check.cjs` | 通过 | 0.76 | — | — |
| `test-xr-flick.cjs` | 通过 | 0.33 | — | — |
| `test-xr-placement.cjs` | 通过 | 0.06 | — | — |
| `test-xr-reality-switch.cjs` | 通过 | 0.22 | — | — |
| `test-xr-show-v2.cjs` | 通过 | 0.33 | — | — |
| `test-xr-snap.cjs` | 通过 | 0.42 | — | — |
| `test-xr-stability-and-snap-exit.cjs` | 通过 | 3.05 | — | — |
| `test-xr-tabletop.cjs` | 通过 | 1.73 | — | — |
| `test-xr-telekinesis.cjs` | 通过 | 4.47 | — | — |

### 浏览器 · 28 项

| 脚本 | 初跑 | 初跑耗时 | 复测 | 复测耗时 |
| --- | --- | ---: | --- | ---: |
| `test-xr-player-ui.cjs` | 通过 | 68.12 | — | — |
| `test-anchor-gsseq-v3.cjs` | 通过 | 5.94 | — | — |
| `test-xr-objects-ui.cjs` | 通过 | 143.95 | — | — |
| `test-xr-check-ui.cjs` | 通过 | 5.30 | — | — |
| `test-ply-sequence-ui.cjs` | 通过 | 21.78 | — | — |
| `test-mobile-gsseq-ar.cjs` | 通过 | 6.86 | — | — |
| `test-ar-entry-ui.cjs` | 通过 | 7.65 | — | — |
| `test-ar-human.cjs` | 通过 | 11.17 | — | — |
| `test-ar-placement.cjs` | 通过 | 4.32 | — | — |
| `test-ar-release.cjs` | 通过 | 11.85 | 通过 | 11.74 |
| `test-ar.cjs` | 失败 | 1.91 | 通过 | 2.14 |
| `test-bench-kernel.cjs` | 通过 | 76.30 | — | — |
| `test-compact-ui.cjs` | 通过 | 9.19 | — | — |
| `test-content-retry-ui.cjs` | 通过 | 32.93 | — | — |
| `test-decode-ui.cjs` | 通过 | 13.14 | — | — |
| `test-decode-webkit.cjs` | 通过 | 3.59 | — | — |
| `test-gaussian-clip-ui.cjs` | 通过 | 2.32 | — | — |
| `test-loading-ui.cjs` | 通过 | 21.71 | — | — |
| `test-local-ftc-ui.cjs` | 通过 | 21.87 | — | — |
| `test-mobile-map.cjs` | 通过 | 10.29 | — | — |
| `test-mobile-objects-ui.cjs` | 通过 | 21.60 | — | — |
| `test-player.cjs` | 失败 | 10.61 | 通过 | 14.67 |
| `test-startup-ui.cjs` | 通过 | 26.72 | — | — |
| `test-surface-ui.cjs` | 通过 | 19.26 | — | — |
| `test-upload-paused-ui.cjs` | 通过 | 1.75 | — | — |
| `test-upload-ui.cjs` | 通过 | 6.55 | — | — |
| `test-viewer-quality-effects.cjs` | 通过 | 31.67 | — | — |
| `test-xr-room-capture.cjs` | 通过 | 1.62 | — | — |
