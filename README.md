# 4DGS Spatial Platform (`4D-Editing-Results`)

> **定位**：面向 3D Gaussian Splatting（3DGS）与 4D Gaussian Splatting（4DGS）的实时空间演出与资产工程平台。平台包含 **Unity Native Player `0.6.0`（Windows PC / PICO OpenXR Vulkan 原生播放器）**、**Web / WebXR 星穹剧场（Wave 6A 人物场景融合管线）**、**纯 Web 闭环 GSSEQ 资产查看器 / 清理工作台 / WebGPU 矩匹配合并导出**、**腾讯云 COS 不可变重资产工作流** 与 **全仓一键分层回归门禁**，支持离线与局域网运行，零外部 CDN 依赖。

---

## 核心入口速览

Web 端采用可重定位静态路由结构（默认挂载于 `/ar/`，支持子路径与纯静态托管），统一主页汇总全部入口：

| 模块 | 入口 / 路径 | 适用终端 | 说明 |
|---|---|---|---|
| **统一空间主页** | `/ar/home/` | 全部设备 | 总导航门户，自动检测设备 WebXR 能力并汇总各体验与辅助工具入口 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2` | WebXR 头显 / 桌面 | 多舞台三维与实景首映大厅，内置 ShowBlueprint v2、VR/MR 实时切换与 Wave 6A 三档光学融合及分屏对比 |
| **GSSEQ 资产查看器与清理工作台** | `/ar/viewer/` | 桌面浏览器 | 纯静态零后端生产闭环：多格式 3DGS/4DGS 预览、两期通用清理工作台、WebGPU 矩匹配合并降点与流式落盘导出 |
| **演出编排台** | `/ar/xr/editor/` | PC | 实时 3D 视口与多轨时间轴编排舞台、演员、道具、序章、动作曲线、三段音轨与动态舞美，含 PICO 预算检查 |
| **导演后台** | `/ar/xr/director/` | PC / 平板 | 局域网多机群控、PICO 1:1 监看与舞台雷达，联动 WebXR 与 Unity 客户端 |
| **沉浸式交互示例** | `/ar/xr/` | WebXR 头显 / 桌面 | 房间标定原位演出、展示桌与 5 件可抓取静态 3DGS 道具、响指入场退场与本地序列直读 |
| **普通 AR** | `/ar/?experience=ar` | 手机 / 桌面 | 移动端平面放置 AR 与桌面预览，支持本地 `.ftc / .gsseq / .ply / .i3dv` 直读 |
| **性能 Bench** | `/ar/bench/` | 头显 / 桌面 | 真机 WebXR 采样、固定轨迹内核基准与逐项性能回溯 |
| **Unity Native Player `0.6.0`** | [`unity/LuminaPlayer/`](unity/LuminaPlayer/) | Windows x64 / PICO OpenXR | Unity 6 LTS GPU Compute 原生播放器，内置 8 套旗舰离线 `LuminaBundle` 零网络开箱运行与联网导播 |

辅助诊断页面：`/ar/xr/lab.html`（VR 性能实验台）、`/ar/xr-check/`（头显 WebXR 能力诊断）、`/ar/xr/player.html`（播放诊断）、[`4D-Editing-Results.html`](4D-Editing-Results.html)（独立单文件离线 FTC 播放器）。

---

## 核心特性总览（`0.6.0` 全栈实况）

### 1. Unity Native Player `0.6.0`（`unity/LuminaPlayer`）

- **第一页 8 套旗舰离线剧目（`LuminaBundle`）零网络开箱运行**：
  - 由 [`unity/sync-lumina-bundle.ps1`](unity/sync-lumina-bundle.ps1) 按固定顺序同步至 `StreamingAssets/LuminaBundle`，默认首秀为 `yangshuo-karst`：
    1. 阳朔山水（`yangshuo-karst`）
    2. 夏塔古道（`xiata-ancient-path`）
    3. 黑独山（`heidu-mountain`）
    4. 海岸别墅（`coastal-retreat`）
    5. 马达加斯加（`madagascar-island`）
    6. 塞舌尔海湾（`seychelles-beach`）
    7. 雪原日出（`snowfield-sunrise`）
    8. 鹏城篮球场（`basketball-arena`）
  - 随包同步展示桌与 5 件静态 3DGS 道具、8 组动态手势引导精灵图集（`gesture-sprites.png`）与原生 Ogg Opus 音频；联网至 `serve.py` 时自动发现并分页浏览完整 28 套剧目目录。
- **3 套权威 `.gsseq` 零堆直读与同帧扫描换装**：
  - 内置 3 套权威 v4 演员序列：12 万点矩匹配干净版拉丁舞者（`LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq`）以及敦煌金/蓝双人（`DH_Solo_PCG_gold_SH0_v4.gsseq`、`DH_Solo_PCG_blue_SH0_v4.gsseq`）。
  - Android APK 通过 `GsseqApkSliceResolver` 实现零堆分配分片直读；`ActorSwapStateMachine` 驱动敦煌金/蓝双人同帧同步、自底向上 3 阶段扫描换装。
- **Wave 4c PICO 72 FPS 防闪烁与单 `NativeRenderPass` 架构**：
  - 基于 Unity 6 LTS（`6000.0.85f2`）与 URP 17 RenderGraph，采用 HLSL Compute 预处理与 2-pass 16-bit GPU Radix Sort（65,536 深度桶），以 Single-Pass Instanced Stereo 渲染。
  - 通过 `PreOpaqueSort` 将排序前置到不透明通道前，将高斯绘制收敛至单一内存无回写（memoryless）`NativeRenderPass`，开启 72 FPS 锁定、Vulkan `SRPFoveation` 与 `optimizeBufferDiscards`，避免 PICO 画面闪烁与多余 RenderPass 切换。
- **Wave 4.5 + Wave 6B 双层动态软阴影与三档人物场景融合**：
  - `LuminaActorShadowFeature` 在 URP 17 RenderGraph 中执行无代理 4DGS 动态软阴影投射（含 VSM Moments、模糊核、Contact AO、Ground Bounce 地面回弹光与塞舌尔海湾双向棕榈阴影），并支持舞台与 MR 地面接收。
  - `SphericalHarmonicsBuilder` 按 8 套旗舰舞台与 MR 光学契约（`StageFusionLightingRig`）构造解析 9-SH 球谐系数，在顶点着色阶段零额外 Pass 内联执行 MIT `TranSplat` 9-SH 重打光与 Fresnel 轮廓光（含丝带柔光透射）。
  - 面板与 Dock 内置三档融合切换（`Baseline` / `Phase 1` / `Phase 1+2`），并暴露 `set_fusion_mode` 自动化命令与画质档位持久化。
- **Wave 5 眼动交互零射线、2 排扩容 Dock 与轻音效触觉**：
  - `OpenXrEyeGazeBridge` + `GazeInteractionCore` 提供眼动注视零射线交互与头动降级回退，支持 Look-Pinch-Move 与 Look-Pinch-Scrub，调试射线默认收起为柔和可选指示。
  - `StageDockController` 升级为 2 排扩容空间 Dock（单片视靶角 `>= 5.8°` + hit-slop 容错），配套 `GazeErgonomicsAndFeedback` 驱动的程序化 UI 轻音效与手柄触觉反馈。
- **透视镜、掌上舞者两段式演出与海岸别墅沙发机位**：
  - X-Ray 透视镜采用视线锥面投影开孔与触发防抖（`Core` / `Spectral Depth` / `Cyber Voxel` 三模式）；掌上舞者（`PalmDancerTransitionStateMachine`）实现“原位消散 → 空档停顿 → 掌心现身”两段式编排，过渡期动态阴影自动 0 ms 跳过。
  - 海岸别墅（`coastal-retreat`）将观众默认机位与舒适圈落座于沙发，舞者站位自动避让茶几（Web 与 Unity 双端对齐）。
- **默认隐藏的调试 HUD、`0.6.0` 构建版本戳与本地自动化门禁**：
  - 调试 HUD 默认隐藏（快捷键 `H` 或控制栏按需展开）；[`unity/build-lumina.ps1`](unity/build-lumina.ps1) 在构建阶段自动生成 `Assets/Resources/LuminaBuildInfo.json`（注入 `0.6.0` 版本号、分支、commit、脏标与离线包摘要）。
  - 内置 **73 项纯 C# 核心单测**（[`unity/LuminaPlayer.Tests/`](unity/LuminaPlayer.Tests/)）与 `--automation-port <port> --offline` 本地 HTTP 自动化驱动，配套 [`unity/verify-pc-e2e.ps1`](unity/verify-pc-e2e.ps1)、[`unity/verify-wave6b-fusion.ps1`](unity/verify-wave6b-fusion.ps1)、[`unity/verify-wave45-actor-shadow.ps1`](unity/verify-wave45-actor-shadow.ps1)、[`unity/verify-vfx-lens-palm-e2e.ps1`](unity/verify-vfx-lens-palm-e2e.ps1) 与 [`unity/verify-coastal-sofa-staging.ps1`](unity/verify-coastal-sofa-staging.ps1)。

### 2. Web / WebXR 星穹剧场与 Wave 6A 融合渲染

- **Wave 6A 人物场景融合管线（WebGL2 + WebXR）**：
  - **Linear HDR 统一后期链**：通过 `DesktopTarget` 与双端共享光学契约（`ar/xr/objects/stage/stage-fusion-rig.js` / `stage-fusion-rig.json`）将舞台与 4DGS 演员收敛到同一 Linear HDR 缓冲，统一执行 Bloom 与 ACES 色调映射。
  - **无序 3DGS 动态软阴影与接地光影**：`actor-shadow-engine.js` 与 `actor-shadow-glsl.js` 实现无代理 3DGS 软阴影、Contact AO、地面回弹光与舞台内联阴影接收，并在塞舌尔海湾支持棕榈叶双向阴影。
  - **MIT `TranSplat` 9-SH 重打光与 MRT 屏幕空间细节**：`ar/gaussian-renderer.js` 执行 9-SH 球谐重打光，并结合 MRT 法线/深度输出双边过滤 Fresnel Rim Light 与 6-tap Vogel 轻 SSAO。
  - **三档切换、左右分屏滑杆与 WebXR 同步**：`ar/xr/premiere/fusion-controls.js` 提供一键切换 `Baseline` / `Phase 1` / `Phase 1+2`、可拖拽左右分屏滑杆（支持 URL 参数 `?fusionMode=baseline|phase1|phase2&fusionSplit=0.5` 与自动化 API `window.__luminaFusion`），融合档位实时同步至 WebXR 会话，DOM 状态采用脏检查避免每帧重排，窄屏（`390×844`）与桌面（`1280×720`）播放控制栏零重叠。
- **28 套多舞台目录、ShowBlueprint v2 编排与多机导播**：
  - 内置 8 套经典光影舞台、9 套 `SpatialSystemEnv` 实景舞台（6 套旗舰实景配备 4K/2K KTX2/ASTC 贴图、水面倒影与零接缝地形）以及美术馆、影院、篮球场、Sponza、Bistro、静态 3DGS 与 16K 全景舞台。
  - 演出编排台（`/ar/xr/editor/`）支持 ShowBlueprint v2 时间轴、动作标点（`actionCues`）、关键帧曲线、三段音轨与 6 类动态舞美，剧目保存在不入 Git 的 `local-shows/` 与 `local-media/`。
  - 导演后台（`director_hub.py` + `/ar/xr/director/`）通过 HTTP SSE 与 UDP `18765` 信标联动 WebXR 与 Unity 客户端。

### 3. 纯 Web GSSEQ 资产查看器生产闭环（`ar/viewer/`）

- **纯静态零后端架构**：
  - 无需启动 `serve.py` 或后端依赖，任意静态文件服务器即可打开 `/ar/viewer/` 运行预览、清理、合并降点与导出全流程，文件全程在本地浏览器处理。
  - 原生直读 `.gsseq`（v1 / v2 / v3 / v4）、`.ply`、`.compressed.ply`、`.ftc`、`.sog`、`.spz`、`.splat`、`.i3dv` 与逐帧文件夹，支持 Float / Direct（PICO 同款）双渲染路径、逐帧点数曲线与 ROI 区域 PSNR / SSIM 指标对比。
- **通用 3DGS / 4DGS 清理编辑工作台（Phase 1 + Phase 2）**：
  - **Phase 1 基础清理**：基于 WebGL2 `R8UI` 状态纹理（`uSplatState`）存储逐点选中/锁定/隐藏/软删除位掩码，零几何重建；提供 2D 框选（`R`）、笔刷（`B`）、套索（`L`）、多边形（`P`）与交互式 3D Box / Sphere Gizmo（`G`，含替换 / `+加选` / `-减选` / `∩交集`、稀疏撤销/重做与保护锁）、6 维 1D 属性直方图、2D `Max Scale × Opacity` 联合热力图（含「抓漂浮物」预设）以及 4D 全序列/时间窗作用域。
  - **Phase 2 精细交互**：按需 `R32UI` GPU ID 拾取驱动 **3D 连通魔棒（`O`）** 与 **一键孤立漂浮岛清理**；支持 **CIE Lab ΔE** / 加权 RGB 的 **吸色器（`Ctrl+E`）**（可叠加不透明度、尺度与空间范围约束）；按 `V` 循环切换常规 / 中心点（Centers）/ 轮廓环（Rings）/ X-Ray 幽灵透视 4 种精修视图。
- **清理工作台 ↔ 纯 Web WebGPU Compute 矩匹配合并联动**：
  - Clean-Room WGSL Compute 管线在浏览器内完成 30-bit Morton 网格、4-bit Radix Sort、对角预处理 Runnalls KL 合并与 Beer-Lambert 光学面积守恒；无 WebGPU 环境自动回退 CPU Worker。
  - 软删除位掩码（`SPLAT_DELETED`）实时桥接至 WebGPU/CPU 矩匹配合并预览与主导出栏（显示 `原始 N 点 → 清理后 M 点 → 矩匹配合并 K 点`），撤销（`Ctrl+Z`）与重做（`Ctrl+Y`）自动失效并刷新合并缓存。
- **File System Access API 零后端流式导出（v1 / v2 / v4）**：
  - 主导出栏与清理工作台均支持按帧 8 字节对齐流式写入磁盘并在结尾回填 `GSEQ` 文件头（原生输出 `.gsseq` v1 PLY / v2 SOG2 / v4 4DV1，及单帧 `.ply` / 4D `.ftc`），并可在清理工作台勾选「导出时同步矩匹配合并至目标点数」一次完成去飞点与降点；不支持 File System Access API 的浏览器自动回退 Blob 下载，导出后支持一键回放验证。

### 4. CLI 转换、合并与离线打包工具链（`tools/`）

- **全格式打包与标定（`tools/converters/`）**：零 CUDA 依赖的 `.gsseq` v1 / v2 / v3 / v4 打包脚本、`.sog` 批处理封装、`FTC1` 标定与静态 3DGS 物理道具标定脚本。
- **高性能 CLI 裁剪与矩匹配合并（[`tools/converters/crop-gsseq.cjs`](tools/converters/crop-gsseq.cjs)）**：与浏览器查看器算法 1:1 对齐，支持 `--mode budget|merge|alpha`、`--jobs N` 多核 `worker_threads` 确定性并行、`--filter-isolated` 孤立飞点过滤，以及可选 Clean-Room CUDA GPU 加速（[`tools/converters/gpu/build-moment-merge-gpu.cjs`](tools/converters/gpu/build-moment-merge-gpu.cjs) 自动探测 `nvcc` 编译 [`moment_merge_gpu.cu`](tools/converters/gpu/moment_merge_gpu.cu)，不可用时回退 CPU）。
- **舞台烘焙、PICO 离线包与真机 Bench**：涵盖三联舞台烘焙（`tools/stages/triptych.py`）、PICO 离线包构建（`tools/offline-pico/`）与性能基准脚本（`tools/bench/`）。

---

## 仓库目录结构

```text
.
├── README.md                     # 项目总览、COS 工作流与快速上手文档
├── AGENTS.md                     # 协作者与 AI Agent 规范、二进制格式与工程红线
├── serve.py                      # 主 HTTP/HTTPS 局域网服务（自动挂载可选扩展资产与本地素材）
├── director_hub.py               # 局域网多机导播中继（SSE 指令流 + UDP 18765 自动发现信标）
├── viewer_crop.py                # 服务端裁剪/合并桥接接口（纯静态模式下非必需）
├── show_store.py / show_blueprint.py / show_media.py / show_http.py / show_image.py
├── ftc_uploads.py / upload_storage.py
├── start-lan.ps1 / stop-lan.ps1  # Windows 局域网服务一键启停（8765 HTTP + 8443 HTTPS）
├── Start-PICO-WiFi.cmd           # PICO 头显 Wi-Fi 443 端口只读快捷入口
├── 4D-Editing-Results.html       # 独立离线单文件 FTC 播放器
├── ar/                           # Web 前端核心应用（可重定位静态站点）
│   ├── home/                     # 统一空间主页
│   ├── viewer/                   # GSSEQ 资产查看器、WebGPU 矩匹配合并、流式导出与 cleanup/ 清理工作台
│   ├── xr/                       # WebXR 沉浸式交互、premiere/ 星穹剧场（含 Wave 6A 融合）、editor/ 编排台、director/ 导演后台
│   ├── spatial/                  # WebXR 会话宿主与状态隔离
│   ├── bench/                    # 真机与内核性能 Bench
│   ├── xr-check/                 # 头显 WebXR 能力诊断
│   ├── content/                  # 内置最小闭环资产（id01、展示桌与道具、28 套舞台目录与可选资产清单）
│   ├── gaussian-renderer.js      # 核心 WebGL2 3DGS/4DGS 渲染器（Wave 6A 9-SH/MRT/SSAO、R8UI 状态纹理、R32UI 拾取）
│   └── vendor/                   # 本地打包运行时（Three.js、Rapier、MediaPipe 等，零外链 CDN）
├── unity/                        # Unity 6 Native Player 0.6.0 双端工程与自动化验证脚本
│   ├── ARCHITECTURE.md           # Unity 原生播放器架构、键位与坐标约定说明
│   ├── LuminaPlayer/             # Unity 6 LTS 工程（GPU Compute / URP 17 / Wave 4c-6B / OpenXR）
│   ├── LuminaPlayer.Tests/       # 零 Unity 依赖的纯 C# 核心单元测试工程（73 项套件）
│   ├── build-lumina.ps1          # 测试、场景初始化、Windows PC / PICO APK 构建、-AutoSyncCos 与版本戳注入
│   ├── sync-lumina-bundle.ps1    # 8 套旗舰离线 LuminaBundle + 3 套权威 .gsseq 同步脚本
│   ├── verify-shaders.ps1        # FXC SM 5.0 + DXC SM 6.0 HLSL 编译校验
│   ├── verify-parity.mjs         # JS <-> C# 跨语言解码与 ShowBlueprint v2 一致性校验
│   ├── verify-pc-e2e.ps1         # Windows PC 离线端到端自动化验收脚本（含 0.6.0 融合遥测断言）
│   └── verify-wave6b-fusion.ps1  # Wave 6B 三档 6 舞台 PC E2E 与像素差值审计（另有 wave45 / vfx / coastal 专项脚本）
├── src/                          # FTC1 离线解压与 WASM/SIMD 排序源码（同步输出至 ar/generated/）
├── scripts/                      # HTTPS 证书、SOG 打包、ADB 与辅助启动脚本
├── tools/
│   ├── assets/                   # 腾讯云 COS 不可变重资产同步工具、清单与本地防呆 Git 钩子
│   ├── converters/               # 高斯格式打包、标定、crop-gsseq.cjs 与 gpu/ CUDA 矩匹配引擎
│   ├── shows/                    # ShowBlueprint 校验（validate-show.cjs）与同步工具
│   ├── stages/                   # 舞台烘焙、封面生成与专项验证脚本
│   ├── offline-pico/             # PICO 离线包打包与签名部署工具
│   ├── bench/                    # 跨平台内核与设备观测基准脚本
│   ├── build/                    # 前端核心构建与发布打包脚本
│   └── tests/                    # verify-all.mjs 分层门禁、resolve-playwright.cjs 与全仓自动化测试集
└── docs/                         # 架构决策记录（ADR）、设计文档、验收手册与路线图
```

---

## 快速开始（Quick Start）

### 前置依赖

- **通用 Web / 本地服务**：Python 3.10+、现代浏览器（推荐 Chrome / Edge 支持 WebGL2 与 WebGPU；头显端推荐 PICO Browser）。
- **转换工具 / 蓝图校验 / 自动化测试**：Node.js（推荐 Node.js 24，支持 JSON 模块导入）；可选 NVIDIA CUDA Toolkit（`nvcc`）用于 CLI CUDA GPU 矩匹配加速。
- **Unity Native Player（按需）**：Unity 6 LTS（`6000.0.85f2`，Windows Standalone 与 Android IL2CPP 模块）、.NET SDK（运行 C# 单测），以及 Android Platform Tools（`adb`，用于 PICO 部署）。

### 0. 重资产更新、同步与回滚手册（COS 工作流）

舞台 GLB/HDR/4DV、16K 天空盒、MediaPipe 模型与源工程文件不随 Git 历史分发，由腾讯云 COS 按不可变内容寻址存储（键格式 `4d-editing/repo-assets/sha256/<sha256>/<basename>`，清单位于 [`tools/assets/cos-assets.manifest.json`](tools/assets/cos-assets.manifest.json)）。同步工具位于 [`tools/assets/sync-cos-assets.py`](tools/assets/sync-cos-assets.py)。

#### 新克隆仓库拉取资产

按开发场景选择 profile 或指定单个舞台拉取。`--profile all` 仅拉取 Web 舞台、16K 天空盒、MediaPipe 与源工程（不含 1.44 GB Unity 权威 `.gsseq` 演员），避免拖慢纯 Web 开发。Unity 打包所需的 3 套权威演员通过独立 `--profile actors`（或 `--profile full`）按需拉取。在 Git worktree 中执行 `pull` 时，工具会优先从主仓缓存按 SHA-256 本地复制，零公网流量。

| Profile | 包含资产 | 适用场景 |
|---|---|---|
| `flagship` | Unity 8 套旗舰舞台 `stage.glb` / `house.hdr`（含 `basketball-arena` 复用的 `dunhuang-grotto/premiere/house.hdr`，共 16 个） | Unity 开发与离线打包 |
| `actors` | 3 套权威 `.gsseq` 演员（`dist/LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq`、`DH_Solo_PCG_gold_SH0_v4.gsseq`、`DH_Solo_PCG_blue_SH0_v4.gsseq`，约 1.44 GB） | Unity 离线包构建（按需显式拉取） |
| `web` | 其余 Web 舞台、16K 天空盒、MediaPipe 运行时与 `id01/model.ftc` | Web / WebXR 剧场 |
| `sources` | 字体与 Blender `.blend` 源工程 | 舞台重建与烘焙 |
| `all` | `flagship + web + sources`（148 个文件，570.09 MB，不含 `actors`） | 完整 Web 离线运行与回归验证 |
| `full` | `flagship + web + sources + actors`（151 个文件，约 2.01 GB） | 全仓库 Web + Unity 完整资产同步 |

```powershell
# 仅拉取 Unity 8 套旗舰舞台资产 + 3 套权威 .gsseq 演员（Unity 开发与打包）
python tools/assets/sync-cos-assets.py pull --profile flagship
python tools/assets/sync-cos-assets.py pull --profile actors

# 或直接一键同步 COS 素材并打包 Unity 离线 LuminaBundle（跨机零硬编码路径）
.\unity\sync-lumina-bundle.ps1 -AutoSyncCos
# 也可在构建命令中直接透传 -AutoSyncCos：
.\unity\build-lumina.ps1 -Action sync-bundle -AutoSyncCos
.\unity\build-lumina.ps1 -Action pc -AutoSyncCos

# 拉取全部 Web 舞台、16K 天空盒、MediaPipe 与源工程文件（不含 1.44 GB actors）
python tools/assets/sync-cos-assets.py pull --profile all

# 只拉取单个舞台资产
python tools/assets/sync-cos-assets.py pull --stage yangshuo-karst
```

#### 更新重资产并发布（单命令原子闭环）

替换或重烘焙本地重资产后，先查看漂移状态，再用 `publish` 一键发布。`publish` 严格按「上传不可变新对象 -> COS 远端 `HEAD` 与字节数核验 -> 原子更新 `cos-assets.manifest.json` -> 自动同步 `ar/content/stages/catalog.json` 等索引」顺序执行。任意一步上传或核验失败都不会改写 manifest，旧版本对象永久保留在 COS。

```powershell
# 1. 查看本地改动、缺失、新增未纳入资产与 catalog.json 漂移
python tools/assets/sync-cos-assets.py status --profile all

# 2. 预演发布计划（不写入 COS 与 manifest）
python tools/assets/sync-cos-assets.py publish --dry-run

# 3. 定向发布单个更新的舞台资产（默认自动同步 catalog.json）
python tools/assets/sync-cos-assets.py publish ar/content/stages/yangshuo-karst/premiere/stage.glb

# 4. 按终端提示提交清单与目录变更
git add tools/assets/cos-assets.manifest.json ar/content/stages/catalog.json
git commit -m "chore(assets): publish updated COS assets"
```

#### 团队成员同步更新与切历史提交回滚

`git pull` 获取新版 `cos-assets.manifest.json` 或 `git checkout <old-commit>` 切回历史提交后，执行一次 `pull` 即可完成升级或回滚。工具会对比本机状态记录 `.git/cos-synced-state.json` 与 Git 历史清单，自动识别已发布的旧版本并平滑切换，无需加 `--force`。

```powershell
# 1. 拉取远端提交或切回历史提交
git pull
# 或：git checkout <old-commit>

# 2. 自动升级或回滚到当前提交对应的 COS 资产版本
python tools/assets/sync-cos-assets.py pull --profile all
```

#### 防误覆盖保护（Safe Pull）

如果本地文件包含尚未 `publish` 的手改内容，默认 `pull` 会拒绝覆盖并返回非零退出码（`CONFLICT_LOCAL_MODIFIED`）。按需要选择以下三种处理方式之一：

```powershell
# 方式 A（推荐）：先将本地改动发布到 COS
python tools/assets/sync-cos-assets.py publish

# 方式 B：将本地改动备份为 <文件名>.local-bak.<时间戳> 后再覆盖
python tools/assets/sync-cos-assets.py pull --profile all --backup

# 方式 C：确认丢弃本地改动，强制以 manifest 版本覆盖
python tools/assets/sync-cos-assets.py pull --profile all --force
```

#### 远端审计、断链核验与本地防呆 Git 钩子

```powershell
# 只读盘点 COS 桶中当前在用对象与历史回滚版本占用（绝不删除任何远端对象）
python tools/assets/sync-cos-assets.py audit-remote

# 核验当前 manifest（或相对于 origin/main 的变更条目）在 COS 均存在且字节数一致
python tools/assets/sync-cos-assets.py verify-remote --base-ref origin/main

# 安装本地 Git 钩子（pre-commit 拦截 git add -f 重二进制与非法 manifest；pre-push 拦截未发布修改与 COS 断链）
python tools/assets/install-git-hooks.py --install
python tools/assets/install-git-hooks.py --check
```

### 1. 纯静态打开 GSSEQ 查看器与清理工作台（零后端依赖）

如果只需要查看、清理编辑或 WebGPU 矩匹配合并导出本地 `.gsseq / .ply / .ftc / .sog / .spz / .splat` 资产，任意静态文件服务器即可启动：

```bash
git clone <your-repo-url>
cd 4D-Editing-Results
python -m http.server 8000
```

在浏览器访问 `http://127.0.0.1:8000/ar/viewer/`，拖入本地文件即可开始预览、分屏对比与 WebGPU 流式导出，或点击右上角 **清理工作台** 进行选区清理、连通魔棒/吸色器精修，并联动矩匹配合并后直接流式落盘与一键回放验证。

### 2. 启动完整本地剧场、编排台与导演后台（`serve.py`）

需要体验星穹剧场（含 Wave 6A 三档光学融合与分屏对比）、保存 ShowBlueprint v2 剧目、加载 `local-media/` 素材，或在局域网内通过头显与导演后台联动时，启动主服务：

```powershell
# Windows PowerShell（默认开启 8765 HTTP，如已生成 .tls 证书则同时开启 8443 HTTPS）
.\start-lan.ps1

# 跨平台直接启动（使用本地内容库，不加载云存储配置）
python serve.py --port 8765 --local-storage
```

- **本机桌面访问**：`http://127.0.0.1:8765/ar/home/`（星穹剧场直达 `/ar/xr/premiere.html?profile=v2`，可附带 `?fusionMode=phase2&fusionSplit=0.5`）。
- **可保存的演出编排台**：从控制台输出复制含 `#token=` 的 `Local Show Editor` 链接打开（仅在本机保留编辑令牌；服务重启会自动轮换令牌）。
- **局域网 HTTPS（头显 / 手机 WebXR 必需）**：首次配置运行 `.\scripts\setup-https.ps1` 生成本机测试证书（详见[证书准备步骤](docs/show-editor/ACCEPTANCE-CHECKLIST.md#为头显准备-https)），随后在头显浏览器打开 `https://<你的局域网IP>:8443/ar/home/`。
- **PICO Wi-Fi 443 快捷入口（只读）**：运行 `.\Start-PICO-WiFi.cmd`，同局域网头显访问 `https://<你的局域网IP>/` 直达统一主页。
- **仅本机回环试用 / 局域网协作编辑**：
  ```powershell
  # 仅本机回环隔离测试
  .\start-lan.ps1 -Loopback -Port 18765 -HttpsPort 18443

  # 可信局域网内授权另一台 PC 编辑
  python serve.py --local-storage --port 8765 --https-port 8443 --cert .tls/server.pem --key .tls/server-key.pem --allow-lan-edit
  ```

### 3. 运行 CLI 点云裁剪与矩匹配合并（多核 CPU / 可选 CUDA GPU）

```bash
# 视觉贡献 Top-K 裁剪至每帧 <= 100,000 点（多核并行）
node tools/converters/crop-gsseq.cjs input.gsseq -o output_budget.gsseq --mode budget --max-points 100000 --jobs 8

# 质量守恒矩匹配合并（auto 模式优先使用 CUDA GPU，无 GPU 环境自动回退多核 CPU）
node tools/converters/crop-gsseq.cjs input.gsseq -o output_merge.gsseq --mode merge --max-points 100000 --backend auto --jobs 8

# Alpha 阈值过滤 + 帧范围切片 + SOG2 孤立飞点过滤
node tools/converters/crop-gsseq.cjs input.gsseq -o output_alpha.gsseq --mode alpha --min-alpha 0.025 --start-frame 1 --end-frame 120 --filter-isolated

# 可选：手动预编译 Clean-Room CUDA 矩匹配引擎（需本机安装 nvcc；Windows 需 MSVC cl.exe）
node tools/converters/gpu/build-moment-merge-gpu.cjs
```

### 4. 构建与运行 Unity Native Player `0.6.0`（Windows PC & PICO）

先确保已安装 Unity 6 LTS（`6000.0.85f2`）；若未安装于默认路径，通过 `-UnityPath "<Unity.exe 路径>"` 或环境变量 `UNITY_EDITOR_PATH` 指定。离线包默认从工作区 `dist/`、主仓（worktree 自动回退）或 `LUMINA_GSSEQ_DIST_DIR` 查找 3 套权威 `.gsseq` 演员资产，也可直接附加 `-AutoSyncCos` 自动从 COS 拉齐 `flagship + actors`。

```powershell
# 1. 仅同步 8 套旗舰离线 LuminaBundle 到 StreamingAssets（加 -AutoSyncCos 可自动拉取 COS 资产）
.\unity\build-lumina.ps1 -Action sync-bundle -AutoSyncCos

# 2. 初始化 Unity 场景与管线配置
.\unity\build-lumina.ps1 -Action setup

# 3. 构建 Windows x64 播放器（自动同步离线包并写入 0.6.0 LuminaBuildInfo.json；加 -SkipBundleSync 跳过同步）
.\unity\build-lumina.ps1 -Action pc -AutoSyncCos

# 4. 构建 PICO ARM64 Vulkan APK，或构建并直接通过 adb 安装部署
.\unity\build-lumina.ps1 -Action pico -AutoSyncCos
.\unity\build-lumina.ps1 -Action deploy-pico -AutoSyncCos
```

更多 Unity 键位、手势对照与坐标约定见 [`unity/ARCHITECTURE.md`](unity/ARCHITECTURE.md)。

---

## 支持的高斯格式与内置资产

### 格式与转换工具速查

| 格式 / 上游类型 | 目标容器 / 魔数 | 转换 / 处理脚本 | 适用场景 |
|---|---|---|---|
| **GS4D / 高质量动态序列** | `.gsseq` v4（`chunk-4dv` / `4DV1`） | `node tools/converters/pack-gs4d-gsseq-v4.cjs` | 256 点 Morton 分块量化，支持 SH0~SH3，推荐首选 |
| **PlayCanvas SOG / FreeTimeGS++ PCG / GS4D** | `.gsseq` v2（`sog-quantized` / `SOG2`） | `pack-sog-gsseq-v2.cjs` / `pack-pcg-gsseq-v2.cjs` / `pack-gs4d-gsseq-v2.cjs` / `scripts/pack-sog.ps1` | 紧凑量化，绕过运行时 WebP 解码 |
| **i3DV Anchor (`.i3dv`)** | `.gsseq` v3（`i3dv-anchor` / `I3A1`） | `node tools/converters/pack-i3dv-gsseq-v3.cjs` | WebGL2 GPU MLP 实时推理锚点高斯 |
| **逐帧标准 3DGS `.ply`** | `.gsseq` v1（`ply`）或文件夹直读 | `python tools/converters/pack-ply-sequence.py` | 无损小端二进制 PLY，兼容跳帧编号 |
| **连续时间轴 4DGS** | `FTC1`（`*.ftc`）+ `config.json` | `node tools/converters/calibrate-ar-asset.cjs` | 内置内容库、查看器与独立离线播放器 |
| **静态可抓取 3DGS 道具** | `.ply` + 网格 + `collider.json` | `python tools/converters/calibrate-mobile-objects.py` | 展示桌与头显手势物理抓握投掷 |
| **单帧通用查看格式** | `.compressed.ply` / `.sog` / `.spz` / `.splat` | 浏览器 `/ar/viewer/` 原生直读 | 纯前端查看、清理编辑与导出 `.ply` |

> 需要将新算法产出的高斯接入本平台？完整的容器二进制布局、坐标系约定与转换器开发规范见 **[AGENTS.md](AGENTS.md)**。

### 内置资产与可选扩展包

为保持 Git 仓库轻量、便于快速克隆，仓库内置最小闭环资产：
- 展示桌与 5 件可抓取静态 3DGS 道具：`ar/content/objects/`
- 28 套舞台目录配置、封面与轻量资源：`ar/content/stages/`、`ar/xr/review/`
- 其余重型舞台 GLB/HDR、16K 天空盒、MediaPipe 运行时、`ar/content/id01/model.ftc` 与 3 套权威 `.gsseq` 演员统一由 COS 清单 [`tools/assets/cos-assets.manifest.json`](tools/assets/cos-assets.manifest.json) 管理。

可选扩展资产（如额外长序列演员或自定义 16K 天空盒）放置到对应目录后，`serve.py` 会依据 [`ar/content/optional-assets.manifest.json`](ar/content/optional-assets.manifest.json) 自动识别并挂载。如需重建雪原、草原、敦煌三座舞台资产，可使用 `tools/stages/triptych.py` 与 `tools/stages/covers.cjs`（音频依赖清单见 [`tools/stages/v2/audio-requirements.txt`](tools/stages/v2/audio-requirements.txt)）。

---

## 全仓一键回归门禁与专项测试

### 1. 全仓一键分层回归门禁（`verify-all.mjs`）

[`tools/tests/verify-all.mjs`](tools/tests/verify-all.mjs) 汇总 Python、Node、Unity C#、跨端数值一致性、真 Chrome E2E 与 Unity Shader/PC E2E，按硬件需求分为三档，支持 `--json <path>` 导出结构化报告与 `--fail-fast` 快速止损：

```bash
# fast 档（默认，无浏览器/无 GPU 硬件依赖，约 20 秒内完成）：
# 覆盖 COS/Serve/Package Python 套件 + Node 核心单测 + 73 项 Unity 纯 C# 单测 + JS<->C# parity
node tools/tests/verify-all.mjs --tier fast

# browser 档（fast + 4 项关键真 Chrome WebGL2/WebGPU E2E；无 Playwright 时自动输出 SKIP 并返回 0）
node tools/tests/verify-all.mjs --tier browser --json test-results/verify-browser.json

# full 档（browser + Unity FXC/DXC Shader 编译校验 + Windows PC 离线端到端验收）
node tools/tests/verify-all.mjs --tier full --fail-fast
```

Playwright 路径由 [`tools/tests/resolve-playwright.cjs`](tools/tests/resolve-playwright.cjs) 自动发现（按 `PLAYWRIGHT_MODULE` → 标准 `node_modules` → 仓库相对 `dist/object-deps/playwright/package` → Git common dir 主仓 `dist/object-deps/playwright/package` 顺序解析），在独立 Git worktree 中无需硬编码本机路径即可运行浏览器测试；缺少 Playwright 时清晰输出 `SKIP` 而不崩溃。

### 2. 分模块专项验证命令

#### 纯 Web 查看器、清理工作台与 Wave 6A 融合

```bash
# Wave 6A 光学契约、WebXR 同步与 DOM 脏检查单测
node tools/tests/test-wave6a-fusion-rig.cjs

# 清理工作台 Phase 1/2、清理<->合并流式桥接、矩匹配合并与 .gsseq 裁剪导出单测
node tools/tests/test-gs-cleanup-workbench.cjs
node tools/tests/test-viewer-cleanup-merge-bridge.cjs
node tools/tests/test-gs-moment-merge.cjs
node tools/tests/test-gsseq-crop-export.cjs
node tools/tests/test-gsseq-packers.cjs

# 真 Chrome WebGL2/WebGPU E2E 验证（自动通过 resolve-playwright.cjs 查找 Playwright）
node tools/tests/verify-wave6a-fusion-e2e.mjs
node tools/tests/test-viewer-cleanup-merge-e2e.cjs
node tools/tests/test-webgpu-viewer-closed-loop.cjs
node tools/tests/test-gs-cleanup-workbench-e2e.cjs
node tools/tests/test-gs-cleanup-workbench-p2-e2e.cjs
```

#### 服务端、COS 资产、剧目库、导演后台与蓝图校验

```bash
python tools/tests/test-cos-assets.py
python tools/tests/test-cos-storage.py
python tools/tests/test-serve.py
python tools/tests/test-package-ar.py
python tools/tests/test-show-store.py
python tools/tests/test-director-hub.py
python tools/tests/test-viewer-crop-api.py

node tools/tests/test-show-blueprint.mjs
node tools/tests/test-blueprint-runtime.mjs
node tools/shows/validate-show.cjs <draft.json>
```

#### Unity Native Player `0.6.0` 质量门禁

```powershell
# 1. 73 项纯 C# 核心单测（解码器、ShowBlueprint v2、Wave 4c/4.5/5/6B、眼动/手势、Ogg Opus、双人换装、导播 SSE 等）
.\unity\build-lumina.ps1 -Action test

# 2. HLSL Compute & URP Shader 编译校验（Windows SDK FXC SM 5.0 + DXC SM 6.0）
.\unity\verify-shaders.ps1

# 3. JS <-> C# 跨语言真实资产与 ShowBlueprint v2 一致性校验
node .\unity\verify-parity.mjs

# 4. Windows PC 离线端到端验收与专项视觉审计（需先执行 -Action pc 构建）
.\unity\verify-pc-e2e.ps1
.\unity\verify-wave6b-fusion.ps1
.\unity\verify-wave45-actor-shadow.ps1
.\unity\verify-vfx-lens-palm-e2e.ps1
.\unity\verify-coastal-sofa-staging.ps1
```

#### 真机 WebXR 性能 Bench

性能优化须在目标真机验证。同一 Wi-Fi 下用 PICO Browser 打开局域网 HTTPS 主页，进入 **辅助工具 → 性能 Bench**（`/ar/bench/`）执行头显实测、内核基准或逐项性能回溯，报告将自动写入 `test-results/bench/`。完整验收口径见 [真机验收手册](docs/benchmark/RUNBOOK.md)。

---

## 文档索引

- **开发与协作规范**
  - [AGENTS.md](AGENTS.md) — 完整目录地图、`.gsseq`/`FTC1` 二进制封装规范、ShowBlueprint v2 规则与仓库防膨胀红线
  - [架构总览与契约](docs/architecture/README.md) — 模块边界、接口契约与依赖说明
- **Unity Native Player**
  - [Unity 原生播放器架构说明](unity/ARCHITECTURE.md) — GPU Compute 管线、双端键位/手势与坐标系约定
- **星穹剧场与演出编排台**
  - [演出编排台架构设计](docs/show-editor/DESIGN.md)
  - [服务与编排台基础验收清单](docs/show-editor/ACCEPTANCE-CHECKLIST.md)
  - [演出升级逐项验收清单](docs/show-editor/SHOW-UPGRADE-ACCEPTANCE.md)
  - [Lumina v2 快速指南](docs/lumina-v2/QUICK-START.md)
- **运维、真机基准与路线图**
  - [真机性能 Bench 验收手册](docs/benchmark/RUNBOOK.md)
  - [PICO 离线分发包运行手册](docs/offline-pico-package/RUNBOOK.md)
  - [项目路线图](docs/roadmap/README.md)
