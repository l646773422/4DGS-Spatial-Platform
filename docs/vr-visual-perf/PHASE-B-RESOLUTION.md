# Phase B 舞台性能、VR 质感与八台专属启幕 — 审阅定稿与执行决议（v2）

> **定稿依据**：综合初稿 [PHASE-B-STAGE-PLAN.md](./PHASE-B-STAGE-PLAN.md) 与 Codex GPT-6.3-Astra（`high`）逐行源码 + 发布版 GLB 解码交叉审阅意见 [PHASE-B-REVIEW-codex-astra.md](./PHASE-B-REVIEW-codex-astra.md)（审阅基线 `323eef0`，2026-12-21）。
>
> **核心原则**：
> 1. **分波独立交付**：先以 **Wave B1**（零重烘、零 GLB 体积增长、零外网依赖）独立开发、自动回归、真机配对验收并合入 `main`；**Wave B2**（Blender 4.5.3 OptiX 离线烘焙与英雄建模精修）在 B1 真机数据落盘后再**按单台独立分支**逐台验证合入，严禁将 B2 改模收益混计入 B1。
> 2. **严守生产默认值与不降画质红线**：保持 `323eef0` 默认值（Direct 硬件 MSAA + `fixedFoveation=0.5` + VR PMREM `1024×512`）不变；所有新增优化与启幕均配备独立开关，仅在真机配对实测（或等画质/回归验收）通过后方可启用。
> 3. **先证伪再立项**：不采信任何未实测的估算毫秒数或倍数宣传；所有性能结论以同一台 PICO Space Pro（`B3110`）同素材同画质交错配对（≥5 对）为准。

---

## 一、对初稿 v1 的 P0/P1 关键修订清单（逐条裁决）

| 初稿编号 | v1 原设计 | 交叉审阅实证问题 | v2 最终裁决 |
|---|---|---|---|
| **性能归因** | 估算雪原纯舞台 10 ms / 省 150× / 锁 72 Hz | `super.render` 计时含倒影、A、演员与 C，无法直接反推片元毫秒 | **B0 先建纯净基线**，严禁靠单次整帧百分比归因于单条指令 |
| **B1-1 雪原 `sunVisibleAt`** | 方案 α（顶点插值）vs 方案 β（128² RTT） | 发布 GLB 静态重心实测：顶点插值在玄武岩柱误差达 `0.636`、哨兵岩 `0.622`、冰锥 `0.430`、雪坡 `0.261`；128² RTT 纹素跨度 0.344 m 且无法区分同 XZ 不同高度 | **采用修订版 β：静态 2048×1 RGBA16F 一维山脊高度表（16 KiB）**！利用太阳方位固定 `-10°`，预存 3 环交点高度，全网格最大误差仅 `0.001–0.009`，片元 1 次采样复原精确 3 层软影 |
| **B1-1/B1-2 周期噪声表** | 大面积替换 3–9× `rockNoise`/`ridgeNoise` | RGBA 共用 UV/LOD 不能硬合 8 坐标；线性过滤≠三次插值；8-bit 量化与重复周期会破坏锐边界与闪点 | **收窄为小范围低对比颜色细节 A/B**（雪面 `streak`/`crust`/山面 `chips`/`fine`，草地 `dry`/`patches`/`patchHeight`，敦煌 `ochre`/`niche`/`dusty`）；严格保留所有几何/覆盖/闪点/裂纹解析公式 |
| **B1-2 草原天空反转** | 简单由近到远早退 | 蒙古包有乘性阴影，普通 alpha 叠加会破坏烟雾/把影子变不透明黑；导数不能放进条件分支 | **保序仿射合成 `Cout = B + T·Cin` + 延迟 `dome()`**：严格保持 `地面 → 46m → 3×ger → 76m → 150m → 400m → dome`（两风筝最后覆盖），导数与 `q` 外提，`skyLUT` 用 `textureLod(..., 0.0)` |
| **B1-3 敦煌筛灯与烟熏** | 按网格 AABB 预筛 12 灯；烟熏仅遍历 3.2 m 内灯 | 17 网格中有 10 个（含 Fresco/Deck/Pavement/Roof）AABB 仍含全 12 灯；烟熏并无 3.2 m 硬截止 | **B1a 务实切热点**：(1) 缓存 `sunPool(n)` + 零 beam 早退（保留 6 对接触影）；(2) 按节点（非按 finish）传保守灯子集；(3) `Fresco`（重心均仅 2.22 灯）试按局部 X 符号 + Z 分区保守灯列表 + 高度 `p.y > 1.01 + sqrt(10.32)` 早退；(4) `Fresco` 2,280 顶点加载时预计算烟熏属性（P95 误差 0.0157，目检近景）；(5) 512² `paintedSilk` CPU 预生成普通 DataTexture（~1.33 MiB，显式归属与释放） |
| **B2-1 敦煌最近灯对烘焙** | `bake.png` 加 A 存 `pairIdx/5.0`，运行时 O(1) | `bake.png` 的 B 已有暖照度；离散编号在双线性/mip/UV 岛/UASTC 会混叠；同对 0/1 号亮度不同且无法重建首灯单独点亮与两灯交界 | **否决最近灯对编码方案！** B2-1 仅评估静态烟熏/非方向细节烘焙与独立 UASTC 压缩实验（严守仅剩 `143,336 B` GLB 余量），收益不足则保留 B1 |
| **B1-4 天宫合并 & 芦苇拆批** | 天空 5 层合 1 Pass；288 芦苇拆不透明 + A2C | 山环已按山峰上界裁几何，合并难表达近云在物体前/远山在物体后；芦苇拆批使 draw `3→4`/`2→3` 直接撞毁 `test-pavilion-water.cjs:253-257`，且实物轮廓本就 alpha=1 | **B1 暂缓天宫天空合并与芦苇拆批**！天宫改做山面低覆盖跳过 `facet/rock/gully`（轮廓 `fwidth` 在外） |
| **B1-4 / B2-2 MSAA A2C** | 开启 `alphaToCoverage`、非 MSAA 自动 `alphaTest` | 手写 `ShaderMaterial` 不会自动回退 `discard`；`xrMsaa` 布尔量不等于 `SAMPLE_BUFFERS == 1`；DesktopTarget 为单样本 | **确立显式双路径硬规范**（供 B2-2 草卡等任何透明边缘使用）：在冷路径查询实际绑定目标的 `SAMPLE_BUFFERS`/`SAMPLES`，仅真实多样本且双眼 ≥99.9% 不透明时走 A2C，其余走导数安全 `discard` + `alpha=1` |
| **B1-5 八台专属启幕** | 按 `stageId` 直接在 `entrance.js` 输出 `uRitual` | 存在编辑/覆盖/长序（20s/24s）/候场/减少动态/经典台 `!!cues` 误判与首拍断言冲突 | **严格来源门控 + 独立 `Vector4` + 绝对 0–9s 时钟（9s 前归零）**：不碰 `entryLighting` 原契约、`directStage`、`uniforms.clock`、`evaluated.effects` 或经典台 `theatreCues`，零新增 draw，独立开关最后合入 B1 |

---

## 二、Wave B1 详细实施规格（交给 Codex GPT-6.3-Astra · 非 fast · 独立 worktree）

> **工作区**：独立 child worktree（基于包含本决议提交的 `main`），严禁触碰 `vr-4bug-hotfix` 所涉及文件（`grotto.js`、`webxr-host.js`、`renderer.js`、`premiere/input.js`）。
> **提交纪律**：每个子阶段（B0 / B1a / B1b / B1c / B1d）完成后均自测回归、清理零泄漏并独立本地提交（不推送）。

### 阶段 B0：统一实验开关与纯净基线测量框架
1. **实验开关注册**（URL 参数 + `ar/xr/lab.js` 可选卡片，**默认全部保持现状**以便交错配对，待 B1 验证后再按结论决定默认开启清单）：
   - `stageOpt=0|1`（总开关）及细分开关：
     - `ridgeLut=0|1`（雪原 1D 山脊高度表）
     - `noiseLut=0|1`（周期低对比噪声表）
     - `steppeDefer=0|1`（草原保序仿射天空延迟 dome）
     - `grottoOpt=0|1`（敦煌 sunPool + 节点/分区灯筛 + 烟熏顶点属性 + `paintedSilk` DataTexture）
     - `classicOpt=0|1`（经典 5 台导数安全热点与剔除）
     - `ritual=0|1`（八台专属启幕，独立控制，绝不与性能开关混在一起！）
2. **基线记录**：
   - 在 `measurement.js` / `lab.js` 确保上述开关状态随 `POST /report` 上报至 `measurement` 摘要中，便于 PICO 真机交错配对统计；
   - 若扩展桌面/模拟 GPU timer 查询，严禁同目标嵌套 `TIME_ELAPSED`，必须异步读取并丢弃 `GPU_DISJOINT_EXT` 样本；不把整帧耗时宣传为“纯舞台片元毫秒”。

---

### 阶段 B1a：盛唐敦煌零重烘片元精准减负（`dunhuang-grotto`）
1. **缓存 `sunPool(n)` 与零 `beam` 早退**（`ar/xr/objects/stage/grotto-surfaces.js:186-225`、`grotto-light.js:27-32`、`sun-shadow.js:52-69`）：
   - 地面显式复用单次 `sunPool(n)`；
   - 当天窗光束贡献为 0 时直接早退跳过 `sunMap` 采样，**严禁破坏 6 对灯座接触阴影或与 AO 二次叠加**。
2. **按节点（Node）保守灯列表 + `Fresco` 空间分区保守筛灯**：
   - 依据节点完整局部→StageRoot 变换（含旋转节点 `publish-v2.py:16-18,100-119` 与带顶点位移的 `Silk` 保守包络），为每个网格计算保守候选灯索引（保留全局 `wick` 顺序，不按 finish 合并，不破坏灯焰、接触影与灯对节拍）；
   - 对全窟级 `Fresco`（重心均仅 2.22 盏有效），增加高度快速剔除 `p.y > 1.01 + sqrt(10.32)`，并试验按局部 `X` 符号 + `Z` 分区的保守候选索引表（注意 `±2.446 m` 灯可照过中心轴；**不得硬截断为 4 盏**，必须与原公式逐灯等价、不新增 draw call）。
3. **壁画静态烟熏 `smoke` 加载期顶点属性化**（`grotto-surfaces.js:13-28`）：
   - 在敦煌舞台加载时对 `Fresco` 的 2,280 个顶点按原公式精确计算静态烟熏值写入顶点属性（因烟熏无 `r` 硬截止、无 `wick.w`），片元直接插值读取（已知重心 P95 误差 0.0157、最大 0.0396），**必须输出近景壁画对比截图目检确认无可见伪影**；若有可见瑕疵则回退该项。
4. **`paintedSilk` 512×512 RGBA8 运行时预生成普通 `DataTexture`**（`grotto-surfaces.js:99-149`）：
   - 用纯 CPU 确定性算法（支持取消/abort，**禁止借用外部 RenderTarget**）在材质创建前生成 512² RGBA8 无扰动线性颜色贴图（2×2 奇偶格周期、2× 超采样无缝边缘、显式线性 mipmap，约 1.33 MiB）；
   - 采样保持 `(q * scale + texel.xy * 0.021) / 2.0`，完整保留斜面选轴、边带、风化、`dusty`、`gilding` 与光照；
   - 纹理归属 `stage-set.js` 生命周期并在 `dispose()` 中彻底释放，核验 `test-triptych-xr.cjs`（KTX2 ≤24 MiB、GPU 峰值 ≤175 MiB、加载估计 ≤215 MiB、GL 泄漏为 0）。
5. **B1a 必跑验证**：逐灯首灯（1.3 s）/ 全亮 / 手势 / 接触影 / 近景壁画 / 仰视藻井对比截图 + `test-triptych-visual.cjs`、`test-triptych-xr.cjs`、`test-stage-glsl-lint.cjs`。

---

### 阶段 B1b：雪原 1D 山脊高度表 + 草原保序延迟天空 + 周期低对比噪声表（三自然台）
1. **雪原 `sunVisibleAt` → 静态 2048×1 RGBA16F 一维山脊高度表**（`natural-light.js`、`natural-venue.js`、`snow-ice.js`）：
   - 太阳方位固定 `-10°`，水平单位向量 `d`、垂线 `n`；`s = dot(p.xz, n)`、`b = dot(p.xz, d)`；每环 `R ∈ {46, 90, 180}` 交点 `n·s + d·k`（`k = sqrt(R² - s²)`），距离 `k - b`。
   - 加载时在 `natural-venue.js` 读出 `profile` 之后、材质克隆 uniforms 之前，在 `s ∈ [-22, 22]` 等距 2048 点用原 `sampleProfile` 生成 2048×1 RGBA16F `DataTexture`（16 KiB，ClampToEdge，Linear，无 mip），挂入 `stage-set.js` 统一管理与释放（**严禁在逐眼借用 FBO 内烘焙**）。
   - 片元半 texel 对齐 1 次采样，用当前 `y`、`b` 与三段距离复原坡角并乘原三项 `smoothstep`（全网格重心最大误差 ≤ 0.009）；太阳仰角改 CPU uniform；方位变动、越界或表缺失时自动走原解析函数。
   - 完整保留 `bankSun` 接缝、`atlas.b` 局部坡度与 `fwidth`、演员阴影、CPU `incident` 及天空 `skyline`。
   - 扩展 `test-natural-light.cjs` 覆盖真实轮廓、移动风铃、两侧接缝、连续日出与 GPU 插值精度。
2. **草原天空保序仿射合成与延迟 `dome()`**（`steppe-sky.js`、`steppe-weather.js`）：
   - 严格保持 `d.y < -0.001 && r < 67` 地面渐隐及精确层次：`地面 → 46m → ger(-0.516) → ger(-0.409) → ger(-0.637) → 76m plateau → 150m → 400m peak → dome`，**两只 `kite` 最后按原顺序覆盖**；
   - 使用仿射层 `Cout = B + T·Cin`（普通层 `B = αC, T = 1-α`；蒙古包纯投影 `B = 0, T = shadowMul`），保证烟雾与投影乘积语义 100% 等价；
   - 所有边界、UV、`spot` 梯度、峰顶横向接缝与 `dome` 内 `q`/尺度外提至分支前，`skyLUT` 用 `textureLod(..., 0.0)`；优先仅在 `T` 非零时执行昂贵的 `dome()` 云层求值。
3. **共享周期噪声纹理 `ar/xr/objects/stage/noise-lut.js`（仅低对比颜色细节 A/B）**：
   - 共享纯生成算法与只读字节，每个 stage set 独立持有 `DataTexture` 并负责 `dispose()`（256² RGBA8 + 完整 mip，约 349 KiB，`NoColorSpace`、`RepeatWrapping`、`LinearMipmapLinearFilter`）；
   - `highp` 坐标、CPU 侧对长场时间按周期约化、禁止 `fract` 后求导、条件分支内使用外提梯度 + `textureGrad`；
   - **仅替换低对比颜色细节**：雪地 `streak`/`crust`/山面 `chips`/`fine`，草原 `dry`/`patches`/`patchHeight`，敦煌 `ochre`/`niche` 细色/`dusty`（以及可选的卷云局部细节 A/B，保留主轮廓与动画）；
   - **绝对不替换**：雪岸 `carve`/`feather`、冰裂折射与接岸遮挡、亮斑种子/衰减、冰塔断裂阈值、草地覆盖与采样坐标、草茎单元散列/宽度、金箔闪点、`pebble`/`offset`。
4. **B1b 必跑验证**：`test-natural-light.cjs`、`test-stage-display.cjs`、`test-triptych-visual.cjs`、`test-triptych-xr.cjs`（使用真实 `dist/LatinSolo_Cropped_v2.gsseq`）+ 20 轮加载/取消/切台/释放 0 泄漏压测 + ±π 接缝与掠射远景对比图。

---

### 阶段 B1c：经典 5 台导数安全热点优化与精准背面剔除审计
1. **天宫镜水（`celestial-pavilion`）**：
   - **暂缓 5 层天空合并**，**不拆芦苇批**（守住 `test-pavilion-water.cjs` 3/2 draw 与 `test-pavilion-sky.cjs` 全部断言）；
   - 在 `pavilion-sky.js` 对山环低覆盖像素跳过内部 `facet`/`rock`/`gully` 细算，保持轮廓 `fwidth` 在分支外。
2. **赛博星轨（`cyber-observatory`）**：
   - `r >= 1.878` 已被珐琅环覆盖时跳过轨道颜色与尾光计算；**严禁直接把 `fwidth` 放进半径 `if`**，须先算连续场与宽度（含近裁/掠角/AA 外扩余量）再分支着色。
3. **心动竞技场（`neon-arena`）**：
   - 保留共用导数在外，试验将仅外圈使用的 `brush` 纹理采样延后并传显式 `textureGrad`（核查 `atan` 接缝）；核验对比 Phase A 的 +8.00% 回退是否消除。
4. **深渊极光（`abyssal-aurora`）& 星穹棱镜（`prism-nova`）**：
   - 对 `abyss-light.js` 25 m 雾先做整 draw 可见性判定；统计天文台/棱镜/深渊星点像素上限实际触顶比例与亮度，**绝不以缩星降质冒充等画质优化**。
5. **全 8 台 `DoubleSide` 精准背面剔除审计**：
   - 用真实双眼 + 原深度与原材质基线，对候选单对象（`grotto-surfaces`、`steppe-life`、`neon-arena`、`arena-lights`、`observatory-lift`）做多视角（转身/低头/近穿/移动/降档/MR/半重建）前后像素差分；
   - **仅对经像素证实零露背的封闭体切 `FrontSide`**；薄片保持 `DoubleSide`；`reconstruction.js` 显式保存原 `side`，确保原 `DoubleSide` 的 `-rebuild` 变体不受影响。
6. **B1c 必跑验证**：`test-pavilion-sky.cjs`、`test-pavilion-water.cjs`、`test-pavilion-lamps.cjs`、observatory/abyss/nova/arena 全套对应回归 + 真实遮挡物与差分截图核查。

---

### 阶段 B1d：全 8 座舞台分场景专属启幕仪式（独立开关，最后合入 B1）
1. **严格来源门控与隔离架构**（新增 `ar/xr/objects/stage/opening-rituals.js`）：
   - **触发资格**：在载入/热更新时显式判定 `builtin && !overridden`（核对动态/静态 `show-library.js` 差异）、实际舞台与剧目一致、标准短场、默认 `entryMode`、无长序（排除 20s/24s 序章）、非候场、非减少动态（`reducedMotion`）；**保留「内置剧目 + 本地更换演员」可用**；严禁靠 `revision === 0` 猜来源。
   - **零副作用通信**：在 `stage-set.js` 预分配一个 `Vector4` uniform（`uRitual`），每帧在 `spectacle` 与 `set.update` 之前覆写或全零复位（杜绝跨台残留）；独立 uniforms 集合显式传递并提前预热编译（禁止首拍卡顿编译）；
   - **铁律红线**：
     - 绝对演出时钟 `0 → 9.0 s` 求包络，**不依赖 `playing`/墙钟/循环片段时间**，`t >= 9.0 s` 时四分量（含 `w`）平滑归零回归严格中性；
     - 绝不修改 `entryLighting` 返回契约与冻结对象、绝不修改 `directStage` 的 `zones`/`lightIntensity`、绝不覆写 `uniforms.clock`、绝不为经典台伪造 `theatreCues`、绝不开启已禁用特效；
     - **逐帧零新增 Draw Call**（不得提前把原本隐藏的网格设为 `visible = true`）。
2. **8 台专属启幕实现细则**（每台均严格遵守审阅问题 6 冲突规避表）：
   - **雪原（`snowfield-sunrise`）**：`2.0–4.8 s` 冰湖裂纹独立小幅暖金自发光波（不依赖未升起的日照 `heating` 乘法）→ `5.75 s` 沿用山口破晓闪光（保留太阳边与舒适模式）→ `6.0 s` 烈阳破峰接管。
   - **草原（`steppe-horizon`）**：`1.5–5.2 s` 独立云隙扫光权重驱动草海/天空/光束，并同步 CPU `incident`（不只改 `passage.x`、不破坏原 `4.84–6 s` 与 `spot` 门控）。
   - **敦煌（`dunhuang-grotto`）**：`0–2.0 s` 严格保持仅第 0 盏独亮（满足 `1.3 s` 断言且其余 11 灯熄灭）→ `2.0 s` 后按显式成对顺序燃起其余 11 盏并**保持满亮直至原 `6.6–8.1 s` 曲线平滑接管再淡出**（防止熄灭后二次点亮），共用 `wick` 同步 `grotto-air.js` 火苗与池光，藻井增益不重置 `8.6–9.8 s` 原 `gilding`。
   - **天宫（`celestial-pavilion`）**：18 盏灯共用同一 `lampField` 环形相位同时驱动灯体与水面反光，无仪式时还原原序。
   - **棱镜（`prism-nova`）**：在现有 `Ribbon` 角坐标与光锥相位叠加扫亮，保留真实折射可见条件、`hold`、低档 2 束及关闭特效路径。
   - **深渊（`abyssal-aurora`）**：在现有单 pass 四段极光几何上赋分段燃起相位（不拆 4 draw），低档保留 2 帘，不改潮汐 `freeze` 时钟与雾开关。
   - **天文台（`cyber-observatory`）**：盘面 3 椭圆与子午环加短时相位偏移并于 `9 s` 前精准归位原时间，保留原 `alignment`、舒适锁与升降位置。
   - **竞技场（`neon-arena`）**：用 `gl_InstanceID` 给 16 组灯头/光束/光斑同步跑马相位，保留拱门重建、分区可见性与禁用光束保护。
3. **B1d 必跑验证**：
   - 新增/扩展自动化测试：敦煌 `wick` 数组与 11 灯暗部断言、八台 `0 / click / 2 / 4.8 / 5.75 / 6 / 6.5 / 8.6 / 9±ε / 10.4 / 13.5 / 60 s` 时刻校验、seek 往返、暂停、重播、切台、MR、长序、编排台热改；
   - 专项校验 **`13.5 s` 仅切 `ritual=0/1` 同版本双像素精确一致**；
   - 完整跑通 `test-natural-light.cjs`、`test-triptych-visual.cjs`、`test-triptych-xr.cjs`、`test-blueprint-runtime.mjs`、`test-stage-director.cjs`、`test-intro-*.cjs`、`test-package-ar.py` 及编辑器回归。

---

### Wave B1 验收门禁（合并 `main` 前 & 真机推广默认前）
- **合并 `main` 门禁（代码与自动化）**：全量主清单与新增测试通过、20 轮切台/取消/释放 0 GL 泄漏、GLSL lint 通过、八台多时刻视觉对比图无退化、`ritual` 在 `13.5 s` 中性无漂移、`package-ar.py` 打包校验通过。
- **PICO Space Pro（`B3110`）真机定案门禁**：按 `AGENTS.md` 纪律，同设备同素材同画质（Direct `0.85` 与 Clear `1.0` 分开，禁止混入轻量重试），逐项开关交错至少 **5 对**，记录实际 `samples`/MSAA、`foveation`、丢帧、P95/P99、温控降档、显存、GL 错误及佩戴者转头/双眼主观复核；**未测或未见正收益的开关维持关闭**。

---

## 三、Wave B2 路线图（待 B1 真机定案后按单台独立分支推进）

### 硬预算天花板（实测已发布资产，`catalog.json` & `package-ar.py`）

| 舞台 | 当前面数 / GLB 字节 | 距 55,000 面 / 6.5 MiB 余量 | 备注 |
|---|---:|---:|---|
| 雪原（`snowfield-sunrise`） | `40,868` / `6,406,120 B` | `+14,132` 面 / `+409,624 B` | 首选精修冰锥风铃与近景玄武岩柱顶 |
| 草原（`steppe-horizon`） | `43,162` / `6,563,320 B` | `+11,838` 面 / `+252,424 B` | 草卡小样通过后再投入敖包近石与风马浮雕 |
| 敦煌（`dunhuang-grotto`） | `41,462` / `6,672,408 B` | `+13,538` 面 / **`+143,336 B`** | 余量极紧；已否决最近灯对烘焙 |
| **三台合计** | `36,088,276 B`（含封面/锁） | 距 36 MiB 总上限仅余 `1,660,460 B` | 单台上限 14 MiB、封面 ≤200,000 B、每眼累计调用 ≤28 / 面数 ≤55,000 |

### 分台推进顺序
1. **B2-0 基线重建校验**：核对 `dist/stage-cache/polyhaven/` 与 `assets.lock.json`（缺失才经代理 `127.0.0.1:7890` 按锁下载，绝不重锁），在隔离工作区跑 `--offline --device OPTIX --steps bake pack register`（跳过默认 music）复现未改原版的几何、色彩、摘要与 `test-package-ar.py`。
2. **B2-1 敦煌（视 B1 真机数据决定是否投入）**：仅评估静态烟熏/非方向细节烘焙与独立 UASTC 压缩实验；拒绝最近灯对方案；收益不足以抵消成本则保留 B1。
3. **B2-2 草原**：先独立验证近景弯叶 + 远景贴形草簇卡片小样（必须走显式 MSAA A2C / 单样本 `discard` 双路径、不覆写地面 `Grass.map` 而仅改 `Grass` 专用 `mr` 图、核查 Cycles AO 阴影代理、隔离 RNG 流不牵动敖包摆位）；小样真机胜出后再用释放面数按观众视角投影大小精修近景敖包石、风马浮雕与近旗。
4. **B2-3 雪原**：按观众真实眼位角尺寸排序精修 `IceChimes`/`ChimePrisms` → 近景玄武岩柱顶 → 冰塔林，严守动画节点命名、父子轴心与旋转净空；重烘 AO/地平线/法线/环境后必须复测 B1 1D 山脊高度表误差与全部硬预算。
5. **单台合入纪律**：每次仅合入一台经真机与回归完整验证的资产与匹配运行时，保留随时回退的基线提交。
