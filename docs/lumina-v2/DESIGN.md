# PROJECT LUMINA 2.0：《活体剧场与空间交响》次世代影视演出与空间交互系统 — 最终冻结设计与工程执行规范（v2 · 三方交叉评审定稿版）

> **文档状态**：**v2 唯一权威冻结执行规范**（已完成 Codex `gpt-6.3-astra` [`xhigh`] / Codebuddy `kimi-k3.1-pro` [`high`] / Codebuddy `minimax-m4` [`high`] 三方源码与二进制级独立交叉评审，全量吸收 12 项收敛硬伤修正与 6 项分歧裁决；评审档案见 [CROSS-REVIEW.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/CROSS-REVIEW.md)，历史初稿快照封存于 [DESIGN-v1-draft.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN-v1-draft.md)）  
> **冻结日期**：2026-12-16  
> **代码基线**：`D:\Projects\i3DV\4D-Editing-Results`（commit `1907822` + 当前工作树未提交 `SOG v2 / Chunk-4DV v4` 及本地恢复修改）  
> **目标平台优先级**：**PICO 4 Ultra WebXR（双目沉浸 VR / MR 透视，稳态 72 FPS / `P95 ≤ 13.89 ms` 硬红线）+ 桌面高精度导演剧场（WebGL2 HDR）** 为 P0 第一优先级；普通手机 AR（`/ar/`）保持零新增舞台/音频依赖下载。

---

## 1. 产品北极星与“少即是多”的 100 倍精品化总则

### 1.1 核心体验目标（The Golden Experience Loop）

经过三方评审去芜存菁，LUMINA 2.0 坚决拒绝“把 18 种互相打架的手势塞进 2 只手的功能拼盘”，将全部工程与艺术火力集中于**真正能让首次佩戴头显的观众在 60 秒内起鸡皮疙瘩的五项核心闭环**：

1. **【声场灵魂觉醒】**：终结正片无声默片——配备 **48kHz 立体声高品质母带主轨 + 8 槽双耳 HRTF 空间交互声源 + 舞台专属短混响 IR + 节拍量化和谐乐句（Stingers）+ 手柄触觉反馈**，常驻 PCM 内存严控 `< 24 MiB`。
2. **【一触唤醒剧场】**：合并冗长教学与片头为 **`10–12 秒` 一气呵成的《点亮星穹（One-Touch Awakening）》**——黑暗中一颗有空间泛音的星核悬浮前方，伸出任意手轻触（或静观 6 秒自动绽放），流光落入湖面掀起三维舞台构筑与舞者星尘凝雕，卡在音乐第一记重拍破茧起舞。
3. **【编舞与戏剧锁拍】**：拒绝“10 秒动作硬配 90 秒音乐机械复读九遍且掉拍”——建立 **双模式编舞匹配剧本契约（`show.json`）**：对现有 10 秒 `ID01` 交付 `120 BPM` 严格整数小节锁拍的 **`26 秒` 三幕凝练微电影首映版**；对新接入的 `45–90 秒` 同步原声长序列交付完整五幕交响大片。
4. **【有因果的空间共创】**：在 `4.2m` 舒适观演位，发光花瓣/星尘主动飘向观众席，**任意手挥舞或触碰花瓣即按 `1/8` 音符节拍量化触发古筝/交响独奏乐句回应与漫天孔明灯升空**；在 `15cm` 掌上微缩模式下支持**轻拂衣摆星雾微涟漪**，沙盒保留 **1 件精雕主题圣物「流金莲灯」**。
5. **【光学接地与零死锁 UI】**：率先在旗舰垂直切片舞台 **《天宫镜水》（`celestial-pavilion`）** 攻克 **逐眼镜像重排实时水面舞者倒影（`y = -0.38m`）**、**乘加暗场逆光真剪影重光照** 与 **后置零 MRT 核心点深度遮挡**；通过独立首映入口 `premiere.html` 与 `premiere-v2` 输入配置提供**左右手对称、手柄全流程激光可达、不跟头逃跑的世界锚定 5 键控制坞**，同时 **100% 保护旧入口与既有 60 + 79 项自动化回归零破坏**。

---

### 1.2 经三方核验校正的现状源码基线（Fact-Checked Audit Baseline）

| 领域 | 源码与真实二进制核验事实 | LUMINA 2.0 精确工程策略 |
| :--- | :--- | :--- |
| **音频与时钟** | `ar/` 目录 **0 个音频文件**；`ar/xr/objects/stage/intro-score.js:3,73` 为 `24kHz` 单声道；`ar/xr/objects/app.js` 从未调用 `loadTrack()` 且 `scene.js:1238` 开启舞台即关环境音，致正片完全无配乐；`show-audio.js:204-219` 使用 `equalpower` 且未显式断开一次性 `PannerNode`；`webxr-host.js:220-229` 无 `hapticActuators`；传送门/念力/菜单/响指已有基础合成音效（`scene.js:725,1309,1386,1453`）。 | 扩展现有 `ShowAudio`（保留 `trackVoice` 兼容 `test-intro-presets.cjs:76-94`），新增正片立体声主轨 + 短 Stinger 池 + 8 槽 HRTF 复用链 + 单舞台短 Convolver IR + Opus/AAC 双格式探测回退 + 手柄 Haptics。 |
| **演员资产与时长** | 二进制实测：`id01/model.ftc` = **10.0s**（5×2s）、`menggu-dance/model.ftc` = **4.0s**、`dist/I3DV_Anchor_690_v3.gsseq` = **0.4s**（10 帧，且**逐帧 87,040B MLP 权重 SHA-256 哈希全部不同**！）、`dist/Latin_Solo...v4.gsseq` = **16.0s**（400 帧，23.2 万峰值点，3.59 GB，已占用 `version: 4, codec: 'chunk-4dv'`）。`actor.js:208` 按 `position % duration` 硬回绕。 | 严禁假定 Anchor v3 权重跨帧恒定，严禁占用 `v4` 版本号；短演员走 120 BPM 整小节短篇剧本，长编舞资产作为解锁 45–90s 五幕长剧本的前置 Content Gate（G2）。 |
| **导演与开场交接** | `renderer.js:225-240` 已接线 `FX_MODE_STATUE / AWAKEN`，但 `director.js:96` + `scene.js:1517` + `renderer.js:244` 在舞台 `Opening` 中未使用它们，而是让第 0 帧静态演员以 `opacity *= progress²` 硬淡入；且 `scene.js:364` `canPerform` 不含 `statue`；亮台后 `director.js` 无分幕编排。 | 保持 `canPerform` 可运行态不死锁，在 `StageDirector` 渲染快照层驱动 `Opening` 末段星尘聚雕（`gather -> statue`）并在正片首记重拍触发 `awaken` 破茧起跳；亮台后由 `show.json` 驱动多幕灯光、曝光与建筑机关。 |
| **空间 UI 与输入** | `StagePill`（`stage/pill.js:18-27,31-33,84`）**已是世界懒锚定且支持手柄扳机**，但点 `菜单`（`scene.js:1192`）切出的主面板 `panel.js` 刚性绑在 `viewerMatrix` 右偏 `19.4°`（`scene.js:1316` 转头逃跑）且 `scene.js:49` 仅接受右手 Hand，导致手柄软死锁与左手不可用；`hand-interaction.js:8,110-169` 已有 `1440ms` 蓄力响指与隐藏的 `?snap=quick`；`scene.js:1284` 正式演出打响指会直接退场；`intro-book-card.js:143-148` 在 `hybrid` 模式抹掉了翻页提示。 | 通过引擎级 `profile: 'premiere-v2'` 解锁双手手性归一化对称路由、全面板手柄激光与按键可达、主面板世界空间平面懒锚定、瞬发+蓄力融合响指、演中响指转交音乐共创，并修复书卡 `hybrid` 提示。 |
| **混合渲染与舞台** | 共 6 个高斯相关 Shader Program；`anchor-mlp-gpu.js:328-343` 单实例仅持有一套 `activeResource`；`pavilion-water.js:53,93` 水面在局部 **`y = -0.38m`**（中央玉台 `y = 0`），`prism-nova.js:100` 镜面在 `y = 0`，且均无舞者倒影；`gaussian-effects.js:174` 锁死 `+0.073` 加法提亮无法暗场剪影；`publish.py:36,85-95` 禁外部贴图且重建 `catalog.json` 会覆盖非模型条目；`Stage/assets.js:120-139` 未保留 `gltf.animations`。 | 拆分无状态 `GaussianSharedDevice` 与每演员独占 `ActorGpuSlot`；实现逐眼 `<=8,192` 稳定子集重排倒影、乘加暗场剪影重光照、后置 `colorMask(false)` 核心深度印章；升级非破坏性 `publish-v2.py` + RTX GPU Cycles 烘焙 + `AnimationMixer`。 |

---

## 2. 兼容隔离架构与不可破坏的七大工程契约

### 2.1 双入口与引擎级双 Profile 隔离（100% 保护 60 + 79 既有回归）

为彻底消除“新交互/新默认项打爆 12 条既有自动化测试硬断言”的风险，严禁通过检测 Playwright/UA 作弊，而是采用**公开、正交的双入口 + 引擎级显式 Profile 注入架构**：

| 维度 | `legacy-v1`（既有入口默认，100% 回归保绿） | `premiere-v2`（全新旗舰首映入口默认） |
| :--- | :--- | :--- |
| **HTML 与启动脚本入口** | 保持 `Start-Lumina.cmd` / `Start-PICO.cmd` → `/ar/xr/review.html`、`studio.html`、`/ar/xr/index.html` 原样不变 | 新增 **`Start-Premiere.cmd` / `Start-PICO-Premiere.cmd` → `/ar/xr/premiere.html`**（及 `?profile=v2` 参数） |
| **WebXR 会话特征请求** | `hands/room` 模式保持 `requiredFeatures: ['local-floor', 'hand-tracking']`（保护 `test-xr-objects-ui.cjs:301`） | 观赏会话 `requiredFeatures: ['local-floor']`，`optionalFeatures: ['hand-tracking', 'plane-detection', 'anchors']`，纯手柄可直入 |
| **输入路由与手性** | 保持右手射线/抓取、左手 `1440ms` 蓄力响指、演中再次响指退场（保护 `:304,312,372`、`test-stage-pill.cjs:60,87`、`test-xr-snap.cjs:183`） | 启用 `AmbidextrousInputRouter`：左右手手性归一化对称操作、手柄全面板激光可达、瞬发+蓄力双档响指、演中响指驱动音乐共创 |
| **空间控制坞与面板** | 保持原 8 键 `StagePill` 与原 `panel.js` 契约（保护 `test-stage-pill.cjs:106`） | 首屏高命中率 **5 大键 `StagePill 2.0`** + **世界空间平面懒锚定二级面板**（含醒目 `[退出]`） |
| **道具目录与自适应结构** | 保留 `human_100k` 在 `objects/catalog.json`；`adaptive.effects` 严格保持 `{bloom, beams, particles, pool}` 4 键（保护 `test-adaptive-quality.cjs:107` `deepEqual`） | 观众 UI 过滤测试件并置顶「流金莲灯」；新增光学开关挂载于独立只读属性 `adaptive.opticsV2`（`{reflection, coreDepth, detailPbr}`） |
| **GL Canary 与显存账本** | **原 30 槽 `tools/stages/canary.js` 一字不改**（保护 `assert-probe.cjs:35` 与 `receipt.py:74`）；`diagnosticsSnapshot().ledger` 原字段算术不变（保护 `soak-report.cjs:137-144`） | 新增独立 `tools/stages/canary-v2.js` 扩展校验 `COLOR_WRITEMASK`、纹理槽与 FBO 绑定；新增 `ledger.sharedDeviceBytes` 独立统计字段 |

### 2.2 高斯渲染资源两层拆分契约（`GaussianSharedDevice` + `ActorGpuSlot`）

严禁将 `ARGaussianRenderer` 或 `AnchorMlpGpuEngine` 粗暴全局单例化：

1. **`GaussianSharedDevice`（每 `WebGL2RenderingContext` 引用计数共享，随 Context Loss 代次 `contextSerial` 销毁重建）**：
   - 仅持有**完全无状态**的编译后 Shader Programs（`float`、`sog`、`chunk4dv`、`anchor`、`composite`、`coreDepthStamp`）、静态只读 LUT，以及**单次绘制内原子借用、绝不跨 Actor 持有的临时画布池**（单套按 `maxEye` 分配的 `accumFbo [RGBA16F + DepthRB]` 与单套 `reflFbo [RGBA8]`）。
   - **Uniform 全量覆写铁律**：共享 Program 在每次 `drawSlot()` 入口必须显式全量写入全部 `SHARED_UNIFORMS`（含未启用特效的零值复位：`uLensMode = 0`、`uStageLight = 0`、`uActorExposure = 1`、`uTouchCount = 0`），严禁依赖上次绘制遗留的 Program Uniform 状态。
2. **`ActorGpuSlot`（每 `ActorPlayer` 实例严格独占）**：
   - 独占持有该演员的属性纹理、双缓冲排序 `orderBuffer` 与 VAO（含主序 VAO 与 `stride=4` 深度印章副 VAO、固定 `<=8,192` 代表核反射 VAO）、**独立的 `AnchorMlpGpuEngine` 展开输出纹理 `activeResource`**、独立异步上传队列、`AbortController` 与每演员专属显存统计。
   - 废除异步排序回调直接改写渲染器隐式 `this.resource` 的竞态模式，改为 `actor.drawView(..., slot)` 显式传入当前就绪 `slot`。

### 2.3 逐帧与逐眼精确渲染编排管线（v2 修正定稿）

```mermaid
flowchart TD
    FrameStart["帧入口 (双眼共享单次计算)\n1. ShowTransport.tick() -> 输出单调 scoreTime / stageTime / actorClipTime\n2. InputOwnershipStack.resolve() -> 单手单消费者意图仲裁 + 手柄 Haptics 提交\n3. StageDirector2.tick() -> 多幕曝光/灯光/AnimationMixer机械姿态/镜头快照\n4. ObjectPhysics.advance() -> 刚体步进 + 独立过滤组胶囊触发器 + 碰撞Foley\n5. 各 ActorPlayer.prepareFrame() -> 主视角排序 + 各自独立槽位 GPU MLP 展开"]

    FrameStart --> B0["GL 状态边界 0：GPU MLP 结束后 resetSharedState (MRT/Unpack/Sampler 清零)"]
    B0 --> MainClear["唯一主帧缓冲清屏：MR/X-Ray 清透明黑 (0,0,0,0)；纯 VR 清不透明黑 (0,0,0,1)"]
    MainClear --> EyeLoop["逐眼循环 (Eye = Left / Right / Desktop Mono)"]

    subgraph PerEyeRefl["Step E1 · 逐眼镜像重排平面倒影 (仅镜水/黑曜石舞台且 opticsV2.reflection 开启)"]
        R1["按当前眼 viewMatrix 与完整舞台平面镜像矩阵 S (天宫 h=-0.38m / 星穹 h=0m)\n对固定 <=8,192 代表核子集做镜像视线 12-bit 桶重排 (<0.08ms)"]
        R2["绑定共享低分 reflFbo (PICO 320x320 / 桌面 512x512 RGBA8) 清透明黑 ->\n绘制重排后代表核 (半径补偿 2.65x + 能量归一化) -> 立即供本眼 Pass A 采样"]
        R1 --> R2
    end

    EyeLoop --> R1
    R2 --> PassA["Step E2 · Pass A (Three.js 建筑/微表面PBR/水面采样本眼 reflFbo + 舞者后方光锥 + 解析星芒)"]
    PassA --> LensPunch["Step E3 · X-Ray Lens Punch (仅透视会话且透视镜开启时清镜内舞台色与深度=1.0)"]
    LensPunch --> DesktopBloom["Step E4 · 仅桌面端：5级 Dual-Kawase 金字塔 Bloom -> ACES 写入 display (保留共享深度与线性辉光纹理)"]
    DesktopBloom --> OpaqueNative["Step E5 · 原生不透明层：虚拟手 + 实体操作台 (更新 hasOpaqueDepth)"]

    OpaqueNative --> B1["GL 状态边界 1 (Three -> Native GaussianSharedDevice)"]

    subgraph PassB["Step E6 · Pass B (原生高斯颜色层 + 后置核心点深度印章)"]
        DrawLayers["按对象中心排序 drawLayers 完整绘制全部 4DGS 演员与 3DGS 道具颜色\n(Float路径单附件 RGBA16F 合成；桌面端按轮廓梯度叠加受控 Light-Wrap；片元执行乘加暗场剪影重光照)"]
        PostDepthStamp["全部高斯颜色绘制完毕后 (仅当 Pass C 有环绕粒子且 opticsV2.coreDepth 开启)：\n对主舞台唯一主角执行单次 colorMask(false,false,false,false) + depthFunc(LESS) + depthMask(true)\n使用副 VAO (stride=4) 仅光栅化 alpha >= 0.58 核心点真实透视深度 (uLens 镜内显式 discard！)\n结束后立即恢复 colorMask(true,true,true,true) 与默认深度状态"]
        DrawLayers --> PostDepthStamp
    end

    B1 --> DrawLayers
    PostDepthStamp --> B2["GL 状态边界 2 (Native -> Three resetState + 绑回当眼 xrRT/display + viewport/scissor)"]

    subgraph PassC["Step E7 · Pass C (前景环绕花瓣/光绘与世界锚定空间 UI)"]
        WrapVFX["遵守同一 uLens 遮罩的前景流金花瓣 / 飞向观众席的互动花瓣 / 挥手流光轨迹\n(开启 coreDepth 时真实绕行舞者前后；关闭时自动走外环零穿帮安全轨道)"]
        WorldUI["世界空间懒锚定 5 键 StagePill 2.0 及平面二级菜单卡片"]
        WrapVFX --> WorldUI
    end

    B2 --> WrapVFX
    WorldUI --> B3["GL 状态边界 3 (Three -> 原生活跃单手/手柄体积激光束 + 桌面最终 FXAA 输出)"]
```

---

## 3. 核心光学与图形算法精确数学规范（经三方纠偏）

### 3.1 逐眼平面镜像重排实时倒影（契约 B-v2）

1. **精确舞台局部高度与世界镜像矩阵**：
   - 每个支持反射的舞台显式声明局部反射平面高度 $h_{\text{local}}$：
     - **`celestial-pavilion`（天宫镜水）**：严格取 `pavilion-water.js:53,93` 真实水面高度 **$h_{\text{local}} = -0.38\text{ m}$**（同时在片元采样时结合中央玉台半径 `R = 2.398m` 与观察仰角正确裁剪被玉台边缘挡住的近台死区）；
     - **`prism-nova`（星穹棱镜）**：取黑曜石清漆台面 **$h_{\text{local}} = 0.0\text{ m}$**。
   - 设当前帧 `StageRoot` 世界变换矩阵为 $\mathbf{M}_{\text{stage}}$（已对齐 `RoomAnchor` 参考空间，含舞台平移与 `yaw`，绝不二次叠加 `RoomAnchor`），则世界空间平面镜像矩阵为：
     $$\mathbf{S} = \mathbf{M}_{\text{stage}} \cdot \mathbf{T}(0, h_{\text{local}}, 0) \cdot \text{diag}(1, -1, 1, 1) \cdot \mathbf{T}(0, -h_{\text{local}}, 0) \cdot \mathbf{M}_{\text{stage}}^{-1}$$
   - 对当前眼 `view`（视图矩阵 $\mathbf{V}_{\text{eye}}$，投影矩阵 $\mathbf{P}_{\text{eye}}$），构造等效镜像视图矩阵 $\mathbf{V}_{\text{refl}} = \mathbf{V}_{\text{eye}} \cdot \mathbf{S}$（注意行列式为 `-1`，高斯 2D 协方差投影 $\mathbf{J}\mathbf{W}\mathbf{\Sigma}\mathbf{W}^T\mathbf{J}^T$ 为二次型天然保持正定，仅需在顶点裁剪掉舞台局部 $y_{\text{stage}} < h_{\text{local}} + 0.01\text{ m}$ 的平面以下点）。
2. **稳定代表核固定子集 + 逐眼 12-bit 极速重排（彻底消灭乱序、闪烁与点数爆炸）**：
   - 模型/序列槽初始化时，按确定性低差异步长预选一份**固定 `splatId` 代表集** `reflSubsetIds`，硬封顶 **`M <= 8,192` 个点**（例如 10 万点选 8,192 点，23.2 万点 `v4` 依然只选 8,192 点，绝不随模型膨胀超预算！）；
   - 在每眼绘制前，利用镜像视图矩阵 $\mathbf{V}_{\text{refl}}$ 的第 3 行（镜像视线深度轴）对这 `M <= 8,192` 个代表点执行一次紧凑 `Uint32` 12-bit 计数桶排序（8,192 次乘加与桶排在单线程耗时 **`< 0.08 ms`**），上传至 `32 KB` 的 `reflOrderBuffer`；
   - 绘制时将 2D 高斯核协方差半径放大 **`2.65×`**（面积补偿 $2.65^2 \approx 7.02$），不透明度按能量守恒乘以 $\min(1.0, \text{stride} / 2.65^2) \times 0.78$，渲染入单张复用 `reflFbo`（PICO `320×320`、桌面 `512×512` `RGBA8`），供当眼 `Pass A` 水面/地板材质叠加水波法线微扰与菲涅尔距离衰减采样；右眼循环随即覆写同一 `reflFbo`，**双目视差 100% 严丝合缝，显存仅增 `< 1 MiB`**。
   - **Three.js 桥接生命周期**：通过 `threeRenderer.properties.get(threeReflTexture).__webglTexture = reflFbo.texture`（或受控外部纹理包装）桥接，并在 `ThreeStageHost.dispose()` 与 Context Loss 时严格解绑，防止 Three 与原生双重删除。

### 3.2 零 MRT 后置单主角前景深度印章（契约 A-v2）

- **仅在 `drawLayers` 完成全部 4DGS 演员与 3DGS 道具的颜色混合之后执行**（绝不干扰多演员与透明道具之间的原有混合层次）：
  1. 绑定当前目标帧缓冲（已含舞台不透明硬件深度），设置 `gl.colorMask(false, false, false, false)`、`gl.enable(gl.DEPTH_TEST)`、`gl.depthFunc(gl.LESS)`、`gl.depthMask(true)`、`gl.disable(gl.BLEND)`；
  2. 绑定主舞台 C 位演员的副 VAO（`gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 16, 0)`，`stride = 4` 稳定子集）；
  3. 片元着色器内计算该高斯核在该像素处的瞬时不透明度 $a = \alpha_i \exp(-\frac{1}{2}\mathbf{d}^T\mathbf{\Sigma}_{2D}^{-1}\mathbf{d})$：
     - 若处于 X-Ray 透视镜孔径内（复用逐眼 `uLens` 锥体判定）：**立即 `discard`**（100% 保护 X-Ray 镜片透视契约！）；
     - 采用带帧稳态蓝噪微抖动（`0.56 + 0.04 * ign(gl_FragCoord.xy)`，无时间帧跳变以防 Popping）的阈值：若 $a < \tau$ 则 `discard`；否则依靠硬件 `DEPTH_TEST (LESS)` 自然保留最靠近相机的**真实最前景表面硬件深度**（彻底解决“前后手臂平均深度落入空气”的数学缺陷！）；
  4. 绘制完毕立即执行 `gl.colorMask(true, true, true, true)`、`gl.depthMask(true)`、`gl.disable(gl.DEPTH_TEST)`。
- **诚实边界与降级**：该机制明确定义为**“面向稀疏前景小粒子（如天宫流金花瓣）的近似前向遮挡场”**，仍严禁大面积半透明烟雾墙横切舞者；在 PICO `Direct` 基础档或 GPU 帧耗时 `> 10.5 ms` 时自动关闭该印章并将花瓣平滑约束回外环无交叉轨道。

### 3.3 乘加暗场真剪影重光照与受控轮廓梯度 Light-Wrap（契约 C-v2）

1. **乘加双通道重光照（`ar/gaussian-effects.js` 升级）**：
   - 新增 `uniform float uActorExposure`（中性默认值 `1.0`，此时与原画面逐像素兼容！）与 `uniform float uRimBoost`（默认 `1.0`）、`uniform vec3 uStageTint`（默认 `vec3(1.0)`）；
   - 在暗场（如 `Breakdown` 屏息幕 `uActorExposure = 0.20, uRimBoost = 1.9`）时，正面漫射基底乘以 `uActorExposure` 真实压暗，而掠射角逆光轮廓项 `edge` 独立乘以 `uRimBoost` 不随正面压暗——**首次让烘焙光照的 4DGS 舞者真正融入剧场暗场，呈现出震撼的月光/极光逆光金边剪影**！同时保留 `local.y > 0.70` 头部色相保护，常态绝不偏色。
2. **色彩空间一致的轮廓梯度 Light-Wrap（仅桌面 `DesktopTarget 2.0`）**：
   - `DesktopTarget 2.0` 升级为 **5 级 Dual-Kawase 金字塔泛光**（`1/2 → 1/4 → 1/8 → 1/16 → 1/32`）；
   - 为避免线性 HDR 辉光直接加到显示域 sRGB 高斯上产生过曝，以及避免 `a*(1-a)` 把整片半透明纱衣内部染白：在 `_compositeFloatAccum` 中对 `accumTex.a` 做 `2×2` 邻域差分估算真实轮廓梯度 $g = \text{clamp}(\|\nabla \alpha\| \cdot 3.5, 0, 1) \cdot (1 - \alpha)$，并将采样到的 `1/2` 泛光经与舞台相同的软膝色调压缩转入显示域后，仅沿真实外轮廓 $g$ 注入柔和背光浸润。

---

## 4. 音频、三域时钟 Transport 与编舞匹配剧本规范

### 4.1 `ShowAudio 2.0` 低内存高保真架构（总常驻 PCM `< 24 MiB`）

```mermaid
flowchart LR
    Bed["立体声母带主轨 (Main Mix Bed)\n.ogg(Opus) + .m4a(AAC) 双编码保底\n流式/单舞台按需解码 (<18 MiB PCM, 切台即释)"] --> MusicBus["立体声音乐直达总线\n(+ 掌上模式 280Hz 高通八音盒变形滤波)"]
    Stingers["常驻节拍量化乐句池 (8-12条 <1.5s 短采样)\n古筝扫弦 / 箫泛音 / 冰川圣咏 / 星门重击 (<5 MiB PCM)"] --> HRTF["8槽复用 HRTF 空间声道池\n(距离优先级抢占 + 空气吸收低通滤波)"]
    Foley["交互与物理碰撞拟音\n星核水晶音 / 花瓣回流 / 刚体碰撞"] --> HRTF
    MusicBus --> Convolver["单舞台短脉冲卷积混响 (ConvolverNode <=1.6s)\n随 director.reveal 平滑调节干湿比"]
    HRTF --> Convolver
    MusicBus --> Master["Master 总线 (-3dB 母带余量 + DynamicsCompressor 防削波)"]
    HRTF --> Master
    Convolver --> Master
```

1. **彻底根治内存与兼容性隐患**：
   - 废除 PICO 端 4 条 90 秒长 Stem 全量 `decodeAudioData`（节省 `>115 MiB` RAM！）；每套舞台采用 **1 条 48kHz 高品质立体声主混音轨 + 专属短促和谐乐句 Stinger 库（每条 `0.6–1.5s`）**；切换舞台时显式切断并清空上一舞台 `AudioBuffer` 引用；
   - 同时构建 `.ogg`（Opus）与 `.m4a`（AAC-LC）双文件，运行时调用一次 `10ms` 静音探测帧自动选取当前浏览器原生硬件解码格式；
   - `HRTFPannerPool` 固定池化 **8 条持久 `Gain -> BiquadLPF -> Panner(HRTF)` 声道链**（按 `gain / distance` 优先级做平滑 `6ms` Voice Stealing），每次发声仅创建一次性 `AudioBufferSourceNode` 并在 `onended` 断开释放；
   - `serve.py` 与 `tools/stages/review.py` 同步注册 `.opus` / `.ogg` / `.m4a` / `.mp3` MIME，并将 `serve.py` 的 HTTP `206 Partial Content` Range 支持扩展至 `(.ftc, .gsseq, .ogg, .opus, .m4a, .mp3)`（同时处理 `If-Range` / `416` 边界）。

### 4.2 三域解耦时钟 `ShowTransport`（零死锁、零掉拍）

1. **`scoreTime`（音乐与舞台剧本主时钟）**：
   - 正片一旦激活，严格单调跟随主音轨硬件输出时间戳 `ShowAudio.outputTime(frame.displayTimeSeconds)`（静音时回退确定性 BPM 时钟）；
   - **合并式开场零跳变**：在 `premiere-v2` 的《一触唤醒》中，音轨从 `t = 0` 即作为统一连续曲目启动（前奏星核环境引子 → 唤醒上升 Riser → 第一个重拍 `firstDownbeatSec` 进入正片律动），**彻底消除 `Opening.finish()` 归零重开音源的断层**！（在 `legacy-v1` 的 5 套传统 `intro.json` 预设下，完全保留原 `intro-score.js`（升级 48kHz 双声道）并在 `Opening.finish()` 时干净启动正片主轨，确保 `test-intro-presets.cjs` 14 节点 `<= 40ms` 断言 100% 原生通过）。
2. **`actorClipTime`（演员编舞对齐时钟）**：
   - 严禁在音乐正常推进时对循环演员做会导致相位永久落后的裸 `0.28×` 异步慢放；
   - 在开场唤醒凝雕窗口（`scoreTime < awakenAtSec`），保持 `actorClipTime = 0`，同时向渲染快照注入 `actorFx = 'gather' -> 'statue'`（不改动 `scene.display.phase` 阻塞 `canPerform`，彻底规避时钟自锁！）；
   - 抵达 `awakenAtSec`（精确对齐音乐第一记重拍）时触发 `0.95s` `FX_MODE_AWAKEN` 色彩冲击波，同时推进 `actorClipTime = scoreTime - awakenAtSec`。
3. **`previewSeekTime`（仅桌面导演台独立时间轴定位）**：
   - 桌面 `studio.html` 拖动进度条时暂停正式播放、取消排队中的节拍 Stinger，松手后在目标位置原子同步重锚主音轨与演员帧。

### 4.3 双模式编舞匹配剧本契约（彻底解决 10s 短循环 vs 长剧本矛盾）

每套舞台的 `ar/content/stages/<stage-id>/show.json` 显式支持根据当前演员真实时长自动匹配的**双轨剧本档位**：

1. **短篇首映剧本（`shortForm`：适配 `10.0s ID01` / `16.0s Latin v4`，立即可验收！）**：
   - 对 `ID01 (10.0s)` 严格锁定配乐 **`BPM = 120.0`**（每拍 `0.500s`，`10.0s` 精确等于 **20 拍 = 5 个完整 4/4 小节**，循环接缝 0 毫秒拍点漂移！），总成片时长控制在黄金 **`28.0 秒`**，绝不复读 9 遍：
     - **`0.0s – 6.0s`（邀请与唤醒）**：暗场一点金光与古筝泛音 → 轻触点亮（或 6s 自动落湖）→ 蓝图波贴水荡开构筑天宫亭台，舞者星尘凝聚为月下青玉呼吸雕像；
     - **`6.0s – 16.0s`（第一幕 · 月下独白，第 1 遍完整 10s 动作）**：第一记重拍金波破茧起舞；环境压暗留白，单束冷月追光，水面浮现灵动舞者倒影；`12.0s` 一片流金发光花瓣飘至观众近前邀约触碰；
     - **`16.0s – 18.0s`（第二幕 · 屏息剪影，1 小节 4 拍蓄势定格）**：配乐抽干仅余空灵箫声与心跳低频，`uActorExposure` 压至 `0.22`、`uRimBoost = 1.85` 化作绝美月光金边逆光剪影；
     - **`18.0s – 28.0s`（第三幕 · 万象流金高潮与余韵，第 2 遍完整 10s 动作）**：重拍轰然绽放！24 盏流金琉璃灯缓升夜空、古筝华彩主奏全开、漫天流金花瓣环绕飞舞（观众挥手即在最近 `1/8` 拍炸开古筝扫弦与金色水波纹）；至 `26.2s` 舞者随乐音渐弱化作漫天向上飞升的流萤金尘完美收束（提供 `[再演一场]` / `[切换舞台]` 柔和浮层）。
2. **长篇交响剧本（`fullSymphony`：`45–90 秒`，G2 长编舞资产就绪即自动匹配）**：
   - 配套 `choreography.json` 元数据：记录原始录制音乐 SHA-256 与时间码偏移 `musicOffsetSec`、动作自然呼吸点/高潮帧时间戳、经双脚聚类+时间连续性平滑+人工复核的高置信 `footContacts` 序列（驱动天宫水面精准脚步涟漪与接触阴影），呈现完整五幕影视歌舞大片。

---

## 5. 空间交互、输入独占仲裁与舒适度详细规范（`premiere-v2`）

### 5.1 单手单消费者输入仲裁栈（`InputOwnershipStack`）

为彻底消灭多手势撞车，每个活跃输入源（`left-hand`、`right-hand`、`left-controller`、`right-controller`）每帧按以下严格优先级自顶向下唯一消费，且**追踪中断恢复或手/柄切换后必须先回到中立姿态（Neutral Hysteresis）方可触发新动作**：

1. **P1 · 系统级退出与 UI 持续锁存（Active UI Latch）**：正在瞄准/按压 `StagePill 2.0` 或二级设置面板时，100% 屏蔽该手的响指、挥手共创、念力与抓取；
2. **P2 · 已持握物理对象（Held Prop / Portal）**：已抓起「流金莲灯」或传送门时，直至松手前独占该手；
3. **P3 · 序章微光目标（Prologue Star-Core）**：开场星核存活期内，伸手进入星核 `22cm` 热区或射线点击优先点亮星核；
4. **P4 · 显式双掌模式（Cupped Palm Dancer / X-Ray Ring）**：
   - 双手掌心朝上（`normal.y >= 0.48`）且小指内侧并拢 `<= 4.5cm` 稳定保持 `280ms` → 召唤 `15cm` 掌上微缩舞者（期间另一只手若微拂衣摆则触发近场星雾微涟漪）；
   - 双手拇指+食指拼合圆环 → 开启 X-Ray 魔术透视镜（复用既有 `650ms` 冷却锁防止松手误触发 Reality Rip）；
5. **P5 · 演中空间交响共创（Spatial Maestro，仅在正式演出播放态且非 UI 瞄准区生效）**：
   - **近场互动花瓣**：触碰飘至身前（`0.75m – 1.15m` 舒适区）的发光花瓣 → 花瓣化作金色流光弧线飞回舞台中心，在下一记 `1/8` 拍炸开水面金色涟漪环与和谐乐句 Stinger；
   - **挥手/瞬发响指合奏**：横向/上扬挥手（速度 `> 2.0 m/s`，单次冷却 `450ms`）或打响指（融合 `<260ms` 瞬发与 `950ms` 蓄力，演中**绝不触发退场**！）→ 指尖即刻绽放微光前导音，主声光回应严格吸附至下一记 `1/8` 音符节拍点！

### 5.2 左右手手性归一化与最低能力手柄 100% 可达

1. **手性镜像归一化（Chirality Normalization）**：
   - 修复 `scene.js:53-55` 关节叉乘方向依赖右手系的问题：提取手掌局部正交基时按 `handedness === 'left' ? -1 : 1` 翻转横轴叉乘符号，使左手的掌心外法线、俯仰/偏航角速度与捏合判定与右手严格对称；
   - 双手同时追踪时，仅渲染**当前瞄准面板或最近一次执行捏合的主导手**激光束，避免双射线交叉干扰视觉。
2. **W3C 标准手柄保底可达契约**：
   - 不依赖特定厂商私有扩展键（按钮 4/5 仅作可选快捷键）；**所有核心操作（点亮星核、操作 5 键控制坞、展开二级设置面板、切换舞台、抓投流金莲灯、退出会话）在仅有 `targetRaySpace` 射线 + 单一主扳机 `buttons[0]` 时 100% 完整可达**！
   - `XRHandGuide` 为活跃手柄渲染柔和渐变体积激光束与悬停磁吸圆点，彻底消灭盲狙与点进菜单后的软死锁。

### 5.3《星穹前厅（`premiere.html`）》、5 键控制坞与舒适度护栏

1. **轻量高颜值《星穹前厅》**：
   - 采用高清精修舞台静态剧照 + CSS/Canvas 轻量微光星尘背景（首屏 **0 个 `.glb` 预下载、0 额外 WebGL 上下文开销**！），点击 **`[步入星穹剧场]`** 在同一用户手势事件内原子执行 `showAudio.unlock()` 与 `xr.requestSession()`，零跨页手势丢失。
2. **5 大键高容错 `StagePill 2.0` + 世界空间平面懒锚定二级面板**：
   - `premiere-v2` 下控制坞首屏精简为 **`[播/停]`、`[VR/MR]`、`[换台]`、`[更多 ⋯]`、`[退出]`** 五枚宽大按键（单键物理宽度 `> 11cm`，极易点击）；
   - 点击 `[更多 ⋯]` 在控制坞上方 `18cm` 展开**世界空间平面懒锚定二级面板**（重播、静音、掌上舞者、透视镜、舒适低运动开关、进入沙盒布置），采用与平面网格 100% 精确匹配的射线-平面求交（规避弯曲面板点击偏移），转头绝不逃跑！
3. **全链路 VR 舒适度与光敏保护（Comfort & Photosensitivity Guard）**：
   - 所有近场互动引导物（星核、飘来花瓣）严格限制在距眼 **`>= 0.72m`** 舒适辐辏区，绝不贴脸飞向眼睛；
   - 限制全场曝光瞬态跃变速率与高频闪烁（`1/8` 拍合奏最短触发间隔 `>= 350ms` 软合并，严禁 `> 3Hz` 全屏强闪）；`reducedMotion` 开启时同步减弱冲击波扩散、粒子速度、天空旋转、重低音冲击与手柄震动。

---

## 6. 工业级舞台资产管线 `publish-v2.py` 与流式序列契约

### 6.1 非破坏性 PBR + 动画舞台发布管线（`tools/stages/publish-v2.py`）

1. **RTX 5070 Ti GPU OptiX 高清烘焙升级（`tools/stages/scenery.py`）**：
   - 支持 `--device OPTIX`（无 NVIDIA GPU 时自动回退 CPU），将光照图采样从 `8–16` 提升至 **`256 samples` + OIDN 降噪**；
   - 由真实 Blender 三维舞台环境直接渲染输出 `2048×1024` 全景反射图 `house.hdr`（取代旧版 `512×256` Python 高斯斑点图），并在 `Stage/assets.js` 的显存峰值账本中精确计入 HDR 解码与 PMREM 预过滤临时峰值（加载完立即释放源 HDR Buffer）。
2. **多纹理重映射与非破坏性清单合并**：
   - `publish-v2.py` 保留并合并现有材质的 `baseColorTexture`、`normalTexture`（UASTC KTX2 平铺微表面细节法线：錾刻鎏金、拉丝钛金、微划痕黑曜石、玄武岩微孔）、`metallicRoughnessTexture` 与第二套 UV（`TEXCOORD_1`）上的烘焙 `occlusionTexture`（AO + 双色间接光），正确追加 `bufferViews / images / samplers / textures` 索引而非硬编码覆盖索引 `0`；
   - 修正三角形统计为遍历所有 `mesh.primitives` 累加真实索引数；
   - **非破坏性更新 `ar/content/stages/catalog.json`**：更新某舞台模型时，自动保留该舞台名下登记的 `show.json`、音频文件（`.ogg/.m4a`）与混响 IR 条目及 SHA-256，确保 `tools/package-ar.py` 完整性校验 100% 通过！
3. **运行时舞台动态机关驱动（`AnimationMixer` 闭环）**：
   - `Stage/assets.js` 返回 `{scene, animations}`；`StageSet` 按需创建受 `ShowTransport.stageTime` 确定性驱动的 `THREE.AnimationMixer`（暂停/子弹时间严格同步停止，切台时调 `mixer.stopAllAction(); mixer.uncacheRoot(scene)` 零泄漏）。

### 6.2 序列格式保护与独立 `.gsseq v5` / 远程序列清单契约

1. **冻结保护 `v1–v4`**：完整保留 `v1 (ply)`、`v2 (sog-quantized)`、`v3 (i3dv-anchor)`、以及工作树中的 **`v4 (chunk-4dv)`** 与本地文件缺失优雅恢复链路（同时修复 `app.js:315` 按唯一标识匹配与 `scene-preset.js:241` 区分文件缺失 vs WebGL/解码异常）。
2. **三域资产隔离与 `v5` 流式扩展**：
   - **公共离线包**：维持零 `.gsseq` 铁律（`test-ar-release.cjs` 与 `test-review-server.cjs` `/dist/actor.gsseq -> 404` 100% 保持）；
   - **可选同源扩展剧目源（`ar/content/cast-ext/`，仅在本地演示服务挂载时按清单白名单暴露）**：新增 `remote-sequence` 数据源抽象（不混用本地 `File.slice` Worker 路径），采用 `.gsseq v5` 帧索引清单——**首播块按 `<= 8 MiB` 独立单帧/微块切分**确保局域网秒开；仅当相邻帧 MLP 权重 `SHA-256` 完全相等时才启用字典引用去重；完整处理 HTTP `206 / If-Range / 416`、Seek 旧请求 `AbortController` 取消以及服务端意外返回 `200` 时的流式截断保护（严禁无界撑爆内存！）。

---

## 7. 性能预算、七道开工/晋级闸门（G1–G7）与分阶段执行路线图（N0–N4）

### 7.1 分平台性能与内存硬红线

- **PICO 4 Ultra 双目沉浸红线**：稳态 **72 FPS（`P95 ≤ 13.89 ms`）**（须同时独立报告“含开场/切台全会话帧时”与“演中稳态帧时”，禁止靠排除开场/转场掩盖卡顿！）；应用追踪 GPU 显存驻留 **`<= 215 MiB`**；音频解码常驻 CPU PCM **`<= 24 MiB`**；所有新增光学特性（逐眼平面倒影、后置核心深度印章、微表面细节法线）均具备独立开关，**PICO 端默认以真机实测达标作为默认开启前提，未达标前自动由 `AdaptiveQuality` 门控关闭**。
- **性能查询三态契约**：① 常规生产渲染帧 **0 同步 `gl.getError()` / `gl.getParameter()`**；② 会话初始化/尺寸变更冷路径允许一次性能力探测；③ `FrameGpuMeter` 保持每 8 帧异步非阻塞轮询 `EXT_disjoint_timer_query_webgl2`。

### 7.2 五阶段聚焦执行路线图与七道硬闸门（N0 → N4）

```mermaid
flowchart LR
    N0["N0 · 技术探针与基线闸门\n(G1格式/G6回归基线/服务端Range\n+ 双目倒影与深度印章灰盒验证)"] --> N1["N1 · 声场觉醒与零死锁交互底座\n(ShowAudio 2.0 + ShowTransport\n+ premiere.html + 双手/手柄对称UI)"]
    N1 --> N2["N2 · 首部旗舰垂直切片闭环\n《天宫镜水》10s一触唤醒 + 28s锁拍三幕剧\n+ 水月逐眼倒影 + 花瓣古筝共创"]
    N2 --> N3["N3 · 管线2.0与长编舞五幕升级\n(publish-v2 RTX烘焙 + 微表面PBR/机关\n+ G2长演员接入/v5流式 + 桌面3大师运镜)"]
    N3 --> N4["N4 · 四舞台全量铺开与真机封神签收\n(星穹/极光/天文台同等升级\n+ 30分钟耐久压测 + 便携发行包)"]
```

| 阶段 | 核心工程与艺术交付物 | 硬性退出闸门（Go / No-Go Gates） |
| :--- | :--- | :--- |
| **N0 · 探针、服务端与回归护栏** | 1. 隔离目录实跑确认当前工作树 `v1–v4` 及既有 60 + 79 测试真实基线（**闸门 G1 / G6**）；<br/>2. 升级 `serve.py` 与 `review.py` 支持 `.opus/.m4a/.mp3` MIME 及通用安全 HTTP `206 Range`；<br/>3. 落地 `GaussianSharedDevice + ActorGpuSlot` 拆分（双 Anchor 同台零串模测试）及独立 `canary-v2.js`（原 30 槽 Canary 保持不变）；<br/>4. 在双目灰盒验证天宫 `y = -0.38m` 逐眼 `<=8,192` 重排倒影与后置 `colorMask(false)` 核心深度印章（含 X-Ray 挖孔共存像素测试，**闸门 G3**）。 | ① 双 Anchor 同屏、单方销毁与 Context Loss 恢复 0 串模 0 泄漏；<br/>② 双目倒影无高度偏移与左右眼视差错误，X-Ray 镜内演员可见且背景透明；<br/>③ 原 30 槽 Canary 与既有回归 100% 通过。 |
| **N1 · `ShowAudio 2.0` 与 `premiere-v2` 零死锁交互** | 1. 交付 `ShowAudio 2.0`（立体声主轨 + 短 Stinger 池 + Opus/AAC 双格式探测 + 8 槽 HRTF 抢占池 + 单短 IR 混响 + 物理碰撞拟音 + WebXR 手柄 Haptics）与 `ShowTransport` 三域时钟（**闸门 G4**）；<br/>2. 交付独立首映入口 `ar/xr/premiere.html` + `Start-Premiere.cmd`、`InputOwnershipStack`（左右手手性归一化 + 最低能力单扳机手柄 100% 可达）、5 键 `StagePill 2.0` + 世界懒锚定平面二级面板、双档融合响指及书卡 `hybrid` 提示修复（**闸门 G5**）。 | ① 音频常驻 PCM 实测 `<= 24 MiB`，暂停/恢复/切台/静音回退 0 爆音、0 漂移（`<= 40ms`）；<br/>② 纯左手、纯右手、纯单扳机手柄、手/柄热切换全路径可达且 0 软死锁，演中合奏响指绝不误退场。 |
| **N2 · 首部殿堂级垂直切片：《天宫镜水》完整闭环** | 1. 围绕《天宫镜水》完成原创/母带级 48kHz `120 BPM` 国风立体声主轨 + 古筝/箫量化 Stingers + 湖面混响 IR；<br/>2. 落地 **`10–12 秒`《一触唤醒》连续开场** → 蓝图建台 + 星尘凝雕 → 重拍破茧 → **`28 秒` 严格锁拍三幕演出**（月下独白 + 逆光真剪影蓄势 + 万象流金灯笼升空爆发 + 流萤谢幕）；<br/>3. 打通水月逐眼舞者倒影、近场飘来发光花瓣触碰/挥手 `1/8` 拍古筝合奏、`15cm` 掌上舞者受控星雾微涟漪（`<=3.5%` 身高）及桌面 **3 套精调大师电影镜头**。 | ① 新用户零文字指导 15 秒内点亮开演，静观不操作亦可欣赏完整起承转合；<br/>② 10s `ID01` 与 120 BPM 音乐循环接缝 0 掉拍；<br/>③ 桌面与双目模拟全链路帧时、显存、声画落点与审美截图/实录视频全部达标。 |
| **N3 · 管线 2.0（RTX PBR + 机关）与长编舞流式升级** | 1. 交付 `publish-v2.py`（非破坏性 `catalog.json` 合并、多纹理 KTX2 重映射、RTX 5070 Ti OptiX 256 采样烘焙、2K 真三维 `house.hdr`、运行时 `AnimationMixer`）并率先完成《天宫镜水》与《星穹棱镜》微表面 PBR 与动态机关精修；<br/>2. 交付沙盒唯一精雕圣物「流金莲灯」与独立过滤组柔和护盾触发器；<br/>3. 交付 `v5 / remote-sequence` 安全分段流式加载器，一旦 45–90s 同步长编舞资产到位（**闸门 G2**）即激活完整五幕交响剧本。 | ① 近景 `1.2m` 特写消除纯顶点色塑料感，重新发布舞台不丢失任何音频与剧本清单；<br/>② 流式读取通过错误 Range/200 截断/Seek 取消/不同 MLP 权重保留负向压测。 |
| **N4 · 四台全量铺开、10 域回归、30 分钟耐久与正式发行** | 1. 将 N2/N3 成熟工艺横向覆盖至《星穹棱镜》《深渊极光》《赛博星轨》（每套独立主题配乐、专属混响 IR、差异化建筑机关与锁拍剧本）；<br/>2. 完成覆盖共享资源、双目倒影、深度印章与 Lens、音频内存、三域时钟、对称输入、流式负向用例与离线发布的 **10 大专项自动化测试集**；<br/>3. 执行 30 分钟连续多轮切台与互动压测，输出便携离线发行包与 `MANUAL-ACCEPTANCE-V2.md` PICO 真机签收清单（**闸门 G7**）。 | ① 旧 60 + 79 测试与新增 10 域专项测试 **100% 实跑全绿**，普通手机 `/ar/` 零新增依赖；<br/>② 30 分钟压测 0 崩溃、0 GL 错误、显存进入水平稳定平台期；PICO 真机待佩戴实测签收 72 FPS。 |
