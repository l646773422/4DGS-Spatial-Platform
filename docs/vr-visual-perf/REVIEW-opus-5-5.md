# PLAN-v1 交叉技术审阅（Opus 5.5 · 基于源码逐项核验）

> 审阅对象：`docs/vr-visual-perf/PLAN-v1.md`
> 方法：只读审阅。所有结论均对照仓库现有源码，`file:line` 以当前工作区为准。凡是写"推测"或"需实机"的地方，都表示源码无法证明，必须靠实测。

---

## 1. 总体结论：**Major Revision（重大修订后再实施）**

方向正确：Direct 路径 MSAA、注视点渲染、自然舞台片元减负、Direct SDR 色彩统一、Wi-Fi 大序列本地化。这几条都找准了真实问题。但方案里有 **5 处会直接造成链接失败、画面回归或测试崩溃的错误前提**，还有约一半"优化项"在源码层面属于**零收益或负收益**。主要问题：

1. **`gaussianFragment` 改 `mediump` 会让程序链接失败**：`uOpacity` 在 VS/FS 两侧精度不一致。
2. **PMREM 缩小的前提成立**：r170 的 cube size 由输入宽度推导，不是写死的。但 3 座自然舞台在 `natural-venue.js:56-59` **写死了 1536×2048 的 CUBEUV 宏**，直接缩小后反射采样会错。
3. **去掉 `air-split.js:134` 的 `gl_FragDepth` 会破坏光柱遮挡**。光柱盒子用的是反向绕序的出口面，且盒子伸到地面以下。alpha 衰减替代不了深度测试。
4. **敦煌 12 灯距离裁剪阈值写错**：`r` 本身已经是距离平方，`r2>106.5` 永远不会触发。
5. **`AdaptiveQuality` 重设计与 5 个现有测试冲突**，其中 `test-stage-import.cjs` 明确断言热锁跨舞台保持。另外 `stageDetail` 这个名字已被 `detail.js:5` 占用，方案也漏掉了已有的 `detailPbr` 分级。

另外，方案漏掉了 4DGS 渲染核里最大的一项浪费：**每个 splat 的全部解码、SH 和协方差计算要重复 4 顶点 × 2 眼 = 8 次**。S1/S2 的实验也可以简化：`XRWebGLLayer.fixedFoveation` 只需一行即可探测，不必迁移到 ProjectionLayer。

---

## 2. P0：阻断级问题、伪前提、必改项

### P0-1 `gaussianFragment` 改 `mediump` 会导致程序链接失败
- VS 全局 `precision highp float`（`ar/gaussian-renderer.js:39`），并声明了 `uniform float uOpacity`（`:52`）。FS 也声明了 `uniform float uOpacity`（`:452`）。
- GLSL ES 3.00 要求 VS/FS 共享的 uniform 精度一致，ANGLE 会按此校验。FS 默认精度改成 `mediump` 后，`uOpacity` 变成 mediump，**link 失败**。由于 `_compileProgram` 在 `:602` 抛错，**所有演员都无法渲染**。
- **必改**：FS 写成 `precision mediump float; uniform highp float uOpacity;`，或者把 `uOpacity` 整体移入 VS（见 P1-4）。数值方面 mediump 没问题：`vUV` 的范围是 ±support ≤ √ln255 ≈ 2.35，fp16 在 2.35 附近的步长约 0.002，边缘 alpha 误差 <1%。输出无论写 8-bit 还是 RGBA16F，精度都不低于 fp16。
- 收益预期要压低：FS 只有 1 次 `exp` 加几次乘法（`:453`），大量重叠的 splat 主要受混合和 ROP 带宽限制，ALU 不是瓶颈。

### P0-2 PMREM：前提成立，但会打坏自然舞台的硬编码宏和测试契约
- **r170 源码确认（`ar/vendor/three/build/three.module.min.js`，`_fromTexture` / `_setSize` / `_allocateTargets`）**：equirect 路径执行 `_setSize(image.width/4)`，得到 `cubeSize = 2^floor(log2(w/4))`，目标尺寸为 `3·max(cube,112) × 4·cube`，类型 HalfFloat。
  - 2048×1024 → cube 512 → **1536×2048×8 B = 24 MiB**（与 `assets.js:236` 的公式一致）
  - 1024×512 → cube 256 → 768×1024 = **6 MiB**
  - 512×256 → cube 128 → 384×512 = **1.5 MiB**
- **阻断点**：`ar/xr/objects/stage/natural-venue.js:56-59` 写死了 `CUBEUV_TEXEL_WIDTH 1/1536`、`CUBEUV_TEXEL_HEIGHT 1/2048`、`CUBEUV_MAX_MIP 9.`。snow、steppe、grotto 三座舞台的 `reflectionProbe`（`:70-72`）和 `snow-ice.js:194` 的 `textureCubeUV` 全部依赖这几个宏。尺寸一变，mip 寻址就会错。经典舞台走 Three 自动推导（`stage-set.js:93`，`A.environment=...`），不受影响。
  - 修法：按 `target.height` 动态生成宏，算法与 r170 的 `generateCUBEUV_SIZE` 一致：`maxMip=log2(h)-2`、`texelH=1/h`、`texelW=1/(3·max(2^maxMip,112))`。
- **契约**：`tools/stages/v2/test-pbr.cjs:64` 断言 `decodedHdrBytes=16 MiB`、`peakPmremBytes=64 MiB`，`tools/tests/test-stage-assets.cjs:253` 断言峰值公式。方案写的 "82 MiB" 有误，按 ledger 算实际是 2×24+16=**64 MiB**。
- 画质：`snow-ice.js:181,192` 的 bronze 和 crystal 用 rough 0.114–0.21 采样 probe。cube 降到 128 时近镜面反射会明显变糊。**建议默认 1024 宽（6 MiB）**，按舞台分别取值，降采样在 CPU 端、`DataTexture` 创建前完成（`assets.js:219-224`）。必须保持 2:1 比例且宽度 ≥64（`:220`）。

### P0-3 `air-split.js:134` 去掉 `gl_FragDepth` 会破坏遮挡
- 光柱实现：盒子**反转绕序**，只画出口面（`air-split.js:97-101`）。片元里解析计算入口点 `lo`，再把 `gl_FragDepth` 写成入口深度（`:133-134`），用来和不透明深度比较。
- 盒子端点：`grotto-air.js:53` 到 `y=-.876`，`steppe-life.js:186` 到 `y=-.85`，都**伸到地面以下**；`snow-air.js:40` 伸到 `z=4.93`，已经到观众附近。去掉 `gl_FragDepth` 后深度测试改用出口面深度，**光柱接近地面的整段会被地板剔除**，前半场光柱也会被演员的 coreDepth 剔除。"按高度做 alpha 衰减"不能替代深度测试。
- 收益也被高估：`additive` 本身就是 `depthWrite:false`（`lens.js:16`）。写 `gl_FragDepth` 只会让**这一次光柱 draw** 失去 early-Z/LRZ，不会影响后续 draw。每座舞台只有 1 根光柱，每眼前后两次 draw。
- **结论**：从 Phase A 移除。如果确实要做，改为"画正面（入口面）+ 每帧 CPU 判断相机是否在盒内，在盒内时回退到当前做法"。上线前先在桌面用 GPU timer 确认收益超过 0.3 ms。

### P0-4 敦煌 12 灯裁剪阈值错误（方案给的是伪优化）
- `grotto-light.js:10-12`：`r=dot(d,d)` **已经是距离平方**，`falloff=(1-smoothstep(4.12,10.32,r))/(r+.071)` 在 `r≥10.32` 时**精确为 0**。
- 方案写 `r2 > 106.5`，即把 10.32 当成距离又平方了一次，所以**永远不会裁剪**。正确写法是 `if(r>10.32||wick[i].w<=0.)continue;`，零视觉差异。
- 壁画烟雾循环（`grotto-surfaces.js:13-18`）可以同样精确早退：`height>2.64` 或 `q.y<-.22` 时贡献为 0。
- 即使阈值改对，SIMD 上 12 次循环的动态 `continue` 收益也取决于相邻像素是否走同一分支。更可靠的做法是在 CPU 端按网格包围盒预筛每个材质的灯子集，属于 Phase B。

### P0-5 `AdaptiveQuality` 新梯度与现有契约冲突（方案第七章第 6 问的"无冲突"假设不成立）
| 契约 | 位置 | 与方案冲突点 |
|---|---|---|
| VR 首降直达 L2，日志 `[2,0]` | `tools/tests/test-adaptive-quality.cjs:87-94` | 方案"VR 启用 L1" |
| `effects` 严格 4 键 deepEqual | 同文件 `:73-75`、`:107`；`test-adaptive-webgl.cjs:91` | 新增 `stageDetail` 键会破坏 deepEqual |
| 各舞台逐级语义 | `test-adaptive-webgl.cjs:104-128` | 现状**并非** L2 全灭：prism 光柱 4→2，arena 聚光灯保留、只关光柱，pavilion 雾范围收缩。方案 4.1 对 L2 的描述不准确 |
| 热锁**跨舞台切换和 context loss 后保持** | `test-stage-import.cjs:85-110`（`adaptive:[true,3,3,true,'gpu']`）；`quality.js:57-58` 注释写明这是设计意图 | 方案 5.1"切台时释放锁" |
| 770 帧后 `thermalLock=true`、`level=4` | `test-stage-director.cjs:47` | 改锁条件会影响 |
| `sunShadow` 在 `level<3` 时开启 | `test-natural-light.cjs:38` | 方案"L1 关闭大点数演员的 sunShadow" |
- **命名冲突**：`gateDetail` 已经注入 `uniform bool stageDetail`，绑定 `detailPbr`（`detail.js:5-8`，`stage-set.js:81,164`）。方案新增的 `uStageDetail` 或 `effects.stageDetail` 会与它重名。在 PICO 上 `detailPbr` 默认已关闭（`quality.js:32,37`，`wants()` 取 desktop 的值），所以 L1 "关闭微细节" 对经典舞台的 porcelain 材质**没有新收益**。
- **必改**：沿用并扩展现有的 `opticsV2.detailPbr` / `stageDetail` uniform（把 bool 升级为 float 档位）。`thermalLock` 拆成 `thermalSource: 'host'|'pressure'`，只有 `pressure` 可以在**换演员**时释放。上述测试需要显式修改，并在 PR 中写明意图变更。

---

## 3. P1：重要风险、契约冲突与方案修正

### P1-1 S1 MSAA：可行，但方案的接入方式需要修正
- **context 与 layer 的 `antialias` 互相独立**。按 WebXR 规范，`XRWebGLLayer({antialias})` 只影响 XR framebuffer。canvas context 的 `antialias:true` 只会多分配一个**不会被用到**的多重采样 canvas 后缓冲。**建议 context 保持 `false`，只给 layer 传 `true`**（`webxr-host.js:141-150`），并用现有的 `record.layerOptions.antialias = layer.antialias`（`:152`）确认运行时是否真的启用。
- **Three r170 不受影响**：`setRenderTargetFramebuffer` 只设置 `__webglFramebuffer` 和 `__useDefaultFramebuffer`（min.js `setRenderTargetFramebuffer=function`）。`xrRT` 的 `samples=0`、`depthBuffer:false`（`three-stage-host.js:44`），所以 Three 不会走 multisample blit 或 resolve 分支，没有隐藏校验。`ThreeStageHost` 构造时的 `antialias:false`（`:30`）在传入外部 context 时被 r170 忽略，**无需同步修改**。
- **Float 路径会自动降级，不会报 GL 错**：`_probeEyeDepth` 遇到 `samples>0` 就返回 false（`gaussian-renderer.js:621-624`），之后 `_beginFloatAccum` 每帧在 `:662` 提前返回，改走 Direct。这意味着 MSAA 加 `?path=float` 时会**静默失去 Float**，需要在遥测里记录 `floatAccum` 状态（`renderer.js:542` 已有）。
- **accumulation 在会话开始前就确定**：premiere 由 URL 决定（`premiere/scene.js:34`），经典 XR 由 `activeAccumulation()` 决定（`objects/app.js:147`）。可以在创建 layer 前算好 antialias，再通过 `options.antialias` 传入。注意 `WebXRSessionHost` 也被手机 AR（`immersive-ar`）共用，**MSAA 必须只对 premiere/PICO 显式开启**，不能改默认值。
- **主要性能风险在 4DGS，不在舞台**：GLES 不能对单次 draw 关闭多重采样。splat 层层叠加时 ROP 需要逐样本混合，GMEM 的 bin 数约变为 4 倍，大 splat 跨越的 bin 越多，渲染阶段 VS 重跑次数越多。A/B 必须把 **MR 纯演员（舞台为 0）** 单独作为一组。
- **显存风险（需实机）**：如果 PICO 的 Chromium 没有走 `EXT_multisampled_render_to_texture` 隐式 resolve，4406×2040×4x 的颜色加深度会多出约 288 MB，每帧还要做一次全屏 resolve。必须同时记录 `layer.antialias`、帧间隔和内存。
- 其他：没有 `centroid` 时，三角形边缘的 lightmap 或图集可能出现轻微渗色（各舞台 `lightUV`）。MR passthrough 下预乘 alpha 的 resolve 是正确的，不会产生黑边。

### P1-2 S2：先探测 `XRWebGLLayer.fixedFoveation`，不要直接迁移 ProjectionLayer
- WebXR Layers 规范给 `XRWebGLLayer` 也加了 `fixedFoveation` 属性。**Three r170 自身的 `setFoveation` 就在 base layer 上设置它**（min.js：`void 0!==d.fixedFoveation&&(d.fixedFoveation=t)`）。所以探测只需 `if('fixedFoveation' in layer) layer.fixedFoveation=v`，加一个 URL 开关和遥测，零架构改动。
- 迁移到 ProjectionLayer 风险很高：需要在 `requestSession` 里加 `layers` feature，用 `XRWebGLBinding.getViewSubImage` 取到 color/depth 纹理后自建 FBO。这会打破 `gl-state.js:5-12` 对 XR 不透明 FBO 的假设（`registerXRFramebuffer` 和 `drawBuffers` 的特殊处理）、`_blitEyeDepth` 的读源，以及 Three 借用 FBO 的流程。应放到 Phase B。

### P1-3 Direct SDR ACES：已有防双重色调映射的机制，直接复用；方案漏了 porcelain 路径
- 现有机制：`displayRGB` 用 `sdr=step(.3, linearToOutputTexel(vec4(.25)).r)` 判断输出空间（`display.js:6`）。`xrRT` 的 colorSpace 按 pass 切换（`three-stage-host.js:161`），程序变体按 `pass+Linear/Display` 分别编译（`:172`）。桌面 HDR 线性目标得到 `sdr=0`，原样输出，由 `DesktopTarget` 做 ACES（`desktop-target.js:64-78`）。桌面非 HDR 回退和 PICO 得到 `sdr=1`，在着色器内做 ACES。**机制上不会双重色调映射**。实施时只需在 `venue.js:50`、`prism-nova.js:209`、`nova-gate.js:65`、`arena-surfaces.js:145,166,194` 把 `linearToOutputTexel(vec4(c*gain,1.))` 换成 `vec4(displayRGB(c*gain),1.)`，不要新增开关。
- **方案漏项**：`venue.js:56-83` 的 `porcelain` 材质（GLB 主建筑，`MeshStandardMaterial` + PMREM + 方向光）在 `outgoingLight*=gain` 之后直接走 `opaque_fragment`，`toneMapping=NoToneMapping`（`three-stage-host.js:37`），**同样没有 ACES**。只改 painted 表面会让地台/天空（已 ACES）和主建筑（线性）对比失配。需要在 `opaque_fragment` 前注入同样的 `sdr` 门控 ACES。
- 色调变化：ACES 拟合曲线把 0.18 映射到 **0.267**，1.0 映射到 **0.80**，低光区略压暗。这会让 PICO 上 5 座经典舞台**整体变亮、对比变化**，结果是向桌面对齐。它不只是"压高光"，需要重新做视觉基线（如 `test-abyss-sky.cjs`、`test-pavilion-sky.cjs`、`test-observatory-sky.cjs` 这类亮度断言）。桌面 HDR 输出不变。
- 加性透明层（`air-split.js:83,140`）对每层单独做 ACES 在数学上是近似。维持现状即可，不要扩大范围。

### P1-4 S3 逐项裁决
| 项 | 裁决 | 证据 |
|---|---|---|
| `uOpacity` 移到 VS | **可做，但改动面比方案大**：`sun-shadow.js:8,11` 和 `optics-v2.js:26,32` 的两个 FS 也乘了 `uOpacity`，否则会乘两次；`CORE_STAMP` 的阈值 `alpha*uOpacity<.56`（`gaussian-renderer.js:358,405,406`）要改成只用 `alpha`。renderer 用 opacity 0 做预热（`renderer.js:394-396`），移入 VS 后所有顶点被剔除，需确认预热仍能触发驱动编译 | 收益只在淡入淡出阶段（support 收缩） |
| `vUV` 归一化 + `r2>1 discard` | **建议删除**：FS 已经在算完 `exp` 后执行 `a<1/255` 丢弃（`:453`），方案只省掉四角像素的 1 次 `exp`，却要多一个 varying 插值 | 收益约为 0 |
| SOG2 读出 alpha 后立即剔除 | **安全，可做**：在 `:232` 后加 `if(alpha<1./255.)return;`。4DV1 在 `:263` 已经这么做；特效只在 `alpha>=1/255` 时调用（`:254`），所以语义不变 | 小收益 |
| SOG2/4DV1 的 LUT/scale 解码移到视锥剔除之前 | **基本做不到**：精确视锥测试 `outsideSide` 需要协方差（`:383-384`，依赖 `ss`）；`applyActorEffect` 需要 `ss/cc`（`:254`）。真正昂贵的四元数、协方差和 SH **已经在剔除（`:361`）之后**（`:364-424`）。只剩 `cc` 的 3 次 LUT fetch 可以后移。只用中心点做粗剔除会让屏幕边缘的大 splat 消失（`:382` 注释已有警告） | 伪优化 |
| `applyStageLighting` 外提 | **伪优化**：`mat3(uniform...)` 只是寄存器拼装，`uStageKey.xyz*basis` 只有 3 次点积（`gaussian-effects.js:167,188`） | ≈0 |
| 最大半径钳制 | **只能钳制特征值 `l1/l2`（`:393-396`）**，不能钳制 `support` 或 `corner`，否则会在 splat 上切出硬方边。0.45×max(uSize)≈990 px，触发概率很低，收益也低。需要与 `CORE_STAMP` 的 support（`:406`）和扩散特效的 pointPixel（`:412-416`）一起验证 | P2 |

### P1-5 自然舞台着色器早退：导数一致性是共同风险
GLSL 中，非统一控制流里的 `dFdx`/`fwidth` 和隐式 LOD 采样结果未定义。作者在 `detail.js:1` 已经写明这一约束。
- `snow-sky.js:84-118`：`cover` 依赖 `fwidth(h-y)`（`:89`），早退只能放在 `cover` 算完之后。`:97` 的 `texture2D(cragStone,…)` 用隐式 LOD，进入分支后要改成 `textureGrad`（梯度在分支外预先算好）或 `textureLod`。
  - **更好的做法（方案没有）**：把三层山脊改成**由近到远**合成（46 m → 90 m → 180 m），累计覆盖率到 1 时**连 `heavens()` 都不用算**。当前顺序是先算 `heavens` 再由远到近叠加（`:122-131`），山体像素一定会白算一次天空。
  - `cirrus` 在 `d.y<.02` 时精确为 0（`:44`），可以跳过。`needles`（`ridgeNoise`，4 次 `rockNoise`，`:50`）在 `cloud==0` 时可以跳过。这个守卫比"地平线下跳过"覆盖的像素多得多。
- `snow-ice.js:93-108`：按 `snow` 掩码让 `lake()` 和 `powderLight()` 互斥是可行的。但两者都会调 `microGlints`，其中有 `dFdx(uv)`（`display.js:28`）。分支阈值必须严格用 `snow<=0.` / `snow>=1.`，这样导数错误只出现在权重约为 0 的像素上；**最好把 glint 的 `radius` 导数提到分支外，作为参数传入**。`:121` 已有同样写法的先例。
- `steppe-grass.js:5-13` **`terrainSun()` 的 4 次采样不是冗余**：这是在 `lightMap.b`（地平角）上做 ±0.66/2048 的 4-tap 滤波，用来给地形阴影的明暗交界线抗锯齿。只用 `atlas.b` 会让交界线出现阶梯锯齿。WebGL2 没有 `textureGather`。**降级方案：L1 改为 2-tap，不要直接改成单点**。
- `grotto-surfaces.js:32-35` `goldLeaf` 守卫**成立**：`halo=softLine(...,.0025)` 是一圈细环，`softLine` 的 `fwidth` 在分支外已经算完。注意只对 Fresco 有效；Gilt（`:158`）是真金箔，必须保留。`sunPool(n)` 被调用两次（`:202,204`）：纯函数加相同的纹理坐标，**驱动大概率已经做了公共子表达式消除**。手动缓存无害，但不要计入收益。

### P1-6 `DoubleSide` 清理：多数不能直接改
- **扫描线重建会用 `discard` 暴露封闭网格内部**（`reconstruction.js:11`）。重建变体期间，被切开的封闭网格背面是可见的。凡是挂了 `reconstruction()` 的网格（`venue.js:104`、`observatory-lift.js:379-380`），可行做法只有一种：**稳定材质改 FrontSide，`-rebuild` 变体保留 DoubleSide**。
- 敦煌 Roof 和 Cliff 的着色器按 `gl_FrontFacing` 翻转法线（`grotto-surfaces.js:122,224`），Silk（`:263`）是布料，说明背面可见是设计意图。`neon-arena.js:42-44` 的 `add()` 对**所有**网格统一设 DoubleSide，需要逐个审计。`arena-lights.js:95` 包含加性光锥，必须双面。
- 收益：对不透明封闭体，背面多数会被 early-Z 拒绝，只有同一网格内三角形顺序导致的部分过绘。先写一个"背面可见检测"脚本（`CULL_FACE=FRONT` 渲染并统计像素），再决定改哪些网格。归入 P2。

### P1-7 `local-media` 本地化：按 hostname 拦截不可靠，改为按码率门控
- 按 hostname 拦截有三个问题：(a) v5 `RemoteSequence` 本身就是为流式设计的格式，local-media 的 v5 也走这条路（`remote-sequence.js:122-124`），`cast-ext` 同样走 Range 流式（`:221-243`），按"local-media 加非回环"一刀切会误伤；(b) 用有线局域网访问的 PC 会被误拦；(c) Node 测试里没有 `location`（`test-premiere-preflight.mjs`）。
- **建议**：在 preflight 里计算所需码率 `totalBytes·fps/frames`，再用现有 `RangeSource` 定时读 8 MiB 实测吞吐。只有 **isXr 且所需码率 > 0.7 × 实测吞吐**时，才返回 `needsLocalFile`。保留 `?allowRemoteSequence=1`。文件选择沿用现有的 `localSeqInput` 和 `actorOverride.localSequence`（`premiere.html:37`，`premiere/app.js:630`，`preflight.js:180`），不用新写一套。
- `?download=1`：`store.read()` 拿到的是**已去掉 query 并 unquote 的 path**（`serve.py`；`premiere_lan.py:126`），所以要在 `show_store.py:242-251` 内对 `urlsplit(handler.path).query` 做 `parse_qs` 并**严格匹配** `download=['1']`，且只对 `kind=='sequences'` 生效。文件名用经过 `valid_id` 校验的 identifier 生成（`show_media.py:164-170`），不能取自 query，这样**没有 header 注入或路径穿越**。header 通过 `send_file(..., headers=)` 传入（`show_http.py:72-73`）。304、206、HEAD 分支要验证行为一致。443 服务共用 `read()`，天然一致。`RangeSource` 不带 query 的契约不受影响（`remote-sequence.js:53`，`test-blueprint-runtime.mjs:105-106`）。
- 需实机验证：PICO 浏览器能否下载到 `/sdcard/Download`；8765 HTTP 源可能触发 Chromium 的 "insecure download" 拦截；1 GB 下载会长时间占用 `ThreadingHTTPServer` 的一个线程。

### P1-8 方案漏掉的 `AdaptiveQuality` 缺陷
- `quality.js:108`：`pressure=objectSplats>60000||overlayDrawCalls>2||sortP95Ms>1.5` 会让 `over=true`，**与帧率无关**。结果是道具多的剧目即使稳在 72 Hz，也会每 6 s 升一档直到 L4，并在 18 s 后锁热（`:111-112`）。这和"切台释放锁"是同一个根因。正确修法是 pressure 只影响升档，不计入 `pressureMs`。
- PICO 没有 GPU timer，所以 `updateOptics` 里 `pressure=max(gpuMs,…)>10.5`（`:30`）恒为 false。`sunShadow` 默认开启（`:38`），每个地面像素都会走 `actorShade` 的 4-tap（`sun-shadow.js:52-59`）。这一点方案没有量化。

### P1-9 跳过 `-rebuild` 编译：只在特定条件下成立
- 只有 `first-light` 和 `theatre-lights` 两种入场方式会产生 `theatreCues`（`premiere/entrance.js:126-150`）。`statue-awaken`（默认）、`blackout-drop`、`spotlight-reveal`、`wormhole` 和 MR 切换都要用重建波（`reconstruction.js:55-66`）。编排台还能实时切换 entryMode。所以只有在**蓝图 entryMode 为自然入场且不在编排台**时才能跳过，其他情况要按需懒编译，否则切换时会卡顿。

---

## 4. P2：细节打磨与漏掉的高 ROI 机会

1. **【最大遗漏】4DGS 每个 splat 计算 8 次**：每个 splat 的全部 texelFetch、LUT、SH（SOG `shadingSog`）和协方差，在 4 个四边形顶点 × 2 眼上各算一次（`gaussian-renderer.js:227-449`）。25 万点每帧约 200 万次重 VS 调用。WebGL2 可以先跑一个"逐 splat 预计算 pass"，用 FBO 渲染到 RGBA32F 纹理：每眼存 `center.xy/z`、`axis1/axis2`、颜色和 alpha，四边形 VS 只取 2–3 个 texel。复杂度比 Transform Feedback 低，排序不变。**建议在 Phase A 做一个探针级 spike**（仅桌面 GPU timer），因为纯 MR 拉丁舞 22 万点就要约 18 ms。
2. **瓶颈分类实验（零代码风险）**：用 `?renderScale=0.6` 或 `requestViewportScale` 临时缩小视口。如果 47 Hz 跳到 72 Hz，说明是片元瓶颈；如果不变，说明瓶颈在顶点或 CPU。另外，用现有的 `frame.evidence.step` 时间戳（`webxr-host.js:254,268`，`renderer.js:252,427,471`）区分 CPU 和 GPU。**先补 steppe 和 grotto 的纯舞台基线**：基线表里只有 snowfield 有纯舞台数据，steppe 和 grotto 只有"加 id01"的数据。
3. **`gl-state.js:29-31` 的 sampler 循环**：生产代码里**没有任何地方绑定过非空 sampler**，全仓库只有 `bindSampler(i,null)`（`gaussian-renderer.js:732,737,1475`；`objects/renderer.js:429,432`；`anchor-mlp-gpu.js:510` 等）。所以生产环境可以整段跳过，比"收窄到 16 个单元"更彻底。canary 测试会污染 `units-1`（`tools/stages/canary.js:56`，`canary-v2.js:8-11`），因此**仅在 canary 激活时保留完整清理**。收益只在 CPU 端：每帧约 9×单元数次 IPC 调用。
4. **sun-shadow 上传缓存**：shadow 和 reflection **共用同一个 index buffer**（`optics-v2.js:131-141,147,181`）。缓存键必须包含"最后写入者"。每帧只有 6144×4 B ≈ 24 KB，收益很小，归入 P2。
5. **芦苇 `depthWrite`**（`pavilion-life.js:178`）：实例化绘制且没有逐实例排序。改成 `depthWrite:false` 可能让后排芦苇盖住前排。开启 MSAA 后应该用 `alphaToCoverage` 并改为不透明 pass，这才是正确解法，同样适用于草原针茅。
6. **Specular AA**：Kaplanyan 方法同样依赖 `dFdx(N)`，必须在统一控制流里算好，作为参数传进 `ggx` 和 glint。只作用于高光项，不改漫反射。
7. **点精灵**：限制 `gl_PointSize` 前先读 `ALIASED_POINT_SIZE_RANGE`，开启 MSAA 后点精灵边缘本身也会变平滑。
8. **pavilion-water 负 LOD 偏移**：`windField` 确实有 mip（`pavilion-water.js:38-40`），所以 `-0.64/-0.75` 的偏移确实生效，去掉是有效的抗闪烁手段，代价是远处水面会变柔。

---

## 5. 第七章 7 个问题逐一答复

**Q1 MSAA 可行性与陷阱**：可行，Three r170 侧没有隐藏校验（`three-stage-host.js:44,162`，min.js `setRenderTargetFramebuffer`）。Float 路径会通过 `_probeEyeDepth` 的 samples 检查（`gaussian-renderer.js:621-624`）静默降级为 Direct，不会报 GL 错。MR 预乘 alpha 的 resolve 是正确的。陷阱有四个：(1) 只给 layer 开、context 不开（`webxr-host.js:141-150`）；(2) 主要成本在 4DGS 的逐样本混合和 4 倍 bin，必须把纯演员场景单独测；(3) 如果没有隐式 resolve，可能多出约 288 MB；(4) 宿主与手机 AR 共用，只能显式开启。

**Q2 PMREM 尺寸机制**：没有写死。r170 `_fromTexture` 执行 `_setSize(width/4)`，`_allocateTargets` 分配 `3·max(cube,112) × 4·cube`。512 宽对应 1.5 MiB，1024 宽对应 6 MiB。但 `natural-venue.js:56-59` 写死了 CUBEUV 宏，必须动态化；`test-pbr.cjs:64` 要同步更新；当前峰值是 64 MiB，不是 82 MiB。

**Q3 mediump 与剔除重排**：数值上 mediump 足够（vUV ≤ 2.35，输出精度不高于 fp16），但 `uOpacity` 精度不一致会导致 **link 失败**（`:52` 对 `:452`）。SOG 读出 alpha 后提前剔除是安全的（参照 `:263`、`:254`）。LUT 和 scale 解码无法安全移到视锥剔除前，因为 `outsideSide` 需要协方差（`:383`），重计算也已经在剔除之后。`uModel` 和边界不会受影响，前提是**不要**用仅中心点的粗剔除替代 `outsideSide`。

**Q4 色彩一致与早退跳变**：复用 `displayRGB` 的 `sdr` 门控（`display.js:6`）就能保证桌面 HDR 不会双重色调映射，但 **porcelain 路径**（`venue.js:75-79`）必须一起改。ACES 会让中灰从 0.18 提到 0.267，经典舞台在 PICO 上整体观感会变，需要重做基线。`cover==0` 早退要放在 `fwidth` 之后，分支内的隐式 LOD 采样改用 `textureGrad`。`terrainSun` 的 4 次采样是滤波，不能删。`goldLeaf` 守卫安全。12 灯裁剪的正确阈值是 `r>10.32`，零跳变；方案的 106.5 是错的。

**Q5 local-media 兼容性**：Playwright 测试走 localhost，不受 hostname 门控影响。但 Node 单测里没有 `location`，v5、cast 的正常流式和有线 PC 会被误伤，所以改为**按码率和实测吞吐门控**。`?download=1` 在 `show_store.read` 内解析 `handler.path` 的 query，文件名来自 `valid_id` 校验过的 identifier（`show_media.py:166`），没有注入或穿越风险，443 服务一致。`RangeSource` 不带 query 的契约不变。

**Q6 AdaptiveQuality 契约**：**有冲突**，见 P0-5 表格（`test-adaptive-quality.cjs:73-75,87-94,107`，`test-adaptive-webgl.cjs:91,104-128`，`test-stage-import.cjs:85-110`，`test-stage-director.cjs:47`，`test-natural-light.cjs:38`）。另有 `stageDetail` 命名冲突（`detail.js:5`），以及 `pressure` 与帧率无关就会触发锁热的缺陷（`quality.js:108-112`）。

**Q7 遗漏项**：(1) 4DGS 逐 splat 计算 8 次，可用预计算 pass 解决；(2) `XRWebGLLayer.fixedFoveation` 一行即可探测；(3) 雪原天空由近到远合成，跳过被遮挡的 `heavens()`；(4) 用视口缩放实验给瓶颈分类，并补 steppe、grotto 纯舞台基线；(5) `pressure` 锁热缺陷；(6) 生产环境的 sampler 循环可以整段删除；(7) porcelain 缺 ACES。

---

## 6. 建议交 Codex GPT-6.3-Astra 执行的 Phase A 最终清单（按顺序，每步单独验证）

| 序 | 单元 | 内容 | 验收 |
|---|---|---|---|
| A0 | 测量底座 | `?xrMsaa=0/1`（只对 layer 生效，context 不开；仅 premiere 启用）、`?foveation=0..1`（`'fixedFoveation' in layer` 探测）、`?renderScale` 扫描。遥测补充 `layer.antialias`、`fixedFoveation`、`floatAccum`。补 steppe、grotto 纯舞台基线 | 默认行为与现网逐字节一致；PICO 遥测出现新字段 |
| A1 | 零视觉差 CPU/GPU 清理 | 生产环境跳过 sampler 循环（canary 保留）；SOG 读出 alpha 后提前剔除；grotto 灯 `r>10.32` 与烟雾精确早退；`goldLeaf` 的 `halo` 守卫；snow-sky 的 `cirrus`/`needles` 守卫 | canary 全绿；8 座舞台截图逐像素差 ≤1 LSB |
| A2 | 自然舞台片元减负 | snow-sky 由近到远合成（导数前置，分支内用 `textureGrad`）；snow-ice 按 `snow` 掩码互斥（glint 导数前置） | 截图差异只出现在 ≤1/255 的权重区；桌面 GPU timer 有降幅 |
| A3 | 色彩统一 | painted 和 porcelain 统一接入 `displayRGB`（venue、prism-nova、nova-gate、arena-surfaces） | 桌面 HDR 截图不变；PICO Direct 截图重新定基线并人工目检 |
| A4 | 4DGS FS | `mediump` + `uniform highp float uOpacity`（`uOpacity` 是否移入 VS 单独作为 A4b，并同步修改 shadow/stamp 两个 FS 和 CORE_STAMP 阈值） | 所有程序变体链接成功；FTC/PLY/SOG2/4DV1/Anchor 和全部特效截图对比 |
| A5 | local-media | 码率与吞吐门控返回 `needsLocalFile`；`?download=1`（`show_store.read` 内解析 query）；复用 `localSeqInput` | `test-show-store.py` 增加 download、304、206 用例；preflight 单测覆盖无 `location` 的环境 |
| A6 | AdaptiveQuality | 新增 `thermalSource`；`pressure` 不再计入锁热；扩展已有 `detailPbr`/`stageDetail` 为 float 档位，不新增同名项 | 显式修改 5 个相关测试，并在 PR 中说明意图变更 |
| A7 | PMREM | 按舞台配置源宽度（默认 1024）；`natural-venue` 的 CUBEUV 宏动态化 | `test-pbr` 和 `test-stage-assets` 更新数值；自然舞台反射截图对比 |
| A8 | 探针 spike | 逐 splat 预计算 pass 原型（只测桌面 GPU timer，不上线） | 输出 VS 降幅数据，用于决定 Phase B |

**移出 Phase A（推迟或取消）**：`air-split` 去掉 `gl_FragDepth`（P0-3）、`DoubleSide` 清理（需要先做审计脚本）、`terrainSun` 改单点（改为 L1 两次采样）、`-rebuild` 跳过（只做条件化懒编译）、最大半径钳制、`applyStageLighting` 外提、`vUV` 归一化、ProjectionLayer 迁移、sun-shadow 上传缓存。

> 实施期间，PICO 结论一律以真机 `test-results/ar-reports/` 中同镜头、同时间窗的 `medHz/p95Ms/lvlMax` 为准。桌面 GPU timer 只用来判断方向，不能直接换算成 PICO 毫秒数。
