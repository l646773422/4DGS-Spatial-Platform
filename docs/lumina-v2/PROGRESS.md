# LUMINA 2.0 研发记录

## 2026-12-16 · 沉浸式交互示例佩戴反馈与画质基准

用户在 PICO 上切换多个档位，确认此前的画面撕裂已消失，未观察到其他异常。稳帧档的清晰度不足，用户认可清晰档和原生档的画面。此前 v53 记录中的撕裂观察项据此关闭。

默认改为「清晰 · 100%」。PICO 在此档沿用系统刷新率，图层与人物均按 1 倍绘制。后续优化按[真机验收手册](../benchmark/RUNBOOK.md)在此档复测。之前的稳帧档测量保留为历史对照。

**v54 默认值验证。** 在 PICO 浏览器从主页打开 Bench，未触碰画质控件。透视近景和全身场景均记录到 `quality="1"`、`layer.renderScale=1`、双眼帧缓冲 5184 × 2400。ID01 可见时人物比例均为 1，使用半浮点累加。模拟 XR 另测了房间、VR 和手动稳帧档。自动化回归 13 项通过。

**样本限制。** 无人佩戴的头显在测试期间发生休眠。首次近景启动超时，重测 `v54-accept-clear-near` 通过 `--require-clear` 检查。全身样本 `v54-accept-clear-far` 和 `v54-recheck-clear-far` 分别有 1 和 3 个无效 XR 时间戳，检查器拒绝了这两份报告。这些记录只用于核对配置，不据此判断性能或转头观感。

## 2026-12-16 · 沉浸式交互示例 v53 颜色与转头掉帧

**v52 验收未通过**。直绘使人物重新发白。用户转头时仍看到现实场景漏出，录屏正常。13:10:30–39 的头显系统记录显示，浏览器在 90 Hz 下交付 31–40 FPS，GPU 单帧 19.86–27.89 ms。v52 的一段 WebXR 记录中，180 个回调间隔有 177 个超过 20 ms，两眼提交计数完整。仅凭录屏或两眼计数无法判断佩戴时有无撕裂。

- 恢复 RGBA16F 预乘累加与深度遮挡。桌面 WebGL2 使用相同姿态、帧和 1296×1200 绘制尺寸，分别对照 `8b9bf3c` 的半浮点输出。v4 SH0、v4 SH3、v2 第 9 帧前景 RGB 最大偏差均为 0。v52 直绘分别相差最多 25、22、15 级。这项对照检验颜色，未衡量降采样造成的锐度变化。
- PICO 浏览器默认选择「稳帧 · 72 Hz 目标」，仅在会话支持时请求 72 Hz。XR 图层按 62.5% 线性尺寸建立，人物按距离和实际长帧临时调整光栅尺寸。双眼使用同一档位，深度同步缩放，浮点缓冲复用，合成时在有效纹素范围内插值。近景细节有取舍。显式选择 100% 或原生可保持固定绘制尺寸。其他浏览器、剧场和普通 AR 的默认设置保持原样。
- [头显记录与颜色对照](evidence/pico-wifi/classic-xr-v53.json)来自真实 PICO 的 `immersive-ar` 会话。使用本地原序列、雪景、一个控制台、模拟布局和脚本相机左右摆动（约 ±27°）。无人佩戴，未启用平面扫描，无实际手部输入。每项测两段各 6 秒，统计可见回调，启动和系统失焦单列。v4 1.05 米一段受系统窗口影响，仅约 4 秒可见，系统记录中包含临时降至 18 FPS 的一秒。

| 序列和距离 | 平均回调 Hz | P95 间隔 | 超过 20 ms | 缺眼 |
| --- | ---: | ---: | ---: | ---: |
| v4 SH0，1.05 m | 71.60 | 13.89 ms | 4 / 713 | 0 |
| v2，1.05 m | 70.76 | 13.89 ms | 15 / 849 | 0 |
| v4 SH0，0.65 m | 71.84 | 13.89 ms | 2 / 863 | 0 |

每组计时结束后各读回一帧 3240×1500 的双眼 XR 缓冲。稳态雪景、未打开 X-Ray 时，两眼均有画面，Alpha 低于 255 的像素为零。v52 直绘对照也未采到透明洞。32 个测试脚本通过，含混合渲染快速检查。`tools/tests/test-xr-classic-render.cjs` 在桌面覆盖半浮点、手动分辨率、异宽双眼、近景、长帧降档、显式直绘与像素越界，可通过 `XR_CLASSIC_SEQUENCE` 传入本地序列。

**佩戴验收仍待确认**。沿用标定房间，默认稳帧档，响指唤出后在近景左右转头，核对肤色与现实漏出。检查 `refreshHz`、`timing.turnIntervals`、`timing.turnOver20Ms`、`renderer.actorScale`、`motions[].float`。脚本相机摆动不能复现真实头动时系统重投影和镜片内的显示。现有数据证实掉帧显著减少，漏出现实的具体环节尚未定位。

## 2026-12-16 · 沉浸式交互示例 v52 渲染回归

- PICO v51 的两次标定房间演出均使用 5184×2400、100% 分辨率和高画质。响指唤出演员后，XR 回调频率从约 90 Hz 降至约 30 Hz。舞台占用为零，演员仍走浮点合成。共享渲染器在 `02c01c9` 引入这条默认路径。以一个演员和一个不透明控制台为例，每帧双眼合计多两次深度复制和两次浮点颜色合成，额外分配 71.2 MiB。
- `/ar/xr/` 现在默认直接绘制到 XR 双目缓冲，保留 `?path=float` 做对照。剧场与桌面预览继续使用各自的配置。桌面 Chrome 在同尺寸模拟 XR 缓冲中固定姿态和动画帧，每组计时 88 帧。浮点合成与 v52 默认路径的双眼 GPU 耗时中位数分别为 v4 的 2.032 和 1.285 ms、v2 的 1.509 和 0.917 ms。
- 动态对照共检查 704 对左右眼，未发现缺眼、帧号错配或排序滞后。新增 `node tools/tests/test-xr-classic-render.cjs`，可设置 `XR_CLASSIC_SEQUENCE` 为本地序列路径。内置样例、v4、v2 均通过标定房间和 VR 练习场测试。左右眼视口异宽时，逐眼抽查演员绘制前后的像素，两眼均有内容且未越界。修正仓库整理后失效的测试引用，32 个回归脚本通过，含混合渲染快速检查。
- **待 PICO 复测**。保持原房间、画质及序列，响指唤出演员后左右转头，观察是否仍有撕裂。对比 v52 诊断中的 `callbackHz`、`timing.meanHz`、`timing.p95Ms`、`timing.over20Ms` 与 `timing.incompleteStereo`。回调频率和桌面 GPU 时间均不能代替头显实际显示帧率与佩戴观察。

## 2026-12-16 · 修复 XR 颜色写入被关闭

用户确认 PICO 已恢复播放。根据头显浏览器对应的 Chromium 138 代码补上 opaque 帧缓冲过滤模拟。旧逻辑可复现两个入口都有音频、绘制与时钟推进，但两眼亮像素均为零。会话宿主现在标记 XR 目标，原生 HUD 和 Three 保留浏览器的颜色路由。桌面模拟中，修复后两个入口每眼均超过 12 万亮像素。双眼回读仅随诊断启用。局域网模拟两轮均完整播到 28 秒，收到全部 8 组双眼计数。五组混合渲染探针均通过 30 项状态检查。见[定位和真机清单](PICO-STALL.md)及[桌面对照](evidence/pico-wifi/opaque-output.json)。

## 2026-12-16 · 首映房间扫描与系统失焦修复

首映取消平面和锚点请求，保留手追及独立编辑器扫描。系统窗口占焦期间仅提交双眼提示，获焦后挂载或恢复，增加起播前持续失焦退出与低负载重试。19 项定向测试通过，覆盖首映、焦点、重入、音频、计时、交互、GL 状态、房间扫描及局域网诊断。桌面 Chromium 经局域网 HTTPS 模拟两种 XR 入口和两种画质，《天宫镜水》四轮均完整播放 28 秒，WebGL 错误为零。见[回归数据](evidence/pico-wifi/focus-regression.json)和[佩戴复测清单](PICO-STALL.md)。修复后未连接 PICO，仍需确认首次 GPU 警告及真机播放情况。

## 2026-12-16 · 首映停顿诊断

在原播放流程上分别复现了系统房间扫描打断双眼回调，以及 PICO GPU 警告占据焦点后演出时钟暂停。[定位记录与复测方法](PICO-STALL.md)附[真机对照数据](evidence/pico-wifi/stage-stall.json)。诊断入口单独开启，末轮浏览器与电脑的 51 条记录逐条一致。首个 GPU 警告的触发条件与佩戴下体验仍待验证。

## 2026-12-16 · N0 开工

在 D 盘项目 1907822 的实际工作树上接续。已读 GOAL、冻结设计、三方评审及旧版设计。保存[开工摘要](evidence/n0/baseline.json)和隔离副本，工作区原先有 13 个实质改动和三个未跟踪的打包器。旧 60 个脚本与 79 个舞台用例分别运行。原版本静态构建仍为 4dgs-26761708da09。隔离副本最初缺少 probe-runs.json，补入原始夹具后 stage-jitter 原断言通过。USB 检测到 PICO B3110，正在验证实际会话能力。

### G1、G3 及共享资源验证

- 两个服务逐一通过 [510 次请求](evidence/n0/ranges.json)。覆盖实际字节、HEAD、后缀及开放区间、越界、条件读取、过期验证器、目录边界和两条站点前缀。
- [实际序列解码](evidence/n0/formats.json)覆盖 v1 到 v4。v3 十帧的每份 87,040 字节权重摘要均不同。[桌面十五个 GPU 样本](evidence/n0/variants.json)覆盖 ID01 FTC、PLY、SOG、Anchor、Chunk-4DV，每条各跳转起点、末端、中点。两种累积路径均有有效色彩与镜像像素，深度印章前后颜色字节完全相同，释放后账本归零。
- 两个独立 v3 演员同屏，分开持有展开输出及 VAO。主动拒绝跨演员槽，交替明暗绘制及单方销毁不改变其余演员像素。模拟 WebGL 上下文丢失后，代次从 2 升至 3，恢复画面与基准一致。旧 30 槽 Canary 加上独立的新检查均未报错。
- [桌面实测](evidence/n0/desktop/optics.json)每眼 8,192 个重排点，P95 0.024 ms。[PICO 浏览器](evidence/n0/pico/optics.json)每眼 6,144 个，P95 0.063 ms。按翻转面高度 −0.38 m 与独立几何投影计算的最大标定误差分别为 0.014 与 0.037 像素。镜片内被错误写入深度的像素与近景错误均为零。[桌面左眼](evidence/n0/desktop/left.png) · [桌面右眼](evidence/n0/desktop/right.png) · [设备左眼](evidence/n0/pico/left.png) · [设备右眼](evidence/n0/pico/right.png)。
- 设备测试经 ADB 连接 PICO B3110。保留[全部基础探针](evidence/n0/pico/probes.json)，包括休眠中断、零帧与成功采样。单独排除应用加载后，[最小 VR 请求](evidence/n0/pico/immersive-vr.json)和 [AR 请求](evidence/n0/pico/immersive-ar.json)均报告支持、焦点正常、可信用户激活，20 秒内未取得 XRSession。所有有结果的设备像素和计时均来自浏览器中的模拟双眼帧缓冲。

[灰盒合成帧](evidence/n0/desktop/stereo.png) · [六秒带声实录](evidence/n0/desktop/graybox.mp4) · [录制与资源测量](evidence/n0/desktop/recording.json)。录制使用既有 24 kHz 单声道开场谱，采集浏览器音频总线和 WebGL 画布，验证导出的 H.264 视频及 AAC 音轨。正式 48 kHz 双声道创作留在 N1、N2。十帧 v3 全部出现，361 次双眼绘制，160 个编码视频帧，GL 错误为零。

### N0 连续播放复核

[112 组几何与开关检查](evidence/n0/geometry.json)覆盖首尾角度、平面高度、动态 FTC 速度、重复深度、8 种开关组合及 401,923 个输入点的抽样。核心印章在顶点阶段拒绝不可能达到 0.56 的点，栅格边界收缩到理论覆盖区并保留舍入余量。

[设备逐次结果](evidence/n0/pico/live-summary.json)保留同一头显的 17 次运行与中断。实录路径中每帧向浏览器保留画布复制，开销很高。以下是去掉该复制步骤，在单个 1024 × 512 模拟帧缓冲左右等分的灰盒数据。每次预热 1.8 秒后采集约 5.2 秒。P95 按相邻主线程采样时间计算，另列浏览器 rAF 时间戳 P95。每次窗口独立，刷新档位有差异，不能据此推算单项 GPU 耗时。较短测量仅用于发现明显卡顿和状态错误。

| 路径 | 眼数 | 浏览器均值 Hz | 主线程 P95 ms | rAF P95 ms | 目标变化跟随 | 追踪 MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [Direct](evidence/n0/pico/final-mode0.json) | 2 | 70.66 | 14.4 | 14.0 | 127/127 | 97.12 |
| [Float](evidence/n0/pico/final-mode1.json) | 2 | 72.00 | 14.5 | 14.0 | 129/129 | 100.12 |
| [Float 加反射，独立重测](evidence/n0/pico/final-mode2.json) | 2 | 89.99 | 11.6 | 11.2 | 130/130 | 100.54 |
| [Float 加反射、深度](evidence/n0/pico/final-mode3.json) | 2 | 72.01 | 14.5 | 14.0 | 129/129 | 100.54 |
| [上述全开，双演员](evidence/n0/pico/final-live2.json) | 2 | 67.96 | 29.4 | 27.7 | 129/129 | 197.66 |

以上均为 WebGL2 功能探针，未取得真实沉浸帧。单帧缓冲账本只包含共享设备、演员纹理及缓冲，未计测试专用 FBO、合成器、硬件私有内存、正式舞台。PICO 的三项新光学特性继续默认关闭。

### N0 验收结论 · 2026-12-16 00:58

G1、G3、G6 自主验证通过，进入 N1。开工隔离工作树 60/60 + 79/79 实跑通过。共享底座改造后另测演员 10/10 和混合渲染 4/4，最终重跑五种演员路径与双目像素测试通过。旧测试、脚本、Canary 和既有入口按开工哈希复核。最终发行包将在 N4 再实跑 139 项。

- [逐项退出码、日志摘要及全部重测](evidence/n0/regressions.json)保留两套基线首次失败。补齐隔离副本缺少的原夹具后 stage-jitter 通过。等舞台 GPU 基线结束后原版 bench-kernel 独立实跑 74.73 秒，A/A 结果为无显著差异，另外四项注入与分辨率实验均通过。
- [旧版桌面帧时基线](evidence/n0/desktop/legacy-budget.json)覆盖 RTX 5070 Ti，四台 × 五机位 × 同步与不限速两档，1920 × 1080，每帧读回验证。原 30 槽与 V2 分开检查。未签收真实沉浸帧率。
- 重测工具在 `tools/stages/v2/`。Node 脚本 `test-codecs.cjs`、`test-mirror.mjs`、`test-optics.cjs`、`test-variants.cjs`、`record-probe.cjs`，Python 脚本 `test-range.py`、`receipt.py n0`。USB 设备用 `test-optics.cjs --pico`、`test-live.cjs --matrix` 与 `test-live.cjs`，中断项可通过 `--index=N` 单次独立重测。按环境设置 PLAYWRIGHT_MODULE 和 CHROME_EXECUTABLE。

## N1 · 声场、时钟与首映

在独立虚拟环境验证 Python 3.12、NumPy、SciPy、SoundFile、pyloudnorm 及 FFmpeg 9.1 的 Opus、AAC、H.264 编码器。版本见 `tools/stages/v2/audio-requirements.txt`。

### N1 · G4 声场与时钟

- [桌面 Chrome](evidence/n1/desktop-audio.json) 和 [PICO 浏览器](evidence/n1/pico-audio.json)均以 48 kHz 运行。以 28 秒立体声节拍信号、8 条乐句与双声道混响为夹具。AudioWorklet 在主轨总线上检测的最大起音偏差为 5.312 / 5.625 ms，输出时间戳对齐最大偏差为 0.20 / 1.60 ms。含 AAC 回退的解码峰值 12.34 MiB，释放后仅保留 225 KiB 程序噪声。未调高设备音量。这是浏览器信号测量，佩戴听感和声学延迟仍待验。
- 通过 `test-audio.cjs` 及 `--pico`、`test-transport.mjs`，覆盖真解码与缺失回退、八槽抢占、撤销过期请求、暂停恢复、预览取消、1/8 拍量化、静音、两种演员时长、慢速和重播。原有 `test-show-clock.cjs` 和 `test-intro-timeline.cjs` 通过。

### N1 · G5 首映入口与交互验收 · 2026-12-16 01:12

- [桌面前厅](evidence/n1/foyer.png)、[窄屏](evidence/n1/mobile.png)、[真实 PICO 浏览器](evidence/n1/pico-foyer.png)。`Start-Premiere.cmd`、`Start-PICO-Premiere.cmd` 使用独立页面。桌面首次点击前 WebGL 上下文为 0，模型、Three.js 与 WASM 请求为 0，进入后共享 1 个上下文。[桌面首映与切台](evidence/n1/desktop.json) 通过。
- [左右眼面板](evidence/n1/panel.png) 与 [模拟 XR 操作日志](evidence/n1/input-xr.json)。桌面模拟以 500 和 524 像素异宽双眼、无握柄空间、单扳机及左右手热切换实跑，验证真实 GL、世界平面瞄准、切台、退出与用户激活。逻辑测试另覆盖 44 条按键路径、恢复先中立、双掌 280 ms、镜片冷却、合奏双响指。抓投路由已测，实体莲灯由 N3 交付。重新验证 [旧入口 7 项](evidence/n1/legacy.jsonl)，含 14 节点、原书卡、旧控制坞与双眼 MR，全部通过。
- [带声校准实录](evidence/n1/calibration.mp4) 为 1080p，真实 ID01 与测试节拍，选 6 秒，非最终配乐。[收据](evidence/n1/recording.json) 记录显示帧时 P95 16.8 ms、三个量化回应最晚 14.74 ms、应用追踪 125.52 MiB、0 GL 错误。重测用 `tools/stages/v2/test-input.mjs`、`test-premiere.cjs`、`test-input-xr.cjs`、`record-show.cjs --calibrate`。
- [真实 PICO 会话请求](evidence/n1/premiere.json) 的同手势音频解锁和 XR 请求通过。20 秒后仍处 starting，未取得沉浸帧。按 GOAL §2 转入 N2，保留佩戴验收。

## N2 · 天宫镜水 · 2026-12-16 01:26

[带声实录 28 秒](evidence/n2/show.mp4) · [16 帧审片](evidence/n2/previews.jpg) · [近景](evidence/n2/2-22.25.png) · [水面](evidence/n2/1-14.6.png) · [逆光剪影](evidence/n2/0-16.65.png) · [升灯](evidence/n2/0-18.55.png)

- 以 120 BPM、ID01 的两段 10 秒舞步和 2 秒定格编排，开场与三幕叠合，避免重复等待。首映镜头、低位水平移动和近景弧线三套镜头完成。实看并调整星核聚散、灯笼高度与构图。实听 13–22 秒的古筝、箫和重拍段。音乐原创合成源在 `tools/stages/v2/score.py`。
- [录制时钟和资源](evidence/n2/recording.json) 覆盖 1920×1080、48 kHz 立体声。四次回应在 13、19.25、22、24.25 秒触发，画面最迟 3.84 ms。浏览器输出时钟最大偏差 0.174 ms。PCM 13.08 MiB，录制时应用追踪 130.73 MiB。[双编码母带](evidence/n2/receipt.json) 两版均约 −15.2 LUFS、真峰值 ≤ −1.28 dBTP。
- [首次编译阻塞](evidence/n2/before-warmup.json) 发生于演员出现的第 2.32 秒。调整预热后重测，[桌面](evidence/n2/desktop.json) 全片 P95 16.9 ms、最大 22.1 ms，[模拟双眼](evidence/n2/stereo.json) 全片 P95 22.5 ms、稳态 22.4 ms，期间无新着色器链接、无 GL 错误。以上为播放帧间隔，双眼受模拟会话调度影响。
- [双目逐眼差分](evidence/n2/reflection.json) 在 y = −0.38 m 检测到左右眼 1304 / 1367 个倒影变化像素，水面上方差分为零。掌上高度 0.15 m。[XR 输入](evidence/n2/input-xr.json)、[前厅切台](evidence/n2/premiere.json) 与 [旧版 6 项](evidence/n2/legacy.jsonl) 全部通过，含模拟 Direct VR、Float AR。
- 复测使用 `tools/stages/v2/` 下的 test-scores.py、test-art.cjs、test-cadence.cjs（含 --xr）、test-reflection.cjs、record-show.cjs 和 archive.py。按 GOAL §2 完成 N2 自主项，佩戴验收留在清单。进入 N3。

## N3 · 微表面、流金莲灯与流式五幕 · 2026-12-16 01:42

[构建复现与私有剧目](PIPELINE.md) · [天宫近景](evidence/n3/celestial-pavilion/close.png) · [棱镜近景](evidence/n3/prism-nova/close.png) · [天宫带声实录](evidence/n3/show.mp4)

- 两台在 RTX 5070 Ti / Blender 4.5.3 LTS 烘焙，2048² 双通道间接光与遮蔽分别 256 采样再经 OIDN。2K 反射全景从场中 1.37 米高向四周渲染，32 采样。[天宫](evidence/n3/celestial-pavilion/publish.json) 和 [棱镜](evidence/n3/prism-nova/publish.json) 分别有独立的莲座转轮和冠顶棱晶。组合材质同时保留镜面粗糙度、底色、微法线和第二 UV 遮蔽。冷上传半精度 HDR 16 MiB，双 PMREM 目标峰值合计 48 MiB，滤波后仅留 24 MiB。
- [天宫 1.21 米](evidence/n3/celestial-pavilion/pbr.json) 开关细节后 372337 像素变化，[棱镜 1.20 米](evidence/n3/prism-nova/pbr.json) 257270 像素变化。复原漂移均为零。定位 9→11→9 秒、暂停和切台解绑通过。隔离重发第一次缺父目录，已修正自动建目录。[重测保留其余 36 项记录](evidence/n3/publish-again.json)，输入已有材质下标 0/2/1 保留，遮蔽追加至 10。部署验证 344 文件通过。[演出收据](evidence/n3/recording.json) 全片无 GL 错误，时钟最大偏差 0.156 ms，应用追踪显存 157.09 MiB，含加载临时目标的保守估算 197.09 MiB。
- [流金莲灯](evidence/n3/lotus.png) · [手持特写](evidence/n3/held.png)。[桌面](evidence/n3/desktop.json)与[模拟双目单扳机](evidence/n3/relic.json)均完成抓投、一次护盾响应与两次地面碰撞。丢追安全松手，移除后 0 个额外刚体或碰撞体。[输入切换](evidence/n3/input-xr.json) 和原有 44 条输入路径通过。
- [真实 v3 转 v5](evidence/n3/pack.json) 10 帧不同权重保留，首块 7568140 字节，最大请求 8388608 字节。连续重复样本仅第 2、3 帧引用相邻权重。[异常测试](evidence/n3/negative.json) 11 项，双服务范围 510 项，[本地五条解码路径](evidence/n3/variants.json) 和 [首映实际流式跳播](evidence/n3/playback.json) 全过。
- [五幕诊断](evidence/n3/symphony.json) 使用 45 秒重复稀疏姿态和重组音轨，含前奏 51 秒，实跑 3057 帧，7 窗口、5 幕、0 时钟回退，暂停漂移 0，PCM 峰值 10.47 MiB，退出后只保留噪声。G2 自动接入机制通过。未取得真实长演员和同步录音，[足底候选](evidence/n3/candidate-contacts.json) 未经人工复核。G2 内容签收保留待验，按 GOAL 进入 N4。

## N4 · 四台上线与设备分测

四座专用模型已由 Blender/Cycles 输出，机关可随时间线暂停、倒拨和重播。64 个 1080p 取景、4 个台缘微表面开关对照和两组立体倒影通过。四套 48 kHz 分轨及场地脉冲响应已注册，独立目录重新合成共 84 文件及 catalog.json，SHA-256 全部相同。桌面镜头菜单随场景更新。

B3110 通过 ADB 仅连接独立测试标签。[平面实测](evidence/n4/pico/flat-flat.json)在单一会话中完成四台加载、点亮与换台，960 × 540，每台 3.4 秒采到 305–306 个 rAF，P95 均约 11.2 ms，音轨持续、GL 无错误。[四台画面](evidence/n4/pico/flat-grid.jpg)。[仅 VR](evidence/n4/pico/vr-premiere.json) 的请求仍在等待，[AR](evidence/n4/pico/ar-premiere.json) 返回 NotSupportedError，均为 0 个 XR 帧。

### N4 · 视听证据

[从四部成片解码的 20 个瞬间](evidence/n4/recorded.jpg)。每部都从浏览器 WebGL 画布和压缩器后的总线同步采集，导出 1920 × 1080 H.264 和 48 kHz 立体声 AAC。已回看片段和抽听各曲。下表帧时解读为从有效播放到谢幕的 P95（毫秒）。模拟双目使用软件会话调度，不能代替头显签收。应用追踪峰值来自 16 个审片位置。

| 舞台 | 录制 | 16 帧选景 | 桌面 / 模拟双目 | 录制时钟最大偏差 | 应用追踪 MiB | 台缘约 1.2 m 细节变化像素 |
| --- | --- | --- | --- | --- | --- | --- |
| 天宫镜水 | [水月引](evidence/n4/celestial-pavilion/show.mp4) | [镜头](evidence/n4/celestial-pavilion/previews.jpg) | 16.9 / 22.5 | 0.146 ms | 157.87 | [372,337](evidence/n4/celestial-pavilion/pbr.json) |
| 星穹棱镜 | [折光脉冲](evidence/n4/prism-nova/show.mp4) | [镜头](evidence/n4/prism-nova/previews.jpg) | 16.9 / 22.9 | 0.138 ms | 155.17 | [195,311](evidence/n4/prism-nova/pbr.json) |
| 深渊极光 | [洄游的光](evidence/n4/abyssal-aurora/show.mp4) | [镜头](evidence/n4/abyssal-aurora/previews.jpg) | 16.9 / 22.5 | 0.121 ms | 154.68 | [375,619](evidence/n4/abyssal-aurora/pbr.json) |
| 赛博星轨 | [子午线的钟摆](evidence/n4/cyber-observatory/show.mp4) | [镜头](evidence/n4/cyber-observatory/previews.jpg) | 16.9 / 22.4 | 0.061 ms | 155.47 | [526,291](evidence/n4/cyber-observatory/pbr.json) |

每场共创事件均排程在第 13、19.25、22、24.25 秒。浏览器录制时钟偏差来自显示时间戳与音轨的换算。逐帧观察到交互响应最迟约 12.93 ms，不代表耳机或扬声器的物理延迟。细节恢复后四台像素漂移均为零。演中没有检测到新链接或 GL 错误。

### 耐久前的两个发现

[首轮短测](evidence/n4/pilot-01.json) 结束后有 32 个未显式删除的着色器。定位到 r170 在程序第一次读取 uniform 时才提交着色器删除。未出现的预热变体没有进入该路径。ThreeStageHost 在释放材质前补齐删除后，[第二轮](evidence/n4/pilot-02.json) 716 个着色器全部释放，十类 GL 对象余额全为零。

两轮短测均在首场尚未触发所有演员排序缓冲时记录了第一次快照，导致首次与后续的严格相等断言失败。第二轮 12 个快照中，演员缓冲区从 4,615,988 增至 6,243,532 字节后保持不变，纹理不变。后续保留每场早期采样，统一在完整交互与谢幕后回到第 9 秒做同状态检查，仍要求同场景的追踪字节数与各对象计数完全相等。

[第三轮短测](evidence/n4/pilot-03.json) 四台追踪字节完全相等，退出时各类对象均清零。天宫直接进入有 103 个顶点数组，换台进入有 105 个。[第四轮](evidence/n4/pilot-04.json) 增设了按用途的计数，正好是深度印章首次覆盖的演员索引从 10 个增至 12 个。两者之差始终是 93，所有再次进入天宫的快照均为 105 个。比较标准据此分开冷入场与经历过切台的状态。12 场检查通过，启动正式耐久。首轮四台完整演出计入资源、帧时和错误观测，另从首轮结束起至少连续运行 1,800 秒。

[离线审片](REVIEW.html) 无需本地服务器，四段均测试了音视频解码、定格跳转、按台保存和 JSON 导出。[宽屏](evidence/n4/landing.png) · [窄屏](evidence/n4/phone.png) · [实测](evidence/n4/review.json)。

### 自动化与发行

新增 [10 域 25 项](evidence/n4/verification.json) 全部通过。含解码与共享、倒影、深度和 Lens、音频、三域时钟、双手和控制器、莲灯与前厅、v5 流式、四台 PBR、离线发行。桌面 [模拟输入](evidence/n4/checks/input-2/input-xr.json) 验证导出的会话报告，另有 [移动入口网络清单与发行包四台实播](evidence/n4/portable-premiere.json)。

原有 test-package-ar.py 测的是仅含经典入口的站点。首次将新增文件列入共享入口校验后该用例失败。修正为各自独立验证，正式 package 同时调用两个检查。原脚本和 test-ar-release.cjs 隔离复跑通过，另测 [38 个不完整发行输入](evidence/n4/entries.json) 均被拒绝。

### PICO · 解压后的实包

用实际 ZIP 解压出的 review.py 和 4dgs/ 提供资源，浏览器检查 X-Lumina-Stage 版本 4dgs-978ac64b1fec。页面为平面预览，960 × 540，头显无人佩戴，禁用三项新光学。仅测试程序将音频输出衰减，没有修改系统音量或系统设置。结束后撤销本轮 ADB 转发。

[初测](evidence/n4/pico/continuous-1-flat.json) 的单音源连续运行断言失败。第二次移除截图同步开销并加上可见性记录，[观察到第 20.806 秒进入后台](evidence/n4/pico/continuous-2-flat.json)。即便 [测试页拿到标准唤醒锁](evidence/n4/pico/continuous-lock-flat.json)，系统仍可隐藏页面。以上均未通过无人佩戴无中断测试，正式程序未加入唤醒锁。

[单独的前后台恢复测试](evidence/n4/pico/recovery-flat.json) 通过。单一页面四场均播到 28 秒，采到 2,346、2,343、2,308、2,345 帧。每场均一次系统隐藏，恢复时从暂停位置续播，未见额外更换音源、GL 错误或上下文丢失。全场 P95 约 11.2 ms，但最长显示间隔达到 6,001 ms。天宫恢复后的一次响指画面迟到 90.33 ms。不得据此宣称稳定 72 Hz 或跨摘戴事件延迟达标。[设备记录](evidence/n4/pico/recovery-device.json) 记载电量从 55% 降到 53%，电池温度读数从 28.0 到 30.0 °C。

## N4 · 最终归档 · 2026-12-16 02:36

[交付页](DELIVERY.md) · [工程收据](evidence/n4/delivery.json) · [长测原始数据](evidence/n4/endurance.json) · [全部旧测试](evidence/n4/regressions.json)

修正校验入口后新开整轮 60 项全部通过，另有 79 项整轮全过。初测失败与独立复测均保留。106 份冻结源与 5 个固定入口或 Canary 哈希一致。实包两次验证均得到相同 SHA-256，包和校验文件位于 dist。

桌面压力页单上下文连续完整播放 60 场，59 次换台，115,229 帧，3,956 次 GL 检查，0 错误、0 上下文丢失。含首轮总时长 1,952.603 秒，首轮后 1,826.015 秒。每台 15 场，排序与深度印章缓存预热后，所有同场景 checkpoint 的 10 类 GL 数量、GPU、PCM 一致。共创建 3,476 个着色器和 1,738 个程序，退出后十类余额均为零。音轨、短音和房间响应均释放，保留前厅音频上下文中的 230,400 字节噪声样本。显式回收后的 JS 堆同场首尾差为 1.02–3.74 MiB，包含压测脚本持续累积的帧时数组。应用账本以外的驱动和系统资源无法由此排除。

N0–N4 自主交付完成。仍需佩戴签收 PICO 沉浸表现，以及在真实长演员和音乐到位后签收五幕演出。

## 2026-12-16 · PICO 无线首映入场与重进

08:56 的设备日志中两次会话都已建立。首场在演出启动前后退出，第二场在启动后约 3 秒发生浏览器渲染进程 SIGTRAP。原生栈无法单独确定触发条件。原版复测中，头显在等待素材时看不到网页的状态提示，首轮约 11 秒才开始走演出时钟。

首映现在将配乐、搭台和舞者准备进度绘制到双眼。取得会话后用独立任务调度分段复制和上传，避免每个分块都等暂停的浏览器窗口刷新。演员下载与舞台准备重叠，GPU 上传保持串行。退出时先取消加载和工作线程，再释放渲染器与上下文。以沉浸层可见性判断播放，过滤失效的负时间戳与前一会话的迟到事件。

在 B3110 上从 HTTPS 局域网根地址复测《天宫镜水》，内容通过 Wi-Fi 获取，无反向端口转发。使用 ADB 驱动浏览器和唤醒屏幕，未模拟 XR 会话或位姿。测试时降低了页面内音频输出，未改系统音量。详见[两种会话和中断重进记录](evidence/pico-wifi/startup.json)。无人佩戴时有可见性中断，完整采样保留这些空档。回调频率不代表合成器实际显示帧率。仍需佩戴验证视觉、听感、交互和长时间稳定性。

桌面新增 `node tools/stages/v2/test-reentry.cjs`，检查慢加载时双眼像素、取消顺序、隐藏的浏览器平面、旧会话事件与异常时间戳。另已运行调度、XR 退出、时钟、计量、输入、反射、舞台切换、桌面首映和莲灯测试。无线修复部署在项目工作树，未覆盖 N4 的历史 ZIP。
