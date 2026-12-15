# M4 第三套 · 赛博星轨天文台

桌面 /ar/xr/studio.html?stage=cyber-observatory ，头显 /ar/xr/?stage=cyber-observatory&showcase=1&content=id01 。PICO、桌面高刷和人工视觉待验收。

[五机位运镜](evidence/cyber-observatory/tour.mp4) · [空间重构与镜片](evidence/cyber-observatory/switch.mp4) · [Blender 工程](../../tools/stages/sources/cyber-observatory/cyber-observatory.blend) · [生成脚本](../../tools/stages/build_cyber_observatory.py)

![九机位](evidence/cyber-observatory/montage.jpg)

[正面](evidence/cyber-observatory/cam-1.jpg) · [侧面](evidence/cyber-observatory/cam-2.jpg) · [低位](evidence/cyber-observatory/cam-3.jpg) · [近景](evidence/cyber-observatory/cam-4.jpg) · [后方](evidence/cyber-observatory/cam-5.jpg) · [看台](evidence/cyber-observatory/balcony.jpg) · [俯视](evidence/cyber-observatory/overhead.jpg) · [反向](evidence/cyber-observatory/reverse.jpg) · [边缘](evidence/cyber-observatory/edge.jpg)

## 结构、灯光与返修

主台是一座天文仪。星图在水晶下层缓慢旋转，随视点产生折射位移。上表面静止，720 道细分刻线、每 15 度一组数字和扫秒指针作为运动参照。下方是六组带驱动马达的悬架，外侧三条浑天仪金属环互相斜交。钛银、藏青、陶瓷白、铜与焦橙分区。独立 HDR、Cycles CPU 2048²、16 采样。建筑 44,112 三角形，模型与环境共 2,022,543 B。[烘焙视角](evidence/cyber-observatory/inspection-1.jpg)。

[第一轮](evidence/cyber-observatory/first.jpg)游标远看像悬空，近看支腿已经接入副轨，副轨与主梁之间仍有间隙。换成铜法兰并加宽支腿后重烘焙。电梯移向右侧，调高上站，行星左移并缩小半径，减少相切和遮挡。[第二轮](evidence/cyber-observatory/second.jpg)主视角星体过于靠边，低角度手臂接近明亮的月牙。重新校准主机位、低机位、看台与舞台边缘视角。任意自由移动时有真实遮挡。演员头顶的离散点沿用原始数据。

- [机械游标](evidence/cyber-observatory/carriage.jpg)和[刻度](evidence/cyber-observatory/vernier.jpg)随半径 6.9、8.6、10.3 米的三层环差速转动，内外游标另有步进与停歇。生产模型[几何校验](evidence/cyber-observatory/rings.json)显示最小径向嵌合 20.28 毫米，轴向 17.75 毫米。8 次绘制、23,880 三角形，已计入建筑。
- [行星](evidence/cyber-observatory/planet.jpg)在两眼各自的射线上求交。两组航线在 18、39 米半径处反向运动。独立[天空检查](evidence/cyber-observatory/sky.json)中，64 毫米眼间距下星体边缘视差约 1.54 像素，横移半米约 13.51 像素。高档 4,108 三角形，轻量档 2,060，共四次绘制。
- [量子电梯](evidence/cyber-observatory/lift.jpg)位于右后方，[升降舱](evidence/cyber-observatory/cab.jpg)行程 10.17 米。三次绘制、3,180 三角形和 525 点，轻量档 199 点。独立[生产着色器测试](evidence/cyber-observatory/lift.json)覆盖停靠间隙、冻结、隐藏、深度、叠加透明度和双眼视差。
- [15 种片头](evidence/cyber-observatory/matrix.json)、[六区重构](evidence/cyber-observatory/wave.json)通过。模拟 [Direct](evidence/cyber-observatory/cyber-observatory-direct-vr.json) 与 [Float](evidence/cyber-observatory/cyber-observatory-float-vr.json) 每眼均为 25 次绘制、49,576 三角形。VR 完整覆盖，撤场后 MR 双目约 94.3% 像素透明。重入和关闭检查通过。

[实录抽帧](evidence/cyber-observatory/tour.jpg)中，游标与主梁连续，演员的脸与极亮的行星边缘分开。[空间切换抽帧](evidence/cyber-observatory/switch.jpg)中，电梯、星球与巨环分时出现，MR 稳态仅保留房间和演员。两段[编码记录](evidence/cyber-observatory/streams.json)为 1080p H.264 加 AAC，分别长 13.87 和 10.20 秒。

## 性能

桌面 Chrome RTX 5070 Ti，Anchor v3，1920×1080，高档 Float。24 次绘制、51,400 三角形，舞台分配账本 18,989,400 B，模拟双目含控制条 19,911,896 B。原生演员和交换链另计。常规显示 60 Hz，未达到 72 Hz 目标。

| 机位 | 常规 Hz | P50 / P95 / P99 毫秒 | 不限速每秒回调 | P50 / P95 / P99 毫秒 |
| --- | ---: | --- | ---: | --- |
| 1 | 60.0 | 16.7 / 18.2 / 18.7 | 880.6 | 1.1 / 1.4 / 1.6 |
| 2 | 60.0 | 16.8 / 18.1 / 18.6 | 873.4 | 1.1 / 1.4 / 1.6 |
| 3 | 60.0 | 16.8 / 18.2 / 18.7 | 930.8 | 1.1 / 1.3 / 1.4 |
| 4 | 60.0 | 16.8 / 18.2 / 18.8 | 783.5 | 1.3 / 1.5 / 1.7 |
| 5 | 60.0 | 16.8 / 18.2 / 18.6 | 941.2 | 1.1 / 1.3 / 1.4 |

每机位至少 360 帧且至少 2.5 秒，逐帧等待一个像素回读。见[常规回调](evidence/cyber-observatory/vsync.json)与[离屏吞吐](evidence/cyber-observatory/uncapped.json)。复测执行 python tools/stages/verify-set.py cyber-observatory ，先按[工具链说明](../../tools/stages/README.md)配置浏览器与本地序列。
