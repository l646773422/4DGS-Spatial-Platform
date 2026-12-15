# M4 第二套 · 深渊极光圣殿

桌面 /ar/xr/studio.html?stage=abyssal-aurora ，头显 /ar/xr/?stage=abyssal-aurora&showcase=1&content=id01 。PICO 真机、高刷显示和人工视觉待验收。

[五机位实录](evidence/abyssal-aurora/tour.mp4) · [重构与镜片](evidence/abyssal-aurora/switch.mp4) · [Blender 工程](../../tools/stages/sources/abyssal-aurora/abyssal-aurora.blend) · [生成脚本](../../tools/stages/build_abyssal_aurora.py)

![九机位](evidence/abyssal-aurora/montage.jpg)

[正面](evidence/abyssal-aurora/cam-1.jpg) · [侧面](evidence/abyssal-aurora/cam-2.jpg) · [低位](evidence/abyssal-aurora/cam-3.jpg) · [近景](evidence/abyssal-aurora/cam-4.jpg) · [后方](evidence/abyssal-aurora/cam-5.jpg) · [看台](evidence/abyssal-aurora/balcony.jpg) · [俯视](evidence/abyssal-aurora/overhead.jpg) · [反向](evidence/abyssal-aurora/reverse.jpg) · [边缘](evidence/abyssal-aurora/edge.jpg)

## 构图和制作

舞者站在直径 4.92 米的黑曜石十二边形台上，脚下是暗铜星图与矿脉。两侧断拱向外翻，在舞者后方 7.15 米处开出通往祭坛的空间。环绕的悬空石阶与下沉石阵一直深入脚下十余米。建筑含立柱共 31,230 三角形，Cycles 2048²、16 采样，独立蓝绿色环境与两路烘焙光照加遮蔽。[渲染检查图](evidence/abyssal-aurora/inspection-1.jpg)。运行用模型和 HDR 共 5,298,946 B。

[第一轮](evidence/abyssal-aurora/first.jpg)看台被前方柱饰遮挡，面部靠近亮边，地板反光太强。[第二轮](evidence/abyssal-aurora/second.jpg)向内收看台，压低石面正视反射与矿脉对比，缩窄星图高光，主机位降低仰角。最后错开低机位和特写与光轴的交点，眼睛落在柱光的暗部，发丝与肩线有亮边。演员样本头顶有孤点，保留原始数据。

- [16 座巨柱](evidence/abyssal-aurora/stones.json)分四组错相悬浮，铜铭与柱身共八次绘制，绕中央光轴至少留出 0.243 弧度的半角。降低运动时静止。
- [光柱](evidence/abyssal-aurora/light.json)以视线在柱体内的有效长度积分。进入柱心时做近眼衰减。22 张独立检查帧覆盖遮挡、双眼视差、冻结和透明度。高档四次绘制、424 三角形和 832 点，轻量档移除深渊雾，三次绘制、232 三角形和 304 点。
- [极光幕](evidence/abyssal-aurora/sky.json)使用立体曲面，高档 3,960 三角形，低档 2,592。三次绘制，13 个视角与路径，含双眼、舞台移动、暂停、低运动和资源释放断言。
- [15 种开场组合](evidence/abyssal-aurora/matrix.json)、[七段重构抽样与反转](evidence/abyssal-aurora/wave.json)通过。模拟异宽双目 [Direct](evidence/abyssal-aurora/abyssal-aurora-direct-vr.json) 与 [Float](evidence/abyssal-aurora/abyssal-aurora-float-vr.json) 均为 26 次绘制、34,278 三角形每眼，含控制条。VR 两眼完整不透明，MR 透明区均约 94.3%。重入和关闭通过。
- [运镜抽帧](evidence/abyssal-aurora/tour.jpg)覆盖五机位和自由移动。[切换抽帧](evidence/abyssal-aurora/switch.jpg)可见退场、恢复和镜片内部透视。[封装检查](evidence/abyssal-aurora/streams.json)显示两段 1080p H.264 带 AAC，时长分别为 13.80、10.37 秒。实拍样本十帧循环，现场演出需要另配完整长片。

## 性能

桌面 Chrome RTX 5070 Ti，Anchor v3、1920×1080、高档 Float，26 次绘制、35,614 三角形，舞台分配 18,563,546 B。模拟 XR 含控制面板 19,486,042 B，不含演员与交换链。工程检查通过。常规桌面 60 Hz 不能证明达到 72 Hz 目标。

| 机位 | 常规 Hz | P50 / P95 / P99 毫秒 | 不限速每秒回调 | P50 / P95 / P99 毫秒 |
| --- | ---: | --- | ---: | --- |
| 1 | 60.0 | 16.7 / 18.1 / 18.5 | 875.9 | 1.1 / 1.4 / 1.6 |
| 2 | 60.0 | 16.7 / 18.1 / 18.4 | 884.4 | 1.1 / 1.4 / 1.5 |
| 3 | 60.0 | 16.6 / 18.1 / 18.4 | 923.1 | 1.1 / 1.3 / 1.5 |
| 4 | 60.0 | 16.7 / 18.2 / 18.7 | 786.6 | 1.3 / 1.5 / 1.6 |
| 5 | 60.0 | 16.7 / 18.2 / 18.5 | 919.3 | 1.1 / 1.3 / 1.5 |

每机位至少 360 帧且至少 2.5 秒，逐帧等待一个像素回读。见[常规回调](evidence/abyssal-aurora/vsync.json)与[离屏吞吐](evidence/abyssal-aurora/uncapped.json)。复测执行 python tools/stages/verify-set.py abyssal-aurora ，先按[工具链说明](../../tools/stages/README.md)配置浏览器与本地序列。
