# 全场景 VR 性能、画质抗锯齿与本地序列资产治理方案（v1 · 待交叉审阅）

> **定位**：面向 **PICO Space Pro (`B3110` / Swan OS 6.3.1 / Adreno 840 / `4406×2040` @ `renderScale=0.85` / 72 Hz = 13.89 ms)** 的系统级与全 8 座舞台综合优化方案。  
> **红线原则**：
> 1. **算力用在刀刃上**：绝不靠静默降低 `renderScale`、强切 `lite` 或阉割核心氛围来“刷帧率”，而是砍掉不可见/低回报的逐像素程序噪声、冗余采样与管线浪费，把算力重分配给**硬件抗锯齿、人物流畅帧率与第一观感质感**。
> 2. **覆盖全部 8 座舞台**：不陷入单个舞台局部修补，系统覆盖 `celestial-pavilion`、`prism-nova`、`abyssal-aurora`、`cyber-observatory`、`neon-arena`、`snowfield-sunrise`、`steppe-horizon`、`dunhuang-grotto` 及共享 4DGS / WebXR 管线。
> 3. **实机证据驱动**：每项改动均配可开关的 A/B 实测手段与回归验证；注意 PICO Browser 上 `EXT_disjoint_timer_query_webgl2` 不可用（`supported: false`），所有性能验收必须结合桌面 GPU Timer 方向性拆解 + 真机 VSync 档位/帧间隔/黑匣子遥测闭环。

---

## 一、全链路真机基线与核心病灶（2026-12-18 实测 + 全源码审计）

### 1.1 PICO Space Pro 黑匣子基线（`test-results/ar-reports/20261218*.json`）

| 场景组合 | 演员来源 / 点数 | Stage Draws / Tris（双眼） | 实测 medHz / p95Ms | `unready` / 切帧 | `AdaptiveQuality` | 结论 |
|---|---|---:|---:|---:|---|---|
| 24s Antigravity 时空隧道 | 无 | — | **72.0 Hz** / `13.9–14.2 ms` | — | 暂停 | 隧道满帧 |
| `snowfield-sunrise` 纯舞台 | 0 | 30 / 86k | ~65 Hz / `12.2–15.5 ms` | — | 升档 | 纯舞台已占 90–100% 72 Hz 预算 |
| `steppe-horizon` + `id01` | `catalog` / 21k–32k | 34 / 104k | **47.2 Hz** / `27.8 ms` | — | Level 4 (`tail`) | 仅 2 万点 FTC 就掉 36 Hz 档 |
| `dunhuang-grotto` + `id01` | `catalog` / 24k–32k | 44 / 86k | **49.7 Hz** / `27.8 ms` | — | Level 4 (`tail`) | 12 灯循环+重片元拖垮满帧 |
| `LatinSolo_Cropped_v2` 纯 MR | `file` / 210k–245k | 0 / 0 | ~50 Hz / `17.7–20.0 ms` | `0` | — | 22 万点 SOG2 自身需 ~18 ms |
| `snowfield-sunrise` + `Latin` (Wi-Fi) | `local-media` / 150k–260k | 30–32 / 86k | 34–53 Hz / `27.8–41.7 ms` | **10–15 / 37–45 帧** | Level 4 (`callback`) | Wi-Fi 带宽远低于 891 Mbps，动画严重饥饿 |
| `snowfield-sunrise` + `Latin` (本机) | `file` / 150k–254k | 30–32 / 86k | 32–51 Hz / `27.8–55.6 ms` | **0 / 560–645 帧** | Level 4 (`callback`) | 零丢帧，瓶颈纯为 GPU（舞台+24万点≈31 ms） |

### 1.2 全源码审计暴露的六大系统性根因
1. **Wi-Fi `local-media` 流式播放与超大序列物理不匹配**：`ar/xr/premiere/remote-sequence.js:113-139` 对 PC 与 PICO 走同一条 HTTP `RangeFile` 链路。1.11 GB / 250 帧的 `latin-solo` 25 fps 码率高达 **891 Mbit/s（峰值 973 Mbit/s）**，Wi-Fi 物理带宽仅能支撑 1–2 姿态/秒。
2. **三大自然舞台片元着色器在 9M 像素（`4406×2040`）上存在巨量无效计算**：
   - `snow-sky.js:84-131` 3 层山脊无 `cover==0` 早退 + 地平线下照常跑 `cirrus`/`ridgeNoise`（单像素 11 次采样 + 21 次 `rockNoise`）；
   - `snow-ice.js:93-130` `Deck`/`Drifts` 每像素同时执行 `lake()` 和 `powderLight()`（最高 20–21 次采样 + 7 次 `rockNoise` + 2 次 `microGlints`）；
   - `steppe-sky.js:3-157` 5 层山体/草原与 3 座蒙古包无遮挡早退（16 采样 + 19 `rockNoise`）；`steppe-grass.js:5-82` `terrainSun()` 多加 4 次 `lightMap` 采样，总计 16 采样 + 8 `rockNoise`；
   - `grotto-surfaces.js:3-219` + `grotto-light.js:7-17` 全部 13 种材质/17 网格每像素跑 **12 盏点光源循环**，壁画额外跑 12 步烟雾循环且在 **98% 非金箔像素上无条件执行 `goldLeaf()`**（4-tap PMREM + `microGlints` + 各向异性 GGX），地面重复调用 `sunPool(n)` 两次（白烧 4 次 `sunMap` 采样）。
3. **零抗锯齿 + 无滤波高频程序纹理 + 缺失 Specular AA**：
   - `ar/spatial/webxr-host.js:141,150` 因历史 Float 深度 blit 限制写死 `antialias: false`，但 PICO 默认走 **Direct 路径（零深度 blit）**；
   - 5 座旧台与 3 座新台均存在无 `fwidth` 滤波的高频 hash/正弦（如 `prism-nova.js:118` `340×1900`、`cyber-observatory.js:90` `sin(r*653)`、`celestial-pavilion.js:21` `stone(x*87)`、`pavilion-water.js:66-67` 负 mip 偏移 `-0.64/-0.75`）且全线缺少几何法线粗糙度滤波（Kaplanyan Specular AA）。
4. **`AdaptiveQuality` 降级方向完全南辕北辙**：
   - `ar/xr/objects/stage/quality.js:72-80` 在 VR 上因 `bloom=false` 直接跳过 Level 1，首次降级直跳 Level 2；
   - Level 2–4 先砍掉廉价但决定沉浸感的灵魂特效（阳光柱、飘雪、尘埃、星尘、竞技场光柱），却**丝毫不触动真正烧掉 8–12 ms 的天空/地面/壁画重片元**，导致既卡顿又秃顶。
5. **GPU Early-Z 破坏、状态抖动与 4DGS 片元/顶点冗余**：
   - `air-split.js:134` 阳光柱写 `gl_FragDepth`，在 3 座自然舞台每眼两次破坏 Adreno Early-Z / LRZ；
   - `gl-state.js:29-39` 每帧 9 次遍历全部 `MAX_COMBINED_TEXTURE_IMAGE_UNITS`（32–96 槽）解绑 sampler；
   - `gaussian-renderer.js:230-453` 片元走 `highp` 且 21.5% 四角像素仍执行 `exp()`；`uOpacity` 未折入 VS `support`；SOG2/4DV1 在视锥和透明度剔除前就做完所有纹理/LUT/指数解码；且每点双眼跑 8× 顶点着色器。
6. **Direct SDR 色彩管线分裂与显存冗余**：
   - 4 座经典舞台 + `neon-arena` 直接向 `linearToOutputTexel` 输出 >1.0 的未压限线性高光（缺少 `display.js:7` 的内联 ACES）；
   - 7 座 GLB 舞台均从 `2048×1024` HDR 生成 24 MiB RGBA16F PMREM（上传峰值 ~82 MiB），自然舞台仅 <5% 像素采样 `probe`；
   - `neon-arena`、`dunhuang-grotto`、`steppe-horizon` 等多处封闭实体网格开启了不必要的 `DoubleSide`。

---

## 二、`local-media` 本地化播放约束与离线资产收敛（Phase A 必做）

### 2.1 核心策略
- **明确区分「本机回环」与「局域网头显」**：
  - **本机回环（`127.0.0.1` / `localhost` / `[::1]`）**：保持 `local-media` HTTP Range 直读不变，确保 **PC 演出编排台、PC 桌面预览、以及未来离线独立 App 内的本地回环服务（`letumoon/offline-pico-package`）** 零改动高速直播。
  - **非回环端（PICO 头显 / 手机 / 局域网设备）**：**禁止对 `local-media` 序列发起实时 Wi-Fi 流式播放**（除非显式携带工程调试参数 `?allowRemoteSequence=1`）。
- **端到端交互闭环（「下载到本机 Download」→「选取本机文件」）**：
  1. **服务端支持零内存流式下载（双服务一致）**：
     - 在 `show_store.py:242-253`（`serve.py` 8765/8443 与 `tools/stages/premiere_lan.py` 443 只读服务共用）检查 `handler.path` 查询参数 `download=1`（仅针对 `sequences/<id>/actor.gsseq`）；
     - 命中时在 `send_file()` 附加 `Content-Disposition: attachment; filename="<id>.gsseq"`（仍保留 `200 OK`、`Content-Length`、`Accept-Ranges: bytes`、`ETag`）；
     - 浏览器通过原生 `<a href="...?download=1" download="<id>.gsseq">` 触发 Chromium Download Manager，直接以 ~256 KiB 分块落盘到 `/sdcard/Download/<id>.gsseq`，**JS 内存占用 O(1)**，彻底杜绝 1.1 GB `fetch+Blob` 引发的 8 GB 头显 OOM；
     - 保持 `remote-sequence.js:53` 的 `RangeSource` 无 query 契约不受影响。
  2. **剧场大厅（`ar/xr/premiere/app.js` & `preflight.js`）本地化引导与强约束**：
     - 当非回环端选中了引用 `source.kind === 'local-media'` 的剧目（或用户从列表中选了服务器序列）且尚未绑定本机 `File` 时：
       - `preflight` 返回明确的状态（非报错崩溃，而是 `needsLocalFile` / 阻塞进入 XR 演出），清晰展示所需序列文件名（如 `latin-solo.gsseq`）、体积（`1.04 GiB`）与原因（“Wi-Fi 无法实时承载高码率 4DGS 序列，请读取本机文件”）；
       - 界面并排提供两个直达按钮：
         - **「选择本机文件」**：拉起 `<input type="file" accept=".gsseq,.ply,.i3dv">`，选中后立即校验并在头显本机闪存零卡顿播放（若文件名/大小与蓝图 `meta.bytes` 差异大给出温和提示但不强制拒绝，支持用户替换测试新序列）；
         - **「下载到本机 Download」**：触发 `?download=1` 原生流式下载，并在界面提示“下载完成后点「选择本机文件」，在 Download 目录选中 `<id>.gsseq` 即可”。
     - 同步检查选人下拉框（`#castSelect` / `#pickLatin`）：在非回环端不将其误导为可直接在线播放的选项，而是触发上述本地加载/下载引导面板。
  3. **可选探索项（不阻塞 Phase A 主链路）**：
     - 实机探针检测 PicoBrowser Chrome 138 对 HTTPS OPFS（`navigator.storage.estimate()`）的可用配额；若配额 > 2 GB，可在二期支持 `response.body.pipeTo(opfsWritable)` 按 `sha256` 自动缓存免重复选文件；若配额受限，则以 `Download/` + `<input type="file">` 为稳定主路径。
  4. **与离线应用打包的收敛路径**：
     - 现已有 `letumoon/offline-pico-package`（`64e72b0`）分支完成 Android 宿主 + 本地回环 Range 服务 + 大包分片方案；待用户实机断网验收并合入 `main` 后，应用内打包的数字资产走 `127.0.0.1` 回环直读，天然满足本策略的“本机直读”条件，彻底免去手动下载和选文件。

---

## 三、系统级图形管线实验与优化（全 8 台 + 4DGS 共享受益）

### 实验 S1：Direct 路径硬件 MSAA（最高优先级画质突破）
- **位置**：`ar/spatial/webxr-host.js:141,150`、`ar/xr/objects/stage/three-stage-host.js:30`
- **原理**：历史 `antialias = false` 仅用于规避 Float 累积路径的 `gl.blitFramebuffer(... DEPTH_BUFFER_BIT)` 限制（`gaussian-renderer.js:624`）。PICO 默认运行在 **Direct 路径（零深度 blit）**。在 Adreno 840 Tile-Based GPU 上，片上 GMEM 硬件 MSAA Resolve 开销远低于桌面/后处理，有望直接根除冰山/玄武岩/冰锥/草叶/星轨/灯笼的几何轮廓锯齿。
- **实现与实验设计**：
  - 支持参数 `?xrMsaa=1|0`（默认实验阶段：确认兼容性后决定是否对 Direct 路径默认开启，Float 路径强制保持 `false`）；
  - 仅在 `accumulation === 'direct'` 且非 Float 回退时向 WebGL2 context 与 `XRWebGLLayer` 传入 `antialias: true`（同时传给 `ThreeStageHost` 保持一致，或在创建 context 时按 path 决定）；
  - **关键风险核查项（请 Opus 5.5 重点审阅）**：
    1. PICO Space Pro 的 `XRWebGLLayer({ antialias: true })` 是否会影响 `GaussianSharedDevice` 的直接深度测试或透明度合成（MR passthrough alpha）？
    2. `ThreeStageHost` 借用多重采样 XR FBO（`setRenderTargetFramebuffer(xrRT, fb)`）在 Three r170 中是否有隐藏校验或状态坑？
    3. 4DGS 高斯是全屏透明四边形（开启 `DEPTH_TEST`、`depthMask(false)`），在 MSAA 层上逐样本混合是否会导致显存/Tile 带宽显著上升？需用 `?xrMsaa=0` vs `?xrMsaa=1` 在真机实测 `intervalMs` 增量与观感对比！

### 实验 S2：WebXR ProjectionLayer 固定注视点渲染（`fixedFoveation`）调研探针
- **位置**：`ar/spatial/webxr-host.js`（先做隔离探针或 URL 实验开关 `?xrLayer=projection&foveation=0.75`）
- **原理**：当前使用旧式 `XRWebGLLayer`，4.49M px/眼全视场等密度着色。若 PicoBrowser Chrome 138 支持 `XRWebGLBinding.createProjectionLayer` + `fixedFoveation`，可在保持中心注视区 100% 锐度的同时把边缘片元着色负载削减 25–40%，**同时利好全部 8 座舞台与 25 万点 4DGS**。
- **原则**：仅先落可探测能力与实验开关（默认关闭，不破坏现网 `XRWebGLLayer` 稳定路径），先在 PICO 真机验证浏览器支持度、双眼对称性、MR 透视与 Three 借用 FBO 兼容性。

### 优化 S3：4DGS 高斯渲染核零画质损失提速（`ar/gaussian-renderer.js` & `ar/gaussian-effects.js`）
1. **片元着色器 `mediump` + 四角早退（`gaussian-renderer.js:451-453`）**：
   - `gaussianFragment` 改为 `precision mediump float;`（Adreno 840 FP16 双倍 ALU 吞吐 + 减半寄存器占用；10-bit 尾数远高于 8-bit Direct 输出精度）；
   - 将 `alpha *= uOpacity;` 前移到 VS `L319` 之前（`support` 随 `uOpacity` 自动收缩，淡入/退场阶段不再光栅化全尺寸透明大块，且 `alpha * uOpacity < 1/255` 直接顶点剔除）；
   - 归一化 `vUV` 为单位圆盘坐标（`quadCorner` `[-1, 1]`）+ 传 `vSupport2 = support * support`，片元先执行 `float r2 = dot(vUV, vUV); if (r2 > 1.0) discard;` 再算 `exp(-r2 * vSupport2) * vColor.a`，**零误差跳过 21.5% 四角像素的 `exp()`**。
2. **顶点着色器剔除前移（`gaussian-renderer.js:230-365`）**：
   - `SOG_QUANTIZED`（`latin-solo` 当前格式）与 `CHUNK_4DV`：先仅解位置与 alpha，立即执行 `alpha < 1/255` 剔除与近平面/视锥剔除（`L361`），通过后再取 `uSogScale`/`uSogSh0`/LUT/高阶 SH/`applyStageLighting`；
   - `applyStageLighting`（`gaussian-effects.js:164-201`）：将帧常量的光源方向变换到模型局部空间后以 uniform 传入，避免每点每眼重复构造 `mat3 basis` 8 次。
3. **屏幕最大半径安全钳制（`gaussian-renderer.js:391-418`）**：
   - 对 2D 椭圆长轴像素半径设置安全上限（如 `min(rad, 0.45 * max(uSize.x, uSize.y))`），拦截 3DGS/SOG 重建中的极端离群巨点，防止单个巨点横跨全屏引发 TBDR tile 队列阻塞。
4. **二期实验 S3-TF（Phase B，待 S1/S3/舞台优化数据出来后再定）**：
   - 评估 WebGL2 Transform Feedback 1-vertex-per-splat 预解码/投影（把每点 8× VS 降为 1×/2×，专门针对 20–25 万点拉丁舞）。

### 优化 S4：渲染管线状态抖动、Early-Z 恢复与冗余工作清理
1. **消除 `air-split.js:134` 的 `gl_FragDepth` 写入**：改用基于高度/平面交界的柔和 alpha 衰减替代修改片元深度，恢复 3 座自然舞台阳光柱绘制时的 Adreno Early-Z / LRZ。
2. **纹理单元脏跟踪 / 范围收窄（`ar/spatial/gl-state.js:29-39`）**：将 `resetSharedState` / `bindNative` 从每帧 9 次遍历全部 `MAX_COMBINED_TEXTURE_IMAGE_UNITS`（32–96 槽）缩减为仅清理实际使用区间（如 `<= 16` 或记录高水位），每帧砍掉 300–800 次无效 WebGL API 调用。
3. **`sun-shadow` 上传缓存与高点数演员策略（`ar/xr/objects/stage/optics-v2.js:143-167`）**：
   - 仅当 `subset.version` / 帧切换变化时调用 `gl.bufferSubData`（当前 FTC 静态子集每帧重复上传）；
   - 审计 25 万点演员在 6,144 点子集下 `scale = min(4.5, sqrt(stride))` 放大 4.5× 渲染到 256² 阴影图导致的过绘开销，必要时按 `AdaptiveQuality` Level 1/2 优先降级（而非直接砍掉阳光柱）。
4. **跳过 Premiere 模式 `-rebuild` 冗余着色器编译（`ar/xr/objects/stage/reconstruction.js:40-44`）**：`theatreCues` 模式下不走扫描线重建，跳过编译可减少一半 Program 数量与入场卡顿。
5. **封闭实体网格恢复背面剔除**：清理 `neon-arena.js:44`、`arena-lights.js:95`、`grotto-surfaces.js:248-251`、`steppe-life.js:86`、`observatory-lift.js:379` 上对封闭实体开启的多余 `DoubleSide`（保留确实单面可见的布料/经幡/草叶/帘幕）。

---

## 四、全部 8 座舞台逐台性能、抗锯齿与画质治理计划

### 4.1 跨全 8 台的统一画质与抗闪烁底座（Phase A）
1. **Geometric Specular AA（Kaplanyan）**：封装共享 GLSL 片段注入 `natural-venue.js`（`ggx`）、`snow-ice.js`（`glacier` 边缘高光与 `lake` 闪光）、`grotto-light.js`（`goldLeaf`），按屏幕空间法线导数 `dFdx(N)/dFdy(N)` 自动提升掠射角与尖锐棱边的有效粗糙度，根除细碎高光闪烁。
2. **统一 Direct SDR 内联 ACES**：将 `display.js:7` 的轻量 ACES 曲线统一应用到 `venue.js:50`、`prism-nova.js:209`、`nova-gate.js:65`、`arena-surfaces.js:145,166,194`（仅在 Direct SDR 输出、桌面 HDR 保持 `NoToneMapping` 走 `DesktopTarget` ACES，禁止双 ToneMapping！），消除 5 座老台在头显里高光死白截断。
3. **系统性消除全部 8 台的高频未滤波噪点与负 LOD 偏移**：逐台清单见下表。

### 4.2 全部 8 座舞台逐台改造清单

| # | 舞台 | Phase A：立即落地（着色器早退 + 抗闪烁 + 色彩 + 去冗余，零资产重烘） | Phase B：中长期深化（离线烘焙 + 1:1 建模精修 + 专属启幕） |
|---|---|---|---|
| **1** | **`snowfield-sunrise`**<br>冰原烈焰 | 1. **`snow-sky.js:49-131`**：地平线下跳过 `cirrus`/`ridgeNoise`；3 层 `ridge()` 增加 `if (y - h > px) return c;` 早退，跳过被遮挡/天空区域的所有贴图采样与 4×`rockNoise`。<br>2. **`snow-ice.js:93-130`**：`Deck` & `Drifts` 先算 `snow` 掩码，纯雪区跳过 `lake()`、纯冰区跳过 `powderLight()`；去重 `grainMap` 采样；给 `rockNoise(p.xz*vec2(48,126))` 与 `microGlints` 加距离/`fwidth` 衰减。<br>3. **`snow-ice.js:154-175`**：`Glacier` 接入 Specular AA，压制尖锐冰棱刺眼白边 `rim`。<br>4. 接入 `stageDetail` 降级档（Level 1 先降 `microGlints` / 视差多层采样 / 高频八度，保住日出光柱与飘雪）。 | 1. 离线烘焙冰川裂纹、冰湖边缘掩码、山体复合贴图进 KTX2，把纯舞台耗时压至 **≤ 6 ms**。<br>2. 近景英雄资产建模精修（重塑冰山、冰锥、玄武岩柱柔和倒角与冰透层次，彻底告别低模硬棱）。<br>3. 专属启幕：暗蓝寒夜 → 脚下冰裂暖金火脉蔓延 → 烈阳破峰燃场。 |
| **2** | **`steppe-horizon`**<br>辽阔草原 | 1. **`steppe-sky.js:3-157`**：`peakBand`/`hills`/`plateau` 增加 `cover==0` 高度早退；3 座 `ger()` 增加方位角+高度包围盒早退，避免全屏后左象限空跑 `asin` 与 6×`rockNoise`。<br>2. **`steppe-grass.js:5-82`**：`terrainSun()` 改复用已有 `atlas.b`（每地面像素直省 **4 次 `lightMap` 采样**）；泥地/草地按掩码互斥早退。<br>3. **`steppe-grass.js:85-155`**：给 `Feather grass` 细叶片增温和 alpha-to-coverage/距离柔化，给 `Cotton` 经幡 `sin(224*x)*sin(316*y)` 织纹加 `fwidth` 衰减；封闭羊体去多余 `DoubleSide`。<br>4. 接入 `stageDetail` 降级档，保住云隙光束与飞絮。 | 1. 烘焙草地泥地掩码与远山层进 KTX2。<br>2. 用高质感多层草簇卡片与精修敖包/经幡替代 14.4k 细丝草叶，消除草海锯齿。<br>3. 专属启幕：低雾马头琴长音 → 云隙金光如浪扫过草海推至舞者脚下。 |
| **3** | **`dunhuang-grotto`**<br>盛唐敦煌 | 1. **`grotto-surfaces.js:35`**：`goldLeaf()` 增加 `if (halo * theatreCues.z > 0.001)` 守卫，**98% 非金箔墙面直省 4-tap PMREM + `microGlints` + 各向异性 GGX**。<br>2. **`grotto-surfaces.js:202-204`**：缓存 `sunPool(n)`，消除地面重复调用（直省 **4 次 `sunMap` PCF 采样**）。<br>3. **`grotto-light.js:7-17`**：12 盏灯循环加距离裁剪（`if (r2 > 106.5 || wick[i].w < 0.001) continue;`）并在 VR `stageDetail` 下缩减或仅算最近活跃灯组；去除 6 个封闭网格多余 `DoubleSide`。<br>4. **`grotto-surfaces.js:28,267` & `grotto-light.js:60`**：高频 `ridgeNoise(241,46)`、丝绸织纹 `rockNoise(38,476)` 与 3 mm `microGlints` 接 Specular AA 与 `fwidth` 衰减。 | 1. 将 12 盏静态油灯基础照度与壁画烟熏/斑驳预烘焙进 `lightMap`/KTX2，片元仅保留 1–2 个整体摇曳调制，彻底砍掉每像素 12 灯循环。<br>2. 深化藻井浮雕、莲台与壁画微浮雕质感。<br>3. 专属启幕：幽暗供灯 → 壁画金线与藻井莲纹逐环点亮 → 天窗金光倾泻。 |
| **4** | **`celestial-pavilion`**<br>天宫镜水 | 1. **`pavilion-water.js:66-67`**：**移除负 LOD 偏移 `-0.64 / -0.75`**（水波闪烁元凶）；`stageDetail` 降级时 `samplePavilionSky()` 从 3 圈 6–8 采样降至 1 圈 2 采样。<br>2. **`celestial-pavilion.js:21` & `pavilion-life.js:87`**：给 `stone(x*87.)` 与芦苇 `sin(167.*s)` 加 `fwidth` 过滤。<br>3. **`pavilion-life.js:178`**：修复 `Water reeds` 缺失 `depthWrite: false` 导致的透明遮挡错误。<br>4. **`venue.js:50`**：补齐 Direct SDR 内联 ACES，消除暖灯笼高光硬截断。 | 1. 简化水月亭背景 4 层山脊/雾筒重叠采样（7 taps × 4 层 → 合并压缩）。<br>2. 结合 MSAA 验收灯笼骨框架与亭檐精细轮廓。 |
| **5** | **`prism-nova`**<br>星穹棱镜 | 1. **`prism-nova.js:118,125`**：给镜面地板 `hash(floor(x*vec2(340,1900)))` 与 `sin(171*y+3*x)` 加距离/`fwidth` 衰减，根除地板像素爬行。<br>2. **`nova-atmosphere.js:146`**：约束 VR 端 3,600 星点最大 `gl_PointSize`（减少大星点过绘与混叠）。<br>3. **`prism-nova.js:209` & `nova-gate.js:65`**：补齐 Direct SDR 内联 ACES。 | 1. 评估在无 Bloom 的 VR Direct 路径上优化 `novaGlow` 过渡质感与棱镜折射层次。 |
| **6** | **`abyssal-aurora`**<br>深渊极光 | 1. **`abyssal-aurora.js:42,64`**：给 `grain(floor(x*550))` 与 `hatch(a*288/tau)` 加 `fwidth` 滤波，消除玻璃地台高频闪烁。<br>2. **`abyss-sky.js` & `abyss-light.js`**：在 VR `stageDetail` 下收敛多层叠绘（大星点上限、4 层极光帘幕与 25 m 沉雾过绘梯度），避免 Level 2 直接砍光沉雾和光柱。<br>3. 补齐 Direct SDR ACES（经 `venue.js:50` 共享生效）。 | 1. 优化玄武岩独石与双面珠母贝翼缘抗锯齿与层次感。 |
| **7** | **`cyber-observatory`**<br>赛博星轨 | 1. **`cyber-observatory.js:88-102`**：给星盘 `sin(r*653)`、`grain(floor(x*528))`、`hatch(a*720)` 加 `fwidth` 抗混叠，消除掠射角摩尔纹。<br>2. **`observatory-sky.js:151,177` & `observatory-lift.js:349`**：收敛 VR 端 6,300 星点与高达 58 px 电梯火花的 `gl_PointSize` 过绘；`observatory-lift.js:379` 封闭体去多余 `DoubleSide`。<br>3. 补齐 Direct SDR ACES（经 `venue.js:50` 共享生效）。 | 1. 依赖硬件 MSAA 根治 25k 面细窄子午环与齿轮旋转锯齿。 |
| **8** | **`neon-arena`**<br>心动竞技场 | 1. **`arena-surfaces.js:145,166,194` & `arena-atmosphere.js:61,77`**：补齐 Direct SDR 内联 ACES（当前灯丝输出达 4.16 直接裁白失真）。<br>2. **`neon-arena.js:44` & `arena-lights.js:95`**：封闭实体（舞台台面、拱廊、灯壳）恢复 `FrontSide` 背面剔除。<br>3. 优化 16 束光柱的降级策略：Level 2 先减半/淡化而非全灭。 | 1. 保持其“0 PMREM、1 张 256² 贴图”的最轻量化标杆定位，继续打磨舞台灯光氛围。 |

---

## 五、`AdaptiveQuality` 梯度重设计与显存优化（Phase A）

### 5.1 重设计 `AdaptiveQuality`（`ar/xr/objects/stage/quality.js`）
现状问题：VR 跳过 Level 1，首次降级直奔 Level 2 砍光氛围灵魂，却完全不减重片元负载；且 `thermalLock` 18 秒一旦锁死跨舞台永不解锁。

**新梯度设计（算力刀刃优先，保核心氛围）**：
- 新增 `effects.stageDetail`（`'full'` | `'trim'` | `'min'`）传入全 8 座舞台着色器 uniform（如 `uStageDetail`：`1.0` / `0.5` / `0.0`）：
  - **Level 0（满血）**：`stageDetail = 'full'`，全特效、全氛围。
  - **Level 1（VR 启用，不再跳过！）**：`stageDetail = 'trim'` —— **零视觉氛围牺牲！** 关闭高开销亚像素微效（`microGlints`、冰面多层裂纹视差、多余 `ridgeNoise` 八度、`pavilion-water` 3→1 圈反射、敦煌远端灯迭代），**保留全部阳光柱、飘雪、粒子、光束、水波、倒影池**；大点数演员（>100k）下关闭 `sunShadow`。
  - **Level 2（中度压力）**：`stageDetail = 'min'` + 适度收紧粒子/星点/光柱数量（减半而非归零！），关闭次要辅助 `ambient-dust` / `decorMotion`，**继续保留各舞台最具辨识度的核心主光柱与核心氛围**。
  - **Level 3（重压）**：关闭非关键次级粒子与 `sunShadow`，保留舞台核心视觉锚点（不让场景变空壳）。
  - **Level 4（兜底）**：仅在极端持续过载时收拢剩余可选特效。
- **修复 `thermalLock` 跨舞台粘连**：用户主动切换舞台或演员（例如从 25 万点拉丁切回 2 万点 `id01`）时，允许释放纯软件估算的 `pressureMs >= 18000` 锁（真正硬件热节流信号仍保持保护）。

### 5.2 PMREM 显存减负（Phase A/B 评估）
- 审计 `ar/xr/objects/stage/assets.js:231-237`：当前 7 座 GLB 舞台均从 `2048×1024` HDR 生成 `1536×2048` RGBA16F PMREM（常驻 24 MiB，峰值 82 MiB）。
- 在 VR 端将 PMREM 预过滤源缩小至 `512×256`（或对自然舞台直接用更小 PMREM），可把每台显存占用降到 **1.5–6 MiB**，显著改善 Adreno L2 纹理缓存命中率与切台速度。（需验证 Three r170 `PMREMGenerator.fromEquirectangular` 对小尺寸 equirectangular 是否自动缩减 CubeUV 尺寸，若不自动缩减则需确认实效——**请 Opus 5.5 核查源码**！）

---

## 六、评测方法论与 Phase A / Phase B 交付边界

### 6.1 解决 PICO 无 GPU Timer 的实测方案
因 `EXT_disjoint_timer_query_webgl2` 在 PICO Space Pro 返回 `false`，采取**三层交叉定量验证**：
1. **桌面 GPU Timer 方向性剖面**：在 PC 上通过 `FrameGpuMeter`（`?adaptive=off`）逐舞台、逐开关记录优化前后每座舞台的纯 GPU ms 降幅；
2. **真机 A/B 开关对照（`test-results/ar-reports/` 黑匣子）**：
   - 在真机跑同一组固定镜头/时间窗，对照 `?xrMsaa=0` vs `?xrMsaa=1`、`?stageDetail=full|trim|min`、`?sunShadow=0|1`、以及优化前后全 8 台 + `id01` / `latin-solo` 的 `medHz`、`p95Ms`、`lvlMax` 与 VSync 档位跃迁（如 41.7 ms → 27.8 ms → 13.9 ms）；
3. **双眼实机画质目检**：重点复核冰山/冰锥/玄武岩锯齿、草原草海闪烁、敦煌壁画金箔、水月亭水波、星穹棱镜地板、星轨星盘、以及全 8 台 Direct SDR 高光层次。

### 6.2 推荐 Phase A 落地范围（审阅定稿后交由 Codex GPT-6.3-Astra 非 fast 实现）
1. **`local-media` 本地化约束与 O(1) 原生下载闭环**：`show_store.py` `?download=1`（兼容 8765/8443 与 443 只读）、`preflight.js` + `premiere/app.js` 非回环端禁 Wi-Fi 实时流式 + 引导「下载到 Download / 选择本机文件」（回环地址直读不受影响）。
2. **硬件 MSAA A/B 支持（`?xrMsaa=1|0`）与 WebXR `fixedFoveation` 探针开关**：Direct 路径安全启用与验证，Float 路径强制 `antialias: false`。
3. **4DGS 渲染核零损优化**：`gaussianFragment` `mediump` + `uOpacity` 折入 VS + 单位圆盘早退 + SOG2/4DV1 剔除前移 + `applyStageLighting` 帧常量外提 + 屏幕最大半径钳制。
4. **管线杂项清理**：去 `air-split.js` `gl_FragDepth`、收窄 `gl-state.js` 纹理重置、`sun-shadow` 缓存上传、跳过 Premiere `-rebuild` 冗余编译、封闭网格去 `DoubleSide`。
5. **全 8 座舞台 Phase A 着色器治理**：全 8 台早退/去重/Specular AA/高频 `fwidth` 滤波/负 LOD 修复/Direct SDR 统一 ACES（不破坏桌面 HDR 管线）。
6. **`AdaptiveQuality` 梯度重设计**：VR 启用 Level 1 `stageDetail` 着色器减负、保住核心氛围、切台/换演员释放软件压力锁。
7. **全量自动化回归 + Playwright 8 舞台对比截图 + GLSL lint + 打包检验**，并输出面向 PICO Space Pro 真机的 A/B 实验对照清单。

*(Phase B — KTX2 静态噪声离线烘焙、VR 1:1 英雄建模精修、Transform Feedback 预解码、分场景专属启幕编排 — 待 Phase A 在真机跑出实测数据并验证 MSAA/帧率基线后再逐项推进。)*

---

## 七、请 Antigravity Opus 5.5 交叉审阅的重点清单

请对照真实源码逐项挑战本方案，重点揪出潜在 Bug、伪优化、兼容坑或遗漏：
1. **硬件 MSAA（实验 S1）可行性与陷阱**：Direct 路径开启 `XRWebGLLayer({ antialias: true })` 与 Three r170 `setRenderTargetFramebuffer(xrRT, fb)`、4DGS 深度测试 + 透明混合、MR 透视 alpha 合成之间是否存在隐蔽 GL 错误或性能反噬？
2. **Three r170 PMREM 尺寸机制**：缩小 equirectangular HDR 输入是否真的能减小 `PMREMGenerator` 产出的 CubeUV 纹理显存？（或 r170 内部写死了 `CUBEUV_TEXEL` / `256` face 尺寸？）
3. **4DGS `mediump` 与剔除重排边界**：`gaussianFragment` 切 `mediump` 对 `exp(-r2 * vSupport2)`、Float 累积路径（`RGBA16F`）或极小 alpha 是否有精度回退？`SOG_QUANTIZED` / `CHUNK_4DV` 剔除前移是否会误伤 `uModel` 变换或边界 bounding？
4. **全 8 座舞台着色器修改与双端色彩一致性**：给 5 座旧台加 Direct SDR 内联 ACES 时，如何保证桌面 HDR（`DesktopTarget` 已有 ACES）**绝不发生双重 ToneMapping**？各台 `cover==0` 早退、`terrainSun()` 简化、`goldLeaf()` 守卫、12 灯距离裁剪是否有视觉跳变或硬边界风险？
5. **`local-media` 本地化约束与现有测试/编排台/离线包兼容性**：拦截非回环端 Wi-Fi 流式是否会影响现有 Playwright 测试（localhost）、443 只读服务、或 `premiere_lan.py` 的安全/路径校验？`?download=1` 是否有 header 注入或路径穿越风险？
6. **`AdaptiveQuality` 新梯度与现有测试断言**：调整 Level 1–4 行为及 `thermalLock` 释放条件是否与 `tools/tests/` 或 `tools/stages/v2/` 中的既有契约冲突？
7. **遗漏项补充**：是否存在我们未发现的更大性能瓶颈或跨全 8 台的隐形浪费？
