# ADR-004: 修正 8th Wall 估计地面的放置条件

状态：2026-11-06 用户确认通过第一步功能验证。近距离漂移仍为已知限制。
版本：`2026-11-06-ground-ray-v2`。

## 问题和证据

用户在纯灰地毯上一直无法放置。ADB 现场读取显示，手机已经进入 NORMAL
追踪，约 60 帧/秒，并返回 FEATURE_POINT；原型却要求返回
DETECTED_SURFACE / ESTIMATED_SURFACE，造成 candidate 一直为空。

这是应用放置条件的问题。同时，8th Wall 官方说明其引擎从特征估计单个
Y=0 地面，不等同于 ARCore 多平面检测，纯色地毯和低灰度对比也确实容易
导致定位不稳。不能把两者混为“都是地毯的问题”。

## 修正

使用引擎的世界地面约定。通过真实相机投影矩阵反投影屏幕圆环的射线，
再以相机四元数变换到世界坐标，与 Y=0 平面求交。界面明确称为“估计地面”，
不把特征点改名成检测到的平面，也不把立方体放在任意固定相机距离处。

要求 NORMAL 持续 500 ms、有效标定及向下射线，拒绝相机位于地面以下、
过浅视线以及 0.15-6 m 之外的交点。放置后复制固定世界坐标，手机移动不
改变该锚点。新增真正的 recenter 重扫入口和明确标注的手动地面高度微调。
保留原始命中类型、追踪状态、射线失败原因、版本和重扫次数，方便定位问题。

## 验证和现场结论

- 数学测试覆盖多种宽高比、非居中主点的投影往返、手动高度、无效标定与
  浅视线保护。
- 模拟接口测试覆盖仅返回 FEATURE_POINT 时不再阻塞估计地面、锚点固定、
  重新放置、重扫、跟踪受限隐藏、手动高度调整。模拟测试不代表 SLAM 精度。
- PC HTTPS、预览及诊断保存回归通过。
- 修正版已在连接的 OPPO Find N5 上运行。被动采样观察到 NORMAL、可放置
  和已放置状态；采样没有操作手机视角、放置物体或记录相机图像。
- 用户铺设几张带文字的打印纸后，可以定位和放置；部分角度较准确；靠近
  纸张时方块会跑。用户明确接受为第一步功能调试的结果。

该结论是用户的定性验收，不是厘米级精度或长期漂移测量，也没有定量区分
增加纹理与修正放置门槛各自贡献了多少改善。近距离漂移未解决，其视觉追踪、
尺度估计及相机合成等可能因素未逐一隔离。后续接入 4DGS 时继续检查，不以
让锚点跟随相机的方式掩盖漂移。

## 来源与复核

- https://8thwall.org/docs/troubleshooting/world-tracking-issues
- https://8thwall.org/docs/api/engine/xrcontroller/configure
- https://8thwall.org/docs/api/engine/xrcontroller/hittest
- 实现：`ar/ground.js`、`ar/app.js`。
- 检查：`tools/test-ground.cjs`、`tools/test-ar-placement.cjs`。
- 现场采样：`test-results/ar-floor-observation-2026-11-06T01-42-43-759Z.json`。
- 用户反馈记录：`test-results/ar-floor-user-acceptance-20261106.json`。
