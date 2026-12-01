# 4DV 网页播放器的特效和画质

研究样本是 4DV 官网的火箭演示。抓取的发布版本为 `20261026/153339`。本地的 `test-results/4dv-reference/` 保存了演示 HTML 和 24 个公开加载或引用的 JavaScript 文件。清单记录了下载地址、字节数和 SHA-256。播放器使用本项目的 FTC 和 WebGL2 实现。 [4DV 火箭演示](https://www.4dv.ai/viewer/rocket?lang=en&nowheel=&showdemo=4dv)

## 4DV 的实现

| 控件 | 发布脚本里的行为 | 在本地脚本里搜索 |
| --- | --- | --- |
| Model Quality | Low、Medium、High 分别映射到 `lite`、`standard`、`ultra`。档位可用性由素材 URL 决定。切换时调用播放器的重新加载流程，按档位解析内容源。 | `OJME-Dxy.js` 的 `modelQualityToggle`、`liteUrl`、`model-quality-reload` |
| Render Quality | Low 将像素比上限设为 1，High 使用设备 DPR。Auto 从设备 DPR 开始，持续低于 30 FPS 时逐级把 DPR 除以 2 或 3。该版本使用 1 秒采样窗口、2 秒低帧率确认，降档后至少保留 320 × 180 像素。WebXR 会话有独立的 framebuffer 设置。 | `OJME-Dxy.js` 的 `getResolutionPixelRatio`、`observeAutoResolution`、`getNextAutoResolutionDivisor` |
| Ring 和 Shape | 特效在 splat 的局部二维坐标里修改片元。Ring 调整外圈和内部的透明度，Shape 用正多边形边界裁剪。 | `BdLiafMj.js` 的 `applyRingModeAlpha`、`shapeClipReject` |
| Trail | 播放时启用 `uOpenAnim`。动态高斯的透明度改用和生命周期相关的衰减函数，暂停时关闭该模式。 | 两个脚本里的 `uOpenAnim`，渲染脚本里的 `computeAlpha` |
| 动态特效 | 播放器按 preset 选择 shader 变形逻辑，更新特效时间。渲染器有中心位置、协方差和颜色三个修改入口。代码中的 `TWISTER` 在界面显示为 `twitter`。 | `OJME-Dxy.js` 的 `splatEffectMode`，`BdLiafMj.js` 的 `modifyCenter`、`modifyCovariance`、`modifyColor` |

这份发布包能确认档位切换和渲染逻辑。各素材档位的训练、剪枝及量化参数仍待证实。 [播放器脚本](https://frontend.4dv.ai/viewer/20261026/153339/js/OJME-Dxy.js) [渲染脚本](https://frontend.4dv.ai/viewer/20261026/153339/js/BdLiafMj.js)

## 本项目怎样实现

| 模型画质 | 解码后保留的高斯点 | 视角相关颜色 |
| --- | --- | --- |
| Low | 约 50% | 只保留基础颜色 |
| Medium | 约 75% | 最高一阶球谐 |
| High | 100% | 素材自带的全部球谐系数 |

`packFTFields` 在构建 GPU 纹理和排序数组前，按固定规则从每四个点中选取一组。低档的选点包含在中档内，同一段的采样在整个播放过程中固定。点坐标、速度和生命周期随所选点一起写入新数组。各档共用同一个 FTC 源文件，单次素材下载大小相同。模型分档可以减少常驻模型、GPU 上传和排序工作量。 [FTC 解码器](../src/worker.js)

网页播放器的渲染档位只控制像素尺寸。Auto 保留已有的帧率适配，可以降档和回升。手机 AR 使用固定分辨率档，WebXR 在进入会话前可选 50%、75% 或 100% 的 framebuffer 比例。网页默认在粗指针设备上使用 Medium，桌面使用 High。AR 和 WebXR 默认使用 High。 [网页播放器](../4D-Editing-Results.html) [手机 AR](../ar/index.html) [WebXR 播放器](../ar/xr/player.html)

网页播放器的“特效”菜单提供圆环、六边形和运动轨迹，以及 15 个动态预设。动态预设可以在暂停时预览，并在结束后恢复原画面。顶点着色器修改投影前的位置、尺寸和颜色。片元着色器负责圆环透明度和六边形裁剪。运动轨迹取邻近过去 80 毫秒的高斯透明度和运动位置，排序窗口随之扩大。特效中心变形使用原模型的近似深度顺序，强位移处的半透明叠加顺序可能出现偏差。 [网页播放器的着色器](../4D-Editing-Results.html)

网页端切换模型时保留镜头、时间点和播放状态，复用已打开的 FTC 文件。低档对细小几何和透明边缘的影响随场景而异。手机 AR 和 WebXR 共用模型分档解码，特效菜单位于网页播放器。 [浏览器回归测试](../tools/test-viewer-quality-effects.cjs)
