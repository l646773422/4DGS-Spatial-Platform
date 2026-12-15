# M4 第一套 · 天宫镜水 · 流金浮台

工程集成与桌面回归通过。高刷显示、PICO 真机和人工视觉待验收。桌面 /ar/xr/studio.html?stage=celestial-pavilion ，头显 /ar/xr/?stage=celestial-pavilion&showcase=1&content=id01 。

[五机位运镜](evidence/celestial-pavilion/tour.mp4) · [空间切换](evidence/celestial-pavilion/switch.mp4) · [Blender 工程](../../tools/stages/sources/celestial-pavilion/celestial-pavilion.blend) · [生成脚本](../../tools/stages/build_celestial_pavilion.py)

![最终多角度检查](evidence/celestial-pavilion/montage.jpg)

[正面](evidence/celestial-pavilion/cam-1.jpg) · [侧面](evidence/celestial-pavilion/cam-2.jpg) · [低位](evidence/celestial-pavilion/cam-3.jpg) · [近景](evidence/celestial-pavilion/cam-4.jpg) · [后方](evidence/celestial-pavilion/cam-5.jpg) · [看台](evidence/celestial-pavilion/balcony.jpg) · [俯视](evidence/celestial-pavilion/overhead.jpg) · [反向](evidence/celestial-pavilion/reverse.jpg) · [边缘](evidence/celestial-pavilion/edge.jpg)

## 造景与画面复查

六座独柱亭位于半径 7.4 米的圆周。四坡顶分段抬起，檐角悬铃。双月桥、20 块汀步、玉台浮雕和莲瓣描金使用独立几何。专属夜间 HDR，Cycles 2048² 双通道光照加遮蔽，16 采样。[烘焙视角](evidence/celestial-pavilion/inspection-1.jpg)。附加的玉台纹理、宫灯、天空和水面在浏览器中完成。最终建筑 43,872 三角形，模型与环境共 4,536,697 B。

[第一轮](evidence/celestial-pavilion/first.jpg)发现看台被屋顶挡住、灯柱重合、月面切边、石阶相交、反射采样触发梯度警告。[第二轮](evidence/celestial-pavilion/second.jpg)调整汀步间距、玉石亮度、底座与看台，并指定纹理细节等级。后续移动灯位和月心、重画山脊，缩减飞檐内侧面，调整低机位与特写，修正踏石反射轴向。灯在运动视角可能短时经过月面，静态主机位已错开。头顶离散粒子沿用演员样本。

- [天空的月光与雾](evidence/celestial-pavilion/sky.json)基于 38、24、14 米三层不同视差的山脊和近景雾。暗面留给演员。天色与水面共享采样。
- [镜水](evidence/celestial-pavilion/water.json)使用几何边界和解析投影。实测 20 处踏石中心对齐误差不超过 0.114 毫米。两次提交，高档 528 三角形，轻量档 264，后者略去远桥和踏石的投影。无第二次整场渲染。
- [宫灯](evidence/celestial-pavilion/lamps.json)包含框架、玻璃、灯芯和流苏。八盏共用灯位和时钟，低运动可停。GPU 实例化流金花瓣。四次提交，高档 7,952 三角形，轻量档 7,568。
- [15 组合](evidence/celestial-pavilion/matrix.json)与[重构波](evidence/celestial-pavilion/wave.json)通过。模拟 [Direct](evidence/celestial-pavilion/celestial-pavilion-direct-vr.json) 和 [Float](evidence/celestial-pavilion/celestial-pavilion-float-vr.json) 的每眼均为 53,988 三角形、27 次绘制，含空间控制条。VR 两眼完整不透明，MR 两眼透明区约 94.3%。退场释放检查通过。

## 性能

桌面真实 Anchor v3，Chrome RTX 5070 Ti，1920×1080，高档 Float。26 次绘制、54,412 三角形。跟踪舞台开销 20,596,904 B，模拟 XR 含面板 21,519,400 B。演员和交换链另计。常规 60 Hz 显示仍无法验收 72 Hz。


| 机位 | 常规 Hz | P50 / P95 / P99 毫秒 | 不限速每秒回调 | P50 / P95 / P99 毫秒 |
| --- | ---: | --- | ---: | --- |
| 1 | 60.0 | 16.6 / 17.9 / 18.8 | 912.0 | 1.1 / 1.3 / 1.5 |
| 2 | 59.7 | 16.6 / 18.3 / 18.8 | 912.7 | 1.1 / 1.3 / 1.5 |
| 3 | 60.0 | 16.7 / 17.4 / 17.8 | 941.3 | 1.0 / 1.3 / 1.5 |
| 4 | 60.0 | 16.7 / 18.2 / 18.5 | 789.7 | 1.3 / 1.5 / 1.6 |
| 5 | 60.0 | 16.7 / 18.2 / 18.6 | 872.8 | 1.1 / 1.4 / 1.7 |

每机位至少 360 帧且至少 2.5 秒，逐帧等待一个像素回读。见[常规回调](evidence/celestial-pavilion/vsync.json)与[离屏吞吐](evidence/celestial-pavilion/uncapped.json)。复测执行 python tools/stages/verify-set.py celestial-pavilion ，先按[工具链说明](../../tools/stages/README.md)配置浏览器与本地序列。
