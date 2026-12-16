# PROJECT LUMINA 2.0：《活体剧场与空间交响》次世代影视演出与空间交互系统 — 总体架构与详细工程设计（v1 · 交叉评审初稿）

> **文档状态**：v1 详尽工程设计初稿（待提交 Codex `gpt-6.3-astra`、Codebuddy `kimi-k3.1-pro`、Codebuddy `minimax-m4` 进行三方独立源码级交叉评审）  
> **日期**：2026-12-15  
> **代码基线**：`D:\Projects\i3DV\4D-Editing-Results`（commit `1907822` + 当前未提交工作树修改，已完成 M0–M5 舞台升级）  
> **前序基线契约继承**：完整继承 `docs/stage-upgrade/DESIGN.md` 既有 WebGL2/WebXR 双目安全渲染契约与 60 + 79 项自动化回归基线  
> **目标平台优先级**：**PICO 4 Ultra WebXR（双目沉浸 VR / MR 透视，72 FPS 硬红线）+ 桌面高精度导演剧场（WebGL2 HDR）** 为 P0 第一优先级；普通手机 AR（`/ar/`）保持零新增舞台/音频依赖下载；预留 VITURE Luma Ultra 光学透视与 WebGPU 实验后端扩展边界。

---

## 1. 核心愿景、现状源码审计诊断与不可破坏的工程红线

### 1.1 体验跃迁北极星（100x Experience North Star）

上一轮 M0–M5 解决了“Three.js r170 与自研 WebGL2 4DGS 能否在同一上下文安全共渲染”的底层图形有无问题；本轮 **LUMINA 2.0** 的使命是从**高水平影视导演（情绪弧线、光影摄影、声画蒙太奇）**与**3A 空间音乐互动游戏（零门槛直觉引导、触觉打击感、节拍量化共创）**两个维度完成彻底的代际跃迁——将系统从“一箱需要看说明书操作的安静特效验收样机”，重塑为**开箱即有杜比级空间配乐、18 秒无字玩耍自动上手、水袖倒映镜水、花瓣 360° 环绕穿插、指尖可触碰高斯流体涟漪、五幕戏剧高潮迭起**的殿堂级交互剧场。

### 1.2 全仓源码级七大体验与技术断层实证（v1 审计基线）

| 断层编号 | 痛点定性 | 源码核验铁证（精确路径与行号） | 用户可感知的体验灾难 |
| :---: | :--- | :--- | :--- |
| **G-01** | **演中 100% 死寂默片 & 24kHz 单声道片头 & 空间音频残缺** | 1. 全仓 `ar/` 目录 **0 个音频资产文件**（`.opus/.ogg/.mp3/.wav`）；<br/>2. `ar/xr/objects/stage/intro-score.js:3-76` 在主线程生成 **1 声道（Mono）、24,000 Hz** `AudioBuffer`（12kHz 以上高频全截断，`pan` 参数在单声道缓冲中仅改变正弦初相，0 立体声宽）；<br/>3. `ar/xr/objects/app.js` 全文从未调用 `showAudio.loadTrack()`，且 `ar/xr/objects/scene.js:1238` 在 `this.stageEnabled === true` 时显式禁用环境底噪——**片头结束后头显与默认桌面进入绝对无声默片**，`show-clock.js:111-113` 仅靠假 120 BPM 数学包络空转；<br/>4. `ar/xr/objects/show-audio.js:204-219` 硬编码 `panningModel = 'equalpower'`（无双耳 HRTF 前后/高低定位），无 `ConvolverNode` 空间混响，无母带压限器，且每次一次性空间音效创建的 `PannerNode` 从未 `disconnect()` 导致音频图节点持续泄漏；<br/>5. UI 悬停/点击、放置资产、抓抛 3DGS 道具、手指弹击（`scene.js:1440`）、Rapier 刚体碰撞以及 WebXR 手柄震动（`webxr-host.js:220-229`）**100% 无声且零触觉反馈**。 | 观众历经 14 秒单薄电子音开场后，舞台亮起却突然陷入死一般的寂静，舞者在无声中机械跳舞，挥手互动像在真空中抓空气。 |
| **G-02** | **第 0 帧“植物人假人”硬淡入 & 亮台后“0 秒导演剧本”** | 1. `ar/xr/objects/stage/director.js:96` 硬编码 `const actorTime = op.active ? 0 : Math.max(0, clock.time - this.epoch)`，配合 `scene.js:1517` 与 `renderer.js:244`（`animation.opacity *= progress * progress`），导致开场最后 `0.85s–1.28s` 舞者**完全冻结在第 0 帧像蜡像假人一样硬淡入**，等 `Opening` 结束重置时钟才突兀开跳，且完全未调用 `gaussian-effects.js` 已有的 8 种粒子入场或雕像破茧特效；<br/>2. `director.js:69-121` 在开场结束后没有任何分幕状态机（Cue Sheet），灯光仅做 `1.06 + 0.24*mid` 小幅线性抖动；<br/>3. `ar/xr/studio/camera.js:89-100` 的“电影运镜”仅有一条固定 `37°` FOV、固定注视点 `[0, 0.94, 0]` 的 32 秒死循环正弦曲线。 | 开场与正片严重割裂；正片开始 15 秒后没有任何情绪铺垫、暗场屏息、副歌爆发或谢幕高潮，沦为循环屏保。 |
| **G-03** | **舞台与 4DGS 舞者“光学油水分离”** | 1. **镜面/水面 0 舞者倒影**：`ar/xr/objects/stage/pavilion-water.js:97-335` 与 `prism-nova.js:96-142` 用解析射线反射了月亮、远山、亭柱、灯笼与星门，唯独站在水中央的主角 **0 倒影**；<br/>2. **色域与动态范围断层**：桌面端 `desktop-target.js:409-431` 先对 Pass A 舞台做单层 `1/4` Bloom + ACES 色调映射写入 `RGBA8 display`，再将未色调映射的 4DGS 硬贴上去，背景强光无法在舞者半透明边缘产生光学绕射（Light-Wrap），头显端更是 **0 Bloom / 0 星芒眩光**；<br/>3. **无法暗场剪影**：`ar/gaussian-effects.js:159-175` 将三维舞台重光照锁死为纯加法 `min(lift, vec3(0.073))`，暗场（Blackout）时舞者依然像自带满亮度日光灯一样突兀发光；<br/>4. **0 前景环绕特效**：因 108 面粗八角柱深度代理误遮挡 22.2% 空气被弃用（`DEPTH-PROXY.md`），`Pass C`（`stage-set.js:83`）不敢放任何 3D 粒子，`pavilion-lamps.js:203-207` 甚至挖空中心区域让花瓣绕着舞者走。 | 舞者像一张悬浮在 3D 世界表层的“剪贴画”，脚不沾水、光不绕身、花不拂袖。 |
| **G-04** | **纯代码几何块（CAD 塑料感）与静态建筑** | `tools/stages/publish.py:36` 强制断言 `assert not doc.get('textures') and not doc.get('images')`；`scenery.py:140-199,315` 仅导出顶点色 `COLOR_0` + 8–16 采样 CPU 烘焙图 + `512×256` 高斯斑点程序 HDRI，且 `export_animations=False`。**全舞台 0 法线贴图、0 粗糙度细节贴图、0 glTF 骨骼/关键帧机关动画**。 | 远景尚可，近景特写（`CAM 04` 或头显走近 1.5m 内）全是毫无材质肌理的光滑塑料块。 |
| **G-05** | **四大 P0 空间交互死锁与反人类 UI** | 1. **逃跑菜单**：`ar/xr/objects/scene.js:1316` 将主 HUD 每帧刚性右偏 `multiply(frame.viewerMatrix, translated(.43, .06, -1.22))`，用户转头向右看菜单时菜单以 1:1 角速度向右逃跑；<br/>2. **手柄软死锁陷阱**：`webxr-host.js:64` 强制 `requiredFeatures: ['hand-tracking']`；持手柄进入舞台时 `scene.js:49` 过滤掉非右手输入导致**手柄无激光射线**；一旦在 `StagePill` 点击 `菜单`（`scene.js:1192`），`StagePill` 消失并切出 100% 忽略手柄的 `panel.js`，用户当场卡死；<br/>3. **100% 单手霸权**：点击/抓取/弹击/念力全硬编码 `handedness === 'right'`，响指/掌心菜单全硬编码 `left`；<br/>4. **入口劫持与左掌手势冲突**：`app.js:236` 在 `?showcase=1` 下点击 `[编辑标定房间]` 若无旧存档会被强行劫持进 14s 虫洞演出；抬左掌同时唤出 `StagePill` 与 `XRPalmMenuButton`，误戳掌心圆盘即炸毁 `StagePill`。 | 真实用户在头显里转头追不上菜单、拿手柄点一下直接卡死、左撇子完全无法操作。 |
| **G-06** | **出戏的 QA 表单入口与高挫败被动引导** | 1. 默认入口 `review.html` 是 `0/60 验收台`，`ar/xr/index.html` 暴露 13 个底层下拉框（含与三维舞台完全互斥失效的 `VR 场景` 按钮）；<br/>2. `curtain.js:32` 强制静默干等 `GUIDE_DELAY = 6000ms` 才出假手演示；<br/>3. 默认蓄力响指需静态捏合 `1560ms`（食指靠近即静默重置无提示）；<br/>4. `review.html:197` 默认 `mode='auto'` 禁用全部开场交互，而 `hybrid` 模式下 `intro-book-card.js:143-148` 又在 `waitForTouch < 0.5` 时用装饰线抹掉了“轻触卡片·翻页”文字。 | 第一眼像进了测试后台而非艺术剧场；新用户不知道能干什么，想互动时要么被禁用、要么看不见提示、要么打不出响指。 |
| **G-07** | **演员资源冗余与缺乏“游戏化共创魔术”** | 1. 每个 `ActorPlayer` 各自创建独立 `ARGaussianRenderer` 与独立全眼 `RGBA16F` `accumFbo`（`actor.js:77`，`gaussian-renderer.js:537`）；`.gsseq v3` 每帧重复塞入 `87,040 B` 相同 MLP 权重且 `compression: "none"`（`pack-i3dv-gsseq-v3.cjs:254,451`），`anchor-mlp-gpu.js` 双眼共用头心单视角导致双目高光视差丢失；<br/>2. 舞者无运动学碰撞体（扔道具直接穿胸而过），`1.7m` 的 `human_100k` 混在桌面小摆件里像保龄球倒地，Show 模式下双传送门禁止抓取（`scene.js:1392`），玩家缺少触碰点云、指挥音画、手搓时间等真正有掌控感的游戏机制。 | 多演员/长序列内存与带宽暴涨；交互停留在“按播放键看录像”，没有让人惊呼和反复把玩的魔术感。 |

---

### 1.3 不可破坏的既有工程与回归契约（Non-Negotiable Guardrails）

在实施翻天覆地升级的同时，**必须 100% 严守以下底层红线**：

1. **WebGL2 / WebXR 共享上下文安全红线**：
   - 严守非拥有型 `xrRT`（`isXRRenderTarget = true` + `setRenderTargetFramebuffer`），WebXR 路径严禁 `setRenderTarget(null)` 或改 Canvas 尺寸；
   - 严守进入 Three.js 前**先 `resetState()`、再绑 `xrRT` + `viewport` + `scissor`** 的铁律，严守全部 GL 状态边界与 `resetUnpackState` / `bindSampler(i, null)` / `drawBuffers` 清理，确保 **30 槽位 GL 状态污染 Canary 探针零漂移**且生产帧零 `gl.getError()` / `gl.getParameter()` 同步阻塞。
2. **全高斯格式兼容红线（保护当前未提交工作树！）**：
   - 完整保留并兼容当前工作树中的 **5 条高斯渲染链路**：`FTC`（分段序列）、`PLY`（静态/序列）、`I3DV Anchor .gsseq v3`（GPU MLP）、以及工作树新增的 **`SOG_QUANTIZED`（`.sog` / `gsseq v2`）** 与 **`CHUNK_4DV`（`gsseq v4`）**。严禁 `git checkout -- .` 或覆盖现有未提交修改。
3. **懒加载与跨端隔离红线**：
   - 普通手机 AR（`/ar/`）继续保持**零 Three.js、零舞台 `.glb`、零重型演出音轨下载**；
   - 保留既有 60 个非 ADB 回归测试与 79 个舞台回归测试兼容契约：当 URL 显式传入旧测试查询参数（如 `?stage=off`、`?mode=auto` 或旧测试入口）时，保持确定性兼容行为，不破坏既有断言（如 `test-xr-objects-ui.cjs` 的 8 种单资产入场列表、新空会话零 `.glb` 断言、`test-ar-release.cjs` 离线零 CDN 断言）。
4. **PICO 4 Ultra 72 FPS 硬性能门槛**：
   - 双目沉浸会话稳态锁定 **72 FPS（`P95 ≤ 13.89 ms`）**，所有新增视觉奇观（平面倒影、软深度环绕粒子、时空残影分身）必须纳入 `AdaptiveQuality 2.0` 分级开关与 GPU Timer 迟滞降级链，绝不允许牺牲帧率换特效。

---

## 2. 全局系统架构与逐帧渲染/交互编排管线（Architecture 2.0）

### 2.1 模块唯一所有权矩阵（升级版）

| 模块 | 代码路径 | 唯一职责与边界 | 变更策略 |
| :--- | :--- | :--- | :--- |
| `WebXRSessionHost` | `ar/spatial/webxr-host.js` | XR 会话、参考空间、`RoomAnchor`、外部帧缓冲、**新增对称双手/手柄 `XRInputSource` + `hapticActuators` 快照**；将 `'hand-tracking'` 移至 `optionalFeatures` 以支持纯手柄会话 | 扩展兼容 |
| `GaussianRenderCore` | `ar/gaussian-renderer.js`（重构共享核） | **上下文级共享单例渲染核**：跨多个 `ActorPlayer` 共享着色器 Program、共享单套双眼最大尺寸 `accumFbo`（`RGBA16F` + 可选加权深度）与 `1/4` 平面反射 FBO，消除多演员重复 FBO 与重复深度 Blit | 核心升级 |
| `XRObjectScene` | `ar/xr/objects/scene.js` | 唯一业务与场景状态真源；集成 `AmbidextrousInputRouter`、`PrologueController`（18s 星核引导）、`StageDirector 2.0`、`MaestroCoCreator` 与演员运动学护盾碰撞体 | 重构解耦 |
| `AmbidextrousInputRouter` | `ar/xr/objects/input-router.js`（新增） | 统一路由左手、右手、左/右手柄与桌面指针：提供主/副交互手动态抢占与对称指向、抓取、弹击、念力、双档响指、腕表唤出与时间搓盘意图 | 新增 |
| `StageDirector 2.0` | `ar/xr/objects/stage/director.js` | 消费 `.lumina-show.json` 五幕剧本与离线 Beatmap，驱动开场→粒子凝雕→卡拍破茧苏醒→五幕灯光/建筑机关/残影/暗场剪影编排与跨舞台星尘变身换台 | 核心升级 |
| `ShowAudio 2.0` | `ar/xr/objects/show-audio.js` + `audio/*`（新增） | 48kHz 4-Stem 分轨自适应配乐、`HRTFPannerPool`（16 槽零泄漏）、舞台专属 `ConvolverNode` 脉冲混响、尺度声学变形（掌上八音盒↔全场 Sub-Bass）、磁带急停/倒带搓盘与全交互物理拟音（Foley） | 核心重写 |
| `VirtualCinematographer` | `ar/xr/studio/cinematographer.js`（新增） | 桌面看片台与大片直出模式：8 套大师 Catmull-Rom 样条运镜、24–85mm 焦段呼吸、Beatmap 预判切镜、阻尼冲击微震、手持微呼吸与 2.39:1 预告片录制器 | 新增 |
| `SpatialSlateUI` | `ar/xr/objects/spatial-slate.js` + `wrist-dial.js`（新增） | 世界空间懒锚定微曲面玻璃 UI、悬停磁吸准星、弹簧按压动效、`WristDial` 左/右腕表菜单与升级版 `StagePill 2.0` | 新增替换逃跑面板 |
| `DesktopTarget 2.0` | `ar/xr/objects/stage/desktop-target.js` | 5 级 Dual-Kawase 金字塔 HDR 泛光、4DGS 边缘光学绕射（Light-Wrap）、特写浅景深（Bokeh DoF）、微色散暗角与胶片抖动 | 升级 |

### 2.2 逐帧与逐眼完整执行管线（含实时倒影、软深度回写与光学绕射）

```mermaid
flowchart TD
    Tick["帧入口 (双眼共享单次计算)\n1. ShowAudio2.syncStems() + BeatmapLookahead -> ShowClock2 主时钟/节拍相位\n2. AmbidextrousInputRouter -> 对称双手/手柄意图 + Haptics 队列提交\n3. StageDirector2.tick() -> 五幕灯光/曝光/机关动画/运镜样条快照\n4. ObjectPhysics.step() -> 刚体 + 舞者运动学胶囊护盾碰撞 + 碰撞Foley事件\n5. ActorPlayer.prepareFrame() -> 透视桶排序 + 双目视角增量高光 GPU MLP"]

    Tick --> B0["GL 状态边界 0：GPU MLP 结束后清理 MRT/Unpack/Sampler，threeHost.invalidate()"]
    B0 --> ReflPass["可选极速平面倒影预通道 (仅镜水/黑曜石舞台且 quality != minimal)\n绑定共享 1/4 分辨率 RGBA8 reflFbo -> 复用主排序索引以 stride=8 翻转绘制主舞者 (<0.4ms)"]
    ReflPass --> Clear["唯一清屏：MR/X-Ray 清透明黑 (0,0,0,0)；纯 VR 清不透明黑 (0,0,0,1)"]
    Clear --> EyeLoop["逐眼循环 (Left Eye / Right Eye / Desktop Mono)"]

    subgraph PassA["Pass A · Three.js 建筑、PBR微表面材质与舞者倒影采样"]
        A0["天空/远景无深度层 + 微表面法线/ORM 舞台 .glb + 动态机械机关\n地板/镜水着色器采样 reflFbo 叠加水波法线扰动与菲涅尔衰减"]
        A1["舞者后方体积光锥 + 三级脚底动态接触阴影 + 解析星芒光晕精灵 (XR零拷贝眩光)"]
        A0 --> A1
    end

    EyeLoop --> A0
    A1 --> Punch["X-Ray Lens Punch (仅透视会话且透视镜开启时挖穿舞台颜色与深度)"]
    Punch --> DesktopResolveA["仅桌面端：5级 Dual-Kawase 金字塔 Bloom -> ACES 写入 display FBO (保留共享 Depth + halfResGlowTex)"]
    DesktopResolveA --> OpaqueNative["原生不透明层：虚拟手 + 实体操作台 + 空间曲面UI底板 (更新 hasOpaqueDepth)"]

    OpaqueNative --> B1["GL 状态边界 1 (Three -> Native GaussianRenderCore)"]

    subgraph PassB["Pass B · 自研高斯渲染核 (触觉力场 + 乘加重光照 + 软深度回写)"]
        SplatDraw["绘制 4DGS 舞者 (+ 可选 stride=8 时空残影分身) + 3DGS 圣物道具\n顶点注入 uTouchCapsules 指尖流体涟漪；片元执行 uActorExposure 乘加暗场剪影重光照"]
        FloatResolve["Float路径合成：混合 RGBA16F 至目标帧缓冲 + 桌面端采样 halfResGlowTex 注入边缘 Light-Wrap"]
        CoreDepth["高置信核软深度印章 (Core Depth Stamp)：\ncolorMask(false), depthMask(true), DEPTH_TEST(LESS)\n仅对 accum.a >= 0.72 的致密躯干核心写入加权深度，发丝/薄纱边缘零深度硬切！"]
        SplatDraw --> FloatResolve --> CoreDepth
    end

    B1 --> SplatDraw
    CoreDepth --> B2["GL 状态边界 2 (Native -> Three resetState + 绑回 xrRT/display)"]

    subgraph PassC["Pass C · 彻底解放的 360° 环绕前景特效与空间曲面 UI"]
        C0["360° 环绕舞者前后穿插的流金花瓣 / 极光冰晶 / 指挥家光绘丝带 / 18s星核引导微粒\n(借助 CoreDepth 精确被舞者躯干遮挡，零空气误遮挡！)"]
        C1["懒锚定微曲面 StagePill 2.0 / 星轨腕表 WristDial / 时间搓盘星盘"]
        C0 --> C1
    end

    B2 --> C0
    C1 --> B3["GL 状态边界 3 (Three -> 原生光束射线/触觉准星/桌面最终 FXAA + 浅景深输出)"]
```

---

## 3. 第一乐章：零门槛《星穹前厅》、18 秒无字序章与全对称零死锁交互

### 3.1 主客分离的信息架构：《星穹前厅（The Lumina Foyer）》

1. **终结工程师表单出戏感**：
   - 保留 `ar/xr/review.html` 作为 **60 项 QA 自动化与人工验收专页**（`Start-Lumina.cmd --qa` 可直达，所有既有验收测试零改动通过）。
   - 新增/升级面向真实观众与现场演示的默认旗舰入口 **`ar/xr/foyer.html`**（并由 `Start-Lumina.cmd` / `Start-PICO.cmd` 默认打开，同时在右上角保留低调的 `验收台 / 开发者选项` 抽屉）：
     - 背景为实时渲染的微缩星盘或高清动态海报轮播，展示四大剧目（《星穹棱镜·电音交响》《天宫镜水·青绿流金》《深渊极光·圣殿咏叹》《赛博星轨·引力狂想》），鼠标/射线悬停卡片即刻响起该舞台 48kHz 主题音乐前奏切片；
     - 界面仅呈现 **剧目选择 + 1 个主行动按钮**（桌面端：`[开启沉浸首映]`，点击瞬间在手势内解锁 `AudioContext` 并直入净屏首映；PICO 端：`[步入星穹剧场 (MR 推荐)]` 与 `[纯享虚空剧场 (VR)]`）；
     - 彻底在 UI 层隔离互斥项：在 `ar/xr/index.html` 与头显面板中，当 `三维舞台 != off` 时，**自动隐藏并禁用旧版全景 Cubemap `VR 场景` 与旧转场菜单**，杜绝“点了没反应”的无效控件。
2. **修复 `?showcase=1` 劫持房间标定 Bug**：
   - 修改 `ar/xr/objects/app.js:236-240, 443-456`：引入显式启动意图枚举 `launchIntent ∈ {'showcase', 'author-room', 'saved-show', 'sandbox-ar', 'practice-vr'}`。点击 `#start-room`（`编辑标定房间`）时显式锁定 `launchIntent = 'author-room'`，即使 URL 携带 `showcase=1` 且本地无存档，也绝不误触发虫洞演出，确保首次房间标定 100% 顺畅。

### 3.2 18 秒“无字天书”可玩式微序章（Playable Micro-Prologue：`Awakening the Core`）

首次进入沉浸剧场（或点击 `[重温星核序章]`）时，取代长达 6 秒的静态丝绒牌等待，运行由 `PrologueController`（`ar/xr/objects/stage/prologue.js`）驱动的四态微交互状态机：

| 阶段 | 时长预算 | 空间视觉与声光表现 | 触发判定（双手/手柄全兼容） | 教会的核心技能 & 超时兜底 |
| :--- | :---: | :--- | :--- | :--- |
| **`S1_CORE_BREATHE`** | `0–5s` | 现实房间（或星穹暗场）正前方 `0.58m`、胸口高度 `eyeY - 0.18m` 悬浮一颗直径 `11cm` 的棱镜琉璃星核，内部有柔和星云脉动与 `528Hz` 水晶泛音呼吸，随玩家头部微移产生灵动视差追随。 | 任意手食指尖触碰星核（`dist <= 9cm`）、或任意手射线捏合命中星核、或任一手柄扳机点击星核。 | **直觉空间触碰 / 射线点击**。<br/>*兜底*：若 `7s` 未触碰，星核泛起一圈涟漪主动向最近的手/视线靠拢；`12s` 自动破壳进入下一拍。 |
| **`S2_MINI_TELEKINESIS`** | `5–11s` | 星核碎裂为金色星流，在刚才交互的那只手掌上方 `12cm` 凝结为 `15cm` 鎏金微缩光影舞者与脚下微缩星盘；玩家平移或旋转手腕（或拨动手柄摇杆），微缩舞者以 `1:1` 阻尼跟随旋转并发出空灵八音盒泛音。 | 累计产生 `>= 18°` 旋转或 `>= 8cm` 平移（任意手托掌或手柄摇杆/拖拽），持续体验 `2.2s` 正反馈。 | **零文字掌握“隔空念力”与“掌上微缩舞者”**。<br/>*兜底*：`6s` 后自动凝结火种进入第三拍。 |
| **`S3_SNAP_IGNITE`** | `11–16s` | 微缩舞者化作一颗金色火种，沿优美贝塞尔弧线飞向玩家**另一只空闲手（或当前手）的拇指与中指指尖交汇处**（若持手柄则吸附于扳机键全息图标），在两指间投射高频闪烁的金色磁吸光环与清脆蓄能泛音。 | 执行一次 **瞬发响指（`<260ms`）**、或 **蓄力响指**、或扣动手柄扳机/桌面按 `S` / 单击。 | **零挫败掌握“响指召唤”**。<br/>*兜底*：若食指误贴拇指，食指尖亮起柔和琥珀色外推箭头微光；`8s` 未打响指则火种自动自爆开场。 |
| **`S4_REALITY_BLOOM`** | `16–18s` | `50ms` 绝对静默真空 → 震撼 `38Hz` Sub-Drop 轰鸣，指尖金色冲击波 360° 炸向地面，直接无缝衔接所选舞台的分块蓝图构筑波（或极速虫洞终局亮台）与 4DGS 舞者破茧苏醒！ | 自动平滑过渡至 `StageDirector` 正片 `Act 0/Act I`，并写入 `localStorage['lumina-v2-prologue-done'] = '1'`（后续重进默认直通片头，随时可在腕表/控制坞一键重玩）。 | **建立“我的双手能改变世界”的强烈魔术心流**。 |

> **自动化测试兼容声明**：当 URL 显式指定 `?intro=wormhole-full` 等预设参数或处于 `review.html` / 自动化测试环境（`?prologue=off` 默认对显式 `intro=` 链接生效，除非 `?prologue=on`）时，直接运行对应预设片头，确保现有 15 组合入场回归测试 100% 零改动通过。

### 3.3 四大 P0 空间交互底层重构规范

#### 3.3.1 左右手 100% 对称与手/柄无缝热切换（`AmbidextrousInputRouter`）
1. **解除 `'hand-tracking'` 强绑定**：在 `ar/spatial/webxr-host.js:63-69` 中，将 `requiredFeatures` 精简为 `['local-floor']`，将 `'hand-tracking'`、`'plane-detection'`、`'anchors'` 全部放入 `optionalFeatures`（仅在明确点击“持久化房间锚点标定”且设备不支持 `anchors` 时在 UI 给出友好降级为会话级地面的提示，绝不拒绝进入会话）。
2. **动态主/副手对称抢占协议**：
   - 废除 `scene.js:49`、`pill.js:34`、`telekinesis-gesture.js:76`、`hand-interaction.js` 中的 `handedness === 'right'` / `'left'` 硬锁；
   - **双射线与按需显隐**：左右手（及左右手柄）均具备完整射线点击、近场触碰抓取、食指弹击、隔空念力与打响指能力！为避免双激光交叉杂乱，平时仅显示**当前正在瞄准 UI 面板或最近一次捏合的活跃手（Active Pointer）**柔和渐变射线，另一只手处于闲置自然姿态时自动隐去射线；
   - **手柄全权一等公民**：当 `input.kind === 'controller'` 时，`XRHandGuide` 从手柄 `gripSpace/targetRaySpace` 绘制高精度锥形体积激光束 + 磁吸圆点；手柄 `Trigger (buttons[0])` 映射捏合/点击/抓取，`Squeeze/Grip (buttons[1])` 映射唤出控制坞/隔空念力锁定，`Thumbstick X/Y` 映射念力平移旋转与子弹时间搓盘，`A/X (buttons[4])` 映射瞬发响指，`B/Y (buttons[5])` 映射唤出/收起菜单——**彻底根治点进 `panel.js` 菜单后手柄失灵的软死锁 Bug**！

#### 3.3.2 懒锚定微曲面空间玻璃 UI 与腕表/药丸解耦
1. **消灭“逃跑菜单”**：
   - 废除 `scene.js:1316` 的 `multiply(frame.viewerMatrix, translated(.43, .06, -1.22))`；
   - 新增 `SpatialSlate` 世界空间懒锚定器：菜单唤出时锚定在当前水平视线正前方 `1.18m`、微降 `10°` 的世界坐标处，采用曲率半径 `R = 1.25m` 的 `24` 段圆弧微曲面网格（Three 舞台启用时走 Pass C，未启用舞台时走原生曲面网格）；仅当玩家头部平移超出 `0.38m` 或偏航角偏离面板法线 `> 52°` 持续 `350ms` 时，才以临界阻尼弹簧平滑跟进重对齐。
   - **磁吸准星与微动效**：射线进入按钮外扩 `12px` 热区时，准星柔和吸附至按钮中心，按钮产生 `+14mm` 法向浮起高光与微咔哒拟音 + `8ms` 极轻手柄脉冲。
2. **彻底解耦三大空间唤出区（零手势冲突）**：
   - **视线下方悬浮控制坞 `StagePill 2.0`**：扩充为 9 键流线胶囊（`[VR/MR]`、`[重播]`、`[播/停]`、`[子弹时间/搓盘]`、`[响指爆发]`、`[掌上微缩]`、`[交响光绘]`、`[换台]`、**新增醒目 `[退出]` 与 `[设置]`**），支持自然低头 `26°` 瞄准自动唤醒或手柄 Grip 键唤醒；
   - **翻转手腕内侧 `WristDial`（星轨腕表）**：将原 `menu-gesture.js` 改造为检测**任意手腕内侧朝向眼睛**（前臂横置看表姿态，与平摊手心朝上或自然抬手彻底正交区分！），腕部浮现精致全息表盘（显示当前曲目进度、FPS、静音开关、打开完整布置面板、退出会话）；
   - **双手合掌捧心 `PalmDancer`**：统一所有模式规则——只要双手掌心朝上（`normal.y >= 0.48`）且小指内侧并拢 `<= 4.5cm` 保持 `280ms`（排除双手偶尔张开惊叹的误触），无论在 Show 还是 Showcase 模式下均可丝滑召唤 `15cm` 掌上舞者，双手分开 `>= 18cm` 即流光飞回主舞台！

#### 3.3.3 双档零挫败响指与全息书卡引导修复
1. **瞬发 + 蓄力双档合一响指状态机（`hand-interaction.js` 升级）**：
   - 拇指与中指贴合（`<= 2.2cm`）瞬间即进入 `armed`：
     - **瞬发档（Quick Snap）**：贴合时间在 `25ms – 280ms` 内迅速弹开且中指内扣向掌心（`curl >= 0.14`, 分离速度 `>= 1.45/s`）→ **0 等待立即触发清脆瞬发响指**！
     - **蓄力大招档（Charged Snap）**：贴合保持超过 `280ms` → 平滑升起冰蓝星雾与爬升蓄能音，蓄满时间由冗长的 `1440ms` 优化为黄金节奏 **`950ms`**，松指爆发强化版全屏色彩冲击波与双倍物理气浪！
   - **食指干扰可视化纠偏**：若拇指-中指贴合时检测到食指尖距离拇指尖 `< 2.0cm`，不再静默丢弃进度，而是暂停衰减并在食指尖渲染柔和琥珀色外推微光环（桌面/HUD 轻提示 `"微抬食指，拇指中指发力"`），同时放宽蓄力态食指容差至 `1.6cm`。
2. **修复全息书卡 `hybrid` 模式提示丢失**：
   - 修改 `ar/xr/objects/stage/intro-book-card.js:143-148, 199`：将 `showPrompt` 与阻塞等待状态 `waiting` 解耦——只要 `mode !== 'auto'`（即默认的 `hybrid` 与 `interactive` 模式），底部均渲染柔和流光呼吸提示 **`「轻触卡片 或 打响指 · 翻开星章」`**；仅在 `mode === 'auto'` 纯观赏录屏模式下隐藏提示。

---

## 4. 第二乐章：高水平影视级“五幕式动态导演系统”与虚拟摄影指导

### 4.1 `.lumina-show.json` 五幕式戏剧演出脚本契约

新增声明式剧本格式 `ar/content/stages/<stage-id>/show.json`（支持任意音乐通过离线工具自动生成并由艺术家在 `studio.html` 微调），彻底终结“亮台后无限平铺循环”：

```json
{
  "schemaVersion": 1,
  "stageId": "celestial-pavilion",
  "title": "天宫镜水 · 青绿流金",
  "audio": {
    "mode": "stems",
    "bpm": 116,
    "offsetSec": 0.0,
    "stems": {
      "drums": "audio/pavilion-drums.opus",
      "bass": "audio/pavilion-bass.opus",
      "main": "audio/pavilion-main.opus",
      "solo": "audio/pavilion-solo-guzheng.opus"
    },
    "reverbIr": "../_shared/audio/ir-water-pavilion.ogg",
    "reverbWet": 0.34
  },
  "beatmap": {
    "downbeats": [0.0, 2.069, 4.138, 6.207],
    "drops": [33.103, 74.482],
    "breakdowns": [28.965, 70.344]
  },
  "acts": [
    {
      "id": "prelude",
      "startSec": 0.0,
      "endSec": 6.207,
      "actorEntrance": "gather-to-statue",
      "awakenAtSec": 4.138,
      "stageExposure": 0.55,
      "actorExposure": 0.88,
      "followSpot": 1.25,
      "architectureSpeed": 0.35,
      "wrapParticles": 0.25,
      "cameraShot": "hero-low-push"
    },
    {
      "id": "verse",
      "startSec": 6.207,
      "endSec": 28.965,
      "stageExposure": 0.42,
      "actorExposure": 1.0,
      "followSpot": 1.35,
      "architectureSpeed": 0.6,
      "wrapParticles": 0.45,
      "cameraShot": "intimate-orbit-85mm"
    },
    {
      "id": "breakdown",
      "startSec": 28.965,
      "endSec": 33.103,
      "stageExposure": 0.14,
      "actorExposure": 0.22,
      "rimIntensity": 1.85,
      "autoSlowMo": { "startSec": 31.4, "endSec": 33.05, "rate": 0.28 },
      "echoClones": 2,
      "cameraShot": "silhouette-close"
    },
    {
      "id": "drop",
      "startSec": 33.103,
      "endSec": 66.206,
      "stageExposure": 1.18,
      "actorExposure": 1.05,
      "rimIntensity": 1.35,
      "architectureSpeed": 1.65,
      "wrapParticles": 1.0,
      "echoClones": 3,
      "mrCeilingRift": 0.85,
      "cameraShot": "dynamic-beat-cut"
    },
    {
      "id": "finale",
      "startSec": 66.206,
      "endSec": 78.0,
      "actorExit": "bow-to-fireflies",
      "encoreInteractive": true,
      "cameraShot": "crane-pullback-24mm"
    }
  ]
}
```

### 4.2 根治“第 0 帧僵死假人”与无缝星尘换台（Actor/Opening Choreography Handoff）

1. **开场至起舞的三拍无缝接力（修复 `director.js:96`）**：
   - 在 `Opening` 的 `impact` 冲击波炸开时刻（如 `wormhole-full` 的 `13.03s` 或 `stage-materialize` 的 `0.26s`），**废除原静态 `opacity *= progress²` 假人淡入**！
   - 改为驱动 4DGS 顶点着色器执行 **`FX_MODE_GATHER`（星尘螺旋汇聚成鎏金/青玉呼吸雕像态 `FX_MODE_STATUE`，周围 3% 游离微粒随音乐前奏缓慢漂浮，此时 `actorTime = 0` 在视觉上是神圣的雕塑而非僵死假人！）**；
   - 当时间轴抵达 `Opening` 结束后的第一个音乐重拍（`awakenAtSec` 或玩家主动打响指）时，从舞台中心/玩家指尖炸开 **`FX_MODE_AWAKEN` 径向色彩冲击波（`0.95s`）**，波前扫过之处石膏/鎏金退去化为鲜活真彩血肉，**同时 `actorTime` 从 `0.0s` 同步解锁起跳**！
2. **跨舞台/跨演员“星尘旋涡变身”无缝转场（Zero-Blackout Venue Morph）**：
   - 点击 `换台` 时，不再让舞者呆立在黑暗真空里等 `.glb` 加载：旧舞台启动蓝图退潮波的同时，当前舞者平滑切入 `0.45` 进度的半聚散星云旋涡态（保持呼吸微动与音乐鼓点延续）；新舞台 `.glb` + `KTX2` 预热就绪、新舞台蓝图波涌起至中心台面的瞬间，星云旋涡砰然坍缩回实体舞者并衔接下一乐章！

### 4.3 好莱坞级虚拟摄影机系统（`VirtualCinematographer`）

面向桌面导演台（`ar/xr/studio.html`）与现场大屏投屏，构建完整的电影摄影语言（**严禁在 WebXR 头显内劫持用户真实头部相机，确保 VR 绝对零眩晕！**）：

1. **8 套精调 Catmull-Rom 样条镜头库**：
   - `hero-low-push`（低机位 `0.48m` 仰拍英雄推轨，凸显建筑宏伟与倒影）、`water-skim-glide`（贴近镜水 `0.18m` 掠水滑轨）、`intimate-orbit-85mm`（`FOV 24°` 等效 `85mm` 人像中近景环绕 + 柔和背景虚化）、`silhouette-close`（逆光剪影呼吸特写）、`crane-pullback-24mm`（`FOV 62°` 摇臂冲天俯瞰全景花瓣矩阵）、`dolly-zoom-drop`（高潮前 `0.8s` 希区柯克滑动变焦，保持人物大小不变而背景空间急速纵深拉伸！）。
2. **节拍预判蒙太奇剪辑（Beat-Cut Automator）**：
   - 在 `dynamic-beat-cut` 模式下，摄影机提前读取 `beatmap.downbeats` 与 `phrases`，每 2 或 4 小节在重拍帧精确切镜（景别跨度强制 `>= 35%`、方位角跨度 `>= 30°` 且严格处于 `180°` 轴线同侧，完全符合电影剪辑语法）。
3. **有机摄影质感与一键大片导出**：
   - 叠加双频 Perlin 手持呼吸微晃（`±6mm` 位移、`±0.18°` 俯仰）与重拍冲击阻尼镜头微震（`trauma²` 指数衰减）；
   - `studio.html` 新增 **`[2.39:1 宽银幕遮幅]`** 开关与 **`[一键导出首映预告片]`**（自动预热编码器 2 秒、从 `0.00s` 精确跑完五幕运镜并封装无损同步音轨的 1080p/4K 60fps MP4/WebM）。

---

## 5. 第三乐章：次世代 3A 互动游戏玩法详细工程规范

### 5.1 玩法 1：4DGS 近场触觉流体力场（Tactile Gaussian Force-Field）

- **核心物理与着色器数学**：
  - `AmbidextrousInputRouter` 每帧提取左右手最多 `4` 个近场交互球（左手食指尖、左掌心、右手食指尖、右掌心；桌面端支持按住 `Alt + 鼠标移动` 投射空间触碰球），传入 `GaussianRenderCore` 新增 Uniform：
    ```glsl
    uniform vec4 uTouchSpheres[4]; // xyz = 世界/模型空间坐标, w = 作用半径 (默认 0.18m, 掌上模式自动缩放至 0.035m)
    uniform vec4 uTouchVelocity[4]; // xyz = 瞬时速度向量 (m/s, 限幅 3.5m/s), w = 活跃强度 [0..1]
    ```
  - 在 `gaussian-renderer.js` 顶点着色器中（世界变换前/后），对落入 `dist < R * 1.6` 范围的高斯核施加无发散软排斥与涡旋切向拖曳：
    $$\Delta \mathbf{p} = \sum_{i=0}^{3} w_i \cdot \text{smoothstep}(1.6 R_i, 0.15 R_i, d_i)^2 \cdot \left( 0.065\,\hat{\mathbf{r}}_i + 0.042\,\mathbf{v}_i \right) \cdot \left(1 + 0.25\sin(14 t + \text{hash}(aId))\right)$$
  - 被扰动的高斯核同步叠加微弱虹彩色散高光（`iridescentTint`）并将核尺度微缩 `12%` 露出星尘颗粒感。
- **多感官闭环（Juice）**：当任一触碰球与舞者采样点云（复用 30Hz `sampledGeometry` 最近邻距离 `< 0.14m`）发生接触时，`ShowAudio 2.0` 按手部移动速度实时触发五声音阶水晶风铃颗粒流（Granular Wind-Chime），手柄（若持握）输出 `12ms / 0.18` 丝绒高频微震。
- **性能开销**：**0 额外 Draw Call，0 CPU 点云遍历**（仅顶点着色器 4 次距离平方比较，当 `uTouchCount == 0` 时分支全跳过，移动 GPU 增量 `< 0.15 ms`）。

### 5.2 玩法 2：空间交响指挥家（Spatial Maestro Co-Creation）

- **三维流光丝带（Pass C `LightRibbonRenderer`）**：
  - 维护长度 `64` 帧的双端环形顶点缓冲（左手/右手轨迹），构建相机朝向与手掌法线混合的双面丝滑三角带网格，放入 **Pass C**（借助 `Core Depth Stamp` 可真实从舞者身后绕到身前！）；丝带材质随当前舞台自动切换（星穹：霓虹等离子带；天宫：洒金水墨飞白；深渊：极光冰雾；天文台：星轨刻度线）。
- **1/8 音符节拍吸附合奏器（Beat-Quantized Stinger Scheduler）**：
  - 借鉴 *Rez Infinite* 与 * Fantasia*：当玩家在演出中挥手速度超过阈值（`> 2.2 m/s` 甩腕）、或打响指、或双手同步上托（`bothPalmsUp && vy > 0.6 m/s`）时：
    1. **立即给予局部微反馈**（指尖星花闪光 + 轻盈前导气音，消除操作延迟感）；
    2. **主声光大招精确量化吸附**到 `ShowClock 2.0` 下一个最近的 **`1/8` 音符节拍点**（利用 `AudioContext.currentTime` 提前调度）：在节拍落点瞬间，炸开舞台专属追光齐射/水面金色巨浪 + 播放与当前调式（如天宫 D 羽调、星穹 A 小调）100% 和谐的交响打击乐/古筝扫弦 Stinger 采样！
  - 双手持续高举过肩时，平滑推开配乐 `Main/Solo` 轨的高频晶莹激励与舞台漫天星雨粒子速率，放下双手平滑回落——**怎么挥都是大师级现场演出**。

### 5.3 玩法 3：奇异博士时空搓盘与 4D 残影雕塑群（Chrono-Dial & Time-Echo Clones）

- **时空搓盘（`ChronoDial`）**：
  - 处于子弹时间（`playbackRate === 0`）时，任意手在胸前捏合（或按住手柄扳机并旋转手腕 / 推动左摇杆 X 轴），手前浮现直径 `22cm` 的精密立体星象时间罗盘（3D 刻度环 + 当前帧时间码）；
  - 手腕顺/逆时针旋转角增量 $\Delta\theta$ 直接驱动 `StageDirector.scrubDelta(Δθ * 0.45s / rad)`，**同时支持正推与倒流**！每划过 `1/30s`（1 帧），触发清脆机械棘轮微音 + `6ms` 手柄刻度震动 + `ShowAudio 2.0` 颗粒化磁带变速搓盘声（Granular Scrub Buffer，彻底解决原生 WebAudio 不支持负 `playbackRate` 倒放静音的问题！）。
- **4D 时空残影雕塑群（`ChronoEchoes`）**：
  - 在五幕高潮（`Act IV Drop`）或玩家双手在子弹时间下向外拉开时，激活最多 **3 尊历史残影分身**（对应 `t - 0.16s`、`t - 0.32s`、`t - 0.48s`）；
  - **极低开销实现**：对于 `FTC`（连续时间参数模型），无需额外上传任何纹理，仅需用 `uTime - k * 0.16` 以 `uInstanceStride = 8`（仅绘制 `12.5%` 高斯点，核尺度补偿 `1.85×`，套用半透明青金/霓虹菲涅尔全息材质）连续提交 3 次轻量 Instanced Draw（总计仅相当于 `0.375` 个演员片元负载！）；对于帧序列格式（`.gsseq v3/v4`），复用环形帧缓存中已驻留的前序 2–3 帧属性缓冲按 `stride = 8` 绘制。PICO `lite` 档或 GPU `> 10.5ms` 时自动降为 `1` 尊或关闭。

### 5.4 玩法 4：舞者柔性力场护盾、四大魔法圣物触媒与大小穿梭传送门

1. **舞者运动学胶囊护盾（解决“幽灵穿模”）**：
   - 在 `ar/objects/physics.js` 中为每个活跃 `motion` 注册一个零重力的 `KinematicPositionBased` 胶囊刚体（半径 `0.26m * scale`，高度 `0.88 * height`），每帧同步至 `motion.transform.anchor`；
   - 当玩家抛掷或弹击的 3DGS 物理道具撞上该胶囊时，Rapier 真实物理弹开道具，同时通过碰撞接触点向舞台/舞者空间叠加一道 `380ms` 扩散的金色六边形能量护盾涟漪与空灵钟磬反弹音！
2. **道具目录净化与四大剧场魔法圣物（Alchemy Relics）**：
   - 从桌面小摆件默认列表中移除违和的 `1.7m` 刚体假人 `human_100k`（仅保留在开发者压力测试目录）；开放 Show / Showcase 模式下对已召唤传送门的自由抓取与倾角调整（解除 `scene.js:1392` 的 `!this.show` 锁死）；
   - 新增 4 件主题魔法圣物道具（支持程序化精美几何/PBR + 3DGS 双形态）：
     - **「流金莲灯」** → 投入传送门或触碰舞台地面/水面：唤醒漫天上升孔明灯特效 + 解锁配乐第 4 轨 **古筝/竹笛独奏轨（Solo Stem）**；
     - **「极光水晶音叉」** → 敲击桌面或投入传送门：全场色彩切换为极光幻彩光谱模式 + 解锁空灵女声吟唱轨；
     - **「星轨浑天球」** → 触发 `1.5×` 建筑机关超频旋转与流星雨齐射；
     - **「赛博棱镜魔方」** → 触发全场赛博网格扫描脉冲与重低音 Synth Lead 独奏轨。
3. **爱丽丝大小穿梭门（Scale-Warping Portals）**：
   - 升级 `ar/xr/objects/portals.js`：支持独立调节 `Portal A`（如地面巨门 `radius = 0.65m`）与 `Portal B`（如桌面微门 `radius = 0.18m`）的孔径比 $\kappa = R_{dst} / R_{src}$；道具穿过传送门时，克隆体与出射刚体自动按 $\kappa$ 缩放 `sizeScale`（限幅 `[0.25, 3.0]`）并按质量守恒修正出射冲量，实现“小玩具丢进微门变巨物飞出巨门”的空间魔术！

### 5.5 玩法 5：3D 重力手套隔空念力（3D Gravity-Glove Telekinesis）

- 升级 `ar/xr/objects/telekinesis-gesture.js`：
  1. **三维平面跃迁（解锁 Y 轴）**：当锁定舞者后手掌垂直上抬/下压累计超过 `±12cm` 时，基于射线与房间已检测水平面（`room.floors`、`tables`、舞台二层阶梯台面 `y = +0.36m`）做智能吸附预览（目标平面浮现发光落点环），松手或确认后舞者沿抛物流光弧线优雅跃上真实桌面或舞台高台！
  2. **远距吸物（Prop Pull）**：当视线与托掌方向对准远处（`0.8m – 4.5m`）的 3DGS 圣物道具并做一次“内勾手腕”动作（`pitchRate > 2.4 rad/s`）时，给该刚体注入精确抛物线初速度 $\mathbf{v}_0$ 使其自动飞向玩家手心，伸手一握即可凌空接住（致敬 *Half-Life: Alyx* 重力手套）！

---

## 6. 第四乐章：`ShowAudio 2.0` 杜比级双耳空间声场、分轨配乐与触觉工程

### 6.1 音频 DSP 拓扑图与全链路零泄漏契约

1. **48kHz 4-Stem 同步分轨播放器（`StemDeck`）**：
   - 每套舞台绑定 `drums`、`bass`、`main`、`solo` 四条同采样率（`48,000 Hz`）、等长帧对齐的 `.opus`（回退 `.ogg`）音轨；四条 `AudioBufferSourceNode` 在同一 `ctx.currentTime + 0.02s` 原子启动，共享唯一主时钟采样位置，**0 相位漂移**；
   - `solo` 轨默认 `gain = 0.0`（或轻混 `0.15`），在玩家投喂魔法圣物、进入 `Act IV Drop` 或高举双手指挥时以 `120ms` 指数平滑推起至 `1.0`；
   - **解决演中静音 Bug**：在 `ar/xr/objects/app.js` 与 `ar/xr/studio/app.js` 的 `selectStage(stageId)` 生命周期中正式接入 `showAudio.loadStageScore(stageId)`！片头升级为 **48kHz 立体声双通道宽声场**（含真实左右声道乒乓琶音、立体声合唱 Pad 与高频晶莹泛音），并在 `Opening` 冲击波 `impact` 时刻与正片 `StemDeck` 执行 `350ms` 等功率交叉淡化（Equal-Power Crossfade），实现**从第 0 秒到谢幕全程无缝交响**！
2. **零泄漏双耳 HRTF 空间节点池（`HRTFPannerPool`）**：
   - 废除 `show-audio.js:204` 每次 `new PannerNode` 不销毁的泄漏写法；
   - 初始化时预分配 **16 个可复用空间声道槽（Voice Slots）**，每个槽固定串联：`VoiceGain -> AirAbsorptionLPF (BiquadFilter lowpass) -> PannerNode (panningModel='HRTF', distanceModel='inverse', refDistance=1.1, rolloffFactor=1.0)`，并联输出至 `DryBus` 与 `ReverbSendGain`；
   - 每帧或触发时根据声源到 `viewerMatrix` 的距离 $d$ 动态更新 `AirAbsorptionLPF.frequency = clamp(20000 * exp(-0.14 * max(0, d - 1.0)), 2200, 20000)`，模拟真实空气高频吸收；一次性音效在 `onended` 时仅归还槽位索引，**0 节点分配、0 GC 抖动、0 内存泄漏**。
3. **舞台专属卷积混响（`StageReverbConvolver`）与 MR/VR 声场变形**：
   - 引入双 `ConvolverNode` 交叉混音架构：加载当前舞台专属的立体声脉冲响应 IR（`< 120 KB`，48kHz 1.4–2.8s 尾音：`prism-nova` 体育馆反射、`celestial-pavilion` 湖面开阔泛音、`abyssal-aurora` 冰川石殿深邃长混响、`cyber-observatory` 金属穹顶太空回声），同时内置一条 `0.25s` 紧凑室内早期反射 IR 代表 `MR 真实房间`；
   - **声随景变**：混响干湿比实时绑定 `director.reveal`——当蓝图波从 MR 房间构筑为 VR 圣殿时，声场从紧凑的真实房间反射平滑膨胀为宏大的圣殿穹顶混响！
4. **尺度声学变形（Scale-Morphing DSP）与颗粒搓盘（Granular Scrub）**：
   - 当 `palmMode` 激活（舞者缩为 `15cm` 落入掌心）时，配乐平滑插入 `280Hz` 高通滤波 + `3.2kHz` 音乐盒共鸣峰并将主声源 HRTF 锚定至双掌中心 `0.35m` 近场双耳区；恢复大舞台时扫频释放 `35–80Hz` 澎湃低频；
   - 子弹时间进入瞬间触发 `220ms` 经典黑胶 **Tape-Stop 降调停机音效**；`ChronoDial` 正/倒搓盘时，从当前音轨截取 `45ms` 汉宁窗（Hanning Window）音频颗粒按搓盘速率重叠触发，实现**丝滑有声倒带与慢放保调听感**；
   - 母带总线末端串联柔和 `DynamicsCompressorNode`（`threshold: -6dB, knee: 12dB, ratio: 4:1, attack: 0.003s, release: 0.15s`），确保多重打击乐 Stinger 与响指 Sub-Drop 叠加绝不削波爆音。
5. **物理碰撞拟音（Rapier Collision Foley）与 WebXR 手柄触觉（`WebXRHaptics`）**：
   - 在 `physics.js` 步进中读取刚体接触冲量 $J$：当冲击速度 `> 0.18 m/s`（单刚体 `45ms` 节流）时，按接触面类型（展示桌木质、舞台黑曜石、天宫水面、圣物水晶）在接触点 3D 坐标触发带随机音高微扰（`±7%`）的采样+模态合成碰撞音；
   - 封装 `WebXRHaptics.pulse(hand, amplitude, durationMs)`（兼容标准 `gamepad.hapticActuators[0].pulse` 与 `vibrationActuator.playEffect('dual-rumble', ...)`），覆盖 UI 悬停（`0.08, 8ms`）、按钮点击（`0.35, 18ms`）、抓取/抛掷（`0.45, 25ms`）、指尖触碰高斯（`0.16, 12ms`）、时间搓盘棘轮（`0.22, 6ms`）与响指冲击波（`0.95, 65ms`）。

---

## 7. 第五乐章：次世代视觉特效与“舞台 × 4DGS 光学无缝缝合”图形契约

### 7.1 共享高斯渲染核（`GaussianRenderCore`）消除多演员冗余

- 重构 `ar/gaussian-renderer.js` 与 `ar/actor.js`：将所有无状态的 WebGL Program（`FTC`、`PLY`、`Anchor v3`、`SOG`、`Chunk-4DV`、`Composite`、`CoreDepthStamp`、`PlanarReflection`）以及全眼分辨率 `accumFbo` 抽离到由 `gl` 上下文 `WeakMap` 持有的单例 `GaussianRenderCore`；每个 `ActorPlayer` 仅持有自身的属性纹理与排序缓冲（`ActorGpuSlot`）。多演员同台时 **FBO 显存立省 $(N-1) \times 24\text{ MiB}$，消除重复 Program 编译**。

### 7.2 契约 A：高置信核软深度回写（彻底解锁 `Pass C` 360° 环绕粒子）

为在不引入粗八角柱空气误遮挡、也不产生发丝硬切边的前提下让 `Pass C` 前景花瓣/冰晶/光绘丝带精确被舞者遮挡：

1. **Float 累积路径（桌面默认 & PICO 高画质档）—— MRT 加权深度 + `colorMask(false)` 核深度印章**：
   - `accumFbo` 挂载双半浮点附件（WebGL2 + `EXT_color_buffer_half_float` 原生支持 `RGBA16F` + `RG16F` 多渲染目标混合）：
     - `COLOR_ATTACHMENT0`（`RGBA16F`）：原有预乘颜色与累积不透明度 $(\sum c_i \alpha_i T_i, \; 1 - \prod(1-\alpha_i))$；
     - `COLOR_ATTACHMENT1`（`RG16F`，独立混合模式 `blendFuncSeparate(ONE, ONE, ONE, ONE)`）：写入单高斯核心加权窗口深度 $(w_i \cdot z_{\text{ndc}}, \; w_i)$，其中权重 $w_i = \alpha_i^2 \cdot \text{step}(0.25, \alpha_i)$ 抑制外围极淡雾边对深度的拉偏；
   - **两步无损合成**（严格遵守状态边界，合成结束后立即 `gl.drawBuffers([gl.COLOR_ATTACHMENT0])` 恢复单目标！）：
     - **Step 1（全色彩柔边混合）**：与现有 `_compositeFloatAccum` 完全一致（`DEPTH_TEST` 关、`depthMask(false)`），将躯干与半透明发丝/薄纱 100% 柔美混合到 `target.framebuffer`；
     - **Step 2（`colorMask(false)` 核深度印章）**：保持绑定 `target.framebuffer`（其持有场景真实硬件 Depth Buffer！），设 `colorMask(false,false,false,false)`、`enable(DEPTH_TEST)`、`depthFunc(LEQUAL)`、`depthMask(true)`，绘制一个全屏三角形采样 `accumTex.a` 与 `weightedDepthTex`：
       ```glsl
       if (accumAlpha < 0.72 || weightSum < 1e-3) discard;
       gl_FragDepth = clamp(weightedZ / weightSum, 0.0, 1.0);
       ```
   - **数学正确性保证**：因为 `colorMask` 全关，Step 2 的 `discard` **绝不会丢弃任何一丝半透明发丝或水袖的颜色**；同时在舞者所有不透明度 $\ge 72\%$ 的实心身体区域，硬件深度缓冲被写入像素级精准的 3D 表面深度！紧随其后的 `Pass C` 流金花瓣、极光冰晶与光绘丝带只需开启常规 `depthTest: true, depthWrite: false`，绕到舞者身后时自动被身体严丝合缝遮挡，绕到身前时自然浮现，**0 空气误遮挡、0 发丝黑边**！
2. **Direct 直接绘制路径（PICO 基础性能档）安全降级**：
   - 当 `accumulation === 'direct'` 时不分配 `accumFbo`：若当前舞台存在近身环绕粒子且 GPU 帧耗时 `< 10.2ms`，可选执行一次超轻量 `stride = 4`（仅 25% 主核、`alpha >= 0.62`、`colorMask(false)`、`depthMask(true)`）核心点深度预印；若进入 `AdaptiveQuality` 降级档，则平滑将环绕粒子约束回外环安全半径，确保 72 FPS 零风险。

### 7.3 契约 B：`1/8` 降采样平面压缩高斯实时倒影（镜水与黑曜石封神接地）

- **适用舞台**：`celestial-pavilion`（无边镜水池，反射平面 $y_{\text{stage}} = 0$）与 `prism-nova`（高光清漆黑曜石主台，$y_{\text{stage}} = 0$）。
- **零重排极速渲染流程（在逐眼循环前或单眼 `1/4` 视口执行）**：
  - 分配一张单通道/低分辨率 `reflFbo`（桌面 `512×512`、PICO `320×320` `RGBA8`，显存仅 **`0.4–1.0 MiB`**，零深度附件）；
  - 将主相机视图矩阵乘以关于 `StageRoot` 台面（$y=0$）的镜像反射矩阵 $\mathbf{M}_{\text{refl}} = \mathbf{T}_{\text{stage}} \cdot \text{diag}(1, -1, 1, 1) \cdot \mathbf{T}_{\text{stage}}^{-1}$，裁剪掉台面以下点（`localY < -0.02`）；
  - **直接绑定当帧已排好序的索引纹理/缓冲**，在顶点着色器中使用 `int splatIdx = texelFetch(uOrderTex, ...)` 但仅绘制 `instanceCount / 8` 个实例（取 `i * 8` 抽样核，将 2D 投影协方差半径乘以 `2.15×` 并软化边缘以自然融合成柔和模糊水影！）；
  - 在 `pavilion-water.js` 与 `prism-nova.js` 地板片元着色器中，用反射视线投影 UV 采样 `uDancerReflectionTex`，叠加**随脚步/节拍扩散的水波法线扰动（`normal.xz * 0.035`）+ 菲涅尔视角衰减 + 离脚距离指数粗糙度衰减**。
- **收益与开销**：单帧仅提交 `~3,000–12,000` 个小尺寸像素高斯，**GPU 耗时 `< 0.38 ms`**，彻底补齐镜水与黑曜石舞台最致命的“舞者无倒影”视觉缺口！

### 7.4 契约 C：乘加暗场剪影重光照、桌面 5 级金字塔泛光 + Light-Wrap 与头显解析星芒

1. **乘加物理近似重光照（升级 `ar/gaussian-effects.js:149-198`）**：
   - 新增 `uniform float uActorExposure`（默认 `1.0`，`Act III Breakdown` 暗场可压至 `0.18`）与 `uniform vec3 uStageAmbientTint`；
   - 公式升级为：
     $$\mathbf{c}_{\text{lit}} = \mathbf{c}_{\text{base}} \cdot \text{mix}(\mathbf{1}, \mathbf{uStageAmbientTint}, 0.22) \cdot uActorExposure + \text{headroom} \cdot (\mathbf{c}_{\text{rim}} + \mathbf{c}_{\text{bounce}})$$
   - 在暗场（`uActorExposure = 0.18`）时，正面受光压暗为深邃戏剧暗调，而逆光边缘项 $\mathbf{c}_{\text{rim}}$ 不乘 `uActorExposure`（反而乘以 `uRimBoost = 1.8`），瞬间塑造出**电影大师级的逆光轮廓剪影（Rim Silhouette）**！常态 `uActorExposure = 1.0` 时对人脸区域（`local.y > 0.72`）保持色相保护，绝不偏色成塑料人。
2. **桌面 `DesktopTarget 2.0`：5 级 Dual-Kawase 金字塔 Bloom + 边缘光学绕射（Light-Wrap）**：
   - 将原单层 `1/4` 5-tap 高斯模糊替换为 **4–5 级渐进降采样/升采样 Dual-Kawase 金字塔链**（`1/2 → 1/4 → 1/8 → 1/16 → 1/32`），消除亚像素亮线闪烁，获得丝绒般宽广的电影辉光；
   - 在 `GaussianRenderCore._compositeFloatAccum` 合成到桌面 `display` 时，绑定 `DesktopTarget` 的 `1/2` 级线性泛光纹理 `uStageGlowTex`：
     ```glsl
     float edgeMask = accum.a * (1.0 - accum.a) * 4.0; // 在 alpha=0.5 边缘达峰值 1.0，内部 alpha=1 与背景 alpha=0 处严格为 0！
     vec3 lightWrap = min(texture(uStageGlowTex, uv).rgb, vec3(2.5)) * uLightWrapStrength * edgeMask;
     outColor = vec4(accum.rgb + lightWrap * (1.0 - accum.a * 0.65), accum.a);
     ```
   - 舞台背后的巨型星门、满月与极光强光从此自然柔和地“浸润”舞者发丝与飞扬水袖的半透明边缘，实现**照片级光学合成**！
3. **PICO 头显零拷贝解析星芒眩光（Analytic Glare Billboards）**：
   - 头显端继续严禁全屏多 Pass Bloom 拷贝；在各舞台高光灯具、星门边缘、琉璃灯芯与全息书晶花处挂载极少量（每台 `8–16` 个实例）视距自适应的**解析星芒/柔光精灵（Anamorphic Streak + Soft Halo Instanced Quads，遵守独立 Alpha 保持混合契约）**，以近乎零带宽开销在头显内点亮璀璨夺目的空气感眩光。

### 7.5 契约 D：微表面 PBR 材质体系、活体建筑机关与双目高光视差恢复

1. **微表面细节 PBR（`Detail Normal + ORM`）**：
   - 扩展 `ThreeStageHost` 舞台材质加载器与 `publish-v2.py`：在保留 `uv1` 全局光照烘焙图（`AO + 双频间接光`）的基础上，允许材质在 `uv0`（高频平铺 `8×–24×`）挂载共享的 `512×512` / `1024×1024` **微表面法线贴图（UASTC KTX2）与粗糙度/金属度细节调制**（黑曜石微晶划痕、拉丝阳极氧化钛、錾刻祥云鎏金浮雕、柱状节理玄武岩微孔），每套舞台新增显存严格控制在 **`<= 5.5 MiB`**。
2. **四套舞台活体动态机关升级**：
   - `prism-nova`：顶部环形桁架 12 盏追光灯头随五幕剧本做真实俯仰汇聚（Breakdown 时 12 束光聚焦舞者头顶一点，Drop 时扇形炸开扫射全场）；
   - `celestial-pavilion`：副歌时水面外围缓升 24 盏流金孔明灯，水波纹精准跟随舞者真实 `footContacts` 脚步落点荡开金色涟漪；
   - `abyssal-aurora`：16 座黑曜石悬浮方尖碑随低音 Sub-Bass 做差速呼吸裂解与极光导光脉动；
   - `cyber-observatory`：三层巨型浑天仪轨道环支持乐章变速咬合锁定（Drop 前一瞬三环对齐发出星门充能脉冲）与背景太空电梯高速光梭穿梭。
3. **双目立体高光视差补偿（`anchor-mlp-gpu.js` & `gaussian-renderer.js`）**：
   - 保持 `AnchorMlpGpuEngine` 每帧单次头心 MLP 推理（避免推理开销翻倍），在顶点着色器绘制左/右眼时，根据当前眼位置 $\mathbf{e}_{\text{eye}}$ 与头心位置 $\mathbf{e}_{\text{head}}$ 的视线夹角差 $\Delta\mathbf{v} = \hat{\mathbf{v}}_{\text{eye}} - \hat{\mathbf{v}}_{\text{head}}$ 及各向异性主轴协方差方向，计算轻量微表面方向高光微偏置（`±4.5%` 亮度立体视差调制），在不增加 MLP Pass 的前提下恢复头显内丝绸服饰与金属头饰的**双目立体光泽感**！

---

## 8. 第六乐章：全新设计软件栈、工业管线 2.0 与全量资产制造规范

### 8.1 软件工具链选型（本机立即可跑 + 专业美术天花板双轨）

- **立即可自动化执行的本地核心栈（零外部采购阻塞）**：
  1. **Blender 4.5.3 LTS（切换本机 RTX 5070 Ti GPU OptiX Cycles 管线）**：将 `tools/stages/scenery.py` 从低采样 `CPU 8–16 samples` 升级为 **OptiX GPU `256 samples` + OpenImageDenoise 高精度烘焙**，渲染出 `2048×1024` 真三维场景反射 `house.hdr`（替代原来的 Python `np.exp` 假斑点图！）并程序化烘焙平铺微表面法线贴图；
  2. **glTF-Transform 4.5.1 + `basisu.exe` + Meshopt**：打包多纹理 PBR 与节点动画；
  3. **Python 离线音频与节拍母带引擎（`tools/audio/`） + FFmpeg 9.1**：本地合成/混音高品质 `48kHz` 立体声 4-Stem `.opus` 示范交响/国风/极光/赛博配乐、4 套空间物理建模脉冲响应 IR `.ogg` 与 45 项多采样混合拟音库，同时完全支持随时热替换为外部专业音乐人交付的商业母带！
- **推荐增配的专业美术/音频商业创作软件（供美术与音乐团队并行精修）**：
  - **材质精雕**：Adobe Substance 3D Designer / Painter（或开源 Material Maker）；
  - **体积星云与流体 Flipbook**：JangaFX EmberGen / Houdini Indie；
  - **多轨配乐与母带**：Ableton Live / Reaper + DearVR MICRO。

### 8.2 三大新管线工具详细规范

1. **`tools/stages/publish-v2.py`（PBR 多纹理 + 动画舞台构建发布器）**：
   - 移除 `assert not doc.get('textures')` 限制；自动识别材质槽：`baseColorTexture`（ETC1S KTX2 sRGB）、`normalTexture`（UASTC KTX2 Linear）、`metallicRoughnessTexture`（ETC1S/UASTC Linear）与 `uv1` `occlusionTexture`（烘焙 AO + 双色间接光 UASTC Linear）；
   - 支持保留 glTF `animations` 节点变换通道（或生成轻量关节变换表），自动校验总三角形预算（`<= 65,000 tris`）、KTX2 解码后显存账本（`<= 28 MiB/台`）并回写 `ar/content/stages/catalog.json` SHA-256 清单。
2. **`tools/pack-gsseq-v4-stream.cjs`（共享权重压缩 + HTTP Range 流式 4DGS 打包器）**：
   - 针对 `.gsseq v3/v4` 大序列痛点：将跨帧不变的全局 MLP 权重表提取到 Header Chunk（单次上传常驻 GPU，每帧立省 `87 KB`）；将帧数据按每 `15–30` 帧切分为独立可寻址 `GOP Chunk`（支持 `DEFLATE/Gzip` 浏览器原生 `DecompressionStream` 零额外 WASM 体积高速流式解压，体积直降 `45%–65%`！）；
   - 配套客户端 `StreamingSequenceSource`：基于 HTTP `206 Partial Content` Range 请求维护“前 1 块 + 当前块 + 预取后 2 块”滑动窗口环形缓存，让 **60–90 秒长篇 4DGS 舞蹈首屏 `< 2.0s` 秒开播放**，且无需每次刷新手动点本地文件选择器！
   - 离线自动几何分析：打包时扫描每帧最低 5% 高斯分位点与速度零点，自动输出高置信度 `footContacts`（激活脚底紧致接触阴影与水面精准脚步涟漪）和每帧躯干质心包络。
3. **`tools/audio/build-show-script.py` & `ar/xr/studio/sequencer.js`（音画剧本生产力闭环）**：
   - `build-show-script.py` 分析任意音频文件的包络、频谱通量（Spectral Flux Onsets）、BPM 与能量段落，自动生成带 `downbeats`、`drops` 与五幕灯光/运镜初稿的 `show.json`；
   - `studio.html` 底部抽屉集成可视化 **`LUMINA Sequencer`**：渲染音频波形、节拍竖线、五幕色块、机位切点与曝光曲线，支持拖拽关键帧实时预览并一键保存 `show.json`。
4. **静态服务与离线打包同步升级（`serve.py` & `tools/package-ar.py`）**：
   - `serve.py` MIME 白名单确认补齐 `.opus`（`audio/ogg` 或 `audio/opus`）、`.ogg`（`audio/ogg`）、`.ktx2`（`image/ktx2`）、`.hdr`、`.woff2`，且对 `.opus/.ogg/.gsseq` 完整支持 HTTP `206 Range` 分段请求；
   - `tools/package-ar.py` 新增 `validate_audio_and_shows()`，校验所有配乐 Stems、IR、SFX 与 `show.json` 的哈希、字节上限与许可证声明。

---

## 9. 全链路性能预算、显存账本、自动化测试与实施里程碑（N0–N5）

### 9.1 PICO 4 Ultra（72 FPS / `13.89 ms`）与桌面端帧预算 & 显存账本

| 资源/耗时项 | PICO 4 Ultra（双目沉浸标准档） | 桌面高精度导演档（1080p–1440p HDR） | 超预算时的 `AdaptiveQuality 2.0` 自动迟滞降级动作 |
| :--- | :--- | :--- | :--- |
| **4DGS 主体 + 触觉力场 + 重光照** | `4.5 – 6.2 ms`（共享单套 `accumFbo` 或 Direct） | `2.0 – 4.2 ms`（Float `RGBA16F` + `RG16F`） | 维持最高优先级，绝不丢帧 |
| **`1/8` 平面倒影预通道（`reflFbo`）** | `<= 0.38 ms`（`320×320`，仅镜水/黑曜石舞台） | `<= 0.25 ms`（`512×512`） | **降级阶梯 2**：平滑淡出舞者实时倒影，退回静态脚底反射光池 |
| **高置信核软深度印章 + `Pass C` 环绕粒子** | `<= 0.55 ms`（粒子数 `350–600`） | `<= 0.45 ms`（粒子数 `1,200–2,400`） | **降级阶梯 3**：关闭核深度印章，环绕粒子退回外围无交叉区 |
| **4D 时空残影分身（仅高潮/手动开启）** | `<= 1.4 ms`（最多 `2` 尊，`stride=10`） | `<= 1.1 ms`（`3` 尊，`stride=8`） | **降级阶梯 1（最先降级）**：GPU `> 10.5ms` 时立即从 2 尊减至 0 尊 |
| **Three PBR 舞台 + 解析星芒 + 曲面 UI** | `2.2 – 3.4 ms`（`<= 32 draws/眼`，0 全屏 Bloom） | `2.5 – 4.5 ms`（含 5 级 Dual-Kawase Bloom + Light-Wrap） | **降级阶梯 4**：缩减体积光锥与细节法线衍生高光 |
| **`ShowAudio 2.0`（WebAudio 独立渲染线程）** | 主线程调度 `< 0.15 ms/帧`（16 槽池零 GC） | 主线程调度 `< 0.10 ms/帧` | 混响 IR 超载时可切直达声（一般由音频线程独立承担） |
| **全链路应用追踪 GPU 显存上限** | **`<= 215 MiB`**（共享 FBO 省去多演员冗余；单舞台纹理 `<= 28 MiB`；音频缓冲驻留 CPU RAM `< 24 MiB`） | **`<= 320 MiB`**（含 5 级金字塔 FBO 与高清纹理） | 切台严格执行“退潮→全量 `dispose()`→加载新台→预热”单驻留策略 |

### 9.2 新增与保留的自动化验证矩阵

- **零回归铁律**：现有 60 个非 ADB 回归脚本（`tools/test-*.cjs`、`tools/test-serve.py`）+ 79 个舞台专项用例必须 **100% 全绿通过**。
- **新增 6 大专项自动化测试脚本**：
  1. `tools/test-audio-hrtf-and-stems.cjs`：断言片头结束后正片 `StemDeck` 持续发声非静音、4 轨相位对齐、`HRTFPannerPool` 连续触发 500 次音效节点数恒定无泄漏、舞台切换混响 IR 正确更替；
  2. `tools/test-ambidextrous-and-controller.cjs`：模拟纯左手、纯右手、纯 PICO 双手柄、手/柄中途热切换 4 种输入流，断言 100% 菜单（含 `StagePill 2.0` → 设置面板 → 退出）、道具抓取、念力、双档响指全路径可达且**零软死锁**，断言面板在转头 `±30°` 时世界坐标静止不逃跑；
  3. `tools/test-foyer-and-prologue.cjs`：验证《星穹前厅》一键首映流与 18 秒“唤醒星核”四阶段交互推进、食指遮挡提示环与超时自动兜底；
  4. `tools/test-5act-director-and-cinematographer.cjs`：验证 `Opening` 到 `gather -> statue -> awaken` 无第 0 帧僵死假人、五幕曝光/暗场剪影/机关速率曲线、8 套样条运镜与节拍切镜无越界穿地；
  5. `tools/test-optical-fusion.cjs`：双目像素级断言① 镜水与黑曜石地板存在非零舞者动态倒影像素；② `Pass C` 测试粒子在舞者躯干后方被 `Core Depth Stamp` 精确遮挡、在舞者手臂空隙处正常透出且发丝边缘无黑边硬切；③ 30 槽位 GL Canary 在新增 MRT / 反射 Pass 后依然 **0 状态污染**；
  6. `tools/test-gsseq-stream-and-gameplay.cjs`：验证共享权重流式 `.gsseq` HTTP 206 分段加载、指尖触碰力场顶点位移响应、舞者胶囊护盾弹开刚体道具、圣物投喂解锁 `Solo` 音轨及时间搓盘正/倒放。

### 9.3 五阶段实施里程碑（N0 – N5）

| 里程碑 | 核心交付内容 | 硬性退出标准（Gate Criteria） |
| :--- | :--- | :--- |
| **N0 · 管线解锁与光学/声学底座探针** | 1. 解锁 RTX GPU Cycles 烘焙与 `publish-v2.py` 多纹理/动画通道；补齐 `serve.py` / `package-ar.py` `.opus/.ogg` Range 与校验；<br/>2. 在双目灰盒探针验证 `GaussianRenderCore` 单例共享 FBO、`MRT Weighted Depth + Core Depth Stamp`、`1/8 平面倒影 FBO` 与 30 槽 GL Canary 零污染。 | 双目探针像素验证遮挡/倒影/Alpha 全绿；30 槽 Canary 0 漂移；既有 60 项回归全绿。 |
| **N1 · `ShowAudio 2.0` 声场觉醒与零死锁空间交互** | 1. 交付 `ShowAudio 2.0`（48kHz 立体声片头、4 套舞台原创/合成 48kHz 4-Stem `.opus` 配乐、4 条空间混响 IR、16 槽 HRTF 池、尺度变形、磁带搓盘与全套碰撞/UI 拟音 + 手柄 Haptics）；<br/>2. 交付 `AmbidextrousInputRouter`（左右手对称 + 手柄激光与全键支持）、懒锚定微曲面 UI、`WristDial`、`StagePill 2.0`、双档零挫败响指及《星穹前厅》+ **18 秒“唤醒星核”无字引导**。 | **彻底终结演中静音与全部 4 项 P0 交互死锁**；首次用户 20 秒内零文字独立开演；音频与控制器自动化回归全过。 |
| **N2 · 五幕影视导演、虚拟摄影与光学无缝缝合** | 1. 交付 `show.json` 五幕戏剧引擎（消除第 0 帧假人，落地粒子凝雕→卡拍破茧、Act III 暗场真剪影、Act IV 全场爆发、星尘无缝换台）；<br/>2. 交付 `DesktopTarget 2.0`（5 级 Dual-Kawase 金字塔 Bloom + 边缘 Light-Wrap）、头显解析星芒精灵、舞者镜水/黑曜石实时倒影与 `Pass C` 360° 环绕花瓣/星尘；<br/>3. 交付 `VirtualCinematographer` 8 套大师样条运镜、`LUMINA Sequencer` 可视化时间轴与 2.39:1 预告片导出器。 | 镜水与黑曜石舞台呈现清晰灵动舞者水影；花瓣 360° 前后自然穿插无硬边；直出首支 60fps 有声五幕电影级实录大片。 |
| **N3 · 五大 3A 游戏化共创魔术与微表面 PBR 舞台精修** | 1. 交付 **4DGS 指尖触觉流体力场**、**空间交响指挥家（3D 光绘丝带 + 1/8 节拍量化 Stinger）**、**时空搓盘与 4D 残影雕塑群**、**舞者柔性护盾 + 四大魔法圣物触媒 + 大小穿梭门** 与 **3D 重力手套念力**；<br/>2. 使用 RTX GPU Cycles 256 采样 + 微表面细节法线/ORM + 2K 真场景 HDRI + 动态机械机关全面重制升级 4 套舞台美术资产。 | 特写机位（`1.2m`）消除塑料感，呈现细腻金属拉丝与石材高光；五大空间魔法玩法全部实测闭环且节拍严格吸附。 |
| **N4/N5 · 流式长片管线、全矩阵耐久压测与正式发布** | 1. 交付 `pack-gsseq-v4-stream.cjs`（共享 MLP 权重 + 流式压缩 + 自动 `footContacts` 标定）与双目高光视差补偿；<br/>2. 完成 30 分钟连续五幕演出 + 高频切台/共创交互压力测试、显存平台期验证、离线便携 ZIP 发行包与 `MANUAL-ACCEPTANCE-V2.md` 真机签收单。 | 全部旧 60+79 测试与新增 6 大测试套件 100% 通过；30 分钟压测 0 崩溃 0 泄漏；输出可直接发行的 LUMINA 2.0 完整产品包。 |
