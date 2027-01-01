# 4DGS Spatial Platform (`4D-Editing-Results`)

> **定位**：面向 3D Gaussian Splatting（3DGS）与 4D Gaussian Splatting（4DGS）的实时空间演出与资产工程平台。集 **Web / WebXR 沉浸式剧场与多舞台系统**、**Unity Native Player（PC / PICO OpenXR Vulkan 双端原生播放器）**、**纯 Web 闭环 GSSEQ 资产查看 / 矩匹配简化 / 清理编辑工作台** 以及 **CLI 转换与自动化验证工具链** 于一体，全程支持离线与局域网运行，零外部 CDN 依赖。

---

## 核心入口速览

Web 端采用可重定位静态路由结构（默认挂载于 `/ar/`，支持子路径与纯静态托管），所有 Web 入口均由统一主页导航：

| 模块 | 入口 / 路径 | 适用终端 | 说明 |
|---|---|---|---|
| **统一空间主页** | `/ar/home/` | 全部设备 | 总导航门户，自动检测设备 WebXR 能力并汇总各体验与辅助工具入口 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2` | WebXR 头显 / 桌面 | 多舞台三维/实景首映大厅，支持 ShowBlueprint v2 剧目、VR/MR 实时切换与多套内置演出 |
| **GSSEQ 资产查看器与清理工作台** | `/ar/viewer/` | 桌面浏览器 | **纯静态零后端闭环**：多格式 3DGS/4DGS 实时预览、WebGPU 矩匹配合并简化与流式落盘、通用清理编辑工作台与 Clean Export |
| **演出编排台** | `/ar/xr/editor/` | PC | 实时 3D 视口与多轨时间轴编排舞台、演员、道具、序章、动作曲线、三段音轨与动态舞美，支持 PICO 档预算检查 |
| **导演后台** | `/ar/xr/director/` | PC / 平板 | 局域网多机实时群控、PICO 1:1 监看与舞台雷达，联动 WebXR 与 Unity 客户端 |
| **沉浸式交互示例** | `/ar/xr/` | WebXR 头显 / 桌面 | 房间标定原位演出、展示桌与 5 件可抓取静态 3DGS 道具、响指入场退场、雪景 VR 转场与本地序列直读 |
| **普通 AR** | `/ar/?experience=ar` | 手机 / 桌面 | 移动端平面放置 AR 与桌面预览，支持本地 `.ftc / .gsseq / .ply / .i3dv` 直读 |
| **性能 Bench** | `/ar/bench/` | 头显 / 桌面 | 真机 WebXR 采样、固定轨迹内核基准与逐项性能回溯 |
| **Unity Native Player** | [`unity/LuminaPlayer/`](unity/LuminaPlayer/) | Windows x64 / PICO OpenXR | Unity 6 LTS GPU Compute 原生播放器，支持离线 `LuminaBundle` 零网络开箱运行与联网导播 |

辅助诊断页面：`/ar/xr/lab.html`（VR 性能实验台）、`/ar/xr-check/`（头显 WebXR 能力诊断）、`/ar/xr/player.html`（播放诊断）、[`4D-Editing-Results.html`](4D-Editing-Results.html)（独立单文件离线 FTC 播放器）。

---

## 核心特性总览

### 1. Web / WebXR 沉浸式剧场与多舞台系统

- **28 套舞台目录与 SpatialSystemEnv 实景舞台**：
  - 内置 8 套经典光影舞台（天宫镜水 `celestial-pavilion`、星穹棱镜 `prism-nova`、深渊极光 `abyssal-aurora`、赛博星轨 `cyber-observatory`、程序化心动竞技场 `neon-arena`、雪原日出 `snowfield-sunrise`、辽阔草原 `steppe-horizon`、盛唐敦煌 `dunhuang-grotto`）。
  - 集成 9 套 `SpatialSystemEnv` 实景复用舞台，其中 **阳朔喀斯特（`yangshuo-karst`）、夏塔古道（`xiata-ancient-path`）、黑独山（`heidu-mountain`）、海滨度假村（`coastal-retreat`）、马达加斯加岛（`madagascar-island`）、塞舌尔海滩（`seychelles-beach`）** 6 套旗舰实景舞台已升级 4K/2K KTX2/ASTC 贴图，并配备可配置水面倒影、接触与定向投射脚底阴影融合及零接缝地形合并。
  - 另含美术馆、海滨影院、极简黑场、篮球馆、Sponza 庭院、Bistro 广场、3D 皇宫与镜厅、静态 3DGS 舞台及 16K 全景舞台等丰富场景。
- **ShowBlueprint v2 演出编排体系**：
  - PC 端可视化编排台（`/ar/xr/editor/`）支持 14 秒长序与多种入场仪式、基于首拍/苏醒/定格/释放等相对锚点的时间轴、`particleDensity`/`lightIntensity` 关键帧曲线、素材动作标点（`actionCues`）、三段音轨（含 48 kHz PCM 重采样与 Tap Tempo）、6 类动态舞美组件，以及 PICO 档点数与绘制预算实时校验。
  - 剧目与本机素材保存在独立工作区目录 `local-shows/` 与 `local-media/`（不入 Git），支持多机协作冲突检测与只读回退。
- **多机导播台联动（`director_hub.py` + `/ar/xr/director/`）**：
  - 局域网内存态指令与遥测中继（HTTP SSE 事件流 + UDP `18765` 自动发现信标），支持单台调试或全场同步启幕、切换剧目与切换舞者。
- **空间交互与手势体系**：
  - 支持 VR / MR 透视实时切换、物理质感控制台、响指揭幕/退场、裸手与幽灵手视图、挥手双人切换、流金莲灯与护盾交互、X-Ray 透视镜以及可抓握投掷的静态 3DGS 物理道具。

### 2. Unity Native Player（`unity/LuminaPlayer`）

- **Windows PC & PICO OpenXR Vulkan 双端原生架构**：
  - 基于 Unity 6 LTS（`6000.0.85f2`）与 URP RenderGraph，使用 HLSL GPU Compute 执行 FTC 连续时间轨迹求值、演员 GPU 特效、视锥剔除与 **2-pass 16-bit GPU Radix Sort**（65,536 深度桶），以 Single-Pass Instanced Stereo 渲染高点数 3DGS/4DGS。
  - **Windows PC 端**：支持可调整大小的桌面预览窗口（默认屏幕比例自适应）与 `Alt+Enter` / `F11` 全屏切换、鼠标轨道运镜与快捷键控制。
  - **PICO Android 端**：OpenXR Vulkan 原生集成 90 Hz 刷新率锁定、硬件 Foveated Rendering（FFR）、21 关节裸手手势识别与 VST MR 透视切换。
- **8 套旗舰离线资产包（`LuminaBundle`）零网络开箱运行**：
  - 通过 [`unity/sync-lumina-bundle.ps1`](unity/sync-lumina-bundle.ps1) 将 8 套旗舰舞台（`celestial-pavilion`、`yangshuo-karst`、`xiata-ancient-path`、`heidu-mountain`、`coastal-retreat`、`madagascar-island`、`seychelles-beach`、`dunhuang-grotto`）、3 套官方 `.gsseq` 演员资产、展示桌与 5 件静态 3DGS 道具、8 组动态手势引导精灵图集及原生 Ogg Opus 音频同步到 `StreamingAssets/LuminaBundle`。
  - 内置 `GsseqApkSliceResolver` 支持 Android APK 内零堆分配分片流式读取；联网至 `serve.py` 时自动发现并分页浏览完整 28 套剧目目录。
- **同帧双人扫描换装、实景增强与原生导播客户端**：
  - 实现 3 阶段自底向上同帧同步双人扫描换装（`ActorSwapStateMachine`）、阳朔喀斯特双相流云与绑定竹筏/飞鸟、混合草地（`LuminaHybridGrass`）、底栏动态手势指引条、实时画质预设面板（低/均衡/高 + PlayerPrefs 持久化），以及原生 SSE 导播协议客户端（自动响应 `director_hub.py` 的 UDP `18765` 信标）。
- **内置自动化验收协议（`--automation-port`）**：
  - 支持通过启动参数 `--automation-port <port> --offline` 暴露本机 HTTP 控制与截图接口（`GET /status`、`POST /action`、`GET /screenshot`），配合 [`unity/verify-pc-e2e.ps1`](unity/verify-pc-e2e.ps1) 在隔离工作目录中完成全离线端到端回归测试。

### 3. 纯 Web 闭环 GSSEQ / 3DGS / 4DGS 资产工作台（`ar/viewer/`）

- **纯静态浏览器闭环**：
  - 无需启动 `serve.py`，无需本地编译或安装后端依赖，任意静态文件服务器即可打开 `/ar/viewer/` 运行全部预览、简化、清理与导出流程；文件全程在浏览器本地读取，不上传服务器。
  - 兼容 `.gsseq`（v1 / v2 / v3 / v4）、`.ply`、`.compressed.ply`、`.ftc`、`.sog`、`.spz`、`.splat`、`.i3dv` 及逐帧序列文件夹，提供 Float / Direct（PICO 同款）双渲染路径、逐帧点数曲线与超预算峰值跳转。
- **Clean-Room 质量守恒 3DGS 矩匹配合并简化（Moment-Matching Merge）**：
  - 支持 **视觉贡献裁剪（Budget）**、**矩匹配合并（Merge）** 与 **Alpha 阈值（Alpha）** 三种模式实时预览、左右可拖拽分屏对比及前景主体区域（ROI）**PSNR / SSIM** 量化评估。
  - **WebGPU Compute 实时加速**：纯浏览器 WGSL Compute 管线实现 30-bit Morton 空间网格、4-bit Radix Sort、对角预处理 Runnalls KL 误差上界、3×3 对称 Jacobi 特征分解与 Beer-Lambert 光学面积守恒；无 WebGPU 环境自动平滑回退至 CPU Worker。
  - **流式直写落盘**：优先通过 File System Access API（`FileSystemWritableFileStream`）按帧 8 字节对齐流式写入磁盘并在结尾回填精确 `GSEQ` 文件头（原生支持 v1 PLY / v2 SOG2 / v4 4DV1，长序列内存占用平稳），不支持该 API 的浏览器自动回退为 Blob 下载，并提供一键回放验证。
- **通用 3DGS / 4DGS 清理编辑工作台（Cleanup Workbench）**：
  - **零重建状态位掩码架构**：通过 WebGL2 `R8UI` 状态纹理（`uSplatState`）存储逐点选中/锁定/隐藏/软删除位掩码，结合稀疏撤销/重做栈（`Ctrl+Z` / `Ctrl+Y`）与保护锁（Lock），交互编辑无几何重建卡顿。
  - **2D / 3D 空间选区与集合运算**：提供 2D 矩形框选（`R`）、圆形笔刷（`B`，支持调半径）、自由套索（`L`）、多边形选区（`P`）以及交互式 3D Box / Sphere 空间体 Gizmo（`G`，支持自动贴合主体包围盒、选体内/选体外、一键裁剪外部与裁剪时间窗全帧）；全部工具支持替换 / `+加选`（`Shift`）/ `-减选`（`Ctrl`）/ `∩交集`（`Alt`）。
  - **属性数据面板（Data Panel）**：内置 6 维 1D 属性直方图（Opacity、Max Scale、Volume、Aspect Ratio、Luminance、Distance，支持 Log Counts 与全场景/选区/视锥统计范围）与 2D `Max Scale × Opacity` 联合热力图（提供「抓漂浮物」一键框选预设）。
  - **4D 时间作用域**：面向多帧 `.gsseq` 与连续时间 `.ftc` 资产，支持「全序列」与「时间窗（按帧或按秒）」作用域及一键对齐当前帧。
  - **GPU ID 拾取、3D 连通魔棒、孤岛清理、吸色器与精修视图**：按需 `R32UI` GPU ID 拾取驱动 **3D 空间连通魔棒（Flood Fill，`O`）** 与 **孤立漂浮岛一键选中/删除**；提供支持 **CIE Lab ΔE** / 加权 RGB、可叠加不透明度与尺度门限及空间范围的 **吸色器（Eyedropper，`Ctrl+E`）**；按 `V` 循环切换常规 / 中心点（Centers）/ 轮廓环（Rings）/ X-Ray 幽灵透视 4 种精修视图。（交互工作流借鉴了如 SuperSplat 等开源工具的优秀理念，底层算法与代码均为 Clean-Room 独立实现。）
  - **纯 Web Clean Export**：物理剔除已软删除高斯点并忠实重编码导出 `.ply`、`.ftc` 与 `.gsseq`（v1 / v2 / v4），支持流式直写落盘与一键回放验证。

### 4. CLI 转换、合并与自动化工具链（`tools/`）

- **全格式高斯打包与标定（`tools/converters/`）**：提供零 CUDA 依赖的 `.gsseq` v1 / v2 / v3 / v4 转换器、`.sog` 批处理封装、`FTC1` 标定工具与静态 3DGS 物理道具标定脚本。
- **高性能 CLI 点云裁剪与矩匹配合并（[`tools/converters/crop-gsseq.cjs`](tools/converters/crop-gsseq.cjs)）**：
  - 与浏览器查看器算法 1:1 对齐，支持 `--mode budget|merge|alpha`、帧范围切片、`--filter-isolated` 孤立飞点过滤及原子落盘保护。
  - 支持 `--jobs N` 多核 `worker_threads` 帧级并行与确定性输出，以及可选 **Clean-Room CUDA GPU 加速**（`--backend auto|gpu|cpu`，通过 [`tools/converters/gpu/build-moment-merge-gpu.cjs`](tools/converters/gpu/build-moment-merge-gpu.cjs) 自动探测 `nvcc` 编译 [`moment_merge_gpu.cu`](tools/converters/gpu/moment_merge_gpu.cu)，不可用时平滑回退 CPU）。
- **舞台重建与离线打包**：提供三联实景舞台烘焙脚本（`tools/stages/triptych.py`）、PICO 离线包构建部署工具（`tools/offline-pico/`）与跨平台性能压测工具（`tools/bench/`）。

---

## 仓库目录结构

```text
.
├── README.md                     # 项目总览与快速上手文档
├── AGENTS.md                     # AI Agent 与协作者规范、二进制格式与工程红线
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
│   ├── viewer/                   # GSSEQ 资产查看器、WebGPU 矩匹配合并与 cleanup/ 清理编辑工作台
│   ├── xr/                       # WebXR 沉浸式交互、premiere/ 星穹剧场、editor/ 编排台、director/ 导演后台
│   ├── spatial/                  # WebXR 会话宿主与状态隔离
│   ├── bench/                    # 真机与内核性能 Bench
│   ├── xr-check/                 # 头显 WebXR 能力诊断
│   ├── content/                  # 内置最小闭环资产（id01、展示桌与道具、28 套舞台目录与可选资产清单）
│   ├── gaussian-renderer.js      # 核心 WebGL2 3DGS/4DGS 渲染器（含 R8UI 状态纹理、R32UI ID 拾取与精修视图）
│   └── vendor/                   # 本地打包运行时（Three.js、Rapier、MediaPipe 等，零外链 CDN）
├── unity/                        # Unity 6 Native Player 双端工程与验证脚本
│   ├── ARCHITECTURE.md           # Unity 原生播放器架构、键位与坐标约定说明
│   ├── LuminaPlayer/             # Unity 6 LTS 工程（GPU Compute Splatting / URP / OpenXR）
│   ├── LuminaPlayer.Tests/       # 零 Unity 依赖的纯 C# 核心单元测试工程（50 项套件）
│   ├── build-lumina.ps1          # 测试、场景初始化、Windows PC 构建、PICO APK 构建与 ADB 部署
│   ├── sync-lumina-bundle.ps1    # 8 套旗舰离线 LuminaBundle 资产同步脚本
│   ├── verify-shaders.ps1        # FXC SM 5.0 + DXC SM 6.0 HLSL 编译校验
│   ├── verify-parity.mjs         # JS <-> C# 跨语言解码与 ShowBlueprint v2 一致性校验
│   └── verify-pc-e2e.ps1         # Windows PC 离线端到端自动化验收脚本
├── src/                          # FTC1 离线解压与 WASM/SIMD 排序源码（同步输出至 ar/generated/）
├── scripts/                      # HTTPS 证书、SOG 打包、ADB 与辅助启动脚本
├── tools/
│   ├── converters/               # 高斯格式打包、标定、crop-gsseq.cjs 与 gpu/ CUDA 矩匹配引擎
│   ├── shows/                    # ShowBlueprint 校验（validate-show.cjs）与同步工具
│   ├── stages/                   # 舞台烘焙、封面生成与专项验证脚本
│   ├── offline-pico/             # PICO 离线包打包与签名部署工具
│   ├── bench/                    # 跨平台内核与设备观测基准脚本
│   ├── build/                    # 前端核心构建与发布打包脚本
│   └── tests/                    # Node.js / Python / Playwright 自动化测试集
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

如果只需要查看、简化（WebGPU 矩匹配合并）或清理编辑本地 `.gsseq / .ply / .ftc / .sog / .spz / .splat` 资产，任意静态文件服务器即可启动：

```bash
git clone <your-repo-url>
cd 4D-Editing-Results
python -m http.server 8000
```

在浏览器访问 `http://127.0.0.1:8000/ar/viewer/`，拖入本地文件即可开始预览、分屏对比、WebGPU 流式导出，或点击右上角 **「清理工作台」** 进行选区清理与纯 Web Clean Export。

### 2. 启动完整本地剧场、编排台与导演后台（`serve.py`）

需要体验星穹剧场、保存 ShowBlueprint v2 剧目、加载 `local-media/` 素材，或在局域网内通过头显与导演后台联动时，启动主服务：

```powershell
# Windows PowerShell（默认开启 8765 HTTP，如已生成 .tls 证书则同时开启 8443 HTTPS）
.\start-lan.ps1

# 跨平台直接启动（使用本地内容库，不加载云存储配置）
python serve.py --port 8765 --local-storage
```

- **本机桌面访问**：`http://127.0.0.1:8765/ar/home/`
- **可保存的演出编排台**：从控制台输出复制含 `#token=` 的 `Local Show Editor` 链接打开（请仅在本机保留编辑令牌；服务重启会自动轮换令牌）。
- **局域网 HTTPS（头显 / 手机 WebXR 必需）**：首次配置运行 `.\scripts\setup-https.ps1` 生成本机测试证书（详见[证书准备步骤](docs/show-editor/ACCEPTANCE-CHECKLIST.md#为头显准备-https)），随后在头显浏览器打开 `https://<你的局域网IP>:8443/ar/home/`。
- **PICO Wi-Fi 443 快捷入口（只读）**：运行 `.\Start-PICO-WiFi.cmd`，同局域网头显访问 `https://<你的局域网IP>/` 即可直达统一主页。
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

### 4. 构建与运行 Unity Native Player（Windows PC & PICO）

先确保已安装 Unity 6 LTS（`6000.0.85f2`）；若未安装于默认路径，可通过 `-UnityPath "<Unity.exe 路径>"` 或环境变量 `UNITY_EDITOR_PATH` 指定。离线包默认会从工作区 `dist/` 或环境变量 `LUMINA_GSSEQ_DIST_DIR` 查找 3 套官方 `.gsseq` 演员资产。

```powershell
# 1. 仅同步 8 套旗舰离线 LuminaBundle 到 StreamingAssets
.\unity\build-lumina.ps1 -Action sync-bundle

# 2. 初始化 Unity 场景与管线配置
.\unity\build-lumina.ps1 -Action setup

# 3. 构建 Windows x64 播放器（自动同步离线包；加 -SkipBundleSync 可跳过同步）
.\unity\build-lumina.ps1 -Action pc

# 4. 构建 PICO ARM64 Vulkan APK，或构建并直接通过 adb 安装部署
.\unity\build-lumina.ps1 -Action pico
.\unity\build-lumina.ps1 -Action deploy-pico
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
- 默认 4DGS 人物示例：`ar/content/id01/`
- 展示桌与 5 件可抓取静态 3DGS 道具：`ar/content/objects/`
- VR 16K 雪景天空盒：`ar/content/environments/snow-sunrise/`
- 28 套舞台目录配置与内置资源：`ar/content/stages/`

体积较大的可选扩展资产（如长序列演员或额外 16K 天空盒）不随 Git 分发；放置到对应目录后，`serve.py` 会依据 [`ar/content/optional-assets.manifest.json`](ar/content/optional-assets.manifest.json) 自动识别并挂载。如需重建雪原、草原、敦煌三座舞台资产，可使用 `tools/stages/triptych.py` 与 `tools/stages/covers.cjs`（音频依赖清单见 [`tools/stages/v2/audio-requirements.txt`](tools/stages/v2/audio-requirements.txt)）。

---

## 测试与质量门禁

### 1. 纯 Web 查看器、矩匹配合并与清理工作台（Node.js）

```bash
# 清理工作台 Phase 1 & Phase 2 核心单元测试（状态位掩码、选区、直方图、魔棒、吸色器、Clean Export）
node tools/tests/test-gs-cleanup-workbench.cjs

# Clean-Room 矩匹配合并算法、多核确定性与 GPU/CPU 回退单元测试
node tools/tests/test-gs-moment-merge.cjs

# .gsseq v1/v2/v4 裁剪导出与多格式打包测试
node tools/tests/test-gsseq-crop-export.cjs
node tools/tests/test-gsseq-packers.cjs

# 纯静态浏览器 WebGPU 闭环与清理工作台 WebGL2 E2E 验证（需本机 Chrome + Playwright）
node tools/tests/test-webgpu-viewer-closed-loop.cjs
node tools/tests/test-gs-cleanup-workbench-e2e.cjs
node tools/tests/test-gs-cleanup-workbench-p2-e2e.cjs
```

### 2. 服务端、剧目库、导演后台与蓝图校验（Python / Node.js）

```bash
# Python 服务端、剧目库、导演后台与裁剪 API 回归测试
python tools/tests/test-serve.py
python tools/tests/test-show-store.py
python tools/tests/test-director-hub.py
python tools/tests/test-viewer-crop-api.py

# ShowBlueprint v2 蓝图与运行期单测
node tools/tests/test-show-blueprint.mjs
node tools/tests/test-blueprint-runtime.mjs
node tools/shows/validate-show.cjs <draft.json>
```

### 3. Unity Native Player 质量门禁（C# / Shader / 跨语言一致性 / PC E2E）

```powershell
# 1. 50 项纯 C# 核心单测（解码器、ShowBlueprint v2、手势、Ogg Opus、双人换装、导播 SSE、APK 流式分片等）
.\unity\build-lumina.ps1 -Action test

# 2. HLSL Compute & URP Shader 编译校验（Windows SDK FXC SM 5.0 + DXC SM 6.0）
.\unity\verify-shaders.ps1

# 3. JS <-> C# 跨语言真实资产与 ShowBlueprint v2 一致性校验
node .\unity\verify-parity.mjs

# 4. Windows PC 离线端到端自动化验收（需先执行 -Action pc 构建）
.\unity\verify-pc-e2e.ps1
```

### 4. 真机 WebXR 性能 Bench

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
