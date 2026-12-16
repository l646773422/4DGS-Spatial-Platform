# `docs/lumina-v2/DESIGN.md` 三方多模型源码级交叉评审与裁决留档报告

> **评审日期**：2026-12-16  
> **被审阅对象**：[DESIGN-v1-draft.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN-v1-draft.md)（v1 初稿）与配套战略草案  
> **代码核验基线**：`4D-Editing-Results`（commit `1907822` + 当前 13 个实质修改的工作树文件 + 未跟踪的 `SOG/Chunk-4DV` 打包器与本地真实二进制资产）  
> **独立评审模型阵容（通过 Paseo 并行只读调度）**：
> 1. **Codex `gpt-6.3-astra`**（reasoning: `xhigh`，Agent ID: `57798424-88fb-4301-932b-67c165b2d1fe`，116 步源码与二进制哈希核验）
> 2. **Codebuddy `kimi-k3.1-pro`**（reasoning: `high`，Agent ID: `35dcfa58-519d-430f-8d5e-c957a165d5b6`，158 步源码与规范核验）
> 3. **Codebuddy `minimax-m4`**（reasoning: `high`，Agent ID: `5145a56a-2bea-4715-a01c-891d31aab326`，136 步源码与断言核验）
>
> **合并状态**：三方 100% 收敛的 12 项 P0/P1 硬伤及 6 项分歧的主架构师最终裁决，已全部回写合并至唯一权威执行规范 **[DESIGN.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN.md)（v2 冻结执行版）** 与 **[GOAL.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/GOAL.md)**。

---

## 一、三方总体结论对比

| 审阅方 | 对总方向评估 | 对 v1 初稿直接冻结判定 | 核心指出问题数 | 工期估算（4–6 人跨职能并行 vs 精简聚焦版） |
| :--- | :--- | :--- | :--- | :--- |
| **Codex `gpt-6.3-astra`** | 艺术愿景与体验痛点抓得极准（8.5/10） | **NO-GO（仅批准启动裁剪后的 N0 探针与单台样片）** | 11 项 P0 + 5 项 P1 + 编舞/手势结构性批判 | 原 v1 全量需 **24–36+ 周**；砍去一半冗余机制聚焦单台样片 **6–8 周**、正式旗舰 **12–16 周** |
| **Codebuddy `kimi-k3.1-pro`** | 方向正确，但 v1 混杂未验证算法与 Feature Creep | **NO-GO（必须“减法重写 + 数学纠偏 + 内容前置”）** | 10 项 P0 + 9 项 P1 + 文档自身审计纠偏 | 原 v1 全量需 **28–44 周**；聚焦单舞台精品垂直切片 **12–18 周** |
| **Codebuddy `minimax-m4`** | 声场、倒影、软深度与触觉方向收益极高 | **NO-GO（存在 4 项规范/数学错误与 12 处回归冲突）** | 12 项 P0 + 11 项 P1 + 手势预算爆炸分析 | 原 v1 全量需 **26–39 周**；按“少即是多”裁剪后 **16–22 周** |

### 文档自身对现状审计的 5 处纠偏（三方核验澄清，已在 v2 修正）
1. **瞬发响指并非从零新建**：`ar/xr/objects/hand-interaction.js:110-169` 已实现 `Quick Snap`（`?snap=quick`），真正缺口是默认模式将其隐藏且未与蓄力模式无感融合；同时蓄力总时长为 `SNAP_CHARGE_MS = 1440ms`（`120ms` 反馈延迟包含在内，v1 写成 `1560ms` 属重复累加）。
2. **`StagePill` 已是世界空间懒锚定且已支持手柄点击**：`ar/xr/objects/stage/pill.js:18-27,31-33,84` 已实现 `26°` 俯视懒锚定与手柄 `buttons[0]` 点击；真正“刚性跟头逃跑”和“100% 忽略手柄导致软死锁”的是主编辑/设置面板 `panel.js`（`ar/xr/objects/scene.js:49,1316`）。
3. **雕像与破茧着色器已接线**：`ar/xr/objects/renderer.js:225-240` 已接入 `FX_MODE_STATUE` 与 `FX_MODE_AWAKEN`，真正缺口是舞台开场 `Opening`（`director.js:96`、`renderer.js:244`）未复用它们，而是走了第 0 帧 `opacity *= progress²` 硬淡入。
4. **并非“80% 交互全静音”**：传送门、念力锁定、左掌菜单、操作台、响指已有程序化合成音效（`scene.js:725,1309,1386,1453`）；真正的核心缺失是 **正片全程 0 配乐文件、UI 面板/资产放置/物理刚体碰撞/弹击无拟音、全仓 0 手柄震动（Haptics）以及无空间混响与双耳 HRTF**。
5. **部分源码行号纠偏**：默认 `mode = 'auto'` 位于 `ar/xr/review/app.js:197`（非 `review.html`）；右手过滤位于 `ar/xr/objects/scene.js:49` 与 `pill.js:34`（`telekinesis-gesture.js` 内部无 `handedness` 硬判断）；当前共有 6 个高斯相关 Shader Program（含 `ObjectRenderer` 的 `STATIC_INSTANCES` 与 `accumComposite`）。

---

## 二、三方 100% 收敛的 12 大 P0/P1 硬伤与源码/二进制铁证

| 编号 | 核心硬伤描述 | 源码与实测资产铁证 | 发现方 | v2 冻结版最终修正方案 |
| :---: | :--- | :--- | :---: | :--- |
| **C-01** | **直接单例化 `ARGaussianRenderer` 导致多演员串模、异步覆盖与账本失真** | `ar/actor.js:75-78,121,174` 异步 `useResident` 与独立 `dispose`；`ar/anchor-mlp-gpu.js:313,328-343` 仅持有单套 `activeResource`（双 Anchor 演员同台会互相覆盖位置/颜色展开纹理！）；`ar/xr/objects/renderer.js:339-346` 逐演员求和 `actorBytes` | 三方一致 | 严格拆为 **`GaussianSharedDevice`**（引用计数管理无状态 Program 与单次原子借用的临时 FBO，`sharedBytes` 单列不重复计入 `actorBytes`）+ **`ActorGpuSlot`**（每演员独占 `resource`、VAO、独立 Anchor 展开缓冲与 `AbortController`；`draw(slot)` 显式传参并全量写齐 Uniform） |
| **C-02** | **MRT 双附件独立混合在核心 WebGL2 中不存在，加权平均深度存在数学与多物体遮挡漏洞** | WebGL2 `blendFuncSeparate` 作用于全部附件，每附件独立混合需 `OES_draw_buffers_indexed`（移动端无保证）；前后双层高斯加权平均会落在两层之间的空气中；`RG16F` 存非线性深度在 4m 处量化步长 ~15cm；`renderer.js:310-328` `drawLayers` 中途写主深度会截断后续透明道具/演员并覆盖 `stage/lens.js:22-36` X-Ray 镜片挖孔，且倍增 Adreno TBDR 写带宽 | 三方一致 | **废除 `RG16F` MRT 双附件方案**，保护单附件 Float 路径零退化！改为在 `drawLayers` 完成**全部**高斯颜色合成后、进入 `Pass C` 前，可选执行一次超轻量 **`colorMask(false)` + `depthFunc(LESS)` 核心点深度印章**（第二 VAO `stride=4` 稳定抽样 $\alpha_i \ge 0.58$ 核，利用硬件 `LESS` 取真实最前景表面，且在 `uLens` 镜内显式 `discard`）；PICO 默认维持外环粒子，经 N0 真机探针验证达标后再放行近身环绕 |
| **C-03** | **平面倒影存在水面高度（`-0.38m`）、`StageRoot` 矩阵、排序乱序、`uOrderTex` 不存在与单眼贴双目眩晕五大错误** | `pavilion-water.js:53,93` 水面在 `y = -0.38m`（非 `0`，误用 `0` 会错位 `0.38–0.76m`；`prism-nova.js:100` 为 `y = 0`）；全仓无 `uOrderTex`（实际为实例化属性缓冲 `gaussian-renderer.js:645-652`）；俯视镜像 $d' = d + 2(y-h)\|f_y\|$ 导致原序与逆序皆乱序；`EyeLoop` 外单张头心反射图违反 `pavilion-water.js:44-45,201` 逐眼视差；`Latin_v4` 23.2 万点 1/8 仍达 2.9 万点 | 三方一致 | 1. 构造完整平面镜像矩阵 $\mathbf{S} = \mathbf{M}_{\text{stage}}\mathbf{T}(0,h,0)\text{ReflectY}\mathbf{T}(0,-h,0)\mathbf{M}_{\text{stage}}^{-1}$（天宫 $h=-0.38$，星穹 $h=0$）；<br/>2. 抽取**固定空间分布的稳定 `splatId` 子集（硬封顶 `<= 8,192` 核，核半径补偿 `2.65×` + Alpha 归一化）**，在 Worker/CPU 侧按镜像视线独立做 12-bit 桶排序（`<0.08ms`）；<br/>3. **移入 `EyeLoop` 内逐眼渲染并立即消费**（左右眼串行复用同一张 `320×320`/`512×512` `reflFbo`，零视差眩晕、显存仅 1 张小图） |
| **C-04** | **4-Stem 48kHz 整轨 `decodeAudioData` 吃掉 `132–176 MiB` PCM 内存（超预算 5.5 倍）且 `.opus` 直接 404** | `show-audio.js:71-99` 全量解码为 32-bit Float PCM（90s×48k×2ch×4B×4 = `131.84 MiB`/台）；`serve.py:37-51,468` 与 `tools/stages/review.py:22-30` 无 `.opus` MIME 且 `serve.py` Range 仅限 `.ftc`；`.ogg` 回退仍为 Opus；`AudioBufferSourceNode` 一次性不可复用 | 三方一致 | 改为 **“1 条立体声主混音轨（流式或单台驻留 `< 20 MiB`，切台显式释放）+ 常驻极短乐句 Stinger 池（8–12 条 `<1.5s` 和谐乐器采样，PCM `< 6 MiB`）”**；提供 `.ogg(Opus)` + **`.m4a/.mp3(AAC/MP3)` 真双编码探测回退**；`HRTFPannerPool` 缩至 **8 槽距离抢占** + 单短 IR `ConvolverNode`；补齐 `serve.py` 与 `review.py` MIME 及通用 Range |
| **C-05** | **`ShowClock` 单调不退、`Opening` 归零、慢镜掉拍与 `statue` 自锁冲突** | `show-clock.js:99` 时间不倒退；`show-audio.js:147` 变速重建节点咔哒响；`opening.js:87` 结束归零冲掉提前切入的正片音乐；`scene.js:364` `canPerform` 不含 `statue` 会冻死 `director.js:76`；演员单独 `0.28×` 慢放 `1.65s` 会比音乐永久慢 `2.3` 拍；`test-intro-presets.cjs:76-94` 依赖 `trackVoice` 字段 | 三方一致 | 保留 `trackVoice` 兼容接口；建立 `scoreTime`（音乐/灯光/机关主时钟）、`actorClipTime`（演员片段映射）与 `previewScrubTime`（仅桌面进度条预览）三域隔离；**砍掉 VR 端倒放搓盘与破坏拍点的裸演员慢放**（Breakdown 靠暗场逆光剪影 + 粒子凝滞营造张力）；凝雕通过渲染快照覆盖 `FX_MODE_GATHER -> STATUE -> AWAKEN` 实现，不卡死 `canPerform` |
| **C-06** | **10 秒短循环演员（`ID01`）无法支撑 78–130 秒五幕长音乐（复读 9 遍且 `116 BPM` 每遍掉拍 `1/3` 拍）** | 二进制实测 `id01/model.ftc` = **10.0s**、`menggu-dance` = **4.0s**、`Anchor_690_v3` = **0.4s**、`Latin_v4` = **16.0s**；`actor.js:208` 硬取模 `position % duration`；10s 在 116 BPM 下为 `19.333` 拍，循环接缝必掉拍；无真实鞠躬帧与 FTC 脚底点；示例 `show.json` `74.482s` 越界 | 三方一致 | **将长编舞 + 同步原声前置为 G0 内容闸门**，设计 **双模式剧本契约**：① 针对现有 `10s ID01` / `16s Latin` 定制 **`24–28 秒` 120 BPM 严格锁拍（10s = 20 拍 = 5 整小节，0 掉拍！）三幕凝练首映短片**（唤醒凝雕 → 暗场追光独白 → 全场爆发流萤收束，最多 2 遍不同光影演绎）；② 30–90s 同步长编舞到位后解锁完整五幕交响剧本 |
| **C-07** | **`.gsseq v4-stream` 撞名未提交 `Chunk-4DV v4`，且真实 `Anchor v3` 每帧 MLP 权重各不相同** | 工作树 `ply-sequence-source.js:61-65` 与 `dist/Latin_Solo...v4.gsseq`（3.59 GB，前 15 帧 `175 MiB`）已占用 `v4 chunk-4dv`；Codex 对 `dist/I3DV_Anchor_690_v3.gsseq` 逐帧计算 87,040B MLP 权重 SHA-256，**证实 10 帧为 10 个完全不同的哈希**！`package-ar.py:225` 与 `test-ar-release.cjs:35` 严禁公共包内含 `.gsseq` | 三方一致（Codex 完成二进制哈希实证） | 严禁改动 `v1–v4` 既有实现与本地恢复逻辑；新流式容器定名为 **`v5` / `remote-sequence.manifest.json`**（仅对 SHA-256 相同权重做可选字典去重，绝不假设 Anchor v3 权重跨帧恒定；按单帧字节预算分块）；严格隔离“公共无 `.gsseq` 发行包 / 可选同源剧目扩展包 / 本地 File 零网络请求”三域 |
| **C-08** | **全局改默认入口、移除 `hand-tracking` 必选、删 `human_100k`、扩 `AdaptiveQuality` 与 Canary 会打爆 12+ 条硬断言** | `test-xr-objects-ui.cjs:301,304,312,332,977`、`test-stage-pill.cjs:60,87,106`、`test-xr-snap.cjs:183-209`、`test-adaptive-quality.cjs:107`（`deepEqual`）、`test-review.py:46-52`、`assert-probe.cjs:35`、`receipt.py:74`（硬断言 30 槽）、`soak-report.cjs:137-144` | 三方一致 | **新建独立首映入口 `ar/xr/premiere.html` + `Start-Premiere.cmd`**，保持 `review.html`、`index.html` 与 `Start-Lumina.cmd` 原路径零改动；在引擎层注入显式 **`profile: 'legacy-v1' | 'premiere-v2'`**（旧入口与单元测试默认 `legacy-v1` 100% 保绿；新入口启用 `premiere-v2`）；保持原 30 槽 Canary 不变，新增独立 `canary-v2.js`；新自适应开关挂载于独立 `adaptive.tierV2` |
| **C-09** | **演中响指与“再次响指退场”正面冲突 + 18 种手势抢 2 只手引发误触灾难** | `ar/xr/objects/scene.js:1284-1287` 正式演出中打响指会直接触发退场（受 `test-xr-stability-and-snap-exit.cjs:179` 保护）；双手外拉残影撞车 `reality-gesture.js:105`；腕表撞车左掌菜单与托掌；左手关节叉乘法向手性相反（`scene.js:53-55`） | 三方一致 | 在 `premiere-v2` 中演中退出统一由 UI `[退出/重播]` 承载，释放响指/挥手给音乐共创；**砍掉 `WristDial`、残影外拉、大小门、3D 念力扩展与多余圣物**；建立严格输入独占优先级栈（`UI Latch > Held Prop > Explicit Mode > Maestro Gesture`）并实现左手手性镜像正交基归一化 |
| **C-10** | **指尖力场 `smoothstep` 参数写反（GLSL 未定义行为）、位移撕裂 `15cm` 舞者且 `4.2m` 观众够不到主舞台** | GLSL ES 3.00 `smoothstep(edge0, edge1, x)` 当 `edge0 >= edge1` 时为 UB；`26.5cm` 位移大于 `15cm` 掌上舞者；`stage-root.js:3` 默认视距 `4.2m` >> `0.288m` 触碰半径 | 三方一致 | 修正为 `1.0 - smoothstep(0.15*R, 1.6*R, d)`，位移按 `actorHeight` 归一化 + `tanh` 限幅 `<= 3.5%` 身高 + 面部保护掩码 + CPU 衰减包络；`4.2m` 观演时交互目标设为**飘向观众近场的发光花瓣/星尘（触碰后化流光飞回舞台引爆重拍变化）**，`15cm` 掌上模式支持近距轻拂衣摆星雾 |
| **C-11** | **`publish-v2.py` 覆写 `catalog.json` 抹除新资源，且运行时无 `AnimationMixer` 与材质保留链路** | `tools/stages/publish.py:85-95` 重建清单只保留 `stage.glb/house.hdr/LICENSE.txt`；`Stage/assets.js:106-140` 丢弃 `gltf.animations`；`venue.js:90-100` 替换材质 | 三方一致 | `publish-v2.py` 改为非破坏性清单合并、多 primitive 累加计数、多纹理索引重映射并保护 `TEXCOORD_1` AO/间接光图；运行时接入受 `stageTime` 驱动的 `AnimationMixer` 与完整 `dispose()` |
| **C-12** | **Light-Wrap 色彩空间/薄纱泛白、运动学胶囊遮挡射线与 VR 光敏/辐辏舒适度缺口** | `desktop-target.js:409-431` 舞台已映射至显示空间而 `glow` 为线性 HDR；`a*(1-a)` 会把演员内部薄纱整片染亮；`physics.js:220,320` 运动学刚体会挡住抓取射线与弹击 | 三方一致 | Light-Wrap 改用轮廓梯度掩码并统一色彩转换；沙盒胶囊划入独立碰撞过滤组排除 `aim/flick`；全局 `reducedMotion` 升级为涵盖亮度变化率上限、防频闪、近场距离 `>=0.72m` 与重低音/震动开关的完整舒适度护栏 |

---

## 三、三方分歧点与主架构师最终裁决记录

| 分歧议题 | Codex `gpt-6.3-astra` 建议 | Codebuddy `kimi-k3.1-pro` 建议 | Codebuddy `minimax-m4` 建议 | **主架构师最终裁决（写入 v2 冻结版）** |
| :--- | :--- | :--- | :--- | :--- |
| **1. 核心互动玩法组合裁剪** | 以**空间交响指挥**为唯一主玩法；触觉力场仅作用于星核/飞来花瓣/掌上舞者；圣物只留 1 件；砍搓盘/残影/大小门 | 首发只留 **1 个量化声光 Stinger 主交互**；力场降为实验探针；全砍圣物、大小门、搓盘、残影、腕表 | 保留**指尖触觉力场**为 4DGS 独有王牌；合并掌上舞者与念力；圣物只留 1 件「流金莲灯」；砍大小门/残影/VR 倒流 | **采用“远场交响共创 + 近场掌上星雾微触觉 + 沙盒单圣物彩蛋”黄金三角**：`4.2m` 远观时挥手/触碰飞来花瓣触发 `1/8` 节拍吸附的乐器 Stinger 与舞台光影呼应；`15cm` 掌上模式提供受控微幅星雾触感；沙盒仅精做 1 件「流金莲灯」；**全砍**其余 3 圣物、大小门、VR 倒流搓盘、实时多帧高斯残影与腕表 UI |
| **2. 首发旗舰垂直切片舞台选择** | 首选 **《天宫镜水》（`celestial-pavilion`）**（水、月、倒影、花瓣、古筝呼应最浑然一体） | 强制先完成 **1 套单舞台垂直切片** 并通过 PICO 真机 72 FPS 闸门后再扩其余三台 | 先完成声学底座、倒影与 RTX GPU 烘焙，再推进舞台 | **完全采纳：锁定《天宫镜水·流金浮台》为 N1–N2 首部殿堂级垂直切片舞台**，把全部导演、音乐、倒影、花瓣与古筝交互打磨到极致满分并完成性能闭环后，再在 N4 横向复制到其余三台 |
| **3. 两大光学升级（逐眼倒影 vs 核深度遮挡）优先级** | 天宫单眼倒影优先 → 双目逐眼重排倒影；遮挡改不写主深度的 Pass C 独立遮挡估计；PICO 默认关待实测 | 倒影与核深度**首发二选一先打通一项**，严禁同时豪赌；核深度建议独立 FBO 后合并 | 倒影移入 `EyeLoop` 逐眼独立排序；遮挡彻底弃用 MRT，用 `colorMask(false)` 核心点深度预印 | **倒影为第一视觉英雄特性（N2 优先攻克逐眼 `<=8,192` 稳定子集重排倒影，复用单张 `reflFbo`）**；环绕粒子遮挡在 N3 推进**零 MRT 的后置单主角 `stride=4` `colorMask(false)` 前景深度印章**（未通过真机帧时门控前，PICO 自动使用零遮挡穿帮的外环花瓣轨迹） |
| **4. 序章形态与时长** | 将序章与片头**合并为一次连续的 11–14 秒体验**（一点微光 → 伸手点亮 → 光入湖面建台聚雕 → 第一重拍苏醒；不操作也能自然开演） | 砍至 **6–8 秒**（一次触碰 + 一次响指，随时可跳过，绝不强迫 28 秒三段教学） | 砍至 **10 秒两拍**（触碰星核绽放 + 火种响指开幕，容差扩至 `20cm`，念力留到换台再教） | **三方精神高度统一：合并序章与开场为 `10–12 秒` 一气呵成的《一触唤醒（One-Touch Awakening）》**！暗场空间声源星核（`0.75m` 舒适距离、`22cm` 大容差）→ 任意手触碰/点击/扳机（或 `6s` 静观自动绽放）→ 流光入台掀起构筑与舞者凝雕 → 首记音乐重拍破茧起舞！ |
| **5. 桌面摄影机、Sequencer 与 4K 导出** | 砍至 **3 个精调电影镜头**（建立、情绪细节、高潮释放）；4K60 导出与复杂编辑器拆为独立离线项目 | 8 套运镜、Sequencer、4K 导出与四台全量 PBR 延后至桌面后续子版本 | 运镜保留 **3 套**（低机位推、贴水掠、高潮变焦）；**砍掉** 2.39:1 导出器与可视化 Sequencer UI | **全量采纳减法：砍掉 Web 可视化 Sequencer UI 与 4K60 导出器**；由 `build-show-script.py` + `show.json` 驱动 **3 套手工精调的大师运镜**（建立镜像镜头、情绪细节镜头、高潮全景释放镜头），把好钢 100% 用在观众第一眼感知的画面与声场上 |
| **6. 空间控制坞（`StagePill`）按键密度** | 正式演出首屏仅 **4 键**（`暂停 / 重播 / 更多 / 退出`），其余收进二级面板；编辑面板先修世界空间懒锚定平面求交，曲面网格延后 | 首屏 **4 键**（`播放 / MR-VR / 主交互 / 退出`），重播/换台/设置进二级页 | 保持现有成熟的 **8 键胶囊宽度与布局**，将退出/设置收进 `menu` 二级世界锚定面板（平面求交可靠无死角） | **折中最优解**：在 `legacy-v1` 100% 保持原 8 键不动；在 `premiere-v2` 首屏采用高命中率 **5 大键胶囊（`[播/停]`、`[VR/MR]`、`[换台]`、`[更多 ⋯]`、`[退出]`，单键宽 `>11cm` 极易盲点）**，二级面板采用**世界空间懒锚定平面卡片**（彻底根治逃跑菜单，同时规避曲面网格 UV 射线失准风险！） |
