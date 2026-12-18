# 全场景 VR 性能、画质抗锯齿与本地序列资产治理决议（v2 · 定稿）

> **来源**：由 `PLAN-v1.md` 经 **Antigravity Opus 5.5** 源码级交叉审阅（[REVIEW-opus-5-5.md](./REVIEW-opus-5-5.md)）逐项核验后合并定稿。  
> **执行人**：交由 **Codex GPT-6.3-Astra（非 fast 模式）** 在 `main` 按 **A0 → A8** 顺序分里程碑实现、验证并适时提交（**严禁推送**）。  
> **核心铁律**：
> 1. 严禁静默降 `renderScale`、强切 `lite` 或砍光核心氛围来伪造帧率；
> 2. 所有优化必须覆盖全部 8 座舞台与共享 4DGS/WebXR 管线，保持零外网 CDN、相对 ES 模块导入、无 JSON import attributes；
> 3. 禁止为编排修改内置舞台 `show.json` / `manifest.json`（PMREM/着色器为运行时代码层改造）；
> 4. 所有真实性能结论以 **PICO Space Pro (`B3110`) 真机黑匣子遥测** 为准，桌面 GPU Timer 仅作方向性参考。

---

## 一、审阅决议摘要（采纳 / 修正 / 取消）

| 审阅项 | 结论 | 最终决议 |
|---|---|---|
| **P0-1** `gaussianFragment` `mediump` 导致 `uOpacity` 精度冲突 link 失败 | **完全采纳** | `gaussianFragment` 写 `precision mediump float; uniform highp float uOpacity;`（不强行把 `uOpacity` 移入 VS，避免波及 shadow/reflection/CORE_STAMP/opacity-0 预热）。 |
| **P0-2** PMREM 缩小可行但 `natural-venue.js:56-59` 硬编码了 `CUBEUV` 宏且测试锁了 64 MiB | **完全采纳** | 动态按 `target.height` 计算 `CUBEUV_TEXEL_WIDTH/HEIGHT/MAX_MIP`；VR 端默认 CPU 降采样到 `1024×512`（6 MiB，而非 512 避免青铜/晶簇镜面变糊）；同步更新 `test-pbr.cjs` 与 `test-stage-assets.cjs`。 |
| **P0-3** `air-split.js:134` 去 `gl_FragDepth` 会破坏光柱遮挡 | **完全采纳** | **从 Phase A 移除**，保留现有 `gl_FragDepth` 出口面解析深度遮挡。 |
| **P0-4** 敦煌 12 灯裁剪阈值 `r` 已是距离平方 | **完全采纳** | 使用精确零差阈值 `if (r > 10.32 || wick[i].w <= 0.) continue;`（绝非 `106.5`）；壁画烟雾加 `height > 2.64 || q.y < -.22` 早退。 |
| **P0-5** `AdaptiveQuality` 与 5 个测试及既有 `stageDetail` 命名冲突 | **完全采纳** | 复用并扩展既有 `opticsV2.detailPbr` / `stageDetail`（`detail.js:5-8`）为 float 档位（`1.0 / 0.5 / 0.0`），不破坏 `effects` 4 键；拆分 `thermalSource: 'none' \| 'pressure' \| 'host'`，修复 `pressure` 脱离帧率锁热 Bug，允许换演员时释放 `pressure` 锁；显式更新受影响的 5 个测试并写明意图。 |
| **P1-1** MSAA 接入方式 | **完全采纳** | `canvas.getContext('webgl2')` 保持 `antialias: false`，**仅对 `XRWebGLLayer` 传 `antialias`**；仅对 Premiere / PICO 显式通过 `?xrMsaa=0\|1` 控制（不改手机 AR 默认值）；Float 路径强制 `antialias: false` 并在遥测记录 `layer.antialias` 与 `floatAccum`。 |
| **P1-2** 注视点渲染实验简化 | **完全采纳** | 用一行 `'fixedFoveation' in layer` 探测 `XRWebGLLayer.fixedFoveation` + URL 开关 `?foveation=0..1` + 遥测回传；`XRProjectionLayer` 迁移延后至 Phase B。 |
| **P1-3** Direct SDR ACES 补齐 `porcelain` | **完全采纳** | 复用 `display.js:6` 的 `displayRGB`（`sdr` 门控，桌面 HDR 恒为 0 零双重色调映射），同时覆盖 **painted 表面**（`venue.js:50`, `prism-nova.js:209`, `nova-gate.js:65`, `arena-surfaces.js:145,166,194`）和 **`porcelain` 材质**（`venue.js:56-83` `opaque_fragment` 前）；同步重检 PICO/Direct 亮度断言与 8 台截图。 |
| **P1-4** S3 4DGS 伪优化清理 | **完全采纳** | 保留 `SOG2` 读出 `alpha` 后立即剔除 + `FS mediump`；**取消** `vUV` 归一化、LUT/scale 前移、`applyStageLighting` 外提、最大半径钳制。 |
| **P1-5** 自然舞台早退导数一致性 & `terrainSun` 滤波 | **完全采纳** | `snow-sky.js` 改为**由近到远**合成（累计 `cover >= 1` 跳过 `heavens()`！），`fwidth` 在分支外算完，分支内用 `textureGrad`；`snow-ice.js` 严格按 `snow <= 0. / snow >= 1.` 互斥并将 glint 导数外提；`steppe-grass.js` `terrainSun` 保留 4-tap 满档、仅在低 `stageDetail` 下降为 2-tap（**不降为 1-tap**）；`grotto-surfaces.js` `goldLeaf` 仅对 Fresco 加 `halo` 守卫（保留 Gilt）。 |
| **P1-6 / P1-9** `DoubleSide` & `-rebuild` | **完全采纳** | **移出 Phase A**（需先写背面可见审计脚本与条件化懒编译设计，归入 Phase B）。 |
| **P1-7** `local-media` 本地化约束门控方式 | **合并采纳** | **不按裸 hostname 一刀切**，改为 **XR + v1–v4 序列的码率与实测吞吐门控**（`preflight` 计算 `requiredBps = totalBytes * fps / frames` 并实测一段 `Range` 吞吐；当 `isXr && seq.version <= 4 && !allowRemoteSequence && requiredBps > 0.7 * measuredBps` 时返回 `needsLocalFile` 并阻塞进入 XR），完美兼容 PC 编排台、有线 PC、Offline App `127.0.0.1`、v5 `RemoteSequence`、`cast-ext` 和无 `location` 的 Node 单测；同时实现双服务端 `?download=1` O(1) 原生流式下载与大厅双按钮引导。 |
| **P2-1 / P2-3 / P2-5** 遗漏高 ROI 项 | **完全采纳** | 1) 生产环境跳过 `gl-state.js` 空 sampler 循环（仅 canary 激活保留）；2) 不改 `pavilion-life.js:178` 芦苇 `depthWrite:false`（留待 Phase B 结合 MSAA 做 `alphaToCoverage`）；3) 新增 **A8 探针 Spike**：WebGL2 FBO 逐 splat 预计算 Pass 原型（仅桌面 GPU Timer 基准，验证 8× VS → 1×/2× 降幅）。 |

---

## 二、Phase A 最终执行清单（A0 → A8，逐单元验证与提交）

> **节奏要求**：按 A0 → A8 顺序实施；每 1–2 个完成并验证通过的单元做一次清晰、原子化的本地 `git commit`（不 push）。

### A0：真机测量底座（MSAA / Foveation / 遥测补全）
- **改动文件**：`ar/spatial/webxr-host.js`、`ar/xr/premiere/app.js`、`ar/xr/premiere/scene.js`、`ar/xr/objects/renderer.js`（遥测字段）
- **规格**：
  1. 支持 URL 参数 `?xrMsaa=0|1`（默认保持现有 `false` 不变，确保未带参时与现网逐字节一致）：仅由 Premiere/PICO 显式传 `options.antialias` 给 `WebXRSessionHost`，**仅传给 `XRWebGLLayer({ antialias })`**，WebGL2 context 创建保持 `antialias: false`；当 `accumulation === 'float'` 时强制 `antialias = false`；手机 AR 默认值不变。
  2. 支持 URL 参数 `?foveation=0..1`：创建 `XRWebGLLayer` 后探测 `if ('fixedFoveation' in this.layer) this.layer.fixedFoveation = val;`，记录 `supported` 与实际生效值。
  3. 遥测快照补充 `layerAntialias`（读自 `layer.antialias`）、`fixedFoveation`（supported + actual）与 `floatAccum`（已有字段确保清晰上浮）。
- **验收**：未带新参数时默认行为与现网一致；现有 XR / Premiere 测试全绿；如 PICO 在线则跑一次只读遥测核对新字段（并顺手记录 `steppe-horizon` 与 `dunhuang-grotto` 纯舞台基线，如设备未佩戴/休眠则记录待机并在验收清单注明）。

### A1：零视觉差 CPU / GPU 冗余清理
- **改动文件**：`ar/spatial/gl-state.js`、`ar/xr/objects/stage/three-stage-host.js`、`ar/gaussian-renderer.js`、`ar/xr/objects/stage/grotto-light.js`、`ar/xr/objects/stage/grotto-surfaces.js`、`ar/xr/objects/stage/snow-sky.js`
- **规格**：
  1. `gl-state.js`：生产环境跳过 `bindSampler(i, null)` 全槽循环（经核验全仓库生产代码无任何非空 sampler 绑定）；仅当 `canary` 激活时保留完整清理。
  2. `gaussian-renderer.js:232`：`SOG_QUANTIZED` 读出 `alpha` 后立即 `if (alpha < 1./255.) return;` 提前剔除。
  3. `grotto-light.js:10-12`：12 盏灯循环加零视觉差早退 `if (r > 10.32 || wick[i].w <= 0.) continue;`；`grotto-surfaces.js:13-18` 壁画烟雾循环加 `height > 2.64 || q.y < -.22` 精确早退。
  4. `grotto-surfaces.js:35`：Fresco 材质的 `goldLeaf()` 加 `if (halo * theatreCues.z > 0.001)` 守卫（**仅 Fresco，不动 Gilt**）。
  5. `snow-sky.js:44-50`：`cirrus` 在 `d.y < .02` 时跳过，`needles`（4 次 `rockNoise`）在 `cloud <= 0.` 时跳过。
- **验收**：`canary` / `canary-v2` 测试全绿；`test-stage-glsl-lint.cjs` 通过；8 座舞台截图与改造前逐像素差异 ≤ 1 LSB。

### A2：全 8 座舞台片元减负 + 抗闪烁 / Specular AA
- **改动文件**：`snow-sky.js`, `snow-ice.js`, `steppe-sky.js`, `steppe-grass.js`, `natural-venue.js`, `grotto-surfaces.js`, `grotto-light.js`, `pavilion-water.js`, `celestial-pavilion.js`, `pavilion-life.js`, `prism-nova.js`, `nova-atmosphere.js`, `abyssal-aurora.js`, `cyber-observatory.js`, `observatory-sky.js`, `observatory-lift.js`
- **规格**：
  1. **`snow-sky.js`**：三层山脊改为**由近到远**合成（46 m → 90 m → 180 m），累计覆盖率 `>= 1.0` 时**跳过 `heavens()`**；所有 `fwidth` 在分支外计算，分支内用预先算好梯度的 `textureGrad`。
  2. **`snow-ice.js`**：`Deck` & `Drifts` 按 `snow <= 0.` / `snow >= 1.` 互斥跳过 `lake()` 或 `powderLight()`，**`microGlints` 导数 `radius` 必须外提到分支外传参**；合并重复 `grainMap` 采样；`Glacier` 接入 Specular AA 并温和收束尖锐棱边 `rim` 过曝白边。
  3. **`steppe-sky.js` & `steppe-grass.js`**：`peakBand` / `hills` / `plateau` 在 `fwidth` 后按 `cover <= 0.` 早退（分支内 `textureGrad`），3 座 `ger()` 增加方位角+仰角包围盒早退；`steppe-grass.js` 泥地/草地掩码互斥早退（导数外提），**`terrainSun()` 满档保留 4-tap 抗锯齿滤波**（仅在低 `stageDetail` 下走 2-tap）；棉布经幡织纹加 `fwidth` 过滤。
  4. **Kaplanyan Geometric Specular AA**：在统一控制流中预计算法线屏幕导数方差 `varN = dot(dFdx(n), dFdx(n)) + dot(dFdy(n), dFdy(n))`，传入 `natural-venue.js` (`ggx`)、`snow-ice.js` (`glacier`/`lake`)、`grotto-light.js` (`goldLeaf`) 仅调制高光粗糙度（不改漫反射）。
  5. **经典 5 台抗闪烁治理**：
     - `pavilion-water.js:66-67` 移除负 LOD 偏移 `-0.64 / -0.75`；
     - 为未滤波高频程序噪点/正弦加 `fwidth` 频率衰减：`celestial-pavilion.js:21` (`stone(x*87.)`)、`pavilion-life.js:87` (`sin(167.*s)`)、`prism-nova.js:118,125` (`340×1900` & `sin(171)`)、`abyssal-aurora.js:42,64` (`grain(550)` & `hatch(288)`)、`cyber-observatory.js:88-102` (`hatch(720)`, `sin(653)`, `grain(528)`)、`snow-ice.js:79`、`grotto-surfaces.js:28,267`；
     - VR 端约束超大 `gl_PointSize`（读取 `ALIASED_POINT_SIZE_RANGE`，收敛 `nova-atmosphere.js`、`observatory-sky.js` 与 `observatory-lift.js` 58 px 火花过绘）；
     - **不动 `pavilion-life.js:178` 芦苇 `depthWrite`**（避免乱序穿透）。
- **验收**：`test-stage-glsl-lint.cjs` 全绿；桌面 HDR 与 Direct 8 座舞台截图目检无接缝、无坏导数斑块；桌面 GPU Timer 记录三大自然舞台降幅。

### A3：全 8 座舞台 Direct SDR 色彩统一（Painted + Porcelain）
- **改动文件**：`ar/xr/objects/stage/venue.js`, `prism-nova.js`, `nova-gate.js`, `arena-surfaces.js`, `arena-atmosphere.js`（以及受 Direct 亮度基线影响的测试）
- **规格**：
  1. 复用 `display.js:6` 的 `displayRGB`（内置 `sdr = step(.3, linearToOutputTexel(vec4(.25)).r)` 门控，桌面 HDR 恒为 0 零双重色调映射）；
  2. 替换 **painted 表面**（`venue.js:50`, `prism-nova.js:209`, `nova-gate.js:65`, `arena-surfaces.js:145,166,194`）；
  3. 同步覆盖 **`porcelain` 材质**（`venue.js:56-83` `MeshStandardMaterial` 在 `opaque_fragment` 前注入同样 `sdr` 门控 ACES），避免主建筑与地台/天空对比失配；
  4. 加性透明层维持现状不做每层 ACES。
- **验收**：桌面 HDR 截图与基线一致（零双重色调映射）；PICO/Direct 5 座经典舞台截图目检高光层次自然、无死白；更新受 Direct 亮度断言影响的 sky/stage 测试并记录对比图。

### A4：4DGS 片元着色器 `mediump` 安全升级
- **改动文件**：`ar/gaussian-renderer.js`
- **规格**：
  1. `gaussianFragment` 改为 `precision mediump float;` 且**显式声明 `uniform highp float uOpacity;`**（严格匹配 VS `L52` 的 `highp` 精度，杜绝 GLSL ES 3.00 / ANGLE 链接失败）；
  2. 保持 `sun-shadow` / `optics-v2` / `CORE_STAMP` / `opacity=0` 预热语义 100% 不变。
- **验收**：所有着色器变体（FTC / PLY / SOG2 / 4DV1 / Anchor × Direct / Float / Shadow / Reflection / CoreStamp）全部编译链接成功，`gl.getError() === 0`，截图对比无退化。

### A5：`local-media` 本地化约束与 O(1) 原生下载闭环
- **改动文件**：`show_store.py`, `show_http.py`, `ar/xr/premiere/preflight.js`, `ar/xr/premiere/app.js`, `ar/xr/premiere.html`, `ar/xr/premiere/style.css`, `tools/tests/`（服务端 & preflight 单测）
- **规格**：
  1. **双服务端 `?download=1`（零内存流式下载）**：
     - 在 `show_store.py:242-251`（`serve.py` 与 `premiere_lan.py` 443 共用）解析 `urlsplit(handler.path).query`，严格匹配 `download=['1']` 且仅对 `kind == 'sequences'` 生效；
     - 文件名严格来自已通过 `valid_id` 校验的 `identifier`（`f'attachment; filename="{identifier}.gsseq"'`），零 header 注入/路径穿越风险；经 `send_file(..., headers=...)` 输出，验证 `200` / `206` / `304` / `HEAD` 行为一致；不破坏 `RangeSource` 无 query 契约。
  2. **Preflight 码率 + 吞吐门控（无 `location` 硬依赖）**：
     - 仅针对 `source.kind === 'local-media'` 且 `seq.version <= 4`（放行 `v5` 流式、`cast-ext`、内置 `catalog`、本地已选 `File`）；
     - 当 `isXr && !allowRemoteSequence`（支持 `?allowRemoteSequence=1` 工程覆盖）时，计算所需码率 `requiredBps = totalBytes * fps / frames.length` 并通过已有 `RangeSource` 定时探测一小段（如 2–4 MiB，上限不超过文件大小）计算实测吞吐 `measuredBps`（超时或失败视为不满足）；
     - 若 `requiredBps > 0.7 * measuredBps`（例如 111 MB/s 拉丁舞 vs 10 MB/s Wi-Fi 必然命中；而离线 App 本机 `127.0.0.1` 闪存回环 >200 MB/s 自动放行！），返回明确状态 `status: 'needs-local-file'`（含 `mediaId`、`filename: "<id>.gsseq"`、`totalBytes`、`downloadUrl`、`requiredMbps`、`measuredMbps`），**禁止进入 XR 播放**。
  3. **剧场大厅本地化双按钮引导**：
     - 收到 `needs-local-file` 时，清晰提示文件名、大小与原因（“当前无线带宽无法实时播放此高码率 4DGS 序列，请读取本机文件”），并排展示：
       - **「选择本机文件」**：直接复用现有 `#localSeqInput` 与 `actorOverride.localSequence`；
       - **「下载到本机 Download」**：原生 `<a href="/ar/content/local-media/sequences/<id>/actor.gsseq?download=1" download="<id>.gsseq">`，提示下载完成后点「选择本机文件」在 Download 目录选中即可。
     - 同步处理 `#castSelect` / `#pickLatin` 选中服务器序列时的引导，不再静默走卡死的 Wi-Fi 流。
- **验收**：`test-show-store.py` 新增 `?download=1`（200/206/304/HEAD + 非 sequence 拒绝 + 443 一致）用例；`test-premiere-preflight.mjs` 新增慢速吞吐拦截、高速回环放行、`v5` 放行、`?allowRemoteSequence=1` 与无 `location` Node 单测；Playwright 验证大厅引导面板与选本地文件解锁播放。

### A6：`AdaptiveQuality` 梯度重设计与契约同步
- **改动文件**：`ar/xr/objects/stage/quality.js`, `director.js`, `detail.js`, `stage-set.js`, 各舞台着色器接收 `stageDetail` float 档位, 以及受影响的 5 个测试（`test-adaptive-quality.cjs`, `test-adaptive-webgl.cjs`, `test-stage-import.cjs`, `test-stage-director.cjs`, `test-natural-light.cjs`）
- **规格**：
  1. **修复热锁缺陷**：引入 `thermalSource: 'none' | 'pressure' | 'host'`；`quality.js:108` 的 `pressure`（`objectSplats / overlayDrawCalls / sortP95Ms`）仅影响升档，**不再计入 `pressureMs` 锁热**；切台/context loss 保持 `host` 锁不变（维持原有安全保护），**仅换演员时允许释放 `pressure` 锁**。
  2. **复用既有 `stageDetail` / `detailPbr` 通路**：将 `detail.js:5-8` 已注入的 `stageDetail`（`opticsV2.detailPbr`）从 `bool` 扩展为 float 细节档位（`1.0` full / `0.5` trim / `0.0` min），**不新增同名 uniform、不破坏既有 `effects` 4 键结构**。
  3. **VR 启用 Level 1 着色器减负（先省重片元、保核心氛围）**：
     - VR `tiers` 包含 Level 1（`[0, 1, 2, 3, 4]`）：Level 1 将 `stageDetail` 降至 `0.5`（trim），关闭 `microGlints`、冰面多层裂纹视差、`steppe-grass` `terrainSun` 4→2 tap、`pavilion-water` 3→1 圈天空采样等昂贵微效，并在大点数演员（>100k）下关闭 `sunShadow`，**同时完整保留阳光柱、飘雪、光束、灯笼与核心粒子**；
     - Level 2–4 保持渐进收缩，不让舞台过早变“秃壳”。
  4. **显式同步更新 5 个既有测试**，并在提交信息与测试注释中清楚记录契约变更。
- **验收**：全部 `test-adaptive-*`、`test-stage-import`、`test-stage-director`、`test-natural-light` 及全量回归测试通过。

### A7：VR PMREM 显存减负与 `CUBEUV` 动态化
- **改动文件**：`ar/xr/objects/stage/natural-venue.js`, `ar/xr/objects/stage/assets.js`, `tools/stages/v2/test-pbr.cjs`, `tools/tests/test-stage-assets.cjs`
- **规格**：
  1. `natural-venue.js:56-59`：移除硬编码的 `1536×2048` / `MAX_MIP 9.`，改为按实际 PMREM `target.height` 动态生成宏（与 Three r170 `generateCUBEUV_SIZE` 公式完全一致：`maxMip = Math.log2(h) - 2`, `texelH = 1 / h`, `texelW = 1 / (3 * Math.max(2 ** maxMip, 112))`）。
  2. `assets.js:219-224`：VR（`!desktop`）路径在创建 `DataTexture` 前对 HDR 做 CPU 端 2:1 盒式降采样至目标宽度 **`1024×512`**（单台 PMREM 从 24 MiB 降至 **6 MiB**，峰值从 64 MiB 降至 **16 MiB**，保持 2:1 比例且宽度 ≥ 64；桌面端保持 `2048×1024` 不变以兼顾桌面高精反射，并支持按舞台或参数覆写）。
  3. 同步更新 `test-pbr.cjs` 与 `test-stage-assets.cjs` 的显存断言。
- **验收**：三大自然舞台与旧台反射截图对比无 mip 寻址错位、青铜/冰晶高光正常；`test-pbr.cjs` 与 `test-stage-assets.cjs` 通过。

### A8：4DGS 逐 Splat 预计算 Pass 探针 Spike（仅基准，不上生产默认）
- **改动文件**：独立实验模块 / 基准脚本（`tools/bench/` 下或受 URL flag `?splatPrepass=1` 隔离，默认关闭）
- **规格**：构建 WebGL2 FBO 逐 splat 预计算 Pass 原型（将单点解码 + SH + 2D 协方差从 4 顶点 × 2 眼 = 8 次压到 1 次/眼或共享解码 + 1 次投影，写入紧凑 `RGBA32F` 纹理供四边形 VS 轻采样），在桌面使用 `FrameGpuMeter` 对比 25 万点 `dist/LatinSolo_Cropped_v2.gsseq` 优化前后的真实 GPU ms 降幅与逐像素精度误差。
- **验收**：输出量化基准数据写入验收报告，作为 Phase B 是否转正的依据；默认生产路径零改动。

---

## 三、Phase B 储备项（待 Phase A 真机数据落地后推进）
1. **静态程序噪声与敦煌 12 盏油灯离线烘焙进 KTX2**（目标把三座自然纯舞台压至 ≤ 6 ms）；
2. **VR 1:1 英雄建模精修**（冰山/冰锥/玄武岩倒角与层次、草簇卡片 + `alphaToCoverage` 替代细丝草叶与芦苇、敦煌藻井浮雕）；
3. **分场景专属启幕与隧道色板联动**（冰原裂焰、草原云光扫海、敦煌金线逐环点亮）；
4. **4DGS 逐 splat 预计算 Pass 转正**（取决于 A8 实测收益）；
5. **`DoubleSide` 背面可见自动审计 + 精准裁剪**、**条件化 `-rebuild` 懒编译**、**`XRProjectionLayer` 评估**（取决于 A0 `XRWebGLLayer.fixedFoveation` 真机探测结果）；
6. **合入 `letumoon/offline-pico-package` 离线独立应用打包**（待用户完成断网佩戴验收）。
