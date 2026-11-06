# ADR-005: 将动态 4DGS 人物合成到网页 AR

状态：2026-11-06 实现及自动检查通过；后续用户反馈安卓绕行基本可用、轻微抖动可接受，脚底悬空待修正。贴地校准见 ADR-006，iPhone 仍待测试。
应用版本：`2026-11-06-4dgs-ar-v1`。先前立方体阶段本地提交 `6b2c8d1`。

## 实现

默认人物，保留 `?content=cube` 立方体对照入口。人物与立方体使用同一估计地面射线、
固定世界锚点、重扫和追踪有效性条件，不创建相机相对的假锚点。NORMAL 持续 500 ms、
射线有效且人物加载完成后允许放置。LIMITED 时隐藏内容并暂停人物时间。

ARGaussianRenderer 使用 8th Wall `onStart` 提供的 GLctx，在 `onRender` 中画到相机
背景之后。没有第二个渲染 canvas、视频替代、CPU 每帧点云变换或相机图像读回。
不改变 SDK 相机画面的颜色缓冲；透明输出用预乘 alpha。SDK 的完整 intrinsics 决定
高斯中心及投影 Jacobian，支持非居中主点和 x/y 焦距差异，不硬编码手机 FOV。

GPU 每显示帧计算位置+速度、时间透明度、协方差、投影、SH 方向色和混合。解码及
透明深度排序仍由 Worker 完成；WebGL2 路径没有 GPU compute 排序。复用已验证的
FTC 解码器及 ResidentSequence，五段纹理全部常驻，约 63.3 MiB。仅当前段持续排序，
视角稳定后预热下一段，完整预热顺序覆盖切段和循环。排序相机朝向转换到素材坐标，
统一正比例缩放及世界平移不改变点的相对深度。GPU 显示不等待每次排序回包。

手机档 DPR 上限 1、1440 最长边、120 万像素、30 Hz 排序；流畅档为 0.8 / 960 /
65 万 / 24 Hz，高清档为 2 / 2560 / 400 万 / 60 Hz。实际 canvas 以诊断为准，
追踪和相机仍消耗终端资源。当前没有自适应分辨率或原生环境深度遮挡。

## 素材标定

ID01.ftc SHA256 为 `79dca167a08a88ca03d5a8270b41a846b8df6e090f92096721499a552e2d03d5`。
素材没有真实身高、地面或脚底元数据。根据原播放器及可视检查采用 Z-up，使用
右手基底映射至 AR 的 Y-up。离线扫描全部五段、每段十个时间点，保留 alpha >= .15
的点，以各帧高度 0.5% 分位数的中位数作为脚底；99.5% 顶部范围用于显示高度。
这是近似基准，不是厘米级脚底拟合。共用一个基准避免逐帧归一化导致人物跳动。
配置在 `ar/actor-config.json`，脚本 `tools/calibrate-ar-asset.cjs` 可重现。

用户可选 0.6 / 1 / 1.6 / 1.8 m 显示高度及朝向；该高度包含头饰/动作范围，
不能作为演员真实身高。人物自身舞蹈位移保留，脚底不做每帧吸地。必要时明确手动
调整估计地面高度，不隐藏 8th Wall 在低纹理/近距离时的追踪漂移。

## 验证及其边界

- PC Chrome 正常信任 HTTPS，真实 FTC 五段解码、多个时间/方向的渲染、10 秒循环、
  暂停、内容切换和手机视口检查通过。
- 独立单高斯测试用偏移主点验证投影中心，并验证相机背景保留和透明混合。
- 数学检查验证 pivot 到锚点、显示高度及排序深度与最终 model-view 深度一致。
- 模拟 SDK + 真实人物验证放置、相机平移时锚点固定、LIMITED 隐藏、重扫及地面微调。
  模拟追踪不能验证物理空间精度。
- OPPO Find N5 / Android 16 / Chrome 138 / Adreno 830：五段真实预览无 WebGL 错误。
  691×620 内部分辨率的 4 秒 rAF 采样约 60.1 FPS，p95 16.8 ms；非长期热稳定测试。
  预览实际 sort 单次约 16–57 ms，透明顺序可能暂用较早视角；显示帧率与排序频率不同。
- 同机真实相机已启动、全部人物纹理上传、TLS 1.3 正常校验、没有第三方网络请求或
  页面错误。静置自动检查处于 LIMITED，人物没有放置，drawnFrames=0。
  这仅验证引擎和模型资源共存，不能宣称 AR 人物已达到 60 FPS 或绕行验收完成。
- 原独立播放器与立方体 HTTPS/放置回归通过。iPhone 仍待用户真机测试。

测试输出位于忽略的 `test-results/`。可运行 `test-ar-human.cjs`、
`test-ar-placement.cjs --human` 及 `test-ar-human-adb.cjs` 重现相关检查。
最后一个脚本会重载安卓任务页，勿在用户现场测试中运行。

## 维护

`src/worker.js` / `src/frame-sort.js` 和独立 HTML 中的 ResidentSequence 为共享来源。
修改后运行 `python tools/embed-worker.py`，再运行 `python tools/build-ar-core.py`。
`ar/generated/` 是生成产物，不手动改。新素材需要独立配置标定和视觉检查。

官方接口依据：
- https://8thwall.org/docs/api/engine/camerapipelinemodule/onstart
- https://8thwall.org/docs/api/engine/xr8/addcamerapipelinemodule
- https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule
- https://8thwall.org/docs/troubleshooting/world-tracking-issues
