# 演出模式实现计划

> 讨论稿，2026-12-01。代码基线 `45879fd`。依据 [发散方案](BRAINSTORM.md)。本稿只排计划，未改代码。
> 工作量为单人粗估，M0 预研结束后需要重估。

## 1. 目标与范围

在 WebXR 数字资产场景（`/ar/xr/`）中加入一个可开关的**演出模式**，把现有"响指显现、显现完播放"的流程升级为完整的演出：

**暗场 → 召唤入场 → 雕像定格 → 响指苏醒（声光冲击）→ 播放 → 响指谢幕（消散）→ 重置**

并配齐声音、舞台光效、导演遥控和演出期间的无 UI 状态。

### 1.1 前提假设（待确认，见 [BRAINSTORM §11](BRAINSTORM.md#11-待拍板的问题)）

| 问题 | 本计划的默认值 | 若改变的影响 |
| --- | --- | --- |
| 主平台 | WebXR 头显，PICO 4 Ultra / PicoBrowser | 选手机 AR 则 M1–M3 改接 `ar/app.js`，舞台层改为屏幕空间 |
| 风格 | 魔法/奇幻：法阵、星尘、灭霸消散 | 选科技风则 M3 改做扫描线、点阵、数据流，工作量相近 |
| 音乐 | 先用程序生成的占位音效和可循环音乐，正式素材后替换 | 无正式素材也不阻塞开发 |
| 演示场景 | 演示者佩戴头显，旁观者看投屏；场边可有一名工作人员 | 展会无人值守则 M5 的循环模式提前 |

### 1.2 非目标

- 不改变非演出模式下的现有行为。旧的响指显现/隐藏、面板操作和测试保持原样。
- 不改动 FTC 格式、解码与排序算法本身。
- 不做通用的时间线编辑器 UI，cue 表直接手写 JSON。
- 不伪造任何加载进度。演出节奏可以等待，但"就绪"始终以真实状态为准。

---

## 2. 架构

### 2.1 模块划分

新增 `ar/show/` 目录，按职责拆成互不依赖 DOM 的小模块，由 XR 场景组装：

```mermaid
flowchart LR
    subgraph Triggers["触发源"]
        T1["手部响指<br/>updateSnap（已有）"]
        T2["导演遥控<br/>SSE"]
        T3["手柄 / 键盘"]
        T4["麦克风瞬态<br/>（M4，可选）"]
    end
    Triggers --> R["trigger-router.js<br/>去重、上膛窗口、锁定"]
    R --> D["director.js<br/>状态机 + cue 表"]
    D -->|"fx 状态"| G["gaussian-renderer.js<br/>4DGS 特效 uniform"]
    D -->|"stage 状态"| S["stage-fx.js<br/>阴影、法阵、涟漪、暗场、聚光"]
    D -->|"audio cue"| A["audio.js<br/>音效、音乐、空间音频、主时钟"]
    D -->|"ui 状态"| U["scene.js / panel.js<br/>面板与提示可见性"]
    A -->|"音乐时钟"| P["actor.js<br/>4D 播放时间"]
```

| 文件 | 职责 | 新增/修改 |
| --- | --- | --- |
| `ar/show/director.js` | 演出状态机。输入 `tick(now)` 与 `trigger(event)`，输出每帧快照（相位、特效、舞台、音频 cue、UI 可见性）。纯逻辑，可在 Node 中测试 | 新增 |
| `ar/show/cues.js` + `ar/content/<id>/show.json` | cue 表的默认值、校验和按内容覆盖 | 新增 |
| `ar/show/trigger-router.js` | 合并各触发源，处理上膛窗口、去重、锁定和未就绪时的缓冲 | 新增 |
| `ar/show/audio.js` | AudioContext 生命周期、素材预解码、程序化占位音效、HRTF 空间化、音乐时钟 | 新增 |
| `ar/show/stage-fx.js` | 舞台层 GL 绘制：接触阴影、法阵、涟漪、暗场、聚光灯 | 新增 |
| `ar/show/remote.js` + `ar/director/` | 头显端订阅导演指令；导演页（手机浏览器） | 新增 |
| `ar/gaussian-renderer.js` | 把 `uReveal*` 扩展为特效 uniform 组（兼容现有调用） | 修改 |
| `ar/actor.js` | `prepareFrame` 支持外部时钟（音乐驱动）与特效参数透传 | 修改 |
| `ar/xr/objects/scene.js` | 演出模式开关；响指改走 trigger-router；`advanceMotionReveals` 在演出模式下由 director 接管 | 修改 |
| `ar/xr/objects/renderer.js` | 在 4DGS 前后插入舞台层绘制 | 修改 |
| `ar/xr/objects/panel.js`、`app.js` | 演出模式入口、音频解锁、隐藏面板 | 修改 |
| `serve.py` | 导演指令接口（POST 指令、SSE 推送），仅限本机服务 | 修改 |

### 2.2 演出状态机

```mermaid
stateDiagram-v2
    [*] --> Standby: 进入演出模式且已放置
    Standby --> Dimming: 导演 / 自动开始
    Dimming --> Summoning: 暗场完成
    Summoning --> Posed: 入场完成且素材就绪
    Posed --> Awakening: 响指（上膛后）
    Awakening --> Playing: 色彩波完成
    Playing --> Frozen: 子弹时间（M5）
    Frozen --> Playing: 再次触发
    Playing --> Dissolving: 响指 / 导演谢幕
    Dissolving --> Standby: 消散完成，自动重置
    Posed --> Standby: 导演重置
    Playing --> Standby: 导演重置
```

- **Posed 才上膛**：其他相位下的响指一律忽略，或按 cue 表配置缓冲到下一个可触发相位。
- **重置不重新加载**：只重置 director、特效进度、音频和 4D 时间，保留素材、锚点、缩放和朝向。
- 非演出模式下 director 不实例化，`toggleMotion` 维持现状。

### 2.3 关键契约（草案）

**director 每帧快照**

```js
{
  phase: 'posed', phaseTime: 1.82,            // 秒
  armed: true,
  actor: { playing: false, clock: 'audio' },   // 4D 时间来源
  fx: { mode: 'statue', progress: 1, origin: [x, y, z], seed: 7 },
  stage: { dim: 0.55, shadow: 1, circle: 0.8, spot: 1, ripples: [{ t0: 12.3, origin: [x, y, z] }] },
  audio: [{ cue: 'impact', at: 12.3, position: [x, y, z] }],  // 本帧新触发的 cue
  ui: { panel: false, hints: false }
}
```

**4DGS 特效 uniform**（动态分支 `#ifndef STATIC_INSTANCES`）

| uniform | 含义 |
| --- | --- |
| `int uFxMode` | 0 无、1 扫描打印、2 星尘汇聚、3 雕像、4 色彩波、5 消散 |
| `float uFxProgress` | 0→1 |
| `vec3 uFxOrigin` | 模型局部坐标下的原点；由 JS 用模型矩阵的逆把世界坐标的手部位置变换过来 |
| `vec3 uFxUp, uFxPivot` / `float uFxHeight` | 复用现有 reveal 的高度参数 |
| `float uFxClock` | 待机漂浮、噪声动画用的秒数 |
| `vec4 uFxParams` | 每种模式的强度、颜色、半径等 |

现有 `draw(..., reveal)` 保持兼容：`reveal` 等价于 `{mode: 1, progress}` 且不加发光边，旧测试不受影响。

**cue 表**（`ar/content/menggu-dance/show.json`，可缺省使用默认值）

```json
{
  "schemaVersion": 1,
  "style": "fantasy",
  "dim": { "level": 0.55, "duration": 1.5 },
  "entrance": { "mode": "gather", "duration": 4.0, "fallback": "scan" },
  "posed": { "material": "marble", "idle": true },
  "awaken": { "mode": "colorwave", "duration": 0.9, "origin": "snap-hand" },
  "exit": { "mode": "dissolve", "duration": 3.0 },
  "audio": {
    "music": { "src": "./show/music.ogg", "loopSeconds": 4.0, "gain": 0.8 },
    "impact": "builtin:impact", "riser": "builtin:riser", "drone": "builtin:drone"
  }
}
```

---

## 3. 里程碑

```mermaid
flowchart LR
    M0["M0 预研<br/>1–2 天"] --> M1["M1 演出骨架<br/>3–4 天"]
    M1 --> M2["M2 特效 v1<br/>3–4 天"]
    M1 --> M4["M4 触发可靠性<br/>3–4 天"]
    M2 --> M3["M3 招牌特效<br/>4–6 天"]
    M3 --> M5["M5 展示段与产品化<br/>按需"]
    M4 --> M5
```

M1 完成后就有一个**能上台的版本**，之后每个里程碑都应保持可演示状态。M2/M3 与 M4 可以并行。

### M0 预研与素材（1–2 天）

先验证会推翻计划的未知项，结论写入本文件附录。

| 验证项 | 方法 | 不通过时 |
| --- | --- | --- |
| PicoBrowser 沉浸会话内 `AudioContext` 能否在进入会话的点击中解锁，进入后能否持续播放 | 最小页面 + 真机 | 改为进入会话前播放静音片段预解锁 |
| HRTF `PannerNode` 的 CPU 开销与延迟 | 2–3 个音源 + 真机帧时间 | 降级为 `equalpower` 或立体声 |
| PicoBrowser `getUserMedia({audio})` 可用性，以及开麦后外放音量是否变化 | 真机 | M4 麦克风融合取消，只保留手势 + 遥控 |
| 两份素材在 75% / 100% 分辨率下的基线帧率与 GPU 余量 | 现有诊断 + 真机 | 确定特效预算和默认分辨率 |
| 顶点着色器增加约 30 次 ALU 噪声计算的成本 | 临时分支打开虚拟噪声计算 | 星尘汇聚改为只对抽样子集位移 |
| 风格、音乐、品牌三项决策 | 与需求方确认 | 采用 §1.1 默认值 |

**产出**：附录 A 的实测表；正式开工前的工作量重估。

### M1 演出骨架（3–4 天）· P0

目标：特效还是现有的高度显现，但**节奏、声音和稳定性**已经到位。

1. `director.js` 与 `cues.js`：状态机、cue 默认值与校验、`tick` / `trigger` / `reset`。
2. `scene.js` 接入：演出模式开关（面板按钮 + `?show=1`）。演出模式下由 director 驱动 `revealProgress`、`actor.playing`，响指改走 `trigger-router.js`（M1 只接手部响指和键盘）。
3. **拆分召唤与苏醒**：召唤由导演键或自动开始，召唤结束停在 Posed（暂停帧）；响指只负责苏醒。
4. `audio.js`：
   - 在进入会话的点击中创建并 `resume()`；
   - 用 WebAudio 程序化生成占位的 impact / riser / drone（噪声包络 + 正弦扫频 + 卷积混响），不依赖外部素材；
   - 音乐挂在 HRTF panner 上，位置跟随演员锚点，listener 每帧跟随头显位姿。
5. **音乐时钟**：`actor.js` 的 `prepareFrame` 支持传入 `timeSource`。演出模式下 4D 时间 = `(audioTime - musicStart) % duration`，保证循环卡拍；无音乐时退回现有的增量计时。
6. **响应时间**：响指判定成立的同一帧播放 impact，并记录"判定 → `start()` 调用"的耗时。
7. **无 UI**：演出期间收起面板、隐藏提示与射线；保留一个隐蔽的恢复手势（例如左手掌心朝上停留 1.5 s）用来呼出面板。
8. **一键重置**：回到 Standby，不释放素材和锚点。

**验收**
- 真机完整走通一轮：放置 → 召唤 → 定格 → 响指苏醒（音画同帧）→ 播放 → 响指隐藏 → 重置 → 再来一轮。
- 演出期间视野中没有任何面板或文字。
- 关闭演出模式后，`node tools/test-xr-snap.cjs`、`node tools/test-xr-objects-ui.cjs` 与改动前一致通过。

**新增测试**
- `tools/test-show-director.cjs`：纯逻辑测试，覆盖所有相位转移、未上膛的触发、重复触发锁定、缓冲、重置后状态和 cue 表校验。
- `tools/test-show-ui.cjs`：沿用 `test-xr-objects-ui.cjs` 的模拟 WebXR 手部关节与真实 FTC，跑完整一轮演出，断言相位序列、`actor.playing`、面板可见性与音频 cue 调用顺序（音频用桩对象记录）。

### M2 着色器特效 v1（3–4 天）· P0

目标：做完整套"稳妥版"视觉，保证 M3 不成功时也能上台。

1. **特效 uniform 契约**：按 §2.3 改造 `gaussian-renderer.js`，`actor.js` 透传 `frame.fx`；兼容旧的 `reveal` 参数。
2. **扫描打印（mode 1 增强）**：在现有高度显现上加波前发光边（提亮 + 轻微放大 + 青色调）和沿扫描线的噪点闪烁。
3. **雕像态（mode 3）**：亮度 → 大理石色调映射，叠加 rim 提亮；待机时抽约 3% 的高斯沿法向小幅漂浮（基于 `aId` 哈希与 `uFxClock`）。
4. **色彩波苏醒（mode 4）**：从 `uFxOrigin`（响指手的位置）按距离扩散，波前内真彩、波前外雕像态，波前有 2–3 cm 宽的高亮环；与 impact 同帧开始。
5. **舞台层 v1**（`stage-fx.js`）：脚下接触阴影（径向渐变 quad，随锚点与缩放），苏醒瞬间的地面涟漪环。
6. **预算守护**：特效开启时帧率低于阈值则关闭装饰（涟漪、待机漂浮），人物渲染优先。

**验收**
- 真机：雕像态、色彩波、扫描发光边可辨认，接触阴影与人物落点吻合。
- 特效开启后的 GPU 帧时间增量不超过 M0 确定的预算（暂定 ≤1.5 ms @75%）。

**新增测试**
- `tools/test-show-fx.cjs`：真实 FTC + WebGL2 离屏渲染，对每种模式和关键进度截图并做像素断言，例如：雕像态的平均饱和度显著低于正常态；扫描进度 0.5 时上半部 alpha 近零；色彩波以原点为中心的真彩半径随进度单调增大；`reveal` 兼容路径的像素与改动前基线一致。截图归档到 `test-results/show-fx/`。

### M3 招牌特效（4–6 天）· P1

1. **星尘汇聚（mode 2）**：每个高斯由 `aId` 哈希得到球壳起点、按高度错开的延迟和螺旋轨迹；飞行中尺度缩小到 0.2–0.4 倍、颜色偏亮，落位时恢复。cue 表中保留 `fallback: "scan"`，性能不足时自动降级。
2. **灭霸消散（mode 5）**：按"顶部 + 噪声"的阈值逐点脱离，沿风向加旋涡漂移，同时缩小、变暗、偏余烬色。替换演出模式下的"由上往下隐去"。
3. **舞台层 v2**：法阵（程序化同心环与符文，召唤时点亮旋转）、暗场（每只眼一个半透明黑色全屏 quad，压暗透视画面）、聚光灯（加性光锥 + 地面光斑）。
4. **排序评估**：录制汇聚/消散过程的叠加错误。如果明显，把特效参数传给 `src/frame-sort.js`，按位移后的中心排序（只在特效进行中启用）。
5. 与特效配套的音效：粒子沙沙声、消散风声，均为空间化。

**验收**
- 真机录屏：汇聚和消散过程无明显闪烁或排序破面，帧率不低于 M0 基线的 90%。
- 汇聚性能不足时自动降级为扫描打印，且降级不打断演出节奏。

**测试**：`test-show-fx.cjs` 增加 mode 2 / 5 的截图断言（进度 0 时没有高斯落在身体包围盒内、进度 1 时与正常帧一致）；`test-show-ui.cjs` 增加降级路径。

### M4 触发可靠性（3–4 天）· P0/P1，可与 M2/M3 并行

1. **导演遥控**：
   - `serve.py` 新增 `POST /ar/api/show/command` 和 `GET /ar/api/show/events`（SSE）。指令包括 summon / awaken / exit / reset / freeze / content；
   - 头显端 `remote.js` 订阅事件。头显面板显示 4 位配对码，导演页需要输入配对码，防止同一局域网中他人误控；
   - `ar/director/index.html`：手机上的大按钮导演台，显示当前相位、帧率和最近一次触发来源；
   - 静态发布包里没有该接口，remote 自动禁用，不影响其他功能。
2. **其他触发源**：手柄扳机或按键、键盘（桌面模拟器用）。
3. **trigger-router**：任一来源先到先得，相位锁定 300 ms；Posed 之前的触发按配置缓冲；记录来源与时间戳。
4. **上膛提示**：进入 Posed 后 drone 升高半音，环绕粒子轻微加速，只有演示者能察觉。
5. **麦克风融合**（仅 M0 验证通过时做）：AudioWorklet 计算短时能量、高频能量占比和谱通量；与手部响指在 ±150 ms 内同时成立则视为高置信度，单独的麦克风事件只在 Posed 相位生效；苏醒后立即停止采集。
6. **诊断**：把触发来源、"判定 → 出声"延迟和各相位平均帧率写入现有 `SessionDiagnostics`。

**验收**
- 真机：导演页从按下到头显出声 < 150 ms（局域网，端到端实测）。
- 连续 20 次演出循环无漏触发、无重复触发。

**新增测试**
- `tools/test-show-remote.py`：接口鉴权、配对码错误、SSE 推送顺序、未启用时的行为、静态包排除。
- `test-show-director.cjs` 增加多来源竞争与缓冲用例。

### M5 展示段与产品化（按需）· P2

逐项独立，可挑选：

| 项 | 要点 |
| --- | --- |
| 子弹时间 | Playing 中触发冻结：4D 时间停住、音乐低通 + 降速、待机粒子悬停；地面出现"绕一圈"引导 |
| 慢动作 | 手掌下压/上抬控制时间倍率；音乐 `playbackRate` 同步 |
| 掌上舞者 / 巨人 | 掌心朝上锚定到手掌关节，缩放到 0.1×；双手张开放大到约 3 m；过渡用缩放缓动 + 音效 |
| 节拍特效 | cue 表声明 BPM 与偏移，节拍点触发地面涟漪和粒子脉动 |
| 展会循环 | 无人操作 N 秒后自动谢幕 → 重置 → 召唤 |
| 手机 AR 移植 | director / audio / fx 复用；舞台层改屏幕空间；电影黑边；触发以遥控 + 后摄手部识别为主 |
| 录屏 | 头显投屏之外，提供网页端固定机位的离线渲染用于宣传 |

---

## 4. 性能预算与降级

| 层 | 预算（暂定，M0 后修正） | 降级顺序 |
| --- | --- | --- |
| 4DGS 本体 | 保持 M0 基线帧率 | 不降级 |
| 4DGS 特效 | ≤ 1.5 ms GPU | 星尘 → 扫描；关闭待机漂浮 |
| 舞台层 | ≤ 0.8 ms GPU | 先关聚光灯，再关法阵动画，最后关涟漪；阴影保留 |
| 音频 | ≤ 1 ms 主线程 | HRTF → equalpower → 立体声 |

director 监测连续 2 s 低于目标帧率时按上述顺序逐级关闭，并写入诊断；同一轮演出中不回升，避免画面闪变。

## 5. 风险

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| PicoBrowser 音频解锁或空间音频行为异常 | 演出失声 | M0 首先验证；预解锁；最差情况外接音箱，由导演页播放音乐 |
| 位移特效的排序破面 | 汇聚/消散不干净 | 飞行中缩小粒子；M3 评估按位移中心排序 |
| 响指识别在演示者紧张时漏判 | 高潮卡住 | 导演遥控兜底；上膛提示；M4 的融合识别 |
| 演出模式与现有交互冲突（抓取、弹击、面板） | 误操作 | 演出期间屏蔽抓取与面板命中，只保留响指和恢复手势 |
| 音乐循环与 4 s / 10 s 动作循环不齐 | 每轮掉拍 | 音乐时钟驱动 4D 时间；素材按循环长度制作 |
| 第一次进入时着色器编译卡顿 | 召唤开头掉帧 | 加载阶段预编译所有特效分支并渲染一帧到离屏缓冲 |

## 6. 回归清单

每个里程碑合入前：

- 新增：`test-show-director.cjs`、`test-show-ui.cjs`、`test-show-fx.cjs`、`test-show-remote.py`
- 既有：`test-xr-snap.cjs`、`test-xr-objects-ui.cjs`、`test-xr-player-ui.cjs`、`test-xr-placement.cjs`、`test-local-ftc-ui.cjs`（渲染器改动后）、`test-viewer-quality-effects.cjs`（若共享着色器片段）
- 真机：PICO 4 Ultra 完整演出 3 轮 + 录屏归档；记录帧率、触发延迟和异常
- 文档：README 新增演出模式条目，`ar/xr/README.txt` 增加操作说明，架构决策另写 ADR-010

## 附录 A：M0 实测记录（待填）

| 项 | 结果 | 日期 / 设备 / 构建 |
| --- | --- | --- |
| 沉浸会话内 AudioContext 解锁 | | |
| HRTF 开销 | | |
| getUserMedia 与外放音量 | | |
| 基线帧率（ID01 / MengguDance，75% / 100%） | | |
| 顶点噪声额外成本 | | |
