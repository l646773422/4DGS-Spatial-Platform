# 交叉审阅报告：《PC 端可视化演出编排台与统一演出蓝图设计方案（v1 Draft）》

> 审阅对象：[`docs/show-editor/DESIGN.md`](./DESIGN.md)  
> 审阅视角：独立高级架构审阅官（Antigravity / Claude Opus 5.5，High）  
> 审阅方法：逐条对照方案表述与仓库**真实源码**（`ar/xr/premiere/*`、`ar/xr/objects/*`、`ar/objects/*`、`serve.py`、`tools/stages/*`、`tools/build/package-ar.py`、`tools/tests/*`）交叉核验。下文所有行号均基于审阅时（2026-12-16）的工作区快照。  
> 约束声明：本审阅未修改任何源码与 `DESIGN.md`。

---

## 1. 总体结论与可行性评级

### 评级：**Major Revision Needed（需重大修订后再进入实施）**

方向是对的：「一份可校验的 JSON 蓝图 + AI 生成框架 + 人类在 PC 上微调 + PICO 秒同步」完全契合本仓库现状（已有 `scene-preset.js`、`show.json`、`cast-ext` 等雏形），4 套示范剧目、零 CDN、`local-media` 入 `.gitignore` 等合规意识也到位。坐标约定（StageRoot 局部、`+Z` 朝观众、Y-up、米）与 `stage-root.js` 的 `inFrontOf()` / 矩阵朝向**实际一致**，这一点值得肯定。

但方案有相当一部分是"按理想中的引擎"写的，和真实代码对不上。核心问题有六类：

1. **坐标权威倒置**：现有 `StageRoot` 是**从主演员 anchor 推出来的**（`director.js` L69-75），方案却把演员定义成 StageRoot 下的局部坐标。两者形成循环依赖：用户一拖演员，整座舞台就跟着走。
2. **时间轴不是数据驱动的**：除 `shortForm` 的几个字段外，关键演出时刻硬编码在 `scene.js`、`spectacle.js` 里（3.45/6/6.1/12/12.39/15.5/16 秒等）。`ShowTransport.select()` 的校验比方案严格，而且会 `seek(0)` 把时间清零，"零重建热更新"在现状下做不到。
3. **自定义音频方案低估了 `PremiereAudio` 的硬契约**：真正的阻断点不是 48 kHz 断言，而是 `loadVenue()` 要求 8-12 个 stinger、IR、时长 ≤ 46.5 s，外加 18 MiB PCM 预算。32 MiB 的 MP3 会在预算检查**之前**就在 PICO 上解码爆内存。
4. **`ar/content/local-media/` 放在 `ar/` 下，直接撞上现有红线**：`package-ar.py validate_entries()` 拒绝 `ar/` 下出现任何 `.gsseq`（`test-package-ar.py` L154-156 专门断言了这一条）。`RangeSource` 只认 `cast-ext/<id>/actor.gsseq|score.pcm` 且只支持 v5，方案 §4.5 说的"直接复用"并不成立。
5. **`stage.id === 'off'` 在 Premiere 中会销毁 director**（`objects/scene.js` L178-181），时间轴、演员节拍、特效全部失效；`'studio'` 也会在 `scoreFor()` 抛错。
6. **写权限模型可被绕过**：`serve.py` 没有 Host 校验，其同源检查是拿 `Origin` 和攻击者可控的 `Host` 比较，挡不住 DNS rebinding。仓库现有的 `adb reverse` 工作流会让 PICO 的请求以 `127.0.0.1` 身份进入服务端，把"本机即编辑者"的判定变成"头显即编辑者"。

此外，"PC 与 PICO 100% 一致（WYSIWYG）"在渲染层面不成立：桌面端走 `PremiereTarget` HDR+Bloom+FXAA、`'high'` 模型质量、512 px 反射；头显端没有这些，用的是 `'medium'` 质量、320 px 反射、`renderScale .85/.60`。

**结论**：建议在原 Phase 1 之前插入一个 **"Phase 0：运行时可参数化重构"**，先解决坐标权威、CueSheet 编译器、音频流式化、外置媒体挂载、写入鉴权五件事，并补齐对应单测，再推进蓝图与编辑器。修订后可升为 *Approve with Changes*。

---

## 2. P0 阻塞级架构缺陷与代码实证冲突

> 判定标准：不改的话，实施时一定踩坑，或者会破坏既有功能/回归测试/安全边界。

### P0-1 坐标系权威倒置：StageRoot 由主演员推导，`cast[].position` 会拖着整座舞台移动

**代码事实**
- [`ar/xr/objects/stage/director.js` L69-75](../../ar/xr/objects/stage/director.js#L69-L75)：`StageDirector.tick()` 以 `scene.motions[0].transform.anchor` 作为 `stageCenter`，以 `yaw` 作为舞台朝向，并以**该 transform 对象本身**作为 `layoutId`。
- [`ar/xr/objects/stage/stage-root.js`](../../ar/xr/objects/stage/stage-root.js) `update()`：`this.layoutId!==layoutId` 时直接 `reset()` 并重新取 `stageCenter`。也就是说，**主演员 transform 每换一个对象，舞台就重新锚定到演员脚下**。
- [`ar/xr/premiere/scene.js` L152-158](../../ar/xr/premiere/scene.js#L152-L158)：XR 下 `spaceId` 变化时，会把**所有** motion 的 `anchor` 强制改写为 `pose.center`。蓝图里写的 `cast[].position` 会被直接覆盖。
- [`ar/xr/objects/scene.js` L215-219](../../ar/xr/objects/scene.js#L215-L219)：`previewPerformer()` 在桌面预览下把演员硬放在 `[0,0,0]`，XR 下放在 `director.root.pose.center`，不存在"相对 StageRoot 偏移"的概念。
- [`ar/xr/objects/stage/stage-set.js` L129-134](../../ar/xr/objects/stage/stage-set.js#L129-L134)：舞台 shader 的 `uniforms.base`（接触光/足迹）就是"主演员相对 root 的偏移"。舞台和演员是一起设计的耦合体。

**冲突后果**：编辑器拖动主演员 Gizmo → 生成新 transform → StageRoot 重置 → GLB 舞台、光柱、粒子、镜面反射整体平移。用户看到的是"演员没动，舞台动了"，而 `TheatreCamera` 的固定机位（`premiere/camera.js` 以原点为中心）会把画面完全拍歪。

**可落地替代设计**
1. **StageRoot 改为唯一权威**：`StageDirector.tick()` 在蓝图模式下不再从 `motions[0]` 推导，改为 `root.update(frame,{stageCenter:blueprintRootPose, layoutId:blueprint.id})`。桌面预览固定为原点；XR 沿用现有 `inFrontOf(viewer)` 的 4.2 m 锚定（保留 `STAGE_VIEW_DISTANCE` 语义）。
2. 新增纯函数 `actorWorldTransform(rootPose, castEntry, assetCalibration)`（建议放在 `ar/xr/show-blueprint.js`），所有演员 transform 只由它生成。`layoutId` 改用 `blueprint.id + ':' + stageId` 这类稳定键，**不要再拿 transform 对象做 identity**。
3. `scene.js` L152-158 的"重置时覆写 anchor"改为"重置时重新求值 `actorWorldTransform`"。
4. `stage-set.js` 的 `uniforms.base` 继续读主演员相对 root 的偏移即可（语义不变，数据来源变为蓝图），不需要动 shader。

---

### P0-2 蓝图时间轴与 `ShowTransport` / `score.js` / `spectacle.js` 的硬契约不兼容，"零重建热更新"做不到

**代码事实**
- [`ar/xr/premiere/transport.js` L32-40](../../ar/xr/premiere/transport.js#L32-L40) `select()`：
  - 要求 `clipPeriod` 字段（方案 Schema **没有**）；
  - 要求 `wake===firstDownbeatSec`（方案允许两者独立）；
  - 要求**严格** `wake<freeze<release<dissolve<duration`（方案 §3.4 写的是 `<=`，相等值在运行时会抛 `Invalid cue sheet`）；
  - 末尾 `this.seek(0);this.playing=true;`：**任何重新 select 都把演出时间拉回 0 并自动播放**。
- [`ar/xr/premiere/transport.js` L7-21](../../ar/xr/premiere/transport.js#L7-L21) `sampleCue()`：`release` 之后 `actorClipTime=t-release`，即演员片段**从 0 重新开始**；`actorClipTime*=clipLength/clipPeriod`。时长拉到 180 s 后，演员片段远超 10 s 素材，会被循环或钳制，方案完全没提。
- 硬编码时刻（方案的 `effects[].startSec/endSec` 实际改不动它们）：
  - [`ar/xr/premiere/scene.js` L169-171](../../ar/xr/premiere/scene.js#L169-L171)：`origin` 的 `t<6`、`core` 的 `t<3.45`、`petal` 的 `t>=12&&t<16`；
  - [`ar/xr/premiere/spectacle.js` L232-237](../../ar/xr/premiere/spectacle.js#L232-L237)：`auto=ignitedAt??3.45`、`heavens` 的 `t<6.1`、`smooth(3.95,6.,t)`；
  - [`ar/xr/premiere/spectacle.js` L257-264](../../ar/xr/premiere/spectacle.js#L257-L264)：`t>=12`、`smooth(12,12.39)`、`smooth(15.5,16)`；
  - [`ar/xr/premiere/score.js` L43](../../ar/xr/premiere/score.js#L43)：`lighting()` 读的是 `show.shortForm.openingDuration`，不是 `show.line`；
  - `show.json` 里的 `shortForm.petalAtSec=12` **任何运行时代码都没有读取**。

**冲突后果**：方案 Schema 里的 `petalAtSec`、`effects[].startSec/endSec`、`twilight-sky endSec 6.1` 等，大多只是把硬编码值"描述了一遍"。改了没效果；改了节点，`select()` 又会把时间清零。编辑器时间轴拖动节点时会出现"画面跳回开头 + 自动播放"。

**可落地替代设计**
1. **CueSheet 编译器**：在 `show-blueprint.js` 中实现 `compileCueSheet(blueprint)`，输出 `ShowTransport` 认可的 `line`（补 `clipPeriod`，强制 `firstDownbeatSec=awakenAtSec`，节点间最小间隔 ≥ 0.2 s）。`validateShowBlueprint` 必须**与 `select()` 校验完全同构**，最好直接复用同一个 `assertCueSheet(line)` 函数，前后端（Python 侧用等价实现 + 共享测试向量）一致。
2. **新增 `ShowTransport.retime(line)`**：替换 `line` 时保留当前 `time`、`playing` 和 `previewSeekTime`，只钳制到新 `duration`。编辑器热更新只调 `retime`，不调 `select`。
3. **去硬编码**：把 `scene.js`、`spectacle.js` 中的 3.45/6/6.1/12/16 等改为从 `line`（`coreUntilSec`、`petalAtSec`、`petalUntilSec`、`twilightUntilSec`…）读取。`lighting()` 统一读 `show.line`。这是一次**行为不变**的重构，应先用现有 4 场默认值做像素/状态快照回归，再引入蓝图。
4. 在蓝图与编辑器中显式呈现 **"演员素材覆盖度"轨道**：按 `sampleCue()` 画出 `actorClipTime` 曲线，超出素材时长的区间标红，提示用户"演员会循环/停帧"。

---

### P0-3 自定义音频方案与 `PremiereAudio` 的真实约束冲突，PICO 存在解码 OOM 风险

**代码事实**
- [`ar/xr/premiere/audio.js` L102](../../ar/xr/premiere/audio.js#L102)：`contextOptions={sampleRate:48000}`。`decodeAudioData` 按规范会**自动重采样到 context 采样率**，所以 L95 的 `sampleRate!==48000` 断言只在 context 没能按 48 kHz 创建时才会触发。方案 §4.4 把它当作主要阻碍，判断有误。
- 真正的阻断点在 [`loadVenue()` L180-187](../../ar/xr/premiere/audio.js#L180-L187)：`stingers.length` 必须在 8-12 之间、必须有 `*.wav` IR、`spec.duration<=46.5`、主曲必须**双声道**，且 `|main.duration-spec.duration|<=.05`。
- [`ar/xr/premiere/score.js` L13](../../ar/xr/premiere/score.js#L13)：`show.audio.duration!==show.shortForm.duration` 直接拒绝。
- [`ar/xr/premiere/audio.js` L168-172](../../ar/xr/premiere/audio.js#L168-L172) `checkBudget()`：主曲 PCM ≤ 18 MiB，约等于 48 kHz × 2ch × float32 下的 **49 s**。而且检查发生在 `read()`/解码**之后**（L186-190）。
- 方案允许上传 `<= 32 MiB` 的 MP3：128 kbps 下约 35 分钟，解码后的 float32 PCM 达 **数百 MB 到近 1 GB**。PICO 浏览器会在预算检查之前就被系统杀掉或进入 GC 风暴。
- 已有先例：[`ar/xr/premiere/symphony.js`](../../ar/xr/premiere/symphony.js) 的 `WindowTrack`，通过 `RangeSource` 只把 8 s × 2 的窗口送进 Web Audio，数据源是**预先签名的 48 kHz int16 `score.pcm`**（`pcm.bytes<=181*HZ*4`）。这才是长曲目的正确路径。

**可落地替代设计**
1. **PC 端预处理，PICO 端流式**：编辑器（桌面算力充裕）上传音频时，在浏览器里用 `OfflineAudioContext(2, n, 48000)` 解码并重采样，生成 `track.pcm`（int16 交错）+ `track.json`（`bytes`、`sha256`、`durationSec`、`bpm`、`firstDownbeatSec`）。服务端只落盘、校验大小与哈希。PICO 端复用 `WindowTrack`（需把 `symphony()` 的长曲目约束拆成通用的 `windowTrack(meta, url)`）。
2. **时长硬上限 = `timeline.duration` 上限（180 s）**。`pcm.bytes` 在服务端和客户端都**先于解码**做校验，按 `bytes/4/48000` 推算时长。
3. **把"主曲 / stinger+IR"拆开**：`loadVenue()` 拆成 `loadStingers(stageId)` 和 `loadMain(source)`。`audio.source.kind==='local-media'` + `stingersEnabled` 时，从当前舞台加载 stinger 和 IR；`stage.id` 不存在时用静音 IR 或跳过 convolver，**不要**用空 IR 去调 `loadVenue`。
4. 原始 MP3/OGG 仅供 PC 预览，**PICO 永远不解码原始压缩音频**。

---

### P0-4 `ar/content/local-media/` 放在 `ar/` 内会直接打破打包/测试契约；远程 `.gsseq` 无法"直接复用" `RangeSource`

**代码事实**
- [`tools/build/package-ar.py` L284-288](../../tools/build/package-ar.py#L284-L288)：`validate_entries()` 遍历 `ar/`，除 `content/cast-ext` 外只要出现 `.gsseq/.gseq` 就 `raise ValueError("Keep local recordings outside the public ar/ site")`。
- [`tools/tests/test-package-ar.py` L90 与 L150-156](../../tools/tests/test-package-ar.py)：L90 对**真实工作区**跑 `validate_entries()`；L154-156 还专门断言"`ar/` 下出现私有 `.gsseq` 必须被拒绝"。只要开发者本地 `local-media/sequences/` 里有文件，`AGENTS.md` 规定的必跑回归 `test-package-ar.py` 就会在他的机器上变红。
- [`tools/build/package-ar.py` L347-352](../../tools/build/package-ar.py#L347-L352)：`copytree` 的 ignore 只排除 `relocalize`、`vendor/web-slam`、`content/cast-ext`。`local-media/audio/*.mp3`（每个最高 32 MiB）会被**打进 dist 发布包**。
- [`ar/xr/premiere/remote-sequence.js` L38-48](../../ar/xr/premiere/remote-sequence.js#L38-L48)：`RangeSource` 的 URL 白名单写死为 `content/cast-ext/<id>/(actor.gsseq|score.pcm)`；L52-75 要求 206、**强 ETag**、精确 `Content-Range`；L78-96 的 `indexFrames()` **只接受 `version:5, codec:'i3dv-anchor'`**，每帧还要 `sha256`/`weights`。文件首行注释已写明："v5 is deliberately separate from File-based inspection of v1–v4"。
- [`serve.py` L533](../../serve.py#L533)：主服务对 `content/cast-ext` 直接 404；[`tools/stages/review.py` L69-105](../../tools/stages/review.py#L69-L105)：`mount_cast()` 通过**外部目录 + 带 bytes/sha256 的 catalog** 显式挂载。这是仓库已验证过的外置媒体模式。

**可落地替代设计**
1. **沿用 `cast-ext` 先例，把 local-media 移出 `ar/`**：物理目录改为 `<repo>/local-media/`（已 gitignore）或由环境变量 `LUMINA_LOCAL_MEDIA` 指定，由 `show_store.py` 以 URL 前缀 `/ar/content/local-media/` **虚拟挂载**。挂载时生成 `manifest.json`（`name/bytes/sha256/kind/durationSec/version`），供 PICO 端做完整性校验。
2. `package-ar.py` 不用改规则，天然不会打包。`review.py sources()` 的 workspace 扫描也不会误收。
3. **远程 `.gsseq`**：二选一。
   - (a) **推荐**：编辑器"发布到 PICO"时，统一用现有 `pack-i3dv-gsseq-v3`/v5 管线转为 v5 远程格式，复用 `RemoteSequence`（放宽白名单至 `local-media/sequences/<id>/actor.gsseq`）；
   - (b) 为 v1-v4 实现 `RangeFile` 适配器（提供 `size` 和 `slice(a,b).arrayBuffer()`，内部走 Range fetch）。[`ar/ply-sequence-source.js` L41-131](../../ar/ply-sequence-source.js#L41-L131) 的 `inspectGsseqFile()` 只依赖 `file.size` 与 `file.slice().arrayBuffer()`，可以接入；但要核实 worker 侧的帧读取路径，并补上 per-frame 哈希或至少整文件 ETag 一致性检查（`If-Range`）。
4. 无论走哪条，方案 §4.5 都必须删掉"直接复用 `RangeSource` 协议"这一表述，改为明确的格式/挂载约束。

---

### P0-5 `stage.id === 'off'` 会销毁 director，时间轴整体失效；`'studio'` 在 Premiere 中必然抛错

**代码事实**
- [`ar/xr/objects/scene.js` L178-181](../../ar/xr/objects/scene.js#L178-L181)：`selectStage('off')` → `this.director?.dispose();this.director=null;this.media.unloadStage?.()`。
- [`ar/xr/premiere/scene.js` L151](../../ar/xr/premiere/scene.js#L151)：`PremiereScene.frame()` 中 `if(!d)return this.preview?null:arrivalPanel(...)`。没有 director 时，桌面端返回 `null`（`runtime.js` L95-96 的 `r.render(frame,state)` 也会出错），头显端停在到场面板。
- [`ar/xr/premiere/scene.js` L102-103](../../ar/xr/premiere/scene.js#L102-L103)：`switchStage()` 只接受 4 个 venue。
- `'studio'`：`PremiereDirector.mount()` → `scoreFor()` → `readStageProgramme()` → `selection()`。[`ar/xr/objects/stage/assets.js` L21-22](../../ar/xr/objects/stage/assets.js#L21-L22) 会因 `studio` 不在 `content/stages/catalog.json` 中而抛出 `Missing or duplicate stage: studio`。
- [`ar/xr/objects/renderer.js` L80](../../ar/xr/objects/renderer.js#L80)：`loadEnvironment` 只在没有 stage 时生效；Premiere 构造函数又把 `environment` 强制设为 `{id:'mr'}`（[`premiere/scene.js` L62](../../ar/xr/premiere/scene.js#L62)）。

**可落地替代设计**
- **V1 直接从蓝图枚举中移除 `off` 和 `studio`**（`stage.id` 只允许 4 座 venue）。天空盒/MR 场景继续由「沉浸式交互示例」承担，符合 `AGENTS.md` §4"不要往一个入口里堆砌"的精神。
- 若一定要支持，必须新增 `NullStageDirector`（继承 `PremiereDirector`，跳过 `loadStage`，`scoreFor` 改为"仅蓝图 CueSheet + 可选音乐"），并让 `XRObjectScene.selectStage` 在 `createDirector` 场景下**不销毁** director。这是独立的子项目，不应塞进 Phase 2。

---

### P0-6 写入鉴权模型可被绕过（DNS rebinding / `adb reverse` / 端口转发），且存在 ID 与路由冲突

**代码事实**
- [`serve.py` L444-549](../../serve.py#L444-L549) `send_file()` **没有任何 Host 白名单**；[`serve.py` L235-241](../../serve.py#L235-L241) `_check_same_origin()` 的判定是 `Origin == f"{protocol}://{Host}"`。在 DNS rebinding 下，`Origin` 和 `Host` 都是攻击者域名（例如 `evil.example:8765`），这个比较必然通过。客户端 IP 又确实是 `127.0.0.1` 或本机 LAN IP，按方案 §6.3 会被判定为"本机编辑者"。
- 方案要求的自定义头 `X-Show-Editor: 1` 只能拦**跨源** CSRF（触发预检）。rebinding 在浏览器看来是**同源**请求，不会预检，这个头无效。
- **仓库自带的 `adb reverse` 工作流**（[`scripts/open-xr-player-adb.ps1` L38](../../scripts/open-xr-player-adb.ps1)、[`scripts/open-xr-check-adb.ps1` L31](../../scripts/open-xr-check-adb.ps1)、[`tools/stages/review.py` L259-295](../../tools/stages/review.py#L259-L295) `pico_usb`）会让 PICO 浏览器发出的请求以 **`127.0.0.1`** 身份到达 PC 服务。PICO 上任何网页因此都获得"本机写权限"。`netsh interface portproxy`、VS Code/Cursor 端口转发、ngrok/cloudflared、Docker Desktop 端口发布同理。
- `local_host_ips()` 若用 `gethostbyname_ex(gethostname())` 实现（`premiere_lan.py` L48 就是这么做的），在 Windows 上会包含 Hyper-V/WSL vEthernet、VPN（如 Tailscale `100.x`）、ICS 热点（`192.168.137.1`）等多网卡地址。同时它也可能漏掉新接入的网卡，造成误拒。
- [`tools/stages/premiere_lan.py` L1、L87-89](../../tools/stages/premiere_lan.py#L87-L89)：该服务的定位是 **"Read-only Premiere over Wi-Fi"**，只允许 GET/HEAD；它有 Host 校验（L73-77），这一点比 `serve.py` 做得好。
- **ID/路由冲突**：`<id>` 正则 `^[a-z0-9][a-z0-9-]{0,63}$` 能匹配 `index` 和 `default`。`PUT /api/shows/index` 会覆盖 `ar/content/shows/index.json`；`PUT /api/shows/default` 与"设置默认首映"路由存在歧义。

**可落地替代设计（纵深防御）**
1. **Host 白名单（必做）**：`show_store.py` 对所有 `/api/*` 校验 `Host ∈ {127.0.0.1:<port>, localhost:<port>, <启动时枚举的 LAN IP>:<port>}`，不在白名单直接 403。顺手给 `serve.py` 全站补上（参考 `premiere_lan.py` L73-77）。
2. **每次启动生成编辑口令（pairing token）**：服务启动时生成 128-bit 随机 token，只打印在本机控制台和 `test-results/`（已忽略）里，例如 `https://127.0.0.1:8443/ar/xr/editor/#token=…`。编辑器把它存进 `sessionStorage`，写请求带 `Authorization: Bearer <token>`。**鉴权以 token 为准，IP 只做辅助**。这样多网卡、NAT、代理、`adb reverse` 都不会被误判，`--allow-lan-edit` 也就是把 token 发给同事这么简单。
3. **写接口只在 `serve.py` 提供**；`premiere_lan.py` 保持只读，只新增**动态 GET**（剧目列表/蓝图/媒体）。头显观演链路的攻击面不扩大。
4. **保留 ID**：禁止 `index|default|presets|_*`，或者把索引移到不会被 ID 正则匹配的 `_index.json`，剧目放进 `shows/items/<id>.json`。默认首映路由改为 `PUT /api/show-default`。
5. `serve.py` 是 `HTTP/1.1` 长连接（L170），PUT/POST 的早退分支必须 `close_connection=True` 或读空请求体（参照 `upload_error()` L320-323）。

---

## 3. P1 重要设计隐患与边界漏洞

### P1-1 "WYSIWYG / 100% 一致"在渲染层面不成立（WebGL2 管线差异）

- [`ar/xr/premiere/runtime.js` L21-27](../../ar/xr/premiere/runtime.js#L21-L27)：桌面端为 `XRObjectRenderer(gl,'high')`，并挂上 `desktopTarget`（`PremiereTarget`）和 `bloom:true`；XR 端为 `'medium'`，没有 target。
- [`ar/xr/premiere/target.js`](../../ar/xr/premiere/target.js)：RGBA16F 五级金字塔 Bloom 和 tone mapping 只存在于桌面。[`renderer.js` L341-342](../../ar/xr/objects/renderer.js#L341-L342) 的 `finishStage` 只在有 target 时执行；L336 的反射分辨率是 `target?512:320`；L100 的 `ActorOptics(...,{desktop:!!this.desktopTarget})`。
- [`ar/xr/premiere/app.js` L232](../../ar/xr/premiere/app.js#L232)：XR `renderScale` 为 `.85`，低负载重试时为 `.60`。
- **后果**：方案的 `atmosphere.bloom` 和 `exposureBias` 在 PICO 上基本无效，用户在 PC 上调出的"辉光氛围"到头显里会消失。
- **建议**：措辞改为"**逻辑同源、画质分级**"。编辑器视口提供 **"PICO 预览档"**：`modelQuality:'medium'`、关闭 bloom/FXAA、反射 320、分辨率按 `0.85 × PICO 单眼像素`缩放、`AdaptiveQuality` 强制 `lite` 档。同时在 Schema 里把 desktop-only 字段标注为 `desktopOnly`，或者干脆移除。

### P1-2 特效积木表与底层模块的映射多处失实

| 方案条目 | 代码事实 | 后果与建议 |
|---|---|---|
| `floor-sigil`："解锁在 `this.stage` 存在时绘制" | [`stage-effects.js` L149-150](../../ar/xr/objects/stage-effects.js#L149-L150)：只在 `display.transition.id ∈ {portal,water,bow}` 且 `0<progress<1` 时绘制，**与 `this.stage` 无关**；Premiere 的 `display` 恒为 `{phase:'visible',progress:1,transition:null}`（`objects/scene.js` L221） | 需要新增"时间窗 → progress"驱动器：`progress=(t-start)/(end-start)`，作为独立的 `timedDecal` 绘制路径，不复用 transition |
| `ambient-dust`：48 粒 | [`stage-lighting.js` L157-175](../../ar/xr/objects/stage-lighting.js#L157-L175)：**每粒一次 `drawTexture`**，即每演员每眼 48 次 draw call、立体渲染 96 次；`clock` 取自 `frame.time/1000` 的**墙钟**（L15），不是演出时间 | PICO 上开销远超预期；拖动时间轴不可复现，与 `evaluateBlueprintAtTime` 的确定性承诺矛盾。建议改为单次 instanced draw，clock 改用 `clock.time` |
| `renderer.js` L355/L377 改为 `!this.stage‖forceWithStage` | L355 是 `drawFloor`（接触阴影 + 双色光池），L377 才是 dust | 方案的改法会把 MR 风格的地面光池一并叠到 3D 舞台上。应只放开 L377，L355 维持原状 |
| `floating-emblem`/`particle-swarm` 的 `motif:"lotus"` | [`spectacle.js` L98-116](../../ar/xr/premiere/spectacle.js#L98-L116)：天宫镜水的 motif 本来是 **`undefined`**；传入 `'lotus'` 会走 `else` 分支变成 `BoxGeometry` 并注入 `#define LOTUS` | 天宫镜水外观会被破坏。枚举改为 `default/prism/tide/orbit`，`lotus` 在编译层映射为 `undefined` |
| motif / gold 可热改 | [`stage-set.js` L90-94](../../ar/xr/objects/stage/stage-set.js#L90-L94)：`createSpectacle` 在**舞台装配时**用 `config.programme` 一次性构建，motif 决定 geometry 和 shader `defines` | 改 gold 只要暴露 `hue` uniform 即可热更新；改 motif 需要重建 spectacle（重新编译 shader，PICO 上会卡顿）。应把 spectacle 拆成可独立 `dispose/rebuild` 的子对象，并在 Schema 中把 motif 标为 "reload-tier" |
| `particle-swarm` 最大实例 ≤ 490 | [`spectacle.js` L282](../../ar/xr/premiere/spectacle.js#L282)：`(lite?38:84)*(1+3.57*climax)`，最大约 384 | 小问题，但说明表格是推测出来的，没有核对代码 |

另外，**特效和交互是耦合的**：`floating-emblem` 关掉后，`scene.js` L171 的 `this.petal` 命中目标仍然存在（`input.js` L165-169），会出现"看不见但能点"的幽灵目标；`star-core` 和 `core` 点火同理。应在 `compileCueSheet` 阶段把"特效可见"和"交互目标可用"**一起编译**：关掉特效即关掉对应 target，或者在 UI 中强制联动。

### P1-3 PICO 显存/帧率预算：静态道具的 CPU 排序与分层绘制是主要风险

- [`ar/objects/renderer.js` L231-330](../../ar/objects/renderer.js#L231-L330) `ObjectRenderer.draw()`：道具高斯在**主线程 CPU** 上做深度分桶排序。排序复用（L287-303）要求实例数、asset、视线方向（5e-4）和平移都不变。
- [`ar/xr/objects/renderer.js` L395-414](../../ar/xr/objects/renderer.js#L395-L414) `drawLayers()`：按与演员的前后关系，把道具**拆成多次 `drawProps` 调用**，每次的 `count` 不同，直接导致 `count-changed` 重排。演员位于道具之间时，每眼至少排序 2 次，立体渲染每帧 4 次以上。
- `decor` 道具的 `decorMotion`（浮动/自转）会让平移/朝向每帧变化，**彻底击穿排序复用**。
- 现有内置道具很小（Shiba 1.7k、Squirtle 2.7k、展示桌 13k splats），但可选的 `human_100k` 有 **103k**。按"道具数 ≤ 16"来限制是**错误的度量**。
- 静态道具**不接受舞台调色**：`animation.stageLight/grade` 只作用于演员（`renderer.js` L305-315），在暗场舞台上道具会显得像"贴上去的"。
- `AdaptiveQuality`（`director.js` L113-118）只管舞台特效（particles/beams/bloom）和 opticsV2，**不知道**道具、dust 等新增负载。

**建议预算策略**
1. **以 splat 数为预算单位**：PICO 档道具总 splats ≤ 60k，单件 ≤ 20k；桌面档 ≤ 300k。超出时 `validateShowBlueprint` 报 warning，"发布到 PICO"时报 error。数据可直接取 `renderer.diagnosticsSnapshot().objectSplats/propBytes`（[`renderer.js` L436、L456](../../ar/xr/objects/renderer.js#L436-L456)）。
2. **PICO 档 `decor` 默认静止**（`decorMotion` 仅桌面生效，或在 `AdaptiveQuality.level≥2` 时冻结）。
3. 道具绘制在立体两眼间**共享一次排序**（以 viewer 中心为排序视点）。如果确实需要按演员分层，最多拆成"演员前/后"两组。
4. 把 `objectSplats`、`overlayDrawCalls` 纳入 `AdaptiveQuality.tick()` 的输入：level≥2 关 dust，level≥3 隐藏非交互 `decor`。
5. 为道具增加一个简单的 `grade.tint/exposure` uniform 通道，与演员共享 `stageState.grade`。

### P1-4 Rapier 物理与 `InputOwnershipStack` 手势：缺 API、缺地面、桌面与头显的碰撞世界不一致

- **不存在 `this.media.loadStaticObject`**：[`renderer.js` L75-83](../../ar/xr/objects/renderer.js#L75-L83) 的 `api` 里没有这个方法，全仓库也搜不到。经典场景是通过构造参数 `load/loadTable`（`ar/xr/objects/app.js` L156、L196-197，依赖 `ar/objects/assets.js` 的 `loadObject`）加载的，而 `runtime.mount()`（L32）**没有传**这些参数。
- **`decor` 必须提供 `fixedPose`**：`drawLayers()` L398-399 只认 `instance.fixedPose` 或 `instance.body.translation()`，不建刚体就必须写 `fixedPose`（展示桌就是这么做的）。
- **抓取状态是单值**：[`input.js` L83、L112-117、L155-161](../../ar/xr/premiere/input.js#L151-L163) 中 `this.held` 是单个 source id，`prop` 是单个位置。方案说的"双手各抓一件"需要把 `held` 改成 `Map<sourceId, propId>`。
- **地面/碰撞体在 PC 与 PICO 上不同**：
  - [`ar/xr/objects/room.js` L54-61](../../ar/xr/objects/room.js#L54-L61) `practicePlanes()`：参考地面是**以首帧 viewer 为中心**的 10 m × 10 m 平面（`objects/scene.js` L1226，`this.practice??=`，只算一次）。桌面相机在 `z=4.2` 时，地面覆盖 `z∈[-0.8,9.2]`，舞台后方的道具会掉进虚空。
  - VR（`virtual=true`）还会生成一张**不可见的 `practice-table`**（0.75 m 高，位于入场视点前方 1.35 m），并通过 `XRRoom` 建成 trimesh 碰撞体（`room.js` L102）。抛出的道具会撞上空气桌子。
  - `LotusRelic` 的 14 m × 14 m deck（[`relic.js` L20](../../ar/xr/premiere/relic.js#L20)）只在 sandbox 打开时存在。
- **建议**：
  1. 新增 `StageFloor`：由蓝图运行时持有，位于 StageRoot 局部，取各舞台的可行走范围（例如 12 m × 12 m）。Premiere 模式下**禁用 `practice-table`**，`reference-floor` 也由 `StageFloor` 代替。
  2. 可抓取道具复用 `LotusRelic.prepare()` 的 **"运动学跟随（setLinvel 追目标）+ 110 ms 历史测速抛掷 + 限速"**（`relic.js` L66-73、L34-48），不要接入 legacy `hand-interaction.js`（它已被 `inputs:[]` 屏蔽，接回去会引入第二套手势仲裁）。
  3. `InputOwnershipStack.update()` 的 `prop` 改为 `props: Array<{id,position,radius}>`，取最近命中者。**V1 保持全局单持有**（与现有 `held` 标量一致，改动最小）。优先级保持 `dock(1) > held(2) > core(3) > lens/palm(4) > prop-hover(2) > petal/snap/wave(5)` 的现行顺序。
  4. 为道具分配专用碰撞组：与 `StageFloor`、展示桌、其他道具碰撞，不与演员护盾 sensor 互动（或有意保留护盾推开效果，但要写清楚）。
  5. `replay()` 时用蓝图记录的初始位姿重置所有刚体（`setTranslation/setRotation/setLinvel(0)/sleep()`）。

### P1-5 `ShowTransport` 与音频时钟同步的边界

- **时钟源**：[`show-clock.js`](../../ar/xr/objects/stage/show-clock.js) 的 `tick()` 优先用 `audio.syncTrack()` 的输出时间；音频未就绪、静音或曲目已结束时，**回退到 display dt 积分**，并把 `bands` 切换为 `bpmEnvelope`。这本身是健壮的，但要明确：**`timeline.duration` 才是唯一权威**，音乐只是可选的伴随时钟。
- `syncTrack()`（`show-audio.js`）中 `offset` 的语义是"演出时间 0 对应的曲目位置"，负值表示静默前奏。蓝图 `audio.offsetSec` 必须严格使用同一语义，并在 UI 上明确标注。
- **loop**：`syncTrack` 在 loop 时让 `voice.time` 持续增长，`ShowTransport` 到 `duration` 时 `pause()`。建议：音乐短于 duration 时才允许 loop；长于 duration 时到点淡出（复用 `pauseTrack` 的 6 ms ramp，或增加一个 0.8 s 的 fade）。
- **seek/倒拖**：Web Audio 不支持反向播放，`preview()` 会暂停。编辑器拖动时**保持静音**，松手后 `commitPreview` 从新位置起播（现有行为）。`ShowTransport.seek()` 会 `cancel()` 掉已排程的 stinger，这一点正确。
- **stinger 量化**：[`transport.js` L77-79](../../ar/xr/premiere/transport.js#L77-L79) 按 `line.bpm` 的八分音符量化。自定义音乐如果 `bpm/firstDownbeatSec` 填错，所有互动音效都会落在反拍上。编辑器应提供 **"Tap Tempo + 节拍检测（`AudioReactor` 已有 onset 检测）"**，在蓝图中写入 `bpm`、`firstDownbeatSec`，并在时间轴上画出节拍网格。

### P1-6 多演员与逐演员参数不被渲染器支持

- [`renderer.js` L269-272](../../ar/xr/objects/renderer.js#L269-L272)：所有 motion 共用 `scene.playbackRate` 和 `scene.actorTime`；L307-312：`actorFx`（gather/statue/awaken/dissolve）对所有演员相同；L331-338：只有 `motions[0]` 有镜面反射；L306：grounding 区分 primary。
- [`objects/scene.js` L214](../../ar/xr/objects/scene.js#L214)：`previewPerformer()` 先 `clearMotions()`，结构上只有一名演员。
- **结论**：`cast[].playbackRate/appearAtSec/dissolveAtSec` 在现有渲染器中**都无法落地**。**V1 应限定 `cast.length===1`**，并去掉这些字段（或标为 reserved）。第二演员会带来双份 sort worker、解码和 VRAM 开销，应作为单独的里程碑，并以 PICO 实测为准入条件。

### P1-7 双服务端缓存、Range、ETag 与行为漂移

- **ETag 计算会阻塞**：[`serve.py` L556](../../serve.py#L556) 的 ETag 是**整文件 SHA-256**（`lru_cache` 128 项）。首次请求几百 MB 的 `.gsseq`/`.pcm` 时，会在请求线程里同步哈希数秒，`RangeSource` 的 20 s 超时（`remote-sequence.js` L54）和 PICO 首帧体验都会受影响。建议对 `local-media` 使用 manifest 里预存的 sha256，或用 `inode-mtime-size` 形式的强 ETag（`review.py` L197 就是这么做的）。
- **`.wav` 不支持 Range**：[`serve.py` L554](../../serve.py#L554) 的 `is_asset` 不含 `.wav`、`.pcm`、`.json`，方案允许上传 wav 却拿不到 Range；`.pcm` 甚至不在 `STATIC_TYPES` 里（L37-51），会直接 404。
- **缓存语义**：`serve.py` 对普通 `.json` 发 `no-cache`（L579）；`premiere_lan`/`review.Handler` 统一 `no-cache`（`review.py` L223）。方案要求 API 用 `no-store`，与静态 `ar/content/shows/*.json` 的路径要区分清楚，否则 PICO 浏览器可能拿到旧蓝图（它依赖条件请求，ETag 会变，问题不大，但要写入测试）。
- **已存在的行为漂移**：[`serve.py` L488-503](../../serve.py#L488-L503) 会合并 optional-assets（如 `menggu-dance`、`human_100k`）到三个 catalog，但 `premiere_lan.py` 继承的 `review.Handler.send_item()`（`review.py` L180-241）直接返回**原始文件，不做合并**。结果是：**PC（8443）上能选 `menggu-dance` 编排，PICO 走 Wi-Fi 443 时 catalog 里没有它，演出直接失败**。`show_store.py` 必须把 catalog 合并逻辑也收归共享层，并加一条测试：两个服务端返回的 catalog 一致。
- **启动快照**：[`premiere_lan.py` L150、L167-168](../../tools/stages/premiere_lan.py#L150-L168) 的 `server.files` 是启动时的静态表，方案对此判断正确。补充一点：workspace 模式下 `review.sources()` 会把启动时已存在的 `ar/content/shows/*.json` 当静态文件服务，动态拦截必须**优先于**静态表匹配。
- **Range 实现有两套**：`serve.py byte_range()` 和 `review.bounds()`。后缀范围、416 处理略有差异（例如 `bytes=-0` 的处理）。`show_store.py` 应只保留一份实现，两个服务端共用，并补上一组表驱动测试。

### P1-8 静态打包与测试契约

- 方案 §1.5 说的 "`test-entries.py` 38 项 SHA-256 契约"表述有误：[`tools/stages/v2/test-entries.py` L26-50](../../tools/stages/v2/test-entries.py#L26-L50) 的 38 项是**负向拒绝用例**，由 5 个 Premiere 入口文件 × (缺失/空文件) 共 10 项，加上 4 座舞台 × (缺 show/premiere 2 项 + 缺 5 类资源) 共 28 项组成。这不影响"不改 stages/show.json"的结论，但新增文件时需要清楚它实际覆盖什么。
- `package-ar.py` 的 `copytree` 会带上 `ar/content/shows/` 下的**全部**文件，包括用户自建剧目。静态站点只读降级后，这些剧目引用的 `local-media` 资源在 dist 里并不存在，播放会直接失败。
- **建议**：
  1. 内置剧目和用户剧目**分目录**：`ar/content/shows/`（入库、只读）对应 `<repo>/local-shows/`（gitignore，由 `show_store` 挂载）。
  2. `package-ar.py` 新增 `validate_shows()`：校验内置剧目 Schema 合法、不引用 `local-media`、`browser-local` 与 `off`。`test-package-ar.py` 增加对应负向用例。
  3. `ar/xr/editor/*.js` 必须满足 `validate_entries()` L289-293 的相对 import 规则（编辑器的 import 很多，这一点需要格外注意）。

### P1-9 AI 直写文件与编辑器 PUT 之间没有并发控制，会丢更新

方案的核心卖点是"AI 和人类读写同一份 `<id>.json`"，但没有任何版本控制：AI 在磁盘上改了文件，编辑器内存里的旧版本一保存就把它覆盖掉；PICO 拉取的时机也可能落在两次写入之间。

**建议**：蓝图增加 `revision`（单调递增）字段；`GET` 返回 `ETag: "<sha256>"`；`PUT` 必须带 `If-Match`，不匹配返回 **412**，编辑器提示"AI/他人已修改，是否三方合并"。编辑器每 2 s 轮询 `GET /api/shows`（`revision` 列表）或用 SSE 感知外部变更。原子写（临时文件 + `os.replace`）是必要条件，但只解决文件完整性，解决不了并发冲突。

### P1-10 编辑器交互层的具体冲突

- **相机与 Gizmo 抢指针**：[`studio/camera.js` L40-71](../../ar/xr/studio/camera.js#L40-L71) 的 `CameraRig` 用 `canvas.onpointerdown` 属性绑定，并且 `setPointerCapture`，没有"锁"API。透明叠加层 `gizmoOverlay` 如果接收事件，相机就收不到；如果不接收，相机会和 Gizmo 同时动。**推荐做法**：叠加层 `pointer-events:none`，只负责绘制；拾取沿用 [`premiere/relic-pointer.js`](../../ar/xr/premiere/relic-pointer.js) 的先例，在 `#output` 上注册 **capture 阶段**监听，命中 Gizmo 时 `stopImmediatePropagation()` 并 `setPointerCapture`。
- **剧院相机不是 `CameraRig`**：Premiere 用的是 `TheatreCamera`（`premiere/camera.js`，继承 `CameraRig`，固定机位以原点为中心），编辑器应直接复用它，以保证"运镜"模式和观演端一致。
- **Dock 的 `venue` 命令会把舞台切走**：[`premiere/scene.js` L131-133](../../ar/xr/premiere/scene.js#L131-L133) 按 4 个 venue 循环切换。蓝图模式下应禁用，或改为"下一出剧目"。
- **大厅是硬编码的**：[`premiere/app.js` L7-12、L55-62](../../ar/xr/premiere/app.js#L7-L12) 写死 4 行 `shows` 和 `./review/<id>.jpg` 缩略图，`lenses` 也按 stage id 键控。动态剧目列表需要重构大厅；用户剧目缺缩略图时应回退到所属舞台的缩略图，或由编辑器保存时截取视口生成（写入忽略目录）。
- **时间轴拖动**：应走 `clock.preview()`/`commitPreview()`（`app.js` L262-264 已有），不要用 `director.seek()`。后者在 opening 激活时语义不同（`director.js` L55-60）。

---

## 4. P2 简化建议与"AI 导演 + 人类微调"协作体验优化

### 4.1 可以砍掉或推迟的过度设计

| 项目 | 建议 |
|---|---|
| 4 套内置示范剧目 JSON + `presets/` + 「恢复默认」 | **不要复制 4 份**。内置剧目应由 `stages/*/show.json` 在运行时**派生**为只读虚拟剧目（`builtin:true`，id 即 stage id）。单一事实来源，不会漂移；「恢复默认」就是"删除覆盖文件" |
| `stage.id: off/studio`、`environmentId` | V1 移除（见 P0-5） |
| `cast` 最多 2 人及逐演员 rate/appear/dissolve | V1 固定 1 人（见 P1-6） |
| 3 轴旋转 + 3 轴缩放 Gizmo | 道具与展示桌只需要 **XZ 平移 + 绕 Y 旋转 + 等比缩放 + 贴地锁定**。任意旋转会让 Rapier 刚体初始姿态不稳定，也不符合舞台摆位习惯 |
| `tables[].scale` | 展示桌的 `TABLE_SLOTS` 与 `tabletop()` 都按固定尺寸设计，缩放会让桌面道具槽位错位，建议 V1 禁止 |
| 桌面道具同时存世界坐标 `position` 和 `tableId` | 双重事实。改为：有 `tableId` 时用**桌面局部坐标** `slot:{x,z,yaw}`，没有时才用 StageRoot 坐标 |
| `atmosphere.bloom/exposureBias` | 在 PICO 上无效（P1-1），标为 `desktopOnly` 或移除 |
| `DELETE` + `reset` 双路由 | 内置剧目改为派生后，只需要 `DELETE` 用户剧目 |

### 4.2 让 AI 和人都更顺手的 Schema 字段

1. **相对时间锚点（最重要）**：`startSec` 支持写成 `{"cue":"awaken","offset":0.0}` 或字符串 `"awaken+0.5"`。人类在时间轴上拖动 `awakenAtSec` 时，所有挂在这个锚点上的特效和道具会**整体跟随**；AI 生成框架时也只需要表达"唤醒后 0.5 s"这类语义。编译期由 `compileCueSheet` 展开为绝对秒。
2. **锁定与来源**：任意元素可带 `"locked": true` 和 `"by": "ai" | "human"`。AI 重构剧目时**必须保留** `locked` 元素（写进 `AGENTS.md` 的蓝图规范和校验器），否则人的微调会被 AI 下一轮覆盖。
3. **导演备注**：`notes`（字符串，不参与渲染），供 AI 写意图、供人回复。比在聊天记录里来回描述更可追溯。
4. **稳定 ID 与扩展槽**：所有数组元素必须有稳定的 `id`；保留 `x-*` 扩展字段，校验器忽略它们，供实验特性使用而不破坏 `schemaVersion`。
5. **机器可读 Schema 与 CLI 校验器**：提交 `ar/xr/show-blueprint.schema.json`（JSON Schema 2020-12）和 `node tools/shows/validate-show.cjs <file>`。报错使用 **JSON Pointer 路径**（如 `/effects/3/startSec: must be >= /timeline/awakenAtSec`）。协作者的 AI Agent 不需要启动浏览器也能自检。
6. **变更分级表**：在 `show-blueprint.js` 中维护 `FIELD_TIER = {'atmosphere.tint':'hot', 'effects.*.intensity':'hot', 'effects.*.motif':'spectacle', 'stage.id':'stage', 'cast.*.source':'actor', 'audio.source':'audio', ...}`。由 `classifyChange(prev,next)` 自动推导 `applyBlueprint` 的重建层级，替代方案里手写的 `diffHint`，避免漏判。
7. **预算回显**：蓝图校验结果附带 `budget:{propSplats, overlayDraws, audioPcmBytes, picoVerdict}`。AI 生成后立刻知道是否超出 PICO 红线。
8. **`evaluateBlueprintAtTime` 必须由运行时本身消费**，不能只给编辑器用。否则编辑器的"预测"和运行时的"实际"又会成为两套逻辑。

### 4.3 实施顺序调整建议

```text
Phase 0（新增，纯重构，行为零变化）：
  StageRoot 权威化 → CueSheet 编译器 + retime() → 去硬编码时刻 → 音频 loadMain/loadStingers 拆分
  → show_store 共享层（只读 + catalog 合并 + Range 统一） → 回归：现有 9 项 + 4 场默认演出状态快照
Phase 1：蓝图 Schema/校验器/CLI + 派生内置剧目 + 外置 local-media/local-shows 挂载 + token 鉴权写接口
Phase 2：Premiere 读取蓝图（单演员、4 venue、道具 decor 优先，grabbable 放到最后）
Phase 3：编辑器（先做"只读预览 + 时间轴 + 检查器"，再做 Gizmo 和音频上传）
Phase 4：PICO 真机预算验收（以 diagnosticsSnapshot 指标为准入门槛）
```

---

## 5. 对 `DESIGN.md` 第 9 节 6 个重点问题的逐条裁决

### Q1 坐标系与 `id01` 横向居中偏移（`scene.js` L201-205）如何与 `cast[].position` 共存？

**裁决**：这是**素材标定问题**，不应作为运行时特判存在，更不能和用户摆位叠加。

**方案**
- 这段偏移的本质是"该素材的表演包络中心相对片段原点的横向偏移"（注释："Centre the measured 1.56 m lateral travel"）。把它下沉为素材元数据，例如 `content/catalog.json` 条目或 `config.json` 中的 `performanceCenter:[0.23,0,0]`（演员局部坐标，米）。
- 定义：**`cast[].position` 表示表演包络中心**在 StageRoot 局部的位置。统一公式：
  `anchor = root ⊗ ( cast.position + R_y(cast.yaw) · performanceCenter )`，`yaw_world = root.yaw + cast.yaw`。
  旋转方向沿用现有代码约定 `x+=c·cos(yaw), z-=c·sin(yaw)`。
- 删除 `scene.js` L201-206 的 `entry.id==='id01'` 特判。它目前只对 `id01` 生效，`cast-*` 远程演员和 `menggu-dance` 都没有对应标定。palm 分支（L190-193）同样走 `performanceTransform`，不叠加偏移，这一点保持不变。
- 编辑器在视口中绘制**表演包络**（例如 1.56 m 宽的半透明矩形或胶囊），并同步更新 `spectacle.js` L142 的 `clearPath*1.56`，使粒子避让宽度也从元数据读取。
- 依赖 P0-1：StageRoot 必须先成为权威，否则任何公式都会被 `layoutId` 重置打乱。

### Q2 多道具物理与手势优先级：如何以最小复杂度稳定实现 `grabbable`？

**裁决**：**不要**把 legacy `hand-interaction.js` 接回来；在 `InputOwnershipStack` 现有的 `prop` 槽位上做最小扩展，抓取物理照搬 `LotusRelic` 的运动学跟随模式。

**方案**
1. `InputOwnershipStack.update(frame,{..., props:[{id,position,radius}]})`：L155 的单目标 `targetHit(s,prop,.105)` 改为遍历取最近命中，命中优先级仍为 2。`this.held` 保持**全局单持有**（V1）。持有手独占，另一只手仍可以点 Dock（1）。petal、snap、wave 只在未命中道具时才判定（现有顺序天然满足）。
2. 抓取：`grab` 时 `gravityScale=0`，每帧 `setLinvel((target-pos)·k)`，上限 32 m/s（同 `relic.js` L66-72），并保留 0.75 m 的眼盒排斥；`throw` 时按 110 ms 历史测速并限速（同 L34-48）。不需要关节和弹簧，稳定、可预测，在 PICO 上开销很小。
3. 碰撞环境：新增 `StageFloor` 和展示桌碰撞体，Premiere 中禁用 `practice-table`（见 P1-4）。道具使用专用碰撞组。
4. `allowPropGrab===false` 或 `decor` 模式：不创建刚体，只写 `fixedPose`，不进入 `props` 命中列表。
5. 桌面端：复用 `relic-pointer.js` 的 capture 拾取模式，让 PC 预览也能"抓起来扔一下"。
6. "双手各抓一件"推迟到 V2，届时把 `held` 改为 `Map` 并补双手抛掷测试。

### Q3 PICO 性能与显存红线：叠加道具、展示桌、`stageLighting`/`stageEffects` 有什么隐患？需不需要更严格的预算？

**裁决**：**需要，而且预算单位必须改**。主要风险不在 VRAM，而在**主线程 CPU 排序**和**overlay draw call 数量**。

**方案（建议写成可执行的验收门槛）**
| 指标 | PICO 门槛（建议） | 数据来源 |
|---|---|---|
| 道具总 splats | ≤ 60k（单件 ≤ 20k） | `renderer.diagnosticsSnapshot().objectSplats` |
| 道具 CPU 排序 | 每帧 ≤ 1 次（两眼共享），p95 ≤ 1.5 ms | `objects.lastDrawStats.sortMs` |
| overlay draw call | dust 改为 instanced 后 ≤ 2 次/眼 | 新增计数 |
| 演员数 | 1 | Schema 强制 |
| 主曲 PCM 驻留 | ≤ 2 × 8 s 窗口（约 6 MiB） | `audio.ledger.main` |
| 帧率 | 72 Hz 下 p95 帧间隔 ≤ 15 ms，GPU ≤ 11 ms | `FrameGpuMeter` / `XRMeasurement` |

- dust 改成单次 instanced draw，时钟改用 `clock.time`。
- `decor` 动画在 PICO 档默认关闭，或由 `AdaptiveQuality.level≥2` 冻结。
- `AdaptiveQuality.tick()` 接收道具和 overlay 负载，分级降级：L2 关 dust，L3 隐藏非交互道具。
- "发布到 PICO"按钮在预算超标时禁用并说明原因。编辑器常驻显示 **PICO 预算 HUD**（复用 `studio/app.js` 的 `hud()` 指标布局）。

### Q4 自定义音乐与时间轴同步：任意时长/采样率、seek、loop、与 `duration` 不一致时怎么处理？

**裁决**：**`timeline.duration` 是唯一权威**；音乐是可选的伴随时钟，必须在 PC 端预处理成流式 PCM，PICO 不解码原始文件。

**方案**
- 采样率：PC 端 `OfflineAudioContext` 统一重采样为 48 kHz 双声道 int16 `.pcm`，附 `sha256/bytes/durationSec`；PICO 端用 `WindowTrack` 流式读取（见 P0-3）。
- 时长策略（写进 Schema 的 `audio.fit` 字段）：
  - `"trim"`（默认）：音乐比 duration 长时，到 `duration` 淡出（0.8 s）；
  - `"loop"`：音乐比 duration 短时循环，循环点必须落在小节线上（由 `bpm/firstDownbeatSec` 推算，编辑器吸附）；
  - `"pad"`：音乐短时后段静默，时钟回退到 display dt（`ShowClock` 已有这个回退路径）。
- `offsetSec` 严格沿用 `ShowAudio.loadTrack` 的"演出 0 秒对应曲目位置"语义，负值表示静默前奏。
- seek：拖动中静音（`preview()` 已暂停）；`commitPreview` 后从新位置起播；已排程的 stinger 由 `cancel()` 清除。倒拖保持静音（Web Audio 限制，现有注释已说明）。
- 节拍：编辑器提供 Tap Tempo 和 onset 自动检测，写入 `bpm/firstDownbeatSec`。`ShowTransport.trigger()` 的八分音符量化依赖这两个值，填错会让互动音效全部落在反拍。
- 校验：`5 ≤ duration ≤ 180`；`pcm` 时长 ≥ `duration + offsetSec - 0.05`（`fit==="trim"` 时）。服务端在**落盘时**按字节数校验，不等到 PICO 加载时才失败。

### Q5 编辑器 3D 视口热更新与资源生命周期：如何规避纹理/缓冲泄漏、异步竞态和掉帧？

**裁决**：现有代码在**舞台和演员**层面的竞态保护已经相当扎实（`stageSerial`、`AbortController`、`unloadStage` 先卸后装、`ThreeStageHost.dispose()` 主动 `deleteShader`、`cancellable()` 兜底 WorkerPool）。新风险集中在**道具图集只增不减**、**spectacle 不可单独重建**、**`select()` 清零**这三处。

**方案**
1. **分级重建**：由 `classifyChange()` 推导层级。`hot` 写 uniform 或状态，同一帧生效；`spectacle` 只重建 spectacle 子对象；`stage` 走 `changeVenue`（已有闭幕 → 加载 → 预热 → 开幕的状态机）；`actor` 走 `previewPerformer`（已有 `performerLoad.abort()`）；`audio` 由 `job` 自带 AbortController。
2. **道具图集**：[`ar/objects/renderer.js` L93-148](../../ar/objects/renderer.js#L93-L148) 的 `addAll()` 每次都会**重建整张图集**，而且**没有 remove**，反复增删道具会让图集单调增长直到 renderer 销毁。编辑器层需要维护按 `assetId` 去重的解码缓存（参照 `objects/app.js` L156 的 `decodedAssets`）。切换剧目时，若 `objects.total` 超过当前蓝图所需的 1.5 倍，就重建 `ObjectRenderer`（显式 compact）。
3. **滑块拖动**：`pointermove` 只写 hot 层 uniform（同一帧生效），**禁止**在 move 中触发 spectacle/stage 层重建；只在 `pointerup`/防抖 250 ms 后提交。这与方案 `history.js` 的事务合并天然配合。
4. **Undo/Redo**：快照只存 JSON，撤销时同样走 `classifyChange`。连续撤销跨越 stage 层时只执行最后一次（取消中间请求），避免"加载风暴"。
5. **时间轴热更新**：改用 `retime()`（P0-2），时间不清零。
6. **泄漏回归测试**：Playwright 执行"切换舞台 20 次 + 增删道具 20 次 + 撤销重做 50 次"，断言 `renderer.diagnosticsSnapshot().ledger.trackedBytes` 和 `stage.textures/geometries` 回到基线 ±5%，`glLost===false`。

### Q6 双服务端安全与静态打包契约：耦合点在哪？"本机 LAN 自身 IP 可写"在多网卡/NAT/代理下是否有漏洞？

**裁决**：**有漏洞**，而且在本仓库里有具体的触发路径（见 P0-6）。耦合点也比方案列出的多：catalog 合并漂移（P1-7）、`.gsseq` 打包红线（P0-4）、启动快照（P1-7）。

**方案**
- 安全：Host 白名单 + **每次启动的编辑 token**（主凭据）+ 写接口仅在 `serve.py` 提供 + `premiere_lan.py` 保持只读 + 保留 ID + `--allow-lan-edit` 改为"打印可分享的 token 链接"，而不是放开 IP。IP 判定最多作为 UI 提示（显示"本机/远端"），不作为授权依据。
  - 明确列出会被误判为"本机"的场景，写进测试与文档：`adb reverse`（本仓库已有）、`netsh portproxy`、IDE 端口转发、ngrok/cloudflared、Docker 端口发布、DNS rebinding。
- 耦合治理：`show_store.py` 统一承担 **catalog 合并、Range/ETag、local-media/local-shows 挂载、动态剧目读取**。`serve.py` 和 `premiere_lan.py` 只负责监听与 TLS。新增一条 `tools/tests/test-show-store.py`：
  1. 同一请求集合对两个 Handler 的响应（状态码、Content-Range、catalog JSON）**逐字节一致**；
  2. Host 不在白名单 → 403；无 token / 错 token → 401/403；`127.0.0.1` 来源但无 token → 403（覆盖 `adb reverse` 场景）；
  3. `index`/`default` 等保留 ID → 400；路径穿越 → 400；
  4. 并发 PUT（两个线程）后 JSON 完整，且第二个 `If-Match` 过期 → 412；
  5. `.pcm`/`.wav`/`.gsseq` 的 Range 和后缀范围、416。
- 打包：local-media 与 local-shows 外置后，`package-ar.py` 规则不变即可通过；另加 `validate_shows()` 和负向用例。`test-entries.py` 的 38 项保持不变（这是正确的边界：蓝图不触碰 `stages/*/show.json`）。

---

## 附：P0/P1 问题清单速查

| 编号 | 问题 | 关键代码证据 | 核心修复 |
|---|---|---|---|
| P0-1 | StageRoot 由主演员推导，坐标权威倒置 | `director.js` L69-75；`stage-root.js`；`premiere/scene.js` L152-158 | StageRoot 权威化 + `actorWorldTransform` + 稳定 `layoutId` |
| P0-2 | 时间轴契约不兼容、硬编码时刻、`select()` 清零 | `transport.js` L32-40；`scene.js` L169-171；`spectacle.js` L232-264；`score.js` L43 | CueSheet 编译器 + `retime()` + 去硬编码 |
| P0-3 | 自定义音频与 `PremiereAudio` 约束冲突，存在 OOM 风险 | `audio.js` L168-187；`score.js` L13；`symphony.js` | PC 预处理 48 kHz PCM + `WindowTrack` 流式 + 拆分 stinger |
| P0-4 | `local-media` 位于 `ar/` 内打破打包/测试；`RangeSource` 不可直接复用 | `package-ar.py` L284-288、L347-352；`test-package-ar.py` L150-156；`remote-sequence.js` L38-96 | 外置挂载（仿 cast-ext）+ manifest + v5 化或 `RangeFile` |
| P0-5 | `off` 销毁 director，`studio` 抛错 | `objects/scene.js` L178-181；`premiere/scene.js` L151；`assets.js` L21-22 | V1 仅允许 4 座 venue |
| P0-6 | 写鉴权可被 rebinding/`adb reverse` 绕过；ID 冲突 | `serve.py` L235-241、L444-549（无 Host 校验）；`scripts/*adb*.ps1` | Host 白名单 + 启动 token + 只读 `premiere_lan` + 保留 ID |
| P1-1 | WYSIWYG 不成立 | `runtime.js` L21-27；`target.js`；`renderer.js` L336-342 | PICO 预览档 + 字段标注 `desktopOnly` |
| P1-2 | 特效表映射失实（sigil、dust、motif、耦合） | `stage-effects.js` L149-150；`stage-lighting.js` L157-175；`spectacle.js` L98-116；`stage-set.js` L90-94 | timed decal、instanced dust、motif 枚举、特效与交互联动编译 |
| P1-3 | 道具 CPU 排序与分层绘制，预算单位错误 | `ar/objects/renderer.js` L231-330；`renderer.js` L395-414 | splat 预算 + 共享排序 + AdaptiveQuality 接入 |
| P1-4 | 缺加载 API、单持有、PC/PICO 碰撞世界不一致 | `renderer.js` L75-83；`input.js` L151-163；`room.js` L54-61；`relic.js` L20 | `StageFloor` + 运动学抓取 + 禁用 `practice-table` |
| P1-5 | 音频时钟、offset、loop、节拍量化边界 | `show-clock.js`；`show-audio.js syncTrack`；`transport.js` L71-88 | `duration` 权威 + `audio.fit` + Tap Tempo |
| P1-6 | 多演员/逐演员参数不受支持 | `renderer.js` L269-338；`objects/scene.js` L214 | V1 `cast.length===1` |
| P1-7 | ETag 同步整文件哈希、`.wav/.pcm` 无 Range、catalog 合并漂移 | `serve.py` L37-51、L488-503、L554-556；`review.py` L180-241 | `show_store` 统一合并与 Range、预存哈希 ETag |
| P1-8 | 打包携带用户剧目、"38 项"表述有误 | `package-ar.py` L347-352；`test-entries.py` L26-50 | 内置/用户分目录 + `validate_shows()` |
| P1-9 | AI 与编辑器并发写丢更新 | 方案 §6 无版本控制 | `revision` + `If-Match`/412 + 轮询 |
| P1-10 | 相机抢指针、Dock 切舞台、大厅硬编码 | `studio/camera.js` L40-71；`premiere/scene.js` L131-133；`app.js` L7-12 | capture 拾取、禁用 venue、大厅重构 |
