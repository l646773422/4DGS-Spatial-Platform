# LUMINA 2.0 · 交付与验收

2026-12-16 · 版本 `4dgs-978ac64b1fec` · N0 至 N4 可自主实施项已完成。PICO 佩戴下的帧率、真实透视、交互与听感仍待签收。

## 从这里开始

1. **先看成片**。双击 [REVIEW.html](REVIEW.html)，在四场 1080p 实录中选片，跳到对应小节，逐场记下意见后点「导出四台记录」。[四场画面速览](evidence/n4/recorded.jpg)
2. **进场体验**。解压 [便携包，245.54 MiB](../../dist/LUMINA-2.0-Premiere-4dgs-978ac64b1fec-b7777bc9.zip)，桌面双击 `Start-Premiere.cmd`。先看天宫，在第 3 秒前点星核，第 12–16 秒点花瓣，18 秒后用响指或挥手合奏。包内有四场短篇，浏览器可离线使用。本机需要 Python 3.10+ 和硬件加速浏览器。[快速上手](QUICK-START.md)
3. **PICO 无线体验**。在这台电脑的项目根目录双击 [Start-PICO-WiFi.cmd](../../Start-PICO-WiFi.cmd)。电脑和头显连接同一 Wi-Fi，在 PICO 浏览器打开窗口显示的 HTTPS 地址，当前为 [https://192.168.0.100/](https://192.168.0.100/)。看到「头显就绪」后点「步入星穹剧场」并按系统提示确认。可把根地址加入书签。切换真实透视请使用支持 MR 的会话。
4. **环境和备选入口**。无线预览使用本机已有的局域网证书和只读服务，电脑需保持开机。新电脑或 IP 变化时请检查证书是否覆盖当前 IP，出现证书警告先核实信任。便携 ZIP 不含本机私钥，包内 `Start-PICO-Premiere.cmd` 保留 USB 调试模式。结束后点「保存本场实测」。[逐项清单](MANUAL-ACCEPTANCE-V2.md)

| 场次 | 音乐 | 实录 | 选景 | 近景 |
| --- | --- | --- | --- | --- |
| 天宫镜水 | 水月引 · 古筝与箫 | [播放](evidence/n4/celestial-pavilion/show.mp4) | [三机位](evidence/n4/celestial-pavilion/previews.jpg) | [玉石与錾金](evidence/n4/celestial-pavilion/close.png) |
| 星穹棱镜 | 折光脉冲 · 合成器与低音鼓 | [播放](evidence/n4/prism-nova/show.mp4) | [三机位](evidence/n4/prism-nova/previews.jpg) | [黑曜石](evidence/n4/prism-nova/close.png) |
| 深渊极光 | 洄游的光 · 鲸鸣与玻璃泛音 | [播放](evidence/n4/abyssal-aurora/show.mp4) | [三机位](evidence/n4/abyssal-aurora/previews.jpg) | [玄武岩](evidence/n4/abyssal-aurora/close.png) |
| 赛博星轨 | 子午线的钟摆 · 拨弦键盘与铜钟 | [播放](evidence/n4/cyber-observatory/show.mp4) | [三机位](evidence/n4/cyber-observatory/previews.jpg) | [铜质台缘](evidence/n4/cyber-observatory/close.png) |

## 工程结果

| 项目 | 结果 | 依据 |
| --- | --- | --- |
| 兼容性 | 旧版 60/60，舞台 79/79。修正打包校验后，旧版整轮重跑通过 | [逐项日志摘要](evidence/n4/regressions.json) |
| 首映专项 | 10 域共 25 项通过，另拒绝 38 种无效发行输入 | [专项](evidence/n4/verification.json) · [异常输入](evidence/n4/entries.json) |
| 桌面耐久 | 单一页面 32 分 32.6 秒，含预热四场，额外计时 30 分 26 秒。共 60 场、59 次换台、115,229 帧，未崩溃、未丢上下文。3,956 次 GL 采样无错误 | [汇总](evidence/n4/delivery.json) · [逐场](evidence/n4/endurance.json) |
| 资源 | 应用追踪 GPU 峰值 157.47 MiB，含加载临时资源估算 197.47 MiB。PCM 峰值 13.19 MiB。同一舞台多轮稳定，退出后 10 类 GL 对象清零 | [资源账本](evidence/n4/delivery.json) |
| 离线发行 | 417 个 ZIP 条目。中文空格路径解压、启动器、双入口、本地请求与四台实播均通过。模拟普通手机的 35 个首屏请求中无 Three.js、舞台和配乐 | [包](evidence/n4/portable-bundle.json) · [首映](evidence/n4/portable-premiere.json) · [经典](evidence/n4/portable-launcher.json) |

桌面耐久在 Chrome 159、1920 × 1080 HDR 下执行，与部分兼容性测试同时运行。点击到开始采样 5.64 秒。全程已渲染帧与演中稳态 P95 均约 16.8 ms。包含消隐、加载、重建的完整换台耗时中位数 3.648 秒，最长 4.224 秒，最长渲染间隔 1.133 秒。稳态两次间隔超过 50 ms，最大 116.7 ms。未将这些差值换算成 PICO 帧率。

## 仍需佩戴或原始素材

- **PICO**。B3110 平面浏览器完成四场实包[后台恢复测试](evidence/n4/pico/recovery-flat.json)。无人佩戴时系统会隐藏页面，连续播放未通过，最长间隔 6 秒，恢复后一次响指画面晚约 90 ms。VR 请求等待、AR 请求返回 NotSupportedError，实际沉浸帧数为零。未签收 72 Hz、立体舒适度、透视和触觉。新增光学项在头显默认关闭，按清单逐项启用。
- **五幕长演出**。当前正式演出采用 ID01 的 10 秒演员素材与 28 秒三幕编排。45–90 秒真实同步演员和对应录音未提供。五幕自动衔接、音轨分窗、流式读数及定位已通过[诊断夹具](evidence/n4/checks/stream-3/symphony.json)，真实长篇内容另验。

[构建与复测](PIPELINE.md) · [进度与问题修复](PROGRESS.md) · [已知限制](RISKS.md) · [SHA-256 文件](../../dist/LUMINA-2.0-Premiere-4dgs-978ac64b1fec-b7777bc9.zip.sha256)

`8933d9b23ee63f9b948367b53ce8ce64b4f29f784d97afdeb8a690767d47df6e`
