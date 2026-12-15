# `DESIGN.md` 三方多模型交叉审阅留档报告

> **审阅日期**：2026-12-14  
> **被审阅对象**：`docs/stage-upgrade/DESIGN.md`（v1 初稿，基线 commit `a1e5a3c`）  
> **审阅模型阵容**：
> 1. **Codex `gpt-6.3-astra`**（reasoning: `xhigh`）
> 2. **Codebuddy `kimi-k3.1-pro`**（reasoning: `high`）
> 3. **Codebuddy `minimax-m4`**（reasoning: `high`）
>
> **审阅规则**：三方独立、并行、只读核验仓库真实源码（`webxr-host.js`、`webgl-scene.js`、`renderer.js`、`scene.js`、`scene-preset.js`、`gaussian-renderer.js`、`gaussian-effects.js`、`anchor-mlp-gpu.js`、`anchor-sequence-player.js`、`vr-environment-renderer.js`、`virtual-hand.js`、`stage-lighting.js`、`show-audio.js`、`serve.py`、`tools/package-ar.py` 及既有自动化测试），不修改代码，直接产出批判性工程与视觉审阅结论。  
> **合并状态**：本报告中的所有 P0 硬伤与 P1 关键优化及分歧折中方案，已全部回写合并至 [DESIGN.md](DESIGN.md)（v2 冻结版）。

---

## 一、三方总体结论对比

| 审阅方 | 对总方向评估 | 对 v1 初稿开工判定 | 核心指出问题数 | 修正后工期估算 |
| --- | --- | --- | --- | --- |
| **Codex `gpt-6.3-astra`** | 保留自研 4DGS + Three.js 共享上下文方向可行 | **暂不建议冻结开工** | 10 项 P0 + 8 项 P1 | **43–65 人日** |
| **Codebuddy `kimi-k3.1-pro`** | 共享 WebGL2 方向可行 | **不能按定稿直接开工** | 12 项 P0 + 7 项 P1 | **8–12 周**（双人并行） |
| **Codebuddy `minimax-m4`** | 方向正确、野心合理 | **存在 12 处必炸硬伤，不可直接开工** | 12 项 P0 + 15 项 P1 | **55–80 工程师日** |

---

## 二、三方 100% 收敛的 10 大 P0 硬伤与源码铁证

| 编号 | 问题描述 | 核验源码位置 | 发现方 | v2 合并落点 |
| --- | --- | --- | --- | --- |
| **P0-1** | `threeRenderer.setRenderTarget(null)` 绑定默认 Canvas FBO，而非 `XRWebGLLayer.framebuffer`；`autoClear=true` 与 `pixelRatio` 会破坏多 Pass 与物理视口；Three r170 无 `state.setViewport` | `ar/spatial/webxr-host.js:96-98,162`；`ar/spatial/webgl-scene.js:55-63` | 三方一致 | `DESIGN.md §2.3 契约 1` |
| **P0-2** | `resetState()` 会把 `FRAMEBUFFER` 重置为 `null`，原“先恢复 FBO 再 `resetState()`”顺序写反；遗漏 `beforeRender` 内 GPU MLP 计算边界及 `PIXEL_UNPACK_BUFFER / UNPACK_* / sampler / drawBuffers` | `ar/anchor-mlp-gpu.js:474-499`；`ar/gaussian-renderer.js:747-752`；`ar/spatial/webgl-scene.js:37,41` | 三方一致 | `DESIGN.md §2.2 & §2.3 契约 3` |
| **P0-3** | `gaussian-renderer.js` 默认 `floatAccum=true`（独立 RGBA16F FBO + 深度 blit，MSAA 会导致失效；左右眼异宽会反复重建）；`renderOpaque()` 仅返回 `consoles \|\| hands`，舞台若放背景会导致**放手穿墙** | `ar/gaussian-renderer.js:449,467-580`；`ar/xr/objects/renderer.js:181-185`；`tools/test-xr-check-ui.cjs:73-79` | GPT 率先挖出 `renderOpaque` 穿墙；三方一致确认 `floatAccum` | `DESIGN.md §2.3 契约 2` |
| **P0-4** | 4DGS 全程 `depthMask(false)`，四层 `Layers` 无法解决舞者遮挡 Pass C 光锥/粒子问题 | `ar/gaussian-renderer.js:383,1192-1194,1277-1279`；`ar/xr/objects/renderer.js:219-237` | 三方一致 | `DESIGN.md §2.2.2` |
| **P0-5** | 舞台单边 ACES + 舞者 display-referred sRGB 导致色域断层与高光裁切；暗场 8-bit 色带（Banding）未处理；`uStageLight` 已存在但颜色/方向硬编码 | `ar/gaussian-renderer.js:384-435,1259-1269`；`ar/gaussian-effects.js:144-178` | 三方一致（MiniMax 重点补充色带抖动） | `DESIGN.md §2.3 契约 4 & §5` |
| **P0-6** | 未按 `session.environmentBlendMode` 分支；换 Three 舞台后 X-Ray 透视镜挖孔直接消失（且清屏 alpha=1 时 `discard` 挖不出孔）；现有 4 处原生加法混合违反 Alpha 契约 | `ar/spatial/webxr-host.js:84`；`ar/xr/objects/renderer.js:179`；`ar/xr/objects/vr-environment-renderer.js:262-280`；`stage-lighting.js:148,164`；`xray-lens.js:250`；`console-renderer.js:410`；`reality-rip-effect.js:116` | 三方一致 | `DESIGN.md §2.3 契约 5` |
| **P0-7** | 给所有舞台 PBR 材质常驻注入 `onBeforeCompile + discard` 会打掉移动端 TBDR（Adreno）Early-Z/LRZ；`compileAsync` 若未绑真实 `isXRRenderTarget` 会全部缓存失效 | `ar/xr/objects/vr-environment-renderer.js:247-279` | 三方一致 | `DESIGN.md §2.3 契约 7` |
| **P0-8** | 新增 `DirectorTimeline` 与现有 `XRObjectScene` 存在双状态机冲突；`scene-preset.js` 白名单 `transition ∈ {rift,portal}` 会打爆旧存档；`test-xr-objects-ui.cjs` 断言入场特效数=8 且新会话零 `.glb`；`XRSnapImpactEffect` 未接入绘制 | `ar/xr/objects/scene.js:711-850,1013-1100`；`scene-preset.js:29-45`；`vr-environment.js:17-20,83-90`；`snap-impact-effect.js:104`；`tools/test-xr-objects-ui.cjs:476,940` | 三方一致（MiniMax 精准定位 940 行 `.glb` 断言；GPT 定位 476 行特效数断言与 `XRSnapImpactEffect`） | `DESIGN.md §2.1 & §4.1` |
| **P0-9** | `ShowAudio.unlock()` 不等 `resume()`、演员与舞台灯光用自由 `frame.time` 累加导致音画漂移与子弹时间不同步；`RoomAnchor` 会静默重建 offset 空间、掌上模式缩小中心且舞台半径 3.2m > 观众 2.8m；Context Lost 策略必须全销毁重建 | `ar/xr/objects/show-audio.js:24-45`；`ar/actor.js:176-193`；`ar/spatial/room-anchor.js:21-68`；`ar/xr/objects/scene.js:268-288,1026-1029`；`ar/spatial/webxr-host.js:14-57` | 三方一致 | `DESIGN.md §2.3 契约 8` |
| **P0-10** | `serve.py` 缺 `.ktx2/.hdr/.mjs/.woff2` MIME 直接 404；`package-ar.py` 缺新资产与 Three 哈希/License 校验；`test-ar-release.cjs` 未覆盖 `/ar/xr/`；`importmap` 受 CSP/Worker 制约；KTX2 属运行时 CPU/WASM 转码 | `serve.py:37-48,446-451`；`tools/package-ar.py:93-128,162-181`；`tools/test-ar-release.cjs:5,21-42` | 三方一致 | `DESIGN.md §6.2 & §6.3` |

---

## 三、三方分歧点与最终裁决记录

| 议题 | GPT-6.3-Astra 意见 | Kimi-K3.1-Pro 意见 | MiniMax-M4 意见 | 最终合并裁决（v2） |
| --- | --- | --- | --- | --- |
| **蓝图空间重构波实现** | 按空间环带分块 Chunk，仅波前 Chunk 用裁剪变体，稳态纯 PBR | 同 GPT：分块显隐 + 局部波前裁剪 | 全屏 Stencil 掩码 + `stencilFunc(EQUAL,1)` 保留 Early-Z | **采用空间分块 Chunk 作为默认零依赖主方案**（规避 XR Layer 开启 `stencil:true` 的未知兼容风险），在 M0.5 探针顺测 PICO `stencil:true` 表现 |
| **4DGS 遮挡后置透明 VFX** | 背景光锥移入 Pass A；P1 复用浮点累积 Alpha 覆盖率 | Pass A/C 分区约束；P1 低模躯干深度代理 | P0 用现有 `sampledGeometry` 建百面深度代理写入深度 | **底线采用 Pass A/C 正确分区（背景光锥进 Pass A），同时在 M1 实测 `sampledGeometry` 深度代理**，无边缘硬切即启用 |
| **PICO 端 1/4 分辨率 Bloom** | 明确为宽高各 1/4（1/16 像素），PICO 基础档关，仅实测后开 | PICO 默认关，仅桌面开启 | 直接砍掉 PICO Bloom，全用材质解析辉光，仅桌面开 | **PICO 默认关闭后处理 Bloom**（靠解析光晕 + 烘焙 Glow），**桌面高精度预览默认开启**；PICO 仅保留实验开关待 M0.5 实测 |
| **深度远裁剪面 `depthFar`** | 近场控制在 30–60 m，天空无深度写入，不拉到 220 m | 删掉 24-bit 无 Z-fighting 承诺，天空独立无深度写入 | 拉到 220 m 影响 4DGS Jacobian 裁剪 | **近场舞台控制在 30–60 m，天空/极光/远景使用无深度写入天空层** |
| **依赖加载方式** | 离线本地化预构建 ESM，尽量不完全依赖 `importmap` | 离线构建固定本地 ESM，消除 bare imports | 写 `tools/vendor-three.py` 改写相对路径，零 `importmap` | **三方实质高度一致：采用 `tools/vendor-three.py` 离线改写相对路径**，彻底消除运行时 `importmap` 风险 |

---

## 四、三方极具价值的补充发现（已纳入 v2）

1. **旧原生光尘吃掉 48 Draw Calls/眼**（GPT-6.3-Astra）：`ar/xr/objects/stage-lighting.js:158-175` 逐个提交 48 个光尘粒子，单个舞者即超 Three 预算，已明确由 GPU Instancing 替代。
2. **显存叠加逼近 300 MiB 风险**（GPT-6.3-Astra & Kimi-K3.1-Pro）：实测 v3 样本（38,618 Anchors / 343,202 Splats）+ MLP + RGBA16F 累积 + 现有 2048 cubemap（~128 MiB）叠加已逼近 300 MiB；且 `vr-environment-renderer.js:599-605` 切走时不释放旧 cubemap。v2 已硬性要求切入 Three 舞台时强制先释旧 cubemap 并建立全链路显存账本。
3. **舞者抬腿接地实证**（GPT-6.3-Astra）：检视 `test-results/anchor-gsseq-v3/anchor-gpu-render.png` 抬腿帧指出固定单圆阴影失真，v2 已升级为三级接地并制定无脚部数据时的保守降级规则。
4. **Windows 无头 EEVEE 坑 + CJK 字体豆腐块**（MiniMax-M4 & Kimi-K3.1-Pro）：Windows `-b` 无头模式改用 Cycles CPU 烘焙 `uv1` AO/Lightmap；粒子标题升级为“粒子聚散 + MSDF/SDF 稳定字形”并随包附带授权中文字体 WOFF2。
5. **M0.5 双目灰盒风险探针 Go/No-Go 闸门**（三方一致强烈建议）：先用包含墙、地、手、粒子、X-Ray 镜片、色卡和真实 v3 舞者的最小灰盒在 PICO 真机验证全部 P0 图形契约，通过后再投入全部舞台美术与入场特效开发。
