# 内核性能 Benchmark 设计蓝图（v2 定稿）

状态：已通过三方独立源码评审并定稿（2026-12-12）  
执行手册（AI-to-AI 必读）：[RUNBOOK.md](./RUNBOOK.md)  
评审来源：Codex (`gpt-6.3-astra`)、Antigravity (`claude-opus-5-5`)、Codebuddy (`minimax-m4`)  
目标：在启动 3DGS / 4DGS 性能优化之前，建立一套**测量有效、工作量可比、跨端同源、防画质与假优化回归**的底层渲染与播放内核基准体系。

---

## 1. 背景、核心原则与边界

### 1.1 背景与路线图衔接
仓库现有三条运行面（普通手机 AR `ar/`、WebXR 舞台/播放器 `ar/xr/`、桌面查看器 `4D-Editing-Results.html`），但性能手段零散：`ar/startup-benchmark.js` 仅覆盖首屏上报，`tools/benchmark-human-100k.cjs` 运行在 Playwright + **SwiftShader 软渲染**下且含同步 `gl.finish()` / `readPixels`（保留其作为功能/XR 集成回归，不再用作硬件性能基线）。

本设计承接 `docs/roadmap/BACKLOG.md` 的 `R01`（帧预算与 trace）、`R02`（GPU timer）、`R03`（顺序年龄与队列诊断）、`R04`（过绘与带宽诊断）、`R09`（近平面大 splat）、`R16`（顺序不变性）、`E02`（设备基准追踪）与 `E24`（性能/画质门槛）。

### 1.2 第一设计原则（防假阳性）
> **输入脚本相同 ≠ 实际完成的工作量相同。**

动态 4DGS 管线会根据 Worker 排序速度、槽位上传进度和缓存状态动态决定是否切帧、是否丢弃过时排序。若候选版本靠**少推进动画帧、重复显示旧帧、少排序或静默丢弃排序结果**换取更低 CPU 耗时或更高 FPS，本 Benchmark 必须将其识别为工作量退化并**拒绝判定为正向收益（`WIN`）**。

### 1.3 非目标（本阶段不做）
- 不耦合 8th Wall 摄像头追踪、SLAM 或 WebXR 头显原生合成器（通过复刻 XR 生产调用链的双目渲染模拟 XR 负载）。
- 暂不覆盖 `.gsseq` v3（Anchor-MLP GPU 管线 `ar/anchor-sequence-player.js` / `ar/anchor-mlp-gpu.js`），留作后续扩展。
- 不将日常原始 JSON 样本与关键帧 PNG 提交进 Git（统一落盘至已 `.gitignore` 的 `test-results/bench/`）。

---

## 2. 覆盖管线与完整源码映射

| 管线 ID | 格式 / 场景 | 真实运行链路源码 | 渲染器 | 排序与限频位置 |
| --- | --- | --- | --- | --- |
| `ftc` | `.ftc` 传统 4DGS | `ar/actor.js` (`ActorPlayer`) → `ar/generated/ftc-core.js` (`ResidentSequence`，由 `4D-Editing-Results.html` 经 `tools/build-ar-core.py` 生成) → `ar/generated/ftc-worker.js`（源自 `src/worker.js`） | `ar/gaussian-renderer.js` (`ARGaussianRenderer`) | 后台单飞 Worker 排序，限频看 `renderer.sortHz` |
| `gsseq-v2` | `.gsseq` v2 (SOG 量化序列) | `ar/ply-sequence-player.js` (`PlySequenceController`) → `ar/ply-sequence-worker.js`、`ar/ply-sequence-source.js` | `ar/gaussian-renderer.js` (`ARGaussianRenderer`) | 解码期初始排序 + 独立单飞排序 Worker，限频看 `actor.sortHz` |
| `gsseq-v1` | `.gsseq` v1 (PLY 帧序列) | 同 `gsseq-v2` | `ar/gaussian-renderer.js` (`ARGaussianRenderer`) | 同 `gsseq-v2` |
| `static` | 静态 3DGS `.ply` 对象 | `ar/objects/ply.js`、`ar/objects/assets.js` | `ar/objects/renderer.js` (`ObjectRenderer`) | 主线程同步 4096 桶计数排序（含 `reuseSort`） |

### 生成产物一致性防呆（P0）
因为 `ftc` 实际执行 `ar/generated/ftc-core.js` 与 `ar/generated/ftc-worker.js`，PC CLI 启动前必须校验生成产物与源头（`4D-Editing-Results.html`、`src/worker.js`）是否同步，并在环境指纹中记录**实际加载的 Worker / Core / Shader 源码哈希**，防止修改源码忘记重新生成而误测旧代码。

---

## 3. 执行架构（双端同源 + `serve.py` 扩展契约）

### 3.1 统一浏览器 Bench Harness (`ar/bench/`)
- 独立页面 `ar/bench/index.html` + 模块化脚本（模式驱动、GPU Timer 封装、三层事件流采集、状态收敛检查点与上报客户端），完全由 URL 参数或页内面板驱动。
- **渲染上下文与可见性硬约束**：
  - 统一渲染到固定逻辑尺寸的 **RGBA8 离屏 FBO / 显式 `target`**（两个渲染器均支持 `target`），每眼/每帧由 Harness 主动重置 `SCISSOR_TEST`、`viewport`、`framebuffer` 与清屏状态，避免 `ARGaussianRenderer` / `ObjectRenderer` 残留 scissor 导致只清了一只眼。
  - 运行期间断言 `document.visibilityState === 'visible'`（防止 `ar/task-scheduler.js` 的 `yieldToBrowser` 退化为 `setTimeout(0)` 改变上传节奏）。
- **真机端（手机 / PICO 头显）**：通过局域网 **HTTPS**（硬前提，因 `ar/objects/assets.js` 依赖安全上下文 `crypto.subtle`）访问同一 URL，跑完分片上报至 `serve.py`。

### 3.2 PC 命令行自动化 (`tools/bench-kernel.cjs`)
- 自动启动或复用本地 `serve.py`（支持双端口/双 worktree 交错运行 ABAB）。
- 使用 Playwright 启动**真实硬件 GPU 加速**的 Chromium（Windows 下用 `--headless=new` 或 headed 模式配合硬件 ANGLE，禁止 `--use-angle=swiftshader` / `--enable-unsafe-swiftshader`，增加防窗口遮挡与防后台节流参数；支持可选 `--uncapped` 传入 `--disable-gpu-vsync --disable-frame-rate-limit`）。
- **硬件环境硬防呆**：读取 `WEBGL_debug_renderer_info` 的 `UNMASKED_VENDOR_WEBGL` / `UNMASKED_RENDERER_WEBGL` 与 ANGLE 后端信息；若检测到 `SwiftShader`、`llvmpipe`、`Microsoft Basic Render Driver` 或扩展不可用导致无法确认硬件 GPU，自动降为 C 级并拒绝进入正式硬件基线（支持 `--expect-gpu <regex>` 锁定预期显卡）。
- **冷启动隔离**：冷启动场景每轮使用全新浏览器 context，或显式清空 HTTP Cache、Cache Storage 与 IndexedDB，并记录 `cacheHit`。

### 3.3 `serve.py` 扩展契约（P0）
保留现有 `/ar/report`（64 KiB 限制）不变，新增独立 Benchmark 路由：
1. **只读基准资产路由 `/bench-assets/<assetId>`**：
   - 基于仓库内可版本化的资产清单 `ar/bench/assets.manifest.json`（记录路径、期望 SHA256、字节数、帧数、获取说明，解决 `dist/` 被 `.gitignore` 后的跨机复现问题）做白名单只读映射；
   - 对 `.ftc`、`.gsseq`、`.ply` **全部支持 `HEAD`、`Range`、`206 Partial Content`、`416`**（补齐当前 `serve.py:352` 仅 `.ftc` 支持 Range 的限制）；
   - 大文件 ETag 改为 **`size + mtime`**（离线校验清单 SHA256），严禁在首次 Range 请求时对 200MB+ 文件整文件算 SHA256 污染 `fetchMs`；
   - 通过查询参数显式区分冷缓存（`Cache-Control: no-store`）与热缓存模式；
   - 可选下发 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`，将浏览器 `performance.now()` 计时精度从 ~100µs 提升至 ~5µs。
2. **大容量分片上报端点 `/ar/bench/report`**：
   - 取消 64 KiB 上限，采用服务端生成的 `runId` 创建归档目录 `test-results/bench/<YYYYMMDD-HHMMSS>-<device>-<tag>/`；
   - 支持 `summary.json`、逐轮事件流 JSON 与关键帧 PNG 分批独立上传、失败重试与完结确认。

---

## 4. 双模式时间与驱动架构（核心重构）

> **硬禁令**：禁止向 `ActorPlayer.prepareFrame(now)`、`ResidentSequence.request(..., now)` 或 `PlySequenceController.prepareFrame(now)` 传入伪造的虚拟 `now`（否则会破坏 `ftc-core.js` 的 `now - entry.lastRequest` 节流判定、触发 `visibilityWindow=0.15s` 静默丢弃排序结果，并扭曲 `gsseq` 的 `sortHz` 与 `SWITCH_HOLD_MAX_MS=120`）。

明确拆分四个时间概念：**真实单调时间**（`performance.now()` / rAF 时间戳，驱动所有生产调度与延迟计时）、**场景时间**（参数化相机轨迹与事件脚本）、**播放时间**（Actor 实际推进的动画时间）、**采样序号**（对齐样本与检查点）。

### 4.1 模式 A：真实时间 1× 播放基准（主基准）
- **定位**：衡量端到端真实体验、异步排序/流式解码吞吐与系统级回归。
- **驱动方式**：`now` 一律传入真实单调时钟；4DGS 按 1× 真实时间推进；相机轨迹按**真实经过时间**参数化（避免“跑得快的机器转得更快、承受更大排序压力”的倒挂惩罚）。
- **工作量一致性守卫（P0）**：每帧记录 `targetFrame`、`presentedFrame`、`sourceFrame`、实际播放推进比、有效动画更新率、正常重复帧 vs 因槽位未就绪产生的额外重复帧、卡帧停滞时长、排序完成与丢弃次数。若 Candidate 工作量显著少于 Baseline，自动判为 `INVALID` 或 `REGRESS`。

### 4.2 模式 B：确定性内核微基准（算子归因模式）
- **定位**：剥离异步调度不确定性与 VSync/低载降频干扰，高信噪比验证纯 Shader、属性纹理格式（如 float16/SH 降阶）、单次排序算子与光栅化微优化。
- **驱动方式**：暂停自动播放（`playing = false`），锁定精确 `actor.time` / 目标 `sourceFrame` 与固定相机位姿，等待状态完全收敛后采集固定渲染 pass、单次排序算子耗时与上传吞吐；PC 端可选配合 **K-draw 同帧放大法**（每帧重复 draw K 次压满 GPU 频率）或 `--uncapped` 模式彻底穿透 VSync。

### 4.3 双目模拟铁律（P0）
严格复刻 `ar/xr/player-renderer.js` 生产路径：**每个逻辑帧仅调用 1 次 `prepareFrame()`（中心观察者视图更新动画、上传预算与排序调度），随后左右眼分别调用 1 次 `drawView()`**，确保两眼严格共享同一动画时刻与排序版本，杜绝双目各自调用 `draw()` 导致上传预算翻倍。

---

## 5. 四维指标、三层事件流与轻量埋点契约

### 5.1 原始数据三层事件流（P0）
避免“一次 8ms 排序在接下来 5 帧被重复采样 5 次”，原始采集严格解耦为三层并通过 `frameId / requestId / slotId / generation` 关联：
1. **`frameSamples`**：每次实际渲染帧记录一次（帧间隔、CPU 拆分、GPU pass、实际绑定排序版本与陈旧度、实际绘制点数/帧号、覆盖与错误标志）；
2. **`sortEvents`**：每次独立排序任务记录一次（包含 `gsseq` 解码期初始排序、独立排序 Worker、`ftc` 排序 Worker、`static` 同步排序）；
3. **`pipelineEvents`**：每次 fetch/Range、解码、增量上传批次、槽位切换/淘汰、纹理重分配、Seek 完成事件记录一次。

### 5.2 四维核心指标定义

1. **稳态渲染耗时**
   - `frameIntervalMs`：`rAF` 帧间隔（`p50 / p95 / max`、长帧率 `>16.7ms` / `>33.3ms`；PC VSync 下明确标注仅作掉帧观测，不作为纯性能主指标）。
   - `cpuFrameMs`：拆分为 `cpuUpdateMs`、`cpuUploadSubmitMs`、`cpuDrawSubmitMs` 及发生在当前 rAF 回调之外的 `cpuAsyncWorkMs`（如 `setResidentOrder` 经 `yieldToBrowser` 分批执行的异步上传）。
   - `gpuRenderPassMs`（明确口径为绘制 pass 耗时，不混称整内核 GPU 总耗时）：
     - 使用 **32-slot 异步 `EXT_disjoint_timer_query_webgl2` (`TIME_ELAPSED_EXT`) 环形查询池**（借鉴 `4D-Editing-Results.html` 思路；不嵌套；支持整帧 / 仅 draw 交替采样；场景末异步排空防止串入下一场景；**发生 `GPU_DISJOINT_EXT` 时作废所有受影响在途查询**）；
     - 建立 **GPU 测量能力三级制**：
       - **A 级**：硬件 GPU 已确认，Query 有效率 ≥ 95%，可裁决 GPU pass 性能变化；
       - **B 级**：硬件 GPU 已确认，Query 不可用或有效率不足（常见于移动端/PICO），允许 `gpuRenderPassMs = null`，通过**分辨率扫描 + 独立 `fenceSync` / 离线允许同步的微校准 pass**辅助定性，稳态循环绝不插 `gl.finish()`；
       - **C 级**：软件渲染或无法确认 GPU 身份，仅作功能诊断，不入正式基线。
   - **非早退校验**：`ARGaussianRenderer.draw()` 存在多次早退（`!r?.active`、`ashProgress >= 1` 等），外层计时必须识别“本帧实际提交了 draw”，防止空跳过被误判为 GPU 变快。

2. **排序与异步管线健康度**
   - **删除无意义的 `pendingSorts`**（两条动态管线均为单飞 `busy`/`sortBusy`），改为事件计数：`sortsRequested`、`sortsDispatched`、`sortsSkippedBusy`、`sortsDroppedWindow`（FTC 超 0.15s 窗）、`sortsDroppedStale`、`sortsSkippedByWorker`（GSSEQ worker `sort-skipped`）。
   - **统一 `roundTripMs` 三段拆分**：`sortWorkerMs`（纯排序）+ `orderUploadMs`（索引上传）+ `applyLatencyMs`（就绪到生效等待），消除 `ftc` 与 `gsseq` 现有度量端点不一致的问题。
   - **排序元数据绑定实际绘制资源（P0）**：由于 `ftc-core.js` 的 `setResidentOrder()` 在 `visibilityWindow` 判断前就已交换索引缓冲，排序元数据必须直接挂在实际绑定的顺序资源上并随缓冲交换同步更新，每次 `draw` 精确追溯：`orderAgeMs`、`orderTimeDeltaMs`（FTC 时间可见窗口核心指标）、`sortDirDot / sortAngleDeg`（使用实际 `sortedBack` vs 当前相机 `back`）、`orderSourceType`（`warm` / `live` / `decoded-initial`）。
   - **`ObjectRenderer` 排序细化**：拆分同步排序耗时与 `bufferSubData` 耗时；分别记录**跨逻辑帧复用率**、**同帧双目复用率**、复用失败原因与每帧姿态纹理上传次数。

3. **冷启动、上传吞吐与切帧/切段尖峰**
   - **上传改吞吐型指标（P0）**：因 `ARGaussianRenderer` / `PlySequenceController` 采用时间预算制（`stepUploads(4.5ms)` / `stepStaticSlotUpload(6ms)` / `prepareResident(2ms/1MB)`），单纯 `cpuUploadMs` 会被预算钳制；主指标改用 **`uploadBytesPerFrame`、`uploadMiBPerSec`、`framesToReady`、`slotReadyLatencyMs`**，并区分 active 与 lookahead 预排序上传，额外记录 **`reallocCount`（纹理扩容重分配次数）** 与 `evictionCount`。
   - **内核自带 `gl.getError()` 尖峰归因**：将 `ARGaussianRenderer` 分配路径内部 `gl.getError()` 造成的 ANGLE 同步停顿显式计入 `firstUploadMs` / `switchSpikeMs`；稳态计时循环严禁新增 `gl.getError()`。
   - **冷启动里程碑拆分**：拆 `networkSliceMs`、`decodeMs`、`firstUploadMs`、`firstNonEmptyDrawMs`、`viewReadyMs`（统一 FTC 准备全段与 GSSEQ 准备初始槽位的语义差异）。

4. **显存与内存账本（WebGL 请求分配容量）**
   - 统一命名为**理论请求分配容量**（不冒充驱动实际驻留显存），拆分为：`allocatedTextureBytes`、`allocatedBufferBytes`（补齐 FTC live/warm 双套 index+staging 缓冲、`ObjectRenderer` atlas + poses + order 缓冲）、`logicalPayloadBytes`、`peakAllocatedBytes`（含 `ObjectRenderer.addAll` 新旧图集并存峰值）、`renderTargetBytes`（画布/FBO 缓冲）。
   - 附带主线程 `jsHeapMB`（Chrome 可用时，注明需 `--enable-precise-memory-info` 且不含 Worker 堆；后续可用 CDP `Runtime.getHeapUsage` 补齐 Worker 内存）。

### 5.3 内核埋点边界
- 允许在 `ARGaussianRenderer`、`ObjectRenderer`、`ActorPlayer`、`ResidentSequence`（改 `4D-Editing-Results.html` 后同步生成 `ar/generated/ftc-core.js`）、`PlySequenceController` 与排序 Worker 上添加**极轻量、零每帧 GC 分配**的只读诊断结构与事件回调钩子（并可复用 `__xrRecorder.mark('ply-seq-pool' | 'obj-atlas-begin')` 语义），不改变渲染与调度逻辑。
- GPU Timer Query 与离屏抓帧全部外置在 `ar/bench/`。

---

## 6. 资产套件、逐帧 Blob 加载与驻留/流式双工况

### 6.1 真实资产规格核验（已实测文件头）
- `ar/content/id01/model.ftc`：22.38 MB（每段约 2s）
- `ar/content/menggu-dance/model.ftc`：40.38 MB
- `ar/content/objects/human_100k/human_100k.ply`：23.19 MB，**103,031 点**；5 小对象（`jake`/`kunkun`/`shiba`/`squirtle`/`yes_hand`）合计 **13,712 点**
- `dist/Latin_SH3_HairLocked_640_738_v2.gsseq`：v2 SOG，25fps，**50 帧**（2.0s，183.09 MiB；前 10 帧 ≈ 36.3 MiB，前 20 帧 ≈ **72.66 MiB**）
- `dist/latin_250_259.gsseq`：v1 PLY，25fps，**10 帧**（0.4s，256.58 MiB；前 6 帧 ≈ **149.13 MiB**，前 3 帧 ≈ **73.59 MiB**）

### 6.2 `.gsseq` 轻量截帧方案：逐帧独立 Blob（`offset = 0`）
- 经核验 `ar/ply-sequence-worker.js:674-676` 原生支持 `offset === 0 && byteLength === file.size` 直接读取单帧 Blob，且 v1/v2 每帧自带完整 LUT 与码本。
- 因此标准档采用 **HTTP `206 Range` 按需拉取目标帧字节，直接封装为逐帧独立 `Blob`（`offset = 0`）** 传入 `PlySequenceController`：完全避免重算绝对 offset 的循环依赖、保留对齐安全、零大块内存二次拷贝，对手机内存最友好。
- 另保留 1 个独立轻量容器解析单测，直接校验 `inspectGsseqFile()` 解析真实 `.gsseq` 文件头与首尾帧偏移逻辑。

### 6.3 明确区分 Resident（驻留）与 Streaming（流式）工况（P0）
因为 `latin_250_259.gsseq` 仅 10 帧，在 PC 桌面端默认槽位预算下会全部常驻显存，导致零解码、零上传、零淘汰。因此 `.gsseq` 测试明确配置两种工况：
- **Resident 工况**：帧数 ≤ 槽位池，专注测常驻状态下的绘制与异步重排序；
- **Streaming 工况**：显式在传入的 `localSequence` 中设置受控 `maxSlots`（例如 `gsseq-v1` 设 `maxSlots = 3` 配合 6–10 帧、`gsseq-v2` 设 `maxSlots = 8` 配合 20–50 帧，并在报告标注 `controlledMaxSlots`），强制产生持续的解码、上传与槽位淘汰周转，同时保留生产默认槽位配置用于完整重载验证。
- 环境指纹强制记录：`poolSize`、`decodeCount`、`budgetBytes`、`maxSlots`、`Float16Array` 支持状态、`hardwareConcurrency`、`deviceMemory`。

---

## 7. 场景矩阵与分层档位（`smoke` / `standard` / `full`）

为平衡日常开发周转率与热节流风险，**默认执行 `standard` 档**，`smoke` 用于快速验证，`full` 一键全量执行（移动端仍自动跳过 4K 与超大规模独立资产压测并标注 `skipped: mobile-oom-guard`；支持 `--pipeline` / `--scenario` / `--mode` 任意过滤）：

### 7.1 场景库总表
| 分类 | ID | 适用管线 | 所属档位 | 核心设计与验证目标 |
| --- | --- | --- | --- | --- |
| **哨兵** | `canary-anchor` | 各管线固定小场景 | 全档位首尾 | 检测测试过程中的热节流、降频与后台干扰漂移 |
| **核心** | `core-static-camera` | 全 4 条 | `smoke/standard/full` | 固定相机持续 1× 播放 + 暂停静止子段；验证深度缓存（`src/worker.js`）、`reuseSort` 与空闲降载 |
| **核心** | `core-mono-orbit` | 全 4 条 | `smoke/standard/full` | `1080×1920` 常规环绕 + 纯平移/roll/等比缩放子段（验证 R16 顺序不变性） |
| **核心** | `core-closeup-overdraw` | 全 4 条 | `standard/full` | `1080×1920` 近景高占屏过绘，打满半透明混合与纹理带宽 |
| **核心** | `core-fast-turn` | 全 4 条 | `standard/full` | 固定角速度快速转头 + 转头后恢复窗口，测排序吞吐与瞬态恢复延迟 |
| **核心** | `core-stereo` | 全 4 条 | `smoke/standard/full` | `2880×1440`（`2×1440×1440`），严格 1 次 `prepareFrame` + 2 次 `drawView`；`static` 分设无手/带手（`handCount>0`）子项 |
| **核心** | `core-mixed-actor-objects` | `ftc` + `static` | `standard/full` | 人物 + 静态物体同屏，验证 XR 线上共享 GL 状态与主线程同步排序对 FTC 顺序上传的抢占 |
| **核心** | `core-cold-start` | 全 4 条 | `standard/full` | 独立新 context / 清缓存重复测量冷启动各里程碑（区分冷启动 vs 持久缓存命中） |
| **边界** | `edge-empty-sparse` | 全 4 条 | `standard/full` | **拆 3 子段**：① 完全背对空视野（全量提交测 VS 早退基线）；② 视锥边缘极少点；③ 真正 0 实例输入（测空缓冲安全） |
| **边界** | `edge-pose-teleport` | 全 4 条 | `standard/full` | 180° 瞬移与高频微抖动，按事件统计排序队列去重与恢复时间 |
| **边界** | `edge-near-flythrough` | 全 4 条 | `standard/full` | 镜头贴脸穿过主体，验证 R09 近平面巨型 splat 防护与 `sortDepths` 极窄深度退化（`range <= 1e-6`） |
| **边界** | `edge-seek-wrap` | `ftc`/`gsseq-v1`/`v2` | `standard/full` | 分离已驻留 Seek、未驻留 Seek、跨段切帧、自然循环回绕，以及 `gsseq` 0.5×/2×/反向播放 |
| **边界** | `edge-lifecycle-add` | `static` + 动态 | `full` | `ObjectRenderer` 增量 `addAll` 重建尖峰 + 全管线 `load→play→seek→switch→dispose→reload` 资源泄漏检查 |
| **压测** | `stress-scale-instances` | `static` | `full` | **共享同一 `human_100k` asset** 叠加 `1× / 2× / 3×`（116k → 322k 点，图集恒定 ~28.8 MiB），测排序/顶点/填充扩展曲线 |
| **压测** | `stress-scale-assets` | `static` | `full` | **独立资产副本**扩展至 3× `human_100k`（SH 图集 ~3,795 行逼近 4096，~79.1 MiB），测显存上限与 `addAll` 峰值 |
| **压测** | `stress-resolution-sweep` | 全 4 条 | `full` | 同构图、同投影下的**分辨率扫描**（`960×540` / `1920×1080` / `2880×1620` / `3840×2160` 及双目 `2×2048`）与**同点数占屏比扫描**（R04），精准区分顶点 vs 填充率瓶颈 |

---

## 8. 画质与正确性护栏（收敛 + 瞬态双层）

所有像素回读均在计时循环之外的独立阶段执行，使用固定 RGBA8 离屏 FBO 与原始 `readPixels` 缓冲直接计算（PNG 仅用于归档复核），消除 Canvas 预乘编解码干扰。

### 8.1 收敛画质检查点（无假阳性设计）
- **状态就绪门（替代“等待 N 帧”）**：
  - `gsseq`：目标 `sourceFrame` 已激活、槽位不在上传中、`pendingSortResults` 清空且 `sortedBack` 与检查点精确一致；
  - `ftc`：暂停在目标 `time`，等待 `time` 精确匹配、非 `warm` 回落且 `busy === false` 的顺序完成上传；
  - **强制绕开缓存容差**：进入每个检查点前先从远处位姿瞬移回来，避免 `FINE_DOT=0.9999` 或 `ObjectRenderer` `reuseSort`（`5e-4`）复用上一步略微偏差的排序；
  - 达到真实超时仍未收敛直接判检查点**失败**，禁止静默抓取旧帧混入 PSNR 对比。
- **局部敏感指标体系**：
  - 全图 PSNR / MAE（MSE=0 时在 JSON 中记 `exact: true, psnrDb: null`，不输出非法 `Infinity`）；
  - **前景联合掩码 PSNR / MAE**（避免大面积透明背景稀释局部误差）；
  - **Alpha MAE**、**覆盖掩码位置差（IoU / 错位像素占比）**、**最差分块（如 16×16 tile）误差**、**超阈值像素占比**，以及立体场景**左右眼分眼指标**；
  - 至少包含 1 个 **特效分支检查点**（`spread / lens / reveal`），防止优化破坏线上特效着色器路径。
- **阈值标定**：由同设备 A/A 重复截图实测可重复性后标定，不硬编码经验常数。

### 8.2 瞬态质量护栏与不可豁免底线
- **瞬态质量**：针对 `core-fast-turn`、`edge-pose-teleport`、`edge-seek-wrap` 记录事件触发后恢复到可接受排序方向的耗时、最大连续过时帧数与未就绪旧帧持续时长，防止“收敛截图满分但运动过程严重穿帮”。
- **两层护栏语义**：
  1. **永远不可豁免的硬断言**：`gl.getError() === NO_ERROR`、无 `pageerror/console.error`、无黑帧/单眼空白/NaN 几何消失、空视野非透明像素为 0、索引范围合法、非空场景绘制点数合法；
  2. **可配置的画质权衡容忍度（`--lossy`）**：仅对有损优化（float16/SH 降阶/LOD）放宽颜色/PSNR 门槛，结果标记为 `TRADEOFF` 并将“节省的 ms”与“损失的 dB”并排展示，**绝不豁免上述硬断言**。

---

## 9. 预热、防漂移与统计学 A/B 裁决协议

### 9.1 预热与热漂移控制
- **状态驱动预热**：必须同时满足「最小真实时长 ≥ 2s + 最小帧数 ≥ 30 + 资源就绪（Shader 编译完成、初始槽位/首批排序收敛）」，设硬超时。
- **单场景采样窗口**：模式 A 正式采样按真实时长计（核心场景 **5–10s**，确保覆盖多次 `.ftc` 切段与 `.gsseq` 槽位周转）；模式 B 按固定帧数 + 足够样本采集。
- **顺序平衡与漂移监控**：每管线开新页面隔离内存；场景顺序按固定随机种子打乱并记录；每组首尾执行 `canary-anchor`，若首尾漂移超阈值自动标记本组失真；重型压测隔离执行。

### 9.2 A/B 采样轮次与统计检验（P0）
| 用途 | 轮次与排布 | 判定效力 |
| --- | --- | --- |
| `--quick`（日常开发秒验） | 1 轮 | 仅输出读数，不做显著性裁决 |
| 日常回归筛查 | 3 轮 | 趋势初筛，标 `INCONCLUSIVE` 或明显大退化告警 |
| **正式优化验收** | **≥ 5 对交错配对（ABAB/ABBA，支持 `--pairs 7` 加严）**，同一会话双端口/双 worktree 交替执行 | 正式统计裁决 |

- **A/A 噪声校准**：先对同一实现跑 A/A，得出每个设备/场景/指标的实测噪声地板；有效阈值 = `max(3%, k × AA_noise)` **且** 满足最小绝对变化（如 `≥ 0.10 ms`），杜绝 0.2ms 指标波动 0.006ms 被误判。
- **统计方法**：以每轮独立场景结果为统计单位，采用配对变化率 + **块自助法（block bootstrap）95% 置信区间**；单场景样本不足时 `p99` 仅展示不参与自动裁决；每次优化验收前声明 **1–3 个主指标**，避免多指标同时检验导致假阳性膨胀。

### 9.3 五分类自动裁决 (`tools/bench-compare.cjs`)
- **`WIN`**：预先指定的主指标通过置信区间与双阈值检验实现可靠改善，且实际工作量一致、所有硬护栏通过；
- **`REGRESS`**：主指标可靠退化，或任一硬护栏/正确性断言失败；
- **`TRADEOFF`**：主指标可靠改善，但其他受关注指标（如显存、排序陈旧度或 `--lossy` 画质）付出可观测代价，需人工拍板；
- **`INCONCLUSIVE`**：变化落入 A/A 噪声带、置信区间跨零或采样轮次不足；
- **`INVALID`**：环境指纹不匹配（GPU/分辨率/资产/生成产物哈希/槽位拓扑不一致）、热漂移超标、实际工作量严重不等或测量异常。

### 9.4 归档与报告交付节奏
- 落盘目录：`test-results/bench/<YYYYMMDD-HHMMSS>-<device>-<tag>/`（含 `summary.json`、`runs/run-k.json`（三层事件流）、`golden/*.png`）。
- **Phase 1 优先交付**：可信的结构化 JSON、三层事件流与 `tools/bench-compare.cjs` 终端 Markdown 对比表 + diff PNG 导出；
- **Phase 2 增强交付**：自包含 HTML 图文可视化对比报告（原图/候选图/diff 图并排交互查看）。

---

## 10. 正式启用前的 5 项自验证实验（Meta-Validation）

在采集首份正式基线、启动任何内核性能优化之前，本 Benchmark 自身必须先通过以下 5 项反向检验：

| # | 自验证实验 | 必须通过的预期结果 |
| --- | --- | --- |
| 1 | **同版本 A/A 重复测试** | 标定各指标噪声地板；重复跑不频繁误报 `WIN` 或 `REGRESS` |
| 2 | **人为大幅降低排序频率** | 即使 CPU/Worker 耗时下降，排序陈旧度与瞬态护栏必须亮红灯（拒绝判 `WIN`） |
| 3 | **人为限制解码/上传能力** | 即使展示 FPS 不变，工作量守卫必须抓出重复旧帧增加与播放推进不足 |
| 4 | **人为劣化 Shader 输出或删点** | 前景掩码 PSNR / Alpha MAE / 覆盖掩码差必须稳定抓出回归 |
| 5 | **固定工作量执行分辨率扫描** | `gpuRenderPassMs`（及移动端微校准）随像素倍率呈现可解释的单调变化 |

---

## 11. 分阶段实施路线

### Phase 1：P0 核心可信闭环（先做实测量有效性）
1. 扩展 `serve.py`：`/bench-assets/`（全资产 Range/206、size+mtime ETag、资产清单校验）与 `/ar/bench/report`（大容量分片 + PNG）。
2. 内核轻量只读埋点：`ARGaussianRenderer`、`ObjectRenderer`、`ActorPlayer`、`ResidentSequence`（经 `4D-Editing-Results.html` + `build-ar-core.py` 同步）、`PlySequenceController` 及排序 Worker（三层事件流、资源级排序元数据、显存账本与上传吞吐计数）。
3. 构建 `ar/bench/` 双端同源 Harness：模式 A（真实时间 1× + 工作量守卫）+ 模式 B（确定性微基准）、双目生产调用链、离屏 FBO、32-slot GPU Timer Query（A/B/C 分级 + disjoint 区间作废）、逐帧 Blob 加载与受控 `maxSlots`、状态收敛检查点与原始 RGBA 掩码画质比对。
4. 构建 PC CLI (`tools/bench-kernel.cjs`) 与对比裁决工具 (`tools/bench-compare.cjs`)：真 GPU 校验、生成产物哈希校验、冷启动缓存隔离、ABAB 交错配对、A/A 校准与 5 分类 CLI 输出。
5. 跑通 §10 的 **5 项自验证实验** 并产首份可信基线。

### Phase 2：场景补全与可视化增强（P1）
- 补全 `full` 档全场景（共享实例 vs 独立资产扩展、分辨率/占屏比扫描、增量 `addAll`、生命周期验证、混合人物+静态物体、特效检查点）。
- 补齐自包含 `compare-report.html` 图文对比报告与移动真机（手机 / PICO）实测基线归档。

### Phase 3：长期演进（P2）
- 接入 `.gsseq` v3（Anchor-MLP GPU）与桌面查看器；
- 引入 CDP Worker 内存统计与更丰富的真机热态监控。
