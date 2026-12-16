# PICO 首映停顿定位记录

## 2026-12-16 · 音频在播，MR 只有透视，VR 全黑

**修复后用户已确认 PICO 恢复播放。** 原先两个入口都没有画面。该次没有收到新日志，检查时 443 诊断服务已停止。旧 B3110 记录里的浏览器内核版本为 Chromium 138.0.7204.55。以下是源码证据及桌面对照。

### 为什么进度和 GL 错误计数看起来正常

[XRWebGLLayer 创建 opaque 帧缓冲](https://github.com/chromium/chromium/blob/138.0.7204.55/third_party/blink/renderer/modules/xr/xr_webgl_layer.cc#L122)，颜色附件由浏览器管理。应用在原生 HUD 和 Three 舞台两处显式调用了 `drawBuffers([COLOR_ATTACHMENT0])`。[WebGL2 调用路径](https://github.com/chromium/chromium/blob/138.0.7204.55/third_party/blink/renderer/modules/webgl/webgl2_rendering_context_base.cc#L3189-L3203)会进入 [Blink 的附件过滤](https://github.com/chromium/chromium/blob/138.0.7204.55/third_party/blink/renderer/modules/webgl/webgl_framebuffer.cc#L424-L457)。过滤使用 [WebGL 维护的附件表](https://github.com/chromium/chromium/blob/138.0.7204.55/third_party/blink/renderer/modules/webgl/webgl_framebuffer.cc#L309-L313)，查不到该附件时向驱动传入 `NONE`。此时绘制计数可以增加，颜色写入却被关闭。普通纹理 FBO 在该表中有附件，上一轮模拟漏掉了这个差异。

会话宿主现在标记浏览器提供的帧缓冲，原生渲染和 Three 都保留它的颜色路由。应用自建的计算、反射和桌面目标继续设置自己的输出。调试模式在独立目标上构造错误状态，仍对真实 XR 绑定执行 30 项检查。

### 同一过滤规则下的对照

`tools/stages/v2/test-premiere-opaque.cjs` 使用真实 WebGL2，模拟上述 Chromium 对外部目标的过滤。在约 8 秒处统计双眼的亮像素，阈值与原始计数见[对照及局域网回传数据](evidence/pico-wifi/opaque-output.json)。

| 模拟入口 | 修复前左 / 右 | 修复后左 / 右 | 对 XR 调用 drawBuffers 的次数 | 前后 GL 错误 |
| --- | ---: | ---: | ---: | ---: |
| 步入 | 0 / 0 | 126,949 / 132,739 | 301 → 0 | 0 / 0 |
| 仅 VR | 0 / 0 | 126,899 / 132,665 | 311 → 0 | 0 / 0 |

另经局域网 HTTPS 连续播放两次，均到 28 秒。两轮标有 `desktop-mock`，均收到四个阶段的 `eye-output`。本次用户确认未附分入口的头显采样，表中数据仅来自桌面模拟。

### 佩戴复测

- [ ] 用 PICO 浏览器新开[局域网诊断入口](https://192.168.0.100/?trace=lan)，分别进入「步入星穹剧场」和「仅 VR」，观察入场面板、月亮与舞者。
- [ ] 按 `run` 区分两场。启用诊断时，入场及约 1、7、18 秒会在 XR 回调内异步读取应用图层每眼中央 16 × 16 区域。仅记录 RGB 任一通道大于 8 和 Alpha 大于 8 的像素数量，不保存图像。普通入口不读取。若仅中央区域为零，需同时核对视线、场景内容及设备读回能力。若两眼有颜色但佩戴仍不可见，进一步核查头显合成。

## 2026-12-16 · 房间扫描及失焦修复与复测

**桌面模拟双目通过。** 下文的 B3110 数据用于定位修复前的两条中断路径。首次触发系统 GPU 警告的条件仍未查明。

1. 首映从观众位置和 `local-floor` 放置舞台。两个入口仅申请可选手追，均不请求平面检测、锚点、房间扫描，也不读 `detectedPlanes`。独立的房间编辑模式仍保留扫描。
2. 首映按 [WebXR 会话可见性](https://www.w3.org/TR/webxr/) 判断焦点。连续获得约 180 ms 的可见跟踪帧后再挂载或恢复。系统窗口占据焦点时，暂停演出与交互，仅绘制双眼提示。返回后恢复原进度，手动暂停仍然有效。起播前若持续收到失焦帧约 12 秒，退出本次入场，提供原模式的「低负载重试」。已起播的演出不自动退出，息屏或失去帧回调的时间不计入连续失焦。
3. 加载时避免反复绘制已预热但还在等待演员的舞台。运行时若给出视口缩放建议，两眼采用同一比例。默认 XR 图层倍率仍为 0.85，低负载模式从 0.60 开始，申请的像素数约为默认的一半。舞者数据精度不变。

在同一 Wi-Fi 下，用头显浏览器打开[低负载首映](https://192.168.0.100/ar/xr/premiere.html?profile=v2&xrQuality=light&trace=lan)或[默认画质首映](https://192.168.0.100/ar/xr/premiere.html?profile=v2&trace=lan)。两个链接均启用同源诊断回传，电脑端服务需带 `--trace`。若头显已有系统警告，先在头显中处理。

| 《天宫镜水》ID01 · 桌面模拟 | 首个播放双眼帧距首个 XR 帧 | 结束时间 | WebGL 错误 |
| --- | ---: | ---: | ---: |
| 步入 · 默认 | 2.501 s | 28 s | 0 |
| 仅 VR · 默认 | 1.768 s | 28 s | 0 |
| 步入 · 低负载 | 2.560 s | 28 s | 0 |
| 仅 VR · 低负载 | 1.819 s | 28 s | 0 |

[回归数据](evidence/pico-wifi/focus-regression.json)来自桌面 Chromium、真实 WebGL2 和模拟 WebXR。四轮均走局域网 HTTPS，未跳播，舞者片段推进至 10 秒，退出后资源释放检查通过。另用 `tools/stages/v2/test-premiere-focus.cjs` 模拟系统持续占焦、短暂可见、超时重试、播放中断和恢复。桌面数据不能用于签收头显刷新率。

### PICO 佩戴复测清单

- [ ] 从没有系统警告的状态进入「步入」，确认未触发房间扫描，舞者、演出和配乐推进至结尾。重复测试「仅 VR」。
- [ ] 播放中打开再关闭系统面板，确认声音与画面从同一位置继续。手动暂停后重复，确认仍暂停。
- [ ] 对照低负载与默认画质，检查 `focus-ready`、`focus-lost`、`focus-timeout` 以及 `score` 和 `actor`。若平台支持 GPU 计时，`gpu-peak-ms` 的 `render` 值表示本采样段内的 GPU 耗时峰值。再次出现系统警告时记录首次出现前的时序与系统焦点，单凭页面失焦无法归因。

## 修复前的真机定位基线

2026-12-16，在 B3110 上以 `38e5234` 的播放流程复现。使用局域网 HTTPS 和《天宫镜水》ID01，无人佩戴。通过 ADB 驱动原生浏览器、读取系统事件和唤醒屏幕，调低测试页的音频输出。未模拟位姿、授予权限或改动系统设置。采样结束后由测试程序结束会话。

定位提交 `e09d415` 只保留了诊断代码。当时试验过的前厅预加载、连接复用、分辨率变化和会话参数调整均未进入默认播放流程。下列基线试验中，删减会话特性和清屏对照只发生在独立的测试页面里。

## 为什么画面停在「搭建舞台」

[实测摘要](evidence/pico-wifi/stage-stall.json) 的 `original-ar-diag` 对应「步入星穹剧场」。以头显端点击时刻为零点，浏览器和系统事件均用头显时间对齐。

| 点击后 | 观测 |
| --- | --- |
| 2.240 s | 开始取模型和环境图 |
| 3.566 s | 进入解码 |
| 4.098 s | PICO 开始房间扫描，10 ms 后记录到系统扫描活动启动 |
| 4.764 s | XR 变为 `hidden`，最后的双眼帧为第 298 帧 |
| 4.933 s | 舞台完成加载 |
| 7.022 s | 舞者准备完成 |
| 8–20 s | 浏览器计时器继续运行，XR 回调没有恢复，HUD 仍为 1，着色器未完成首帧预热 |

`arrival.js` 用 HUD 步骤 1 显示「搭建舞台」。`webxr-host.js` 依赖 XR 回调推进画面。回调中断时，异步加载仍能完成，用户看到的字样停留在上一帧。这条复现链路里没有证据显示模型解码或网络卡死。

| 同一入口，保留手追和 local-floor | 启动房间扫描 | 观察结束时的双眼帧数 | 资源就绪后 |
| --- | --- | --- | --- |
| 原始 plane-detection 和 anchors | 是 | 298 | hidden |
| 仅去掉 anchors | 是 | 297 | hidden |
| 仅去掉 plane-detection | 否 | 1,122 | visible-blurred，时钟仍未持续前进 |

在本机当时的房间配置下，首映请求的可选平面检测会触发系统扫描。去掉它消除了这次扫描中断，但不能单独保证起播。各轮采样时长不同，帧数仅用于判断回调有无继续。

## 为什么「仅 VR」也会停住

1. `original-vr-diag` 中，舞台和舞者分别于 7.645 s 和 10.229 s 就绪，`warmed` 和 `primed` 均变为真。22 秒内应用完成 1,571 次双眼渲染调用，采样到的演出时间始终为零。关闭诊断的对照轮也复现了失焦。
2. `vr-warning-control` 中，Android 的前台活动是浏览器 XR 页面，但输入焦点属于 PICO 系统的 `gpu_warning` 模态窗口。36.305 秒里记录 2,770 次双眼渲染调用，时钟仍为零。系统返回键没有解除此窗口。此前一次试验里，系统记录了 `MixedSpaceF2Policy` 的 `low_fps` 提示，随后浏览器失焦，演出停在 1.89 s。
3. `vr-clear-only` 未挂载舞台和舞者，只清空 XR 帧缓冲。`vr-no-hands` 又移除了可选手追。两轮都在已存在的系统警告下复现 `visible-blurred`。这说明警告存在期间，停顿不依赖舞台绘制。尚未查明最初触发 GPU 警告的具体负载或系统条件。
4. `ar/xr/objects/stage/director.js` 的 `active` 排除了 `visible-blurred`。`ar/xr/premiere/transport.js` 只在 XR 会话可见且满足播放条件时推进时钟。普通网页的 `document.hasFocus()` 在本次失焦时仍为真。桌面模拟验证了 XR 恢复 `visible` 后时钟会重新推进。

应用回调、双眼绘制计数、合成器实际显示和播放时间是四种不同的观测。头显外部帧缓冲对已知测试色块也返回全零，因此没有用回读值判断黑屏。无人佩戴时出现过休眠和唤醒。用户当时的会话未安装这组诊断，无法将以上每个事件追溯到那次操作。

## 复测和取证

- 电脑端用 `Start-PICO-WiFi.cmd --trace` 或 `python tools/stages/premiere_lan.py --trace` 启动。若已有未启用诊断的实例，先关闭该实例。带 `--trace` 的服务启动时会打印记录路径。
- 同一 Wi-Fi 下打开 [局域网诊断入口](https://192.168.0.100/?trace=lan)，选台后按平时的方式点一次入口。无需 USB。浏览器分批向同源电脑发送时序，电脑记录到 `test-results/lumina-v2/pico/wifi-trace.jsonl`，2 MiB 轮转并保留一份备份。字段限于事件类型、时钟、状态和计数，不收集画面、空间坐标、输入轨迹、网址或音频。按 `run` 分组、`seq` 去重排序。网络突然断开时，电脑可能缺少末尾事件。
- `?trace=1` 仅存浏览器。退出后点「保存本场实测」。重载后也可以从 `premiere.trace.previous` 读取上一次的记录。保留开头 40 条和最新 110 条，长场次中间会截断。普通入口不会启用记录。
- 浏览器只能报告 `hidden` 或 `visible-blurred`，无法读取系统弹窗名称。已有 ADB 连接时，可另外运行 `python tools/stages/v2/watch-premiere.py --seconds 60`。它只读系统焦点及选定事件，在同目录输出 `focus-*.jsonl`。用 `at` 对齐两份日志。头显息屏会影响观察，勿用无人佩戴的数据签收体验。
- 验收先检查 `score`、`actor` 和 `playing`，再看 `stereo`、`gate`、`hud`、`sinceFrame` 和加载阶段。若要定位 GPU 警告的首次触发，需要从无系统弹窗、已佩戴且 XR 已获焦的状态开始采样，并比较出现警告前的负载。
