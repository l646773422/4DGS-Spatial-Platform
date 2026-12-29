# PICO Space Pro 黑线、现实条带与 WebXR 掉帧排查

2026-12-17，B3110，Swan OS 6.3.1，PicoBrowser 5.0.0 / Chromium 138.0.7204.55，Adreno 840。目标是在保持 XR 图层和演员绘制比例均为 1 的条件下，定位经典交互与「炽夜拉丁」的画面异常。源码行号按 `5c5eb22`，另列回退版 `d889397`。本次只读调查，未调整设备、服务或生产画质。

## 结论与排查顺序

1. **高置信度确认经典交互的帧交付严重超时。** 100% Direct 下，响指前最近 180 个间隔平均 87.1 Hz，演出末段降至 32.7 Hz，179 个间隔超过 20 ms。连续两次演出有类似记录。12 月 16 日同一段 v4 雪景还有系统层 GPU 用时超过 90 Hz 的 11.11 ms 预算。先查全屏背景与近身高斯叠加后的像素负载，再分离 CPU 提交和上传等待。现有数字无法给三个因素分摊毫秒数。
2. **黑线或现实条带的首要嫌疑是重负载下的 PICO 合成与显示时序，置信度中等。** 另一次真实浏览器会话中，开演后出现连续 `FrmLate`、合成器 `tear screen checkGPUError`，而抽样提交成功、`AppSW=off`。这次会话是 v54、75%，只能提示机制。没有佩戴者逐秒标记或同帧提交前的像素，不能把日志条数当作撕裂次数，也不能认定 SpaceWarp、ATW 或 Adreno 驱动出错。
3. **必须单独排除应用层透明缺口。** 两页的 AR 路径都先透明清屏。只有背景填满有效视口，才能排除漏底。稳定雪景输出 Alpha 1，竞技场用远平面黑盒封底，两者都允许透镜挖孔。正常高斯混合不会降低已有的 Alpha 1。若静止时也固定在同一眼、同一行，优先查视口、遮罩、深度和最终 Alpha。若仅在转头时出现在视野前缘，且应用层已证实不透明，优先查合成时序。
4. **两入口共享机制，证据强度不同。** 经典交互已有真机计时和系统日志。剧场有佩戴反馈、本机剧目和渲染代码，缺少炽夜拉丁同场的帧时间、合成日志和逐眼像素。回退仍复现是佩戴者反馈，排除了“须有新剧场代码才会出现”这个必要条件。不能据此断言两个入口每次都出于同一原因。

最有判别力的一步是在全虚拟稳态下临时只把最终 Alpha 置 1，保持 RGB 与绘制内容不变，同时记录转头、应用间隔和 `PxrMetric`。现实条带变黑与条带完全消失要分开记。前者说明透明处还缺 RGB，后者需复查 Alpha 写入及额外清屏对提交时序的影响。

## 应用记录揭示了什么

下表文件均在 `test-results/ar-reports/`。文件名时间为 UTC，复算使用 JSON 内 `at` 和 `snapshot.frames`。同一页面可多次进 XR，按 `xr-session-started` 分段。一次会话的多个心跳有重叠，不能当独立重复实验。

| 记录 | 实际负载与状态 | 观测和限制 |
|---|---|---|
| `20261211T074340Z-5e8e725d.json`，设备 `at=07:43:28.648Z` | v49-fix，Latin_SOG_690_440_840_v2，92,959 点 | `callbackHz=90`，但对照 `20261211T074319Z-2042118f.json`，均为 7,273 帧、10,680 次画人。计数冻结，不能作稳定播放基线。 |
| `20261211T074419Z-a99825c5.json`、`20261211T080310Z-7d665a99.json`、`20261211T080312Z-0b8d57e2.json` | v49-fix，Latin_SH3_RGBMask_640_738，雪景 | 播放中有 30 Hz。`080312` 是 pagehide，之前结束时虽为 90 Hz，`080303Z-02f18cbd` 到结束 `drawnFrames` 一直为 10,846。 |
| `20261213T043643Z-e14a688c.json`、`20261213T090710Z-f8048fbc.json` | v50，Cropped v2 第 27 帧 214,150 点、GOP00-07_SH0 v4 第 87 帧 198,743 点。均为雪景 2048，reveal 1 | 两次末值均 30 Hz，排序 2.3 / 3.0 ms。旧报告缺少 `timing` 和 `float`。另见 `20261213T025632Z-1706dae7.json`，人物 visible、reveal 0 也有 30 Hz，雪景不构成必要条件。 |
| `20261215T151405Z-9e8cd4f3.json`、`20261215T151408Z-cc32b195.json`、`20261215T151411Z-b8ad5a87.json` | v50，v4 SH0，400 帧，25 fps。`path=direct`、`float=false`。`errors[0]` 显示 `celestial-pavilion/house.hdr` 404。实际 `stage.id=studio`，`vrEnv.status=idle`、faceSize 0，末次舞台 10 calls / 2,052 triangles | 三次均报 90 Hz，点数 192,476 / 208,881 / 164,739。帧计数 1,242 / 1,461 / 1,602，间隔 3.001 / 2.422 秒，粗算 **73.0 / 58.2 Hz**。最后一段画人计数增加 280。没有逐帧 P95，不能声称全程跑满。 |
| `20261216T051028Z-31281ae4.json`、`20261216T051031Z-ecb30aff.json`、`20261216T051039Z-ae241440.json` | v52，同名 v4 SH0，400 帧，Direct、float false，无舞台，雪景 ready 2048，reveal 1。第 12 / 87 / 296 帧分别 212,671 / 198,743 / 107,140 点 | 第 87 帧所在窗口已是 visible、35.4 Hz、177/180 超 20 ms。末次 visible-blurred，33.5 Hz、P95 44.4 ms、178/180 超 20 ms。107k 仅是末帧。另一场 `20261216T051005Z-91e93ff6.json` 为 38.4 Hz。 |
| `20261217T073046Z-211dc887.json`、`20261217T073151Z-d67624b8.json` | v55，Cropped v2 SH0，250 帧，25 fps，Direct、float false，雪景 ready 2048，reveal 1。图层 1、演员 1、high、90 Hz | 两个结束窗口为 34.5 / 32.7 Hz，P95 均 44.4 ms，174 / 179 个间隔超 20 ms，转头累计 49/49 和 101/104 超 20 ms。两场均 `incompleteStereo=0`。 |

12 月 15、16、17 日三组主比较均为 room、immersive-ar、alpha-blend、5184×2400、高模型画质。15 日的 `scene.envId=snow-sunrise` 和 `envReveal=1` 仅说明场景意图。实际有 stage 就走 Three A，跳过雪景，见 `ar/xr/objects/renderer.js:383-403`。15、16 日 v4 池都为 14 槽、3.22 MiB/槽估值、首帧 177,388 点、末次纹理账本 53.9 MiB、扩容计数 6，末次排序分别 14.7 和 2.4 ms。17 日 v2 为 14 槽、3.29 MiB/槽估值、77.6 MiB、3 次扩容。舞台、预热时长、姿态、手部、关注状态、版本和素材帧不同。没有固定投影面积或相机轨迹，无法从这些样本推导编码胜负或雪景独占耗时。

### 12 月 17 日，同一场开演前后

文件前缀 `20261217T`，会话 `mxr8qgkf-5ktyls`。表中“绘制”是演员绘制累计数，双眼分别计数，见 `ar/gaussian-renderer.js:1501-1503`。

| 文件后缀 | 展示阶段 / reveal | 素材帧 / 点数 | 绘制 / 扩容 | 回调中位换算 / 平均 Hz | P95 ms / 超 20 ms 次数 |
|---|---|---|---|---|---|
| `073136Z-ddeeff86.json` | hidden / 0 | 0 / 149310 | 0 / 0 | 90 / 87.1 | 11.1 / 6 |
| `073140Z-2c7cb952.json` | revealing / 1 | 0 / 149310 | 288 / 0 | 45 / 45.6 | 44.4 / 119 |
| `073143Z-18f1b701.json` | visible / 1 | 69 / 239846 | 548 / 2 | 45 / 45.4 | 33.3 / 160 |
| `073146Z-388d1048.json` | visible / 1 | 143 / 237904 | 792 / 3 | 45 / 41.5 | 33.3 / 177 |
| `073149Z-d5f95616.json` | visible / 1 | 218 / 227265 | 998 / 3 | 45 / 37.2 | 44.4 / 178 |
| `073151Z-d67624b8.json` | visible / 1 | 25 / 157492 | 1134 / 3 | 30 / 32.7 | 44.4 / 179 |

雪景上传结束于 `07:31:33.304Z`，响指为 `07:31:36.753Z`。素材仍显示第 0 帧且扩容为 0 时，窗口已经明显恶化。首次下降早于持续换帧，但此时仍可能有预取、排序和转场。末段扩容数不变而长帧持续。最后一次 `errors=[]`、`contextLost=false`、`recoveries=0`、累加颜色和深度分配均为 0。JSON 没有独立 `blits` 计数，Direct 绕开应用累加通道可由 `ar/gaussian-renderer.js:641-653,1397-1405` 验证，浏览器内部仍可复制。

`ar/spatial/webxr-host.js:191-201,225-244` 在 XR 回调中同步绘制，末尾预约下一帧。`callbackHz` 约每 250 ms 用最近最多 180 个时间戳间隔的中位数换算。`ar/xr/objects/app.js:159-181,262-266` 用正间隔总长计算平均值，转头按视线变化超过约 45°/s 跨会话内有效帧累计，**分母不同**。双眼缺失只在有跟踪、visible、原有两眼但返回数不为二时记数。它不检查输出像素、原生交换链或扫描显示。

## ADB 与浏览器交叉核对

本地时间 UTC+8。`adb devices -l` 返回 B3110，序列号尾号 `0108B`，`ro.build.display.id=6.3.1`。15:49:35 的 `uptime` 为 13 分钟，系统缓冲从约 15:36 开始，采到的 main 从 15:40:15.656 开始。**15:31 那次无法从当前日志环形缓冲追溯。** `dumpsys SurfaceFlinger --list` 能看到 PXRSurfaceControl、PingPongBuffer、Depth 和浏览器图层，不能据名称判断应用提交了深度。

只读查询 `weblayer_devtools_remote_10168`，临时 ADB 转发已移除。`/ar/xr/` 已是 hidden / idle。CDP 使用 `throwOnSideEffect=true` 读取 `window.xrAssets.host.state.current` 及 `__xrRecorder.breadcrumbs`，未启动会话。最后记录明确为 **webxr-assets-v54，0.75，3888×1800**，不等于 100% 样本，也不能标成 `d889397`。15:40:14.161 进入 AR，15.650 雪景 2048 就绪，18.285 响指，29.922 原生结束。Cropped v2、high、alpha-blend，862 帧、1,722 个已绘视图、错误数组空。末次留存视口为 `[0,0,1944,1800]` 和 `[1944,0,1944,1800]`，未见中缝。没有全程逐眼矩形记录。

| 时间 | 直接证据 | 解读 |
|---|---|---|
| 12-16 13:10:30.828 至 40.970 | [classic-xr-v53.json](evidence/pico-wifi/classic-xr-v53.json) 的 `userV52`，11 条系统记录。13:10:31.827 为 FPS 31/90、FrmLate 75、GPU 23.48 ms。全段 27 至 40 FPS、GPU 16.26 至 27.89 ms | 与 `051031Z-ecb30aff` 至 `051039Z-ae241440` 按设备时间重叠。支持 GPU 压力，未分 pass。该文件另列的 `benchV53` 有不同刷新率、尺寸及注入视角，不能混用。 |
| 12-17 15:40:18.238 | `PxrMetric` 浏览器 PID 10168，89/90，FrmLate 0，FrmCpu 3.10、FrmGpu 4.50、ATWGPU 0.52 ms，LayerCnt 2 | 响指前。 |
| 15:40:19.384 至 19.418 | `PxrCompositor` 报 `notifySeethroughState` 0、3，`vst change` 0、1 | 同期透视状态有切换。不能从私有枚举推导出条带，更不能解释整个稳态。 |
| 15:40:20.272 至 27.324 | 浏览器 8 条 `PxrMetric`，FrmLate 26 至 53，FrmGpu 13.57 至 17.90 ms，GPU 77% 至 91%。27.324 为 49/90、FrmCpu 12.99、FrmGpu 17.90、ATWGPU 0.63 ms、VsyncDelay 3 | 持续超过显示周期，CPU 指标也高。字段可含等待，不能相加归因或把 FPS 当作同时刻 JS 回调。 |
| 15:40:28.338 / 29.360 | 46/90、37/90，FrmLate 63 / 68，FrmGpu 24.13 / 23.78 ms，MTP 68.47 / 64.15 ms，LayerCnt 3，Stuck 1 / 6 | 27.452 起还有 `pxr_set_config enumIndex out of range`，29.370 开始退出动画。三层及退出阶段单列，不能当稳定观演。 |
| 15:40:16 至 29，按整秒包含两端 | PID 5364、TID 5484 共 42 条 I 级 `PxrCompositor: tear screen checkGPUError`。16 至 19 秒 6 条，20 至 26 秒 17 条，27 至 29 秒 19 条，其中 27 秒有 13 条。例 `15:40:27.022 … checkGPUError,16523` | 应用负载升高时聚集，但响指前已有，退出后 15:40:55.422 还有 1 条。私有日志无错误定义，尾号不可当 GL 错误码。同期有 `cast FPS` 约 30/31，需控制投屏和系统覆盖层。 |
| 15:40:16.003 至 29.361 | Chromium `SubmitWebGLLayer` 和 `SubmitCompositedFrame` 各 14 条抽样，帧号 61 至 841，后者均 `end_success=1 end_result=0`。另有 14 条 `MaybeCompositeAndSubmit` 均可提交、复制与提交成功 | 同期 14 条浏览器指标均 `AppSW=off`、`Skip=0`。有 ATWGPU 计时，不能据此认定 ATW 失败。未找到明确的 `xrEndFrame` 失败、`XrCompositionLayer` 参数、GPU fault 或 GL_INVALID。抽样成功不保证按时显示。 |

可复采命令如下。先按设备时间记响指、主舞、转头和异常瞬间，避免退出后缓冲被覆盖。保留筛选后的指标即可，勿清空日志或收集令牌。

```powershell
adb shell date
adb shell uptime
adb shell getprop ro.build.display.id
adb logcat -d -v threadtime -s PxrMetric:I PxrCompositor:I chromium:I |
    Select-String 'Pkg=com.picoxr.browser|tear screen|cast FPS|notifySeethroughState|SubmitWebGLLayer|MaybeCompositeAndSubmit|SubmitCompositedFrame|xrEndFrame|XrCompositionLayer'
```

## 渲染路径与可疑点

### 两页共有的提交、清屏与深度

- `ar/spatial/webxr-host.js:115-132,209-232` 请求 WebGL2、Alpha 和深度，关闭 MSAA，stencil 按选项，近远面 0.05 / 30 m。经典 `ar/xr/objects/app.js:281` 与首映 `ar/xr/premiere/app.js:281` 都在 AR 请求 `ignoreDepthValues=true`。它约束合成器对深度的使用，应用内深度测试仍生效。切到 false 也不能保证运行时采纳。高斯颜色通道不写深度，不宜给合成器提供残缺深度。[WebXR 图层约定](https://www.w3.org/TR/webxr/#dom-xrwebgllayer-ignoredepthvalues)
- `ar/spatial/webgl-scene.js:56-74,82-97` 先关 scissor、开写掩码、全层清为透明黑和清深度，再按原生每眼矩形设 viewport 与 scissor。先背景，再不透明物、演员和覆盖层。未见手算半宽或 ±1。中缝若来自矩形错配，应跟眼边界走，难解释视野内部游动的多条横带。跟踪丢失、hidden、异常或过渡可能留出透明区，须与正常稳态分开。[WebXR AR 的 Alpha 合成](https://www.w3.org/TR/webxr-ar-module-1/)
- 仅首映在 visible 时调用 `followViewportHint`，取双眼推荐比例的较小值，失败尝试恢复 1。即使 `xrQuality=clear`，也要核实实际 viewport，不能只读层大小。无效时间戳修正也仅首映有。见 `ar/spatial/webxr-host.js:9-25,195-211`。这些差异可放大剧场症状，不能单独解释经典回退复现。
- `d889397` 的 `ar/xr/objects/app.js:213`、`ar/spatial/webxr-host.js:97,145,165-174`、`ar/spatial/webgl-scene.js:55-77`、`ar/xr/objects/renderer.js:179`、`ar/gaussian-renderer.js:923-926` 已有同类 AR 图层、清屏、分眼、雪景和预乘混合。该提交内诊断标识为 `webxr-assets-v49-fix`。构建标签不能代替 Git 哈希，尤其 v50 有多种渲染实现。

### 背景如何影响像素与 Alpha

按整层有效估算，5184×2400 一次双眼全覆盖是 12,441,600 像素。每秒 90 帧需要约 11.2 亿次背景像素着色，尚未计演员四边形重叠、舞美、手部或浏览器合成。实际有效区域和硬件优化会改变数量。22.2、33.3、44.4 ms 接近 90 Hz 的 2、3、4 个周期，可以解释回调读数分档，不能证明发生了补帧。

**雪景。** `ar/xr/objects/vr-environment-renderer.js:33-39,224-281,621-639` 使用覆盖全眼的单三角形，z 为 0.9999，已关深度测试和深度写入。完整揭示、无透镜时 Alpha 固定 1，`evalVrMaskWeights` 仅转场调用。`uReveal<.999` 的裂隙边缘和启用透镜的圆内可降低 Alpha 或 discard。空 payload、MR、无效逆投影可跳过整眼背景。稳定期仍需逆投影、地面重投影和立方图采样。`:170,313-315,396-406` 设 LOD 偏移 −0.35、三线性 mip、扩展可用时各向异性最高 8。mip 在加载时生成。按 RGBA8 估六面 2048 连同 mip 约 128 MiB，不能从演员账本反推纹理带宽。

这里有一处确定的可移植性缺陷。`:235` 的 `smoothstep(-.003,-.035,worldDir.y)` 边界逆序，按 [GLSL ES smoothstep 定义](https://docs.gl/el3/smoothstep) 结果未定义，旧版 `d889397:ar/xr/objects/vr-environment-renderer.js:234` 也有。它影响地平线附近采样方向，可能形成跟世界走的 RGB 暗线。稳态 Alpha 独立于采样颜色，因此不能单独解释真实透视或竞技场。可等意图比较 `1.-smoothstep(-.035,-.003,worldDir.y)`，检查地平线与立方图面交界。

**竞技场。** 以下相对路径在 `ar/xr/objects/stage/` 下。`stage-set.js:50-79,153-177` 绑定 A/C 两组。`neon-arena.js:11-19,48-56,85-95` 让双面盒跟随眼睛，`xyww` 将其置于远平面。它是黑色透明材质，关闭深度写入，仍测试深度，`renderOrder=-999`，reveal ≥0.35 时 Alpha 为 1。在无前景处应封底，前提是确实绘制且远平面通过深度测试。检查实际深度函数、清深度、背面、重建和裁剪，不能只看物体存在。`arena-surfaces.js:62-83,132-145,154-194` 的地板、帷幕、金属输出 Alpha 1，倒影仅在有增益的内圈三采样。`arena-atmosphere.js:61-77,84-117` 的五片雾和最多 132 个尘粒增加混合覆盖，`lens.js:16-20` 的加法材质保留目标 Alpha。`lens.js:22-32` 的 punch 会直接写透明黑和深度 1，是需要记录的真实挖孔路径。

**状态交接。** `three-stage-host.js:30-50,95-114,125-152,181-190` 关闭 autoClear，每眼借用 XR FBO，设 viewport/scissor，未预热可跳绘。A 后可执行 punch。`ar/xr/objects/renderer.js:399-403,437-445` 在 A、C 后都回到原生状态。`ar/spatial/gl-state.js:1-12,29-63` 跳过已注册 XR FBO 的 drawBuffers，恢复采样器、掩码、深度与混合。旧 [opaque-output.json](evidence/pico-wifi/opaque-output.json) 是桌面模拟的整眼无输出案例，不能据它判定当前真机条带。`ar/xr/premiere/trace.js:7-17,134-156` 只取每眼中心 16×16 且 Alpha >8 即计数，不能检出边缘窄缝或 254 的半透明像素。

### 高斯、序列与上传

`ar/gaussian-renderer.js:227-267,291-307,358-365,1501` 每点每眼按四顶点 strip 绘制。下表是 SH0 顶点通过相关早退时的源码取样次数，不能直接换算为 DRAM 访问或 GPU 时间。

| 路径 | 主要工作 | 风险 |
|---|---|---|
| v2 SOG | means、scale、SH0、quat 各一次，LUT 取 Alpha、三尺度、三色共 7 次，合计 5 张纹理、11 次 fetch，位置反对数 | LUT 小但有依赖取样。SH0 每点约 20 B，另计每帧 4 KiB LUT、行对齐和排序。 |
| v4 4DV | 一次 packed，五次 chunk，256 点共享一组参数，位解包和尺度 exp | 每点 16 B 加每块 80 B，缓存收益依赖排序局部性。v4 也有 30 Hz 实例。 |
| FTC | 位置、尺度、颜色、速度门控和四元数，时间脉冲与速度求值 | 常驻属性仍需排序和索引更新。没有同内容、同投影、同背景的三编码配对实测。 |

`ar/gaussian-renderer.js:345-413,444-448` 先把退化顶点置于裁剪区外，检查 w、近远面和侧面。Jacobian 中心限到 ±1.3，协方差加 0.3，`support=√ln(255α)`。二维轴仍会随尺度、近距离和像素尺寸放大。片元求 exp 后才 discard，透明重叠的代价取决于投影覆盖。抗锯齿分支修正 Alpha 与 support。极端有限输入可能产生长细椭圆，缺少对所有中间值的有限性判断。`:1377-1381,1397-1416` 直绘重新绑定目标、视口和剪裁，颜色输出预乘，`ONE, ONE_MINUS_SRC_ALPHA` 得到 `Aout=a+Adst×(1−a)`。有限合法 a、Adst=1 时输出仍为 1。finally 恢复写掩码、关闭混合和深度，未恢复全部因子和剪裁，但外层会再次设置。`ar/xr/objects/console-renderer.js:326-341` 不透明台写 Alpha 1，`virtual-hand.js:309-333` 深度预写关闭颜色。未发现正常路径中由这些调用直接擦出透明条带的证据。

**本地素材实查。** `local-shows/items/latin-neon-arena.json` 指向 `local-media/sequences/latin-solo/actor.gsseq`，manifest SHA-256 前缀 `c052daf7a0f8`。文件名、帧数、体积及第 0、25、69、143、218 帧点数与 v55 吻合，头显所选文件没有哈希，不能保证逐字节相同。按 GSEQ offset / byteLength 分帧，用仓库 `ar/ply-sequence-worker.js:520-554,580-649,675-705` 的 `parseSogQuantizedFrame(buffer,[0,0,1],首帧,filterIsolated)` 跑完 250 帧，按 `visibleIds` 取 `max(lut[4*scale[4*i+k]])`，k 为 0、1、2。

- 全部 SH0、flags 0，未标记 antialiased，LUT 非有限值 0，Alpha 范围 0 至 1。每帧 130,056 至 272,706 点。首帧自动标定高度 1.6655 源单位。未过滤有 55,611,807 个可见点次，最大轴尺度超过 1 源单位的有 75 个。第 143 帧 ID 131265 三轴约为 0.3574、1.3833、0.00000614，Alpha 约 0.0353。
- 剧目指定 `x-filter-isolated-splats=true`，见 `ar/xr/premiere/scene.js:163-164` 与 `ar/ply-sequence-player.js:220`。过滤后 55,550,560 个点次中仍有 4 个超过 1，集中在零基 160 至 163 帧，约素材 6.40 至 6.56 秒，长轴约 1.104、Alpha 约 0.039。应查是否每圈锁在相同素材帧和人物位置。低 Alpha 大椭圆能染色或增加覆盖，不能从不透明底上挖出真实透视。未实测投影面积。
- 每帧各上传一次且不重复时，按 `rows×1024×20+4096` 和 `order.byteLength` 累计，未过滤版一圈纹理 1,115,934,720 B，初始索引 222,447,228 B。按 10 秒一圈约 133.84 MB/s，未计再次排序、跳帧、拷贝和缓存。这是发往 GL 的估算量，不是实测总线吞吐。

`ar/ply-sequence-player.js:555-624,651-700,763-797,876-895` 在准备帧时应用异步排序并推进槽上传，常规预算 4.5 ms。`ar/gaussian-renderer.js:976-1001,1037-1115,1163-1193` 分批 texSubImage2D，索引用 staging bufferSubData 并交换 VAO。扩容时有分配和 getError，常规步进传 false。单批调用可超预算，双缓冲也不能保证 GPU 已消费旧槽。`sortMs` 是 Worker 时间，`reallocCount` 是部分纹理扩容累计，二者均不能测出隐式同步。预取也可能在停帧时继续。

## 按优先级验证与修复

P0 决定问题在哪一层，P1 区分负载或局部缺口，P2 针对可重复的特殊条件。下列修复都以实验命中为前提，保留原图层、视口、演员比例和细节。

| 优先级与触发条件 | 影响范围 | 验证与命中后处理 |
|---|---|---|
| P0 交付超时、转头时旧帧重投影或合成边缘暴露 | 两页及旧版共用浏览器和显示链 | 对齐佩戴事件、长帧、FrmLate、图层数和最终 Alpha。相同负载对比关闭投屏与无系统面板。若只随系统层出现，交付最小无业务内容复现与日志给 PICO。若随负载出现，按下两项减掉冗余工作。 |
| P0 清屏后有效视口未覆盖或后续覆盖 Alpha | 两页与旧版共用透明 AR 层 | 分眼分阶段找首次出现缺口的 pass，做最终仅写 Alpha 对照。只在确认全虚拟的稳态修复背景覆盖、写掩码或错误的混合因子。保留 MR、透镜、转场与系统安全透视。 |
| P1 双眼像素负载越过预算 | 雪景与竞技场实现不同，均叠加同一高斯栅格化 | 固定位置和素材帧，分别跳过演员绘制和替换背景为不透明常色。只在诊断中隔离 pass。命中后优先消除重复覆盖、稳态无效分支、重复解码，按相同输出验证保守剔除。不可缩 support 或少画可见点。 |
| P1 预取、扩容和索引上传阻塞 | 两页序列共用，旧版也有流式播放 | 保持同一已驻留姿态正常重绘，分别允许和暂停后台上传。记录每批字节、调用墙钟、槽代次和非阻塞 fence 就绪。若尖峰重合，按峰值预分配、避开在用槽、限制单批大小。避免每帧 finish 或同步读回。 |
| P1 视口变化、深度与状态交接 | 两页有逐眼裁剪。推荐缩放、Three A/C、黑盒仅新路径 | 对比原生矩形、实际 scissor、FBO、颜色掩码和深度函数。先排除 hint 改变，再核对远平面和预热早退。确诊后按眼重绑，清晰档锁定实际 1，修复封底绘制顺序。不要在 XR FBO 强写 drawBuffers。 |
| P1 有意透视被误触发、焦点切换或失去姿态 | 雪景 lens 和剧场 punch 分别处理，旧版已有 lens | 记录 lens 半径、opacity、reveal、visibility、tracking。关闭交互透镜对照。若命中，收紧手势和阶段门控，清理失焦残留状态。整眼清空另查会话生命周期。 |
| P2 逆序 smoothstep、立方图缝、过大椭圆或非有限值 | 地平线仅雪景含旧版，几何异常可跨入口 | 固定头部反复播放，区分世界固定、素材帧固定和屏幕固定。修正逆序边界，验证 mip 面边及输入范围，按投影椭圆记录异常 ID。先修资产或数值来源，避免全局裁半径。 |
| P2 Adreno 分块写回、交换链或系统合成异常 | 两页及回退均可能，尚无 GPU fault | 以完全不透明的逐眼测试图、相同尺寸和等时负载复现。若提交前图完整而头显仍有规则块边，跨浏览器或系统版本复核，连同显示时序提交厂商。不可凭线形或日志私有字段认定硬件损坏。 |

## 三分钟真机分流

这是下一次佩戴时的诊断计划，未在用户会话中执行。提前加载两页与同一素材，完成房间标定、预热及临时诊断准备。三分钟从可稳定重现时计，若加载、权限或重进会话超时，保留已完成段，不压缩有效观测。每段先静止再以相同幅度左右转头。佩戴者报出秒点、左右眼、线条方向、是否看见真实物体以及位置跟头还是跟舞台走。无复现记为未决。

**现有入口。** 经典用 `/ar/xr/?path=direct&env=snow-sunrise`，选清晰 100%、高、Cropped，检查保存的 preset 是否覆盖环境，见 `ar/xr/objects/app.js:100-108,147-150,216,446-448`。剧场用 `/ar/xr/premiere.html?profile=v2&show=latin-neon-arena&xrQuality=clear&path=direct&xrRate=native&adaptive=off&trace=1`。`adaptive=off` 仅为短时固定特效对照，生产保持原策略。`xrRate=native` 跳过申请 72 Hz，不保证一定 90。实际记录刷新率、`requestedViewportScale`、每眼矩形、演员比例、浮点累加和舞台级别。出现缩放、lite 或非目标刷新率则单列，不能混入同条件比较。

`ar/xr/premiere/app.js:14-22,251-259,295-299,312-313,367-372` 默认图层 0.85，clear 请求 1。`ar/xr/premiere/scene.js:33` 默认为 Direct。`ar/xr/premiere/runtime.js:24-29` 头显构造传 medium，经典 high，`ar/actor.js:13,62-63` 对应 24 / 30 Hz 排序设置。它和演员光栅比例是不同的量。`ar/xr/objects/renderer.js:89-94,424-425` 的演员预算仅在 balanced 且非 Direct 时启用。每页内做配对，不能把跨页差值全算给舞台。

| 用时 | 动作 | 判别结果 |
|---|---|---|
| 0 至 20 秒 | 经典待机、响指、完整雪景和演员。记录第 0 帧转场与播放差异 | 建立基线，确认可见异常是否与超时同秒。 |
| 20 至 40 秒 | 仅在完整雪景无透镜时，按原样、最终 Alpha 封口、原样交替，保留 RGB | 条带消失或转黑，查首个 Alpha 缺口。完全不变且有效视口实测不透明，降低应用漏底优先级。 |
| 40 至 60 秒 | 同样绘制演员，雪景替换为全眼不透明常色，再恢复 | 同时观察帧时间与黑线。只消失世界固定暗线时查地平线。长帧和条带同减时查背景像素预算。 |
| 60 至 80 秒 | 恢复雪景，只跳演员 drawView，保留准备、排序和上传，再恢复 | 恢复流畅则定位到演员绘制或叠加成本。仍慢则看背景与 CPU。仅凭演员消失不能判断上传成本。 |
| 80 至 100 秒 | 固定同一驻留帧继续双眼绘制，交替允许和暂停新槽上传，确认允许段确有上传 | 只有暂停上传有效才追槽复用和同步。已填满预取队列时此段无效。 |
| 100 至 140 秒 | 剧场 AR 播放到完整主舞，复做原样与仅 Alpha 封口。核实 `stage.id=neon-arena`、无 lens、真实演员已画 | 仅剧场有 Alpha 洞则逐段检查 A、punch、演员、C。两页均不透明仍见条带则升高运行时嫌疑。 |
| 140 至 180 秒 | 设备提供 **仅 VR** 时，同剧同时间点进入并核对实际 opaque。否则重复问题最强的一段，排除投屏和系统浮层 | VR 仍有黑线说明透视不是黑线必要条件。仅 AR 能看到现实符合合成语义，不能独立证明应用漏 Alpha。 |

**临时实验如何做。** 表中封口、常色、跳绘和暂停上传均非现成 URL 参数。只在独立诊断会话用 DevTools 内存包装，退出即撤销，不落盘、不改服务器。本次未注入。经典取 `window.xrAssets.host.renderer`，首映取 `window.premiere.host.renderer`。在原 `render(frame,scene,fb)` 同步返回双眼之后、回调结束前，且已确认正常全虚拟稳态，绑定该帧 fb，关闭 scissor，`colorMask(false,false,false,true)`，设清屏 Alpha 为 1，仅 clear COLOR，再恢复掩码、清屏色、裁剪和绑定。另做等调用但不写颜色的对照，防止多一次 clear 改变时序。不得跨帧持有 XR FBO。若只封每眼有效区与整层封口的结果不同，查视口外缘采样。

常色实验只在 `vrEnvironment.draw` 原位置按当前眼 scissor 清不透明常色。跳绘在 `ar/xr/objects/renderer.js:434,467-485` 的演员调用处隔离。上传实验在 `ar/ply-sequence-player.js:876-891` 分开计量 applyPendingSort 与 stepUploads。逐眼像素探针参考 `premiere/trace.js` 的异步 PBO，低频读取边缘、中央和异常行列，统计 A<255、A=0、最长连续区间与 RGB，分别在背景后和最终绘制后采样。另跑无读回对照。读回失败或未命中条带位置均不能当零缺口。

**验收边界。** 三分钟只用于选择下一项实验。固定同一真机、轨迹、距离、素材时码、画质及投屏状态，以佩戴者每次转头见到的黑线和现实条带分别计数。同步检查 P95、超过 20 ms 的比例、系统迟交、实际绘制量、GL 错误和显存。每项候选至少五对交错，经典另按 [RUNBOOK](../benchmark/RUNBOOK.md) 跑 `node tools/bench/bench-xr.cjs <标签前缀> --require-clear --require-turns`，首映单独保存实测。历史 `test-results/bench/20261216-170345-pico-xr-v54-accept-clear-near-d11927/summary.json` 虽有 85.97 Hz 播放均值，却是 hands、float、非本地序列且只有两个转头间隔。它不能替代此次佩戴验收。当前结论为**已确认经典交互超时，条带来源及剧场同因性待真机验收**。
