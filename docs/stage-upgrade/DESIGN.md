# 4DGS 世界一流舞台造景与 6DoF 入场特效改造 — 总体架构与详细设计（v2 · 交叉审阅合并冻结版）

> **文档状态**：v2 冻结版（已完成 Codex `gpt-6.3-astra` / Codebuddy `kimi-k3.1-pro` / Codebuddy `minimax-m4` 三方源码级交叉审阅并合并全部 P0/P1 修订；审阅留档见 [CROSS-REVIEW.md](CROSS-REVIEW.md)）  
> **日期**：2026-12-14  
> **代码基线**：`4D-Editing-Results`（commit `a1e5a3c`）  
> **参考对标**：`ScreenRecording_2026.12.13-12.18.23.mp4`（PICO TV《女团心动企划》）  
> **目标平台优先级**：**PICO 头显 WebXR（立体双目沉浸）+ 桌面浏览器高精度预览**为 P0 第一优先级；普通手机 AR 端保持轻量化、零新增依赖下载。

---

## 1. 项目愿景与对标超越策略

### 1.1 任务分工与核心目标

另一团队正专注于提升 4DGS 舞蹈模特本体的重建质量；本项目的核心使命是将**可配置 6DoF 入场特效、4 套大师级 3D 舞台造景、实时光影氛围、空间重构式 VR ↔ MR 转场与交互导演系统**打磨到世界一流，确保高质量 4DGS 舞者即插即用，整体体验在视觉质感、遮挡接地真实度、沉浸感与空间交互上全面超越参考视频。

### 1.2 参考视频拆解与降维超越路径

| 环节 | 参考视频（《女团心动企划》）现状 | 本次改造的超越方案 |
| --- | --- | --- |
| **时空隧道入场** (`00:12–00:16`) | 紫靛色星云虫洞 + 光丝，非交互线性过场 | **真 6DoF 立体舒适量子虫洞**：三层贴图流光反旋网格 + 局部高光色散 + GPU Instanced 星轨 + 远/中/近多速分层（不移动/滚转 XR 真实相机，防眩晕，支持 `reduced-motion` 与随时跳过） |
| **开场叙事与标题** (`00:16–00:31`) | 顶部圣光 + 漂浮碎片 + 3D 翻页书/蓝晶花 + 预录虚拟手接卡片 + 粒子标题 | **5 预设 × 3 模式可配置全息开场**：圣光暗场 + 实体铰链 3D 星耀书/晶花 + 可真实手部轻触/响指互动的全息卡片（展示真实演出/素材信息，杜绝假评分）+ **粒子聚散 + SDF/MSDF 稳定字形双层大标题** |
| **舞台造景与光影** (`00:38–01:11`) | 单一黑曜石环形舞台 + 静态循环 LED 屏 + 顶灯 + 篮球主题道具 | **4 套独立艺术语言 Blender 精雕 PBR 舞台**（现代霓虹演唱会、东方镜水浮台、深渊极光圣殿、赛博星轨天文台），每套配独立 Cycles 烘焙 AO/Lightmap 与专属舞台 PMREM；三层节律音频联动 + 舞者三级接地 + 极度克制的舞台边缘反哺光 |
| **VR ↔ MR 切换** (`00:50–00:53`) | 底部悬浮药丸播放条一键硬切 | 保留高颜值**空间伪磨砂玻璃悬浮药丸控制台**（复用并升级现有空间交互路由），将硬切升级为**空间分块蓝图重构波**（从舞者脚底 360° 扩散构筑/退潮消融舞台，同时保留硬切与双手现实撕裂手势） |
| **4DGS 专属联动** | 仅作为不可编程播放器 | **子弹时间同步冻结全舞台灯光与粒子**、**魔术透视镜（X-Ray Splat Lens）在全 VR 舞台开孔透视现实并拆解高斯核**、**响指四段式声光爆发联动舞台脉冲** |

---

## 2. 核心架构：Three.js 共享 WebGL2 混合共渲染引擎

### 2.1 核心选型与模块唯一所有权

**保留自研 WebGL2 4DGS/3DGS 核心解码、排序、GPU MLP 推理与特效链路**（[gaussian-renderer.js](../../ar/gaussian-renderer.js)、[anchor-mlp-gpu.js](../../ar/anchor-mlp-gpu.js)、[ply-sequence-player.js](../../ar/ply-sequence-player.js)、[objects/renderer.js](../../ar/objects/renderer.js)），引入锁定精确版本与 SHA-256 的 **Three.js（如 `r170` 精确固定，拒绝 `r170+` 漂移）** 作为受控的舞台/天空/VFX 渲染后端，与原生渲染器共享同一 `WebGL2RenderingContext`。

为杜绝“双导演 / 双环境 / 双 UI 互相抢输入与状态”，**锁定如下唯一所有权矩阵**：

| 模块 | 唯一职责与边界 | 变更策略 |
| --- | --- | --- |
| `WebXRSessionHost`（[webxr-host.js](../../ar/spatial/webxr-host.js)） | 唯一 XR 会话、rAF、参考空间、`RoomAnchor`、`XRWebGLLayer` framebuffer 与 `environmentBlendMode` 所有者 | 保留；新增只读诊断字段 |
| `XRObjectScene`（[scene.js](../../ar/xr/objects/scene.js)） | **唯一业务、交互互斥、环境状态与演出状态真源** | 保留；吸收 `DirectorTimeline` 与 `ShowClock` 为内部受控组件 |
| `XRObjectRenderer`（[renderer.js](../../ar/xr/objects/renderer.js)） | **唯一逐帧渲染编排入口**，协调原生 Pass 与 `ThreeStageHost` | 保留；扩展受控 Pass 插槽与 `hasOpaqueDepth` 判定 |
| `ThreeStageHost`（新增） | 只管理 Three.js 场景、XR 外部 RenderTarget 桥接、材质/几何/纹理生命周期与 Pass A/C 绘制；**绝不接管 XR 循环或业务状态** | 新增（按需动态 `import()`，默认 `?stage=off` 零加载） |
| `DirectorTimeline` + `ShowClock`（新增） | 纯状态编排与统一主时钟，向 `XRObjectScene` 输出只读每帧快照与一次性事件；不直接改写手势或 HUD 状态 | 新增 |
| `XRVirtualHands`（[virtual-hand.js](../../ar/xr/objects/virtual-hand.js)） | M1–M3 保留原生双 Pass 深度策略与皮肤渲染（继续使用独立小型反射 cubemap，不与 Three PMREM 混用） | 保留 |
| `XRVREnvironmentRenderer`（[vr-environment-renderer.js](../../ar/xr/objects/vr-environment-renderer.js)） | 保留旧全景/程序环境，**与 Three 舞台严格互斥**；切入 Three 舞台时显式释放其 2048 cubemap（~128 MiB）防止显存双驻留 | 保留并加互斥释放 |
| `ObjectRenderer` / `XRPortalRenderer` / `XRLensOverlay` / `XRSnapImpactEffect` | 保留静态 3DGS 物理道具与既有奇观；补齐 `XRSnapImpactEffect` 在 `XRObjectRenderer` 中的正式绘制接入 | 保留 + 补齐接线 |
| `XRStageLighting`（[stage-lighting.js](../../ar/xr/objects/stage-lighting.js)） | 保留状态计算；启用 Three 舞台时由 GPU Instanced 粒子与舞台接地层接管，**彻底替换其逐点 48 次 Draw Call 的旧光尘绘制** | 适配替换 |

---

### 2.2 立体双目渲染管线与受约束分层遮挡契约

#### 2.2.1 逐帧与逐眼执行管线

```mermaid
flowchart TD
    Frame["每帧入口（单次执行，双眼复用）<br/>1. ShowClock.tick() → 统一演出时间 / timeScale / 节拍<br/>2. AudioReactor.update() → FFT 三频调制（不含关键叙事帧）<br/>3. StageManager.update() → 舞台根变换 StageRoot / 材质 Uniform<br/>4. ActorPlayer.prepareFrame() → 排序 + AnchorMlpGpuEngine GPU MLP"]

    Frame --> B0["GL 状态边界 0（必做！）：beforeRender MLP 结束后<br/>显式重置 MRT drawBuffers / viewport / scissor，调用 threeHost.invalidate()"]
    B0 --> Clear["SpatialOverlayRenderer.clear()<br/>唯一清屏权：MR/透视与 X-Ray 场景清透明黑 (0,0,0,0)；纯 VR 清不透明黑 (0,0,0,1)<br/>Three.js 永久 autoClear = false, scene.background = null"]

    Clear --> EyeLoop["逐眼循环（Left Eye / Right Eye / Desktop Mono）"]

    subgraph PassA["Pass A · Three.js 前置层（写入硬件 Depth Buffer）"]
        L0["Layer 0 · 天空与不透明建筑<br/>无深度写入天空层 / 虫洞不透明层 / PBR 舞台 .glb / 不透明曲面 LED / 道具<br/>depthTest=true, depthWrite=true"]
        L1["Layer 1 · 舞者后方透明层与接地<br/>舞者脚底接触阴影 / 地面反射光池 / 位于舞者后方的高覆盖体积光锥与远景粒子<br/>depthTest=true, depthWrite=false, polygonOffset"]
        L0 --> L1
    end

    EyeLoop --> BindA["threeHost.bindExternalTarget(framebuffer, view)<br/>先 resetState() → 再绑定非拥有型 xrRT + viewport + scissorTest=true"]
    BindA --> L0
    L1 --> LensPunch["Lens Punch Pass（仅透视支持且 X-Ray 开启时）<br/>按逐眼 view-space uLens 清除镜片内舞台颜色/Alpha(0,0,0,0) 与对应遮挡深度"]
    LensPunch --> NativeHands["原生不透明层：XRVirtualHands + XRConsoleRenderer<br/>更新 hasOpaqueDepth = hasStageOpaque || hands || consoles"]

    NativeHands --> B1["GL 状态边界 1（Three → Native）：<br/>显式绑定 XR framebuffer + viewport + scissor；原生入口自行声明全部 GL 状态"]

    subgraph PassB["Pass B · 自研 WebGL2 4DGS / 3DGS 内核"]
        Splat["4DGS 舞者 + 静态 3DGS 物理道具（保留 drawLayers 排序）<br/>按运行档位走 XR Direct 或 XR Float（深度 blit 预检）<br/>读取 hasOpaqueDepth 决定 DEPTH_TEST（depthWrite=false）<br/>接收扩展 uStageLight 局部坐标追光与克制轮廓色"]
        Proxy["可选深度代理（M1 验证后开启）：<br/>基于 sampledGeometry 低面数代理仅写深度 colorMask(false), depthMask(true)"]
        Splat --> Proxy
    end

    B1 --> Splat
    Proxy --> B2["GL 状态边界 2（Native → Three）：<br/>① threeRenderer.resetState()（先清缓存！）<br/>② 再重新绑定 xrRT（framebuffer）+ viewport + scissorTest=true"]

    subgraph PassC["Pass C · Three.js 后置前景特效与空间 UI"]
        L2["Layer 2 · 前景受控 VFX<br/>前景稀疏掠过粒子 / 虫洞前景星轨 / 蓝图波发光前沿环 / 3D 全息书与粒子标题<br/>所有 Additive 统一 Alpha 保持混合，并遵守同一 uLens 遮罩"]
        L3["Layer 3 · 空间 UI 网格（如药丸条）"]
        L2 --> L3
    end

    B2 --> L2
    L3 --> B3["GL 状态边界 3（Three → 原生 Overlay/HUD）：<br/>显式恢复 framebuffer/viewport/scissor/VAO/Blend/Unpack，再画射线、镜框与原有 HUD"]
```

#### 2.2.2 受约束的分层遮挡能力矩阵（取代原“彻底解决”表述）

由于 4DGS 全程关闭深度写入（`depthMask(false)`，否则会在发丝/裙摆边缘产生硬切），必须明确工程上真正可验证的遮挡边界：

| 遮挡关系 | 支持状态 | 实现与资产约束 |
| --- | --- | --- |
| 不透明舞台建筑/阶梯/立柱 遮挡 4DGS 舞者 | **支持** | 依赖 `hasOpaqueDepth = true` 及 Direct/Float 深度路径验证通过 |
| 原生虚拟手 / 控制台 遮挡 4DGS 舞者 | **支持** | 保留原有深度预通道策略 |
| 位于舞者**后方**的体积光锥 / 背景激光 / 水面 / 玻璃 被舞者遮挡 | **支持** | **强制划入 Pass A（Layer 1，舞者之前绘制）**，彻底消除光锥糊脸穿帮 |
| 位于舞者**前方**的稀疏前景粒子 / 悬浮 UI 遮挡舞者 | **支持** | 划入 Pass C（Layer 2/3）；资产设计禁止大面积半透明平面横切舞者活动区 |
| 舞者 遮挡 绕行至身后的前景粒子 / 交互物体 | **增强档支持** | 依赖 M1 实测验证的 `sampledGeometry` 低面数深度代理（或低模躯干代理），P0 默认通过 VFX 区域约束规避 |
| 任意透明玻璃/水幕与 4DGS 复杂交叉穿插 | **不支持通用像素级排序** | 明确列为美术与关卡布局硬红线，禁止设计横穿舞者身体的透明墙 |

---

### 2.3 必须锁死的 8 项底层 WebGL2 / WebXR 图形契约

#### 契约 1：XR 外部渲染目标接入（修复原 `setRenderTarget(null)` 致命错误）
- **桌面预览路径**（目标为普通 canvas）：可使用 `setRenderTarget(null)` 或桌面自有 HDR FBO，允许独立管理 `pixelRatio`（上限 2.0 且像素总数封顶 ≤ 500 万像素，防止 4K×2x 爆显存）。
- **WebXR 路径**（目标为外部 `XRWebGLLayer.framebuffer`）：**严禁直接依赖 `setRenderTarget(null)`**。`ThreeStageHost` 必须维护一个非拥有型外部目标适配器（复用 Three r170 `WebXRManager` 机制）：
  ```js
  // 非拥有型 XR RenderTarget：不创建/不销毁 XR 底层附件，仅承接每帧借用的 framebuffer
  const xrRT = new THREE.WebGLRenderTarget(fbWidth, fbHeight, { depthBuffer: false });
  xrRT.isXRRenderTarget = true; // 关键：驱动 Three 正确处理输出色彩空间与缓存键
  renderer.setRenderTargetFramebuffer(xrRT, framebuffer);
  renderer.setPixelRatio(1);    // XR viewport 已为物理像素，禁止二次缩放
  renderer.autoClear = false;
  xrRT.viewport.set(v.x, v.y, v.width, v.height);
  xrRT.scissor.set(v.x, v.y, v.width, v.height);
  xrRT.scissorTest = true;
  renderer.setRenderTarget(xrRT);
  ```
- **严禁**在 XR 模式下调用 `renderer.setSize()` 改 canvas 尺寸，**严禁**跨帧/跨 `await` 持有 `XRWebGLLayer.framebuffer`，**严禁**对 `xrRT` 调用会销毁外部 framebuffer 的普通释放操作。

#### 契约 2：4DGS 三档渲染与深度路径（修复浮点累积 FBO 与 `renderOpaque` 盲区）
- **修复 `target.depthTest` 盲区**：`XRObjectRenderer` 中传给原生 4DGS 的 `depthTest` 必须由 `hasOpaqueDepth = hasStageOpaque || consoles || hands` 决定，杜绝“放下手就穿墙”。
- **显式定义三条 4DGS 渲染路径**（并在 M0.5 双目实测对比低 Alpha 精度与帧耗后定档）：
  1. **XR Direct（PICO 性能优先候选）**：原生高斯直接对 XR framebuffer 深度测试并混合，零额外 RGBA16F FBO 与深度 blit。
  2. **XR Float（PICO 高画质候选）**：走 `gaussian-renderer.js` 现有 RGBA16F 浮点累积 + 深度 blit，但须满足：
     - **XR 层强制禁止开启 MSAA（`antialias: false`）**，避免多重采样深度 `blitFramebuffer` 触发 `INVALID_OPERATION`；
     - 初始化/目标尺寸变化时**一次性**探测深度 blit 支持度（禁止逐眼循环 `gl.getError()` 探测或吞掉 Three 的错误），写入 `diagnosticsSnapshot()`；
     - 修复单 Actor 累积缓冲因左右眼宽高略异（如 `test-xr-check-ui.cjs` 的 500px vs 524px）而每眼销毁重建的隐患（按双眼最大宽高分配并配合 viewport 采样）。
  3. **Desktop Owned HDR（桌面高精度）**：应用自有颜色+深度+后处理目标，可控 MSAA/FXAA 与统一 Resolve。

#### 契约 3：双向 WebGL2 状态隔离与 4 条强制边界
- **严格执行顺序**：进入 Three.js 前，**必须先调 `threeRenderer.resetState()`（它会把 FBO 绑回 `null` 并清空缓存），然后再绑定 `xrRT`（真实 XR framebuffer）并设置 `viewport` / `scissor` / `scissorTest = true`**；绝不可颠倒顺序！
- **4 条强制隔离边界**：① `beforeRender` 的 GPU MLP 计算之后；② Pass A → 原生 4DGS；③ 原生 4DGS → Pass C；④ Pass C → 原生 HUD/Overlay。
- **补齐 `resetState()` 不管的状态**：所有纹理上传入口（含修复 [webgl-scene.js:37,41](../../ar/spatial/webgl-scene.js)）统一调用共用 `resetUnpackState(gl)`（解绑 `PIXEL_UNPACK_BUFFER` / `PIXEL_PACK_BUFFER`，重置 `UNPACK_ALIGNMENT / FLIP_Y / PREMULTIPLY_ALPHA / ROW_LENGTH / SKIP_ROWS / SKIP_PIXELS / IMAGE_HEIGHT / SKIP_IMAGES / COLORSPACE_CONVERSION`）；原生入口显式重置 `bindSampler(slot, null)`、`RASTERIZER_DISCARD = false`、`colorMask`、`depthMask`、`depthFunc`、`depthRange(0,1)`、`blendEquationSeparate`、`blendFuncSeparate` 与 `drawBuffers`。
- **生产零同步查询**：生产帧严禁逐帧 `getParameter()` / `getError()`；通过调试态 **30 槽位 GL 状态污染 Canary 测试**在自动化测试中拦截一切状态漂移。

#### 契约 4：统一色彩空间与防暗场色带（双轨解耦）
- **PICO 直出校准轨（默认）**：
  - 保留 4DGS 既有精准显示域基准画面，不对已合成舞者做二次 ToneMapping；
  - Three.js 舞台在 `XR` 直出模式下设为 `toneMapping = THREE.NoToneMapping`、`outputColorSpace = THREE.SRGBColorSpace`，高光压缩在材质着色器末端用平滑软截断（类似 [virtual-hand.js:91-94](../../ar/xr/objects/virtual-hand.js) 的 `softHighlight`）并与 4DGS 灰阶/肤色卡做统一曝光与黑位标定；
  - **所有暗场大渐变材质（天空、舞台地板、体积雾、LED 背景）强制加入 IGN / Blue-Noise 抖动**，彻底消除 8-bit 帧缓冲的色带（Banding）廉价感。
- **桌面高精度 HDR 轨**：
  - 桌面预览采用应用自有 `RGBA16F` 线性 HDR 目标，Three 舞台在线性 HDR 空间渲染 → 软膝（Soft-Knee）选择性 Emissive Bloom → 统一 AgX/ACES ToneMapping + sRGB + 抖动；若 4DGS 接入统一 HDR 合成，须通过标定 `uDecodeSrgb` 开关显式验证肤色无灰雾/偏色。

#### 契约 5：MR 透视 Alpha、X-Ray 挖孔与旧原生 Additive 修正
- **按 `session.environmentBlendMode` 分支**：`alpha-blend` 走完整透视 Alpha 契约；`opaque`（纯 VR）禁透视挖孔、只保留高斯核解构；`additive` 走独立暗色叠加降级路径。
- **透视会话统一透明黑清屏 + Lens Punch Pass**：在支持透视的会话中，清屏始终为 `(0, 0, 0, 0)`；Pass A 绘制完舞台后，若 X-Ray 透视镜开启，执行一次 **Lens Punch Pass**（复用与 4DGS 完全相同的逐眼 view-space `uLens` 坐标/法线/半径），在镜片圆内将舞台目标色与 Alpha 置为 `(0, 0, 0, 0)` 并清除镜内舞台深度（同时明确：天空、舞台建筑、LED、水面被挖孔；4DGS 舞者保留高斯核拆解形态；虚拟手、镜框、UI 不被挖孔）。
- **全仓库统一 Additive Alpha 保持规则**：
  - 所有 Three.js 体积光/粒子/激光以及**修复现有 4 处旧原生代码**（[stage-lighting.js:148,164](../../ar/xr/objects/stage-lighting.js)、[xray-lens.js:250](../../ar/xr/objects/xray-lens.js)、[console-renderer.js:410](../../ar/xr/objects/console-renderer.js)、[reality-rip-effect.js:116](../../ar/xr/objects/reality-rip-effect.js)）统一采用独立 Alpha 混合 `blendSrc: SrcAlpha, blendDst: One, blendSrcAlpha: Zero, blendDstAlpha: One`（并区分预乘与非预乘 RGB），确保发光层绝不在 MR 真实世界上压出黑块，也不在 VR 舞台上烧穿露出真实房间。

#### 契约 6：深度范围与防 Z-Fighting（放弃盲目拉到 220 m）
- 保持近场舞台建筑与道具在 **30–60 m** 合理半径内，**不盲目把 `depthFar` 拉到 220 m**（避免 24-bit/16-bit 深度缓冲远端精度暴跌与影响 4DGS Jacobian 裁剪）。
- 星空、北极光、巨月、远景巨构全部放入 **关闭深度写入（`depthWrite = false`）的天空/远景层**，用视差与尺度线索营造无限宏大感；地面贴花统一配 `polygonOffset` 或 ≥ 8 mm 抬升防止 Z-fighting。
- 同步 Three.js 相机时，关闭 `camera.matrixAutoUpdate` 与 `camera.matrixWorldAutoUpdate`，同时直接写入 `view.matrix`（`matrixWorld`）、`view.viewMatrix`（`matrixWorldInverse`）、`view.projection`（`projectionMatrix`）及 `projectionMatrixInverse`，严禁改写 XR 非对称投影。

#### 契约 7：无常驻 `discard` 的空间重构转场（保护 Adreno Early-Z/LRZ）
- **硬性禁令**：**常驻稳态 PBR 舞台材质严禁包含 `discard`！**
- **主方案（空间分块 Chunk 变体）**：Blender 导出阶段将每套舞台按同心环带拆分为 5–7 个逻辑分区（中心台、内环台阶、中环道具、曲面幕墙、顶架灯阵、远景架构）。MR ↔ VR 蓝图重构波过渡期间：
  - 波前尚未抵达的区块：**整组不提交（`visible = false`）**；
  - 波前正在穿过的 1–2 个区块：临时切换带空间裁剪的蓝图过渡材质（独立 `customProgramCacheKey`）+ 独立发光扫描前沿环；
  - 波前已经越过的区块：**立即切回零 `discard` 的稳态 PBR 材质**；天空采用独立方向性渐显。
- **M0.5 顺带探针**：在 PICO 真机实测 `XRWebGLLayer({ stencil: true })` 的兼容性与带宽代价；若零负面影响，可在后续用 Stencil 掩码进一步增强波前边缘与 X-Ray 挖孔，但主架构不强依赖 Stencil。
- **有效预热**：着色器 `compileAsync` 必须在**绑定真实 `isXRRenderTarget` 之后**执行（确保 program cache key 命中），并设 `renderer.debug.checkShaderErrors = false` 避免首帧同步编译卡顿。

#### 契约 8：唯一主时钟 `ShowClock`、锚点根 `StageRoot` 与 Context Lost 生命周期
- **统一主时钟 `ShowClock`**：
  - 修复 `ShowAudio.unlock()` 必须真正等待 `AudioContext.resume()` 并以 `state === 'running'` 为就绪判据（不得在 `requestSession` 前阻塞用户手势激活）；
  - 音轨播放时以 `AudioContext.currentTime` 为唯一主时钟，利用 `getOutputTimestamp()` 对齐 XR `frame.displayTimeSeconds`（`predictedDisplayTime`），并为 `ActorPlayer` 新增 `setExternalClock(t)` 与超 1 帧自动 `seek()` 抗漂移；无音轨或静音时自动使用确定性 BPM 时钟包络；
  - **关键叙事落点（亮台、静默、爆裂）一律由时间轴精确事件驱动，WebAudio FFT（`fftSize=4096` + 谱通量 Onset）仅负责视觉幅度调制**；
  - 子弹时间 `timeScale = 0` 同步冻结演员、灯光扫射、LED 波纹与舞台粒子；页面 `hidden` / 会话中断时暂停时间轴，恢复后禁止追帧快进。
- **动态舞台根变换 `StageRoot`（适配 `RoomAnchor`）**：
  - 舞台局部原点位于舞者脚底 `(0, 0, 0)`，但**绝不**直接当作 XR 世界原点，而是每帧由当前参考空间（已包含 `RoomAnchor.offset`，绝不二次叠加！）中的锚定 `stageCenter + floorY + yaw` 推导为 `StageRoot` 矩阵；
  - 舞台根不跟随掌上模式（15 cm 缩小）、巨人缩放或念力抓取乱跑，仅随显式重新标定/重新布置更新；
  - **修正观众默认机位几何冲突**：旗舰舞台半径 3.2 m 时，桌面/默认观众站位设于舞台前沿外侧（如 `z = 4.2 m`）或专门设计的观演席，避免默认站在台面内部；
  - 参考空间 `reset` 或 `spaceId` 变更时立刻失效并重置舞台状态。
- **Context Lost 全销毁重建**：严格服从 [webxr-host.js:14-57](../../ar/spatial/webxr-host.js) 既有策略——上下文丢失即终止会话、取消导演、中止所有 Loader/Worker/转码任务、先 `threeRenderer.dispose()` 再释放 GL 上下文并旋转 Canvas；所有异步加载/KTX2 转码回调必须携带 `sessionSerial` 代次校验，过期结果禁止写入新 GL；绝不跨会话缓存 GPU 资源。

---

## 3. 桌面高精度预览与看片调试台（P0 · 前置交付）

为彻底消除“每次调材质/灯光都要导出→拷机→戴头显看”的低效循环，**桌面高精度预览在 M1 即完整落地，与 WebXR 共享同一 `ThreeStageHost` + `XRObjectRenderer` + `ActorPlayer`**（通过扩展现有单目宿主架构，只区分 `target = canvas/HDR-FBO` 与 `target = xrRT`，不另造第三套渲染链路）：

- **高分屏与可控后处理**：支持最高 2.0× DPR（总像素封顶 ≤ 5MP）、线性 HDR 软膝选择性 Bloom、FXAA/MSAA 桌面抗锯齿。
- **多机位摄影与构图验收**：自由轨道（Orbit）、1.6m 观众第一人称（Stage Front）、预设电影运镜（Cinematic Dolly），并内置 **5 组固定验收机位**（正面全身、侧面接地、低机位仰拍、近景材质细节、绕行检查）。
- **导演热键与实时账本 HUD（`H` 键一键净屏录屏）**：`1–4` 切舞台、`M` 触发 VR↔MR 模拟房间蓝图重构、`I` 重播入场预设、`Space` 播停、`B` 子弹时间、`X` 魔术透视镜、`S` 响指爆发；HUD 分栏展示 **FPS / P95 帧时、Three Draw Calls（`info.autoReset = false` 按整帧汇总）、4DGS 排序与 MLP CPU 提交耗时、应用追踪 GPU 分配账本估算（非宣称硬件总显存）**。

---

## 4. 可配置入场特效系统（5 预设 × 3 模式全量交付）

### 4.1 独立命名空间与兼容契约

现有 `test-xr-objects-ui.cjs:476` 断言原有高斯资产入场特效数量恰好为 8；且 `scene-preset.js:31-34` 显式白名单 `transition ∈ {'rift', 'portal'}`。因此：
- **演出开场预设（`intro.preset`）**与原有单资产入场着色器特效（`effects.entrance`）使用**完全独立的配置命名空间**；
- 房间持久化预设升级至 **`schemaVersion: 3`**，提供向前兼容迁移函数（自动兼容旧版 v1 练习预设与 v2 房间预设，绝不打爆已有存档）；
- 舞台目录使用独立的 `ar/content/stages/catalog.json`，不改动现有 `ar/content/environments/catalog.json` 的 4 项基线断言。

### 4.2 五种可配置入场预设与三种交互模式

| 预设 ID | 名称 | 默认时长 | 核心编排与防眩晕/质感升级 |
| --- | --- | --- | --- |
| `wormhole-full` | **完整三幕星穹大片**（默认） | ~14.0 s | ① 6DoF 贴图流光虫洞（3 层平铺噪声 UV 滚动 + 顶点扭曲，零全屏 FBM；仅隧道运动不移 XR 相机）→ ② 圣光穹顶 + 实体铰链 3D 星耀书/切面晶花/全息信息卡 → ③ 粒子聚散 + SDF 稳定字形双层大标题 → 0.35s 静默风铃 + 声爆亮台 |
| `wormhole-express` | **极速虫洞跃迁** | ~4.5 s | 星尘吸积 → 舒适高速虫洞跃迁 → 声爆亮台 |
| `holo-totem` | **圣光全息圣物开场** | ~8.5 s | 跳过虫洞，直入圣光暗场 + 3D 星耀书/交互卡片 + 双层大标题 → 亮台 |
| `stage-materialize` | **现实空间原地建台** | ~3.2 s | 真实 MR 房间起手 → 舞者脚底爆发空间分块蓝图波，逐层构筑整个 3D 舞台 |
| `instant` | **零过场直入** | 0.5 s | 极短淡入直入舞台，便于高频调试与对比 |

- **交互模式**：`auto`（影院全自动）、`hybrid`（默认：自动推进 + 允许手触卡片/响指提前爆裂，带一键跳过与 `reduced-motion` 低运动选项）、`interactive`（关键节点等待真实手势或导演遥控触发）。
- **默认拟定品牌视觉（JSON 随时可调）**：
  - 主标题：`星穹幻境` · 副标题：`LUMINA 4D STAGE`
  - **双层清晰可读标题架构**：聚散与边缘扫光由 GPU 粒子完成，稳定停留阶段平滑淡入 **MSDF/SDF 清晰字形**，彻底杜绝 4000 粒子在头显中笔画断裂和双目闪烁；项目本地内嵌合法授权中文字体子集 **WOFF2**（加载期一次性完成采样缓存，等待 `document.fonts.ready`，杜绝 PICO 缺中文字体出豆腐块）。
  - **全息卡片内容**：展示真实演出章节、当前舞台名、舞者名称与实测高斯点数/帧率，移除任何虚拟营销评分雷达图。

---

## 5. 四套大师级 3D 舞台造景（全量交付 · 拒绝同质换色）

每套舞台拥有**完全独立的视觉故事、明暗构图比例、负空间留白、专属 Cycles 烘焙 AO/Lightmap 与专属舞台 PMREM 反射环境**（绝不 4 套共用一张 studio HDR），并先将 **旗舰舞台 1 做到最终画质闭环** 后，再按同等工艺标准批量交付其余 3 套：

1. **`prism-nova` · 星穹棱镜竞技场（旗舰首发）**：
   - 视觉语言：**真实工业结构 + 分区明暗 + 擦边金属高光 + 舞者正后方暗部留白（让 4DGS 舞者始终为绝对 C 位，绝不被高饱和 LED 抢镜）**。
   - 三层带机械接缝与倒角的高光黑曜石阶梯圆台、270° 环绕 12 块不透明暗玻璃态音频响应 LED 巨幕、居中低速双环全息星门、顶部双圈工业桁架 + 12 组精细灯具（**仅 2–4 盏真实动态光，其余用自发光 + 视线-有限圆锥求交解析体积光锥**，杜绝透明塑料漏斗感）、两侧 3D 乐句级频谱光柱。
2. **`celestial-pavilion` · 天宫镜水·流金浮台（国风王牌）**：
   - 视觉语言：**大面积深墨负空间 + 冷清月光主导 + 克制局部鎏金 + 低频断裂水面微澜**（杜绝高饱和金色堆砌与塑料蓝玻璃）。
   - 悬浮雕花玉石暗金圆台、无边镜水池（随节拍荡开克制金色水波光环）、6 座极简暗金飞檐立柱与 8 盏缓动琉璃灯、夜空暖金满月与水墨云雾、GPU Instanced 慢速流金花瓣。
3. **`abyssal-aurora` · 深渊极光圣殿（暗黑奇观）**：
   - 视觉语言：**大块暗面尺度巨构 + 单一强烈逆光主方向 + 缓慢呼吸极光天幕**。
   - 切割多边形黑曜石主台（精密微光星图刻线）、16 座低频微幅起伏的悬浮巨石棱柱、强戏剧逆光垂直体积光柱，赋予舞者极致电影剪影张力。
4. **`cyber-observatory` · 赛博星轨天文台（硬核科幻）**：
   - 视觉语言：**精密机械关节 + 差速轨道运动 + 真实结构厚度与远近速度差**（拒绝匀速圆环廉价屏保感）。
   - 精密蚀刻星图圆盘主台、3 层斜交带机械细节的金属浑天仪巨环、远景量子太空电梯光柱与轨道光带。

### 通用舞台 × 4DGS 深度融合标准（4 套共享）
- **三级舞者接地（优先级高于堆粒子）**：① 身体整体软接触阴影；② 具备脚部标定数据时叠加左右脚动态收紧接触影（无数据时保守退回整体软影，杜绝乱飘黑斑）；③ 粗糙地面反射光池与足部局部低频色彩反光（PICO 绝不重画全套镜像 4DGS）。
- **扩展现有 `uStageLight` 接口**：在 [gaussian-effects.js:144-177](../../ar/gaussian-effects.js) 已有基础上，新增经 `basisᵀ · dirWorld` 变换到资产局部坐标的主光方向/双色/受限强度 uniform；**严控边缘光强度与低位反光，绝不让舞者随 FFT 整人变色成塑料人**。
- **三层音频节律**：建筑稳态缓动 → LED 与追光按乐句编排 → 局部亮点仅跟关键打击点，保留静止、呼吸与高潮对比。

---

## 6. 外部高质量 4DGS 舞者接入契约 & Blender 自动化管线

### 6.1 外部 4DGS 舞者素材正式接入契约

复用并扩展现有 [actor.js:15-20](../../ar/actor.js) 与 [package-ar.py:21-41](../../tools/package-ar.py) 标定体系，另一团队交付的新舞者素材需满足：
- **空间与标定**：米制单位、右手系 Y-up、正交 `sourceRight / sourceUp / sourceFront`、`pivot` 对齐脚底基准、`referenceHeight`（真实身高，不再硬编码 1.65 m）、`groundingTime`（避免首帧恰好跳跃/单脚抬起导致接地偏移）及全序列运动包围盒；
- **接地与动作**：可选提供脚部接触轨迹/置信度及 `sampledGeometry`（供灰烬、扩散及未来深度代理复用）；
- **色彩与时间**：声明输入传递函数（sRGB/Linear）、曝光参考、固定帧率/循环区间与音轨偏移；
- **资源上限**：声明峰值 Anchor 数、有效 Splat 数、`.gsseq` 编解码版本、所需槽位显存与 SHA-256（若需网络化播放 `.gsseq`，同步扩展远程序列数据源与分段 Range 支持）。

### 6.2 本地开源工具链与资产优化规范

| 工具 | 职责与防翻车铁律 |
| --- | --- |
| **Blender 4.x LTS** | 通过可复现 `tools/stages/build_*.py` 构建精致工业结构（结构接缝、倒角、面板厚度、灯槽）；**Windows 无头 `-b` 模式下使用 Cycles CPU 烘焙第二套 UV（`uv1`）的 AO / Lightmap 与多机位自检图**（不用不稳定的无头 EEVEE）；生成每套舞台专属轻量 PMREM 环境贴图 |
| **glTF-Transform CLI** | 网格合批、材质去重、`EXT_mesh_gpu_instancing`、**单一使用 Meshopt 几何压缩**（不背 Draco 双解码器，省去额外 WASM 与 Worker） |
| **纹理压缩策略（KTX2 / ASTC）** | 明确 KTX2 属于**运行时 Worker/WASM 转码**而非零开销硬件直解：PICO 限 **1 个转码 Worker** 且纳入统一上传帧预算调度（不与 4DGS 首帧解码抢帧）；法线/高细节用 UASTC、颜色图按需 ETC1S，区分 sRGB 与 Linear；按实际转码后目标格式（ASTC/ETC2/BC7）含 1.33× mipmap 计入显存账本 |
| **FFmpeg** | 占位音频/音效标准化转码（`.ogg`/`.mp3`）与桌面/真机对比录屏合成 |
| **离线依赖打包脚本 `tools/vendor-three.py`** | 锁定 Three.js 精确版本号与 SHA-256，**离线将 `examples/jsm` 内的裸 `'three'` 说明符改写为相对路径**（彻底消除运行时 `importmap` 与 CSP/Worker 兼容风险），保留 MIT License 与 NOTICE |

### 6.3 静态发布与服务补齐清单

- [serve.py](../../serve.py)：MIME 白名单新增 `.ktx2`（`image/ktx2`）、`.hdr`（`application/octet-stream`）、`.mjs`（`text/javascript; charset=utf-8`）、`.woff2`（`font/woff2`）、`.mp3`、`.ogg`、`.wav`；同步扩充 `tools/test-serve.py`。
- [tools/package-ar.py](../../tools/package-ar.py)：新增 `validate_three()` 与 `validate_stages()`，校验所有 `.glb` / 纹理 / 解码器 WASM / 字体 / 音频的相对路径、字节数、SHA-256 与 License；`tools/test-ar-release.cjs` 新增打包产物下 `/ar/xr/` 与 `/4dgs/xr/` 真机/离线路由回归（断言零 CDN 请求、普通手机 AR 不下载 Three 与舞台）。

---

## 7. 全链路性能预算、显存账本与分级降级守卫

### 7.1 分设备与核心瓶颈轴预算（Overdraw / RT / Pass / 全链路显存）

PICO 4 Ultra（Adreno 740）与低一档设备（Adreno 650）分设双档 Profile（复用 `isConstrainedXrDevice()` 思路）。**首要目标为锁定 72 FPS（13.89 ms/帧）硬门槛，90 FPS（11.11 ms/帧）作为实测后的提升目标**；舞台可用预算由公式动态约束：

```text
舞台可用 GPU 预算 = 目标帧时间 - 实测 4DGS/MLP/排序 GPU 时间 - 原生手部/UI 开销 - Compositor 安全余量
```

| 预算维度 | PICO 4 Ultra 基础档（起测值，M0 锁定） | 桌面高精度档 |
| --- | --- | --- |
| **片元与 Pass 瓶颈轴（核心）** | 不透明 Overdraw ≤ 2.5× · 混合层 ≤ 1.5× · 每眼 RT 切换 ≤ 3 · 全屏 Pass ≤ 3 | 放宽（支持 1/4 线性宽×高 = 1/16 像素软膝 Bloom） |
| **几何与提交护栏（次要）** | 可见舞台 35k–55k tris/眼（上限 90k）· Three 提交 18–28 draws/眼（上限 45） | 同资产，draws ≤ 80 |
| **光照与高级材质禁区** | 真实动态光 ≤ 2–4 盏；**禁用实时 ShadowMap、`transmission`、`clearcoat`、`iridescence`、平面真镜像**；高覆盖体积光锥 3–4 组（其余灯具用灯芯+解析光斑） | 允许选择性 Bloom 与高清环境反射 |
| **全链路 GPU 显存账本** | 统一计入：4DGS 槽位 + `.gsseq v3` MLP（约 120 MiB 级）+ RGBA16F 累积与深度（~24 MiB）+ XR 层 + 舞台纹理（起测 16–24 MiB，上限 35 MiB，含 1.33× mips）+ PMREM + 几何。**切入 Three 舞台时强制先释旧 2048 cubemap（~128 MiB）！** | 显存充裕，同样执行 0 泄漏回收 |
| **舞台切换策略** | 明确采用**安全切换**（暗场/蓝图波遮蔽 → 释放旧舞台 Geometry/Material/Texture/PMREM/Worker 缓存 → 上传新舞台 → 预热 → 淡入），记录切换峰值显存，不强求双套舞台常驻 | 支持安全切换或显存允许时的热切换 |

### 7.2 迟滞自适应降级守卫（由真实帧时与 GPU Timer 驱动）

- 优先使用 `EXT_disjoint_timer_query_webgl2`（延迟读取并丢弃 disjoint 样本）+ XR `record.callbackHz` 与 P95/P99 帧间隔，**避免冷启动/首次预热误触发**；
- 采用**短窗口快速降级、降级后 5–10 秒稳定期、长窗口迟滞恢复**（热降频下不自动回升）；
- 降级顺序按实际带宽开销从大到小：① 关实验性后处理 Bloom → ② 按屏幕覆盖率缩减体积光锥 → ③ 缩减空气粒子与星轨屏幕覆盖 → ④ 关闭足部反射代理（保留基础接触阴影）。

---

## 8. 重构后的里程碑、Go/No-Go 闸门与量化验收标准

采纳三方一致工期修正（由原 19–25 天调整为现实的 **45–65 工程师日**），**将所有致命图形风险前移至 `M0.5` 闸门，并遵循“先桌面看片台 + 单旗舰闭环，再全量铺开其余 3 套舞台与 5 套入场”原则**：

```mermaid
flowchart LR
    M0["M0 · 3–5 天<br/>工具链 + 发布补齐<br/>+ 真机 4DGS 基线"] --> M05["M0.5 · 3–5 天<br/>【Go/No-Go 闸门】<br/>双目灰盒风险探针"]
    M05 -->|"全部 P0 图形契约通过"| M1["M1 · 7–10 天<br/>混合底座 + ShowClock<br/>+ 桌面高精度看片台"]
    M1 --> M2["M2 · 10–14 天<br/>旗舰垂直切片<br/>Prism Nova 闭环验收"]
    M2 --> M3["M3 · 8–12 天<br/>5 套可配置入场<br/>× 3 交互模式 + 音效"]
    M3 --> M4["M4 · 15–20 天<br/>其余 3 套独立舞台<br/>国风 / 圣殿 / 天文台"]
    M4 --> M5["M5 · 5–8 天<br/>4DGS 奇观联效<br/>+ 真机耐久与发布"]
```

### 8.1 关键闸门退出标准（量化、可复现）

| 阶段 | 硬性退出标准 |
| --- | --- |
| **M0 工具链与基线** | Blender / glTF-Transform / FFmpeg 就绪；`serve.py` 新 MIME + `vendor-three.py` + `package-ar.py` 校验通过；在 PICO 实测并记录无舞台 4DGS（含 v3 Anchor）P50/P95/P99 帧时与显存账本基线 |
| **M0.5 最小灰盒风险探针（Go/No-Go）** | 搭建专用灰盒（挡半身不透明墙 + 舞台地板 + 虚拟手 + 粒子 + 透明玻璃 + 亮暗色卡 + X-Ray 镜片 + 真实 v3 舞者），在 PICO 真机验证：① 双眼 `xrRT` 无串眼/无错 FBO；② Direct 与 Float 两条深度遮挡路径（有手/无手/左右眼异宽）均正确；③ 30 槽位 GL 状态 Canary 零漂移且 `gl.getError()===0`；④ MR 透视与 Lens Punch Alpha 正确无黑块；⑤ 72 FPS 达标。**任一项不过即暂停后续舞台制作** |
| **M1 混合底座 + 桌面看片台** | 完整 `ThreeStageHost`、`ShowClock`、`StageRoot`、预设 v3 迁移、`XRSnapImpactEffect` 接线、Context Lost 全回收、桌面高精度 5 机位看片台；**既有 56 个测试在默认 `?stage=off` 下零回归**；M1 实测决定是否启用 `sampledGeometry` 深度代理 |
| **M2 旗舰垂直切片 (`prism-nova`)** | 完整完成 1 套旗舰舞台（Blender + Cycles AO/Lightmap + 专属 IBL + 音频联动 LED/解析光锥 + 三级接地 + 空间分块蓝图波 + 空间药丸 UI）；在桌面 5 机位与 PICO 真机均达到 72 FPS P95 ≤ 13.9 ms 与视觉审批通过 |
| **M3 可配置入场全家桶** | 5 预设 × 3 模式（15 组合）全部打通；6DoF 虫洞无眩晕、3D 星耀书/真实信息卡片可互动、双层 SDF/粒子中文字体无豆腐块、JSON 改标题即刻生效、正常播放关键声画落点偏差 ≤ 40 ms |
| **M4 其余 3 套大师舞台** | `celestial-pavilion`、`abyssal-aurora`、`cyber-observatory` 逐套完成概念稿→Blender 烘焙→桌面看片→PICO 真机帧时与显存账本验收 |
| **M5 联效、耐久与静态发布** | 子弹时间同步冻全舞台、X-Ray 联效、自适应迟滞降级全部通过；新增自动化回归套件（`test-three-hybrid.cjs` 状态污染与双眼像素测试、`test-stage-switch.cjs`、`test-intro-presets.cjs`、`test-ar-release.cjs` `/ar/xr/` 路由）；PICO 真机连续 20 轮演出 + 反复切台 + 30 分钟热稳定运行无崩溃、显存曲线进入稳定平台期 |
