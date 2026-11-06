# 基线与资料核验

核验日期：2026-11-06。路线图基线为 `9135cff`，不是对未来浏览器/SDK 能力的永久判断。
只使用项目代码、既有验证记录和一手技术资料。未对新库做安装、跑分、集成或商业许可认定。

## 项目内依据

| 依据 | 用于确认的事实 |
| --- | --- |
| [ar/app.js](../../ar/app.js) | 单页状态与 DOM/AR 调度耦合；显示滤波、固定锚点、内容清单和固定 AR 画质档 |
| [ar/actor.js](../../ar/actor.js) | 当前 AR 路径需要分段 FTC，逐段准备后统一就绪；静态 3DGS 不是现有独立资产类型 |
| [ar/gaussian-renderer.js](../../ar/gaussian-renderer.js) | WebGL2 共享上下文、float32 属性纹理、当前 framebuffer 假设、GPU 高斯计算 |
| [src/frame-sort.js](../../src/frame-sort.js) | CPU Worker 排序、时间 bin 与 scratch、相机 back 的顺序缓存 |
| [ar/ground.js](../../ar/ground.js) | 相机射线与指定高度的水平面求交，不是多平面检测 |
| [tools/build-ar-core.py](../../tools/build-ar-core.py) | 从 HTML/Worker 截取生成 AR 核心，仍有唯一源码/构建边界优化空间 |
| [ar/content/catalog.json](../../ar/content/catalog.json) | 目前是一个动态内容与立方体，已具备扩充目录的入口 |
| [ID01 配置](../../ar/content/id01/config.json) | 模型 hash、空间基底、估计 pivot 和 1 秒参考动作；没有真实演员身高保证 |
| [ADR-001](../ADR-001-mobile-rendering.md)、[ADR-005](../ADR-005-4dgs-ar-integration.md) | 移动档、五段常驻与约 63.3 MiB GPU 纹理的历史基线及验证边界 |
| [ADR-006](../ADR-006-ground-height-calibration.md)、[ADR-007](../ADR-007-pose-stabilization-and-view-mode.md) | 手动贴地、稳像方案、用户反馈和未完成的量化真机 A/B |
| [ADR-008](../ADR-008-portable-release-review.md) | 内容迁移、静态发布、缓存/校验保护及实际发布包验证范围 |

ID01 当前文件大小为 23,470,898 字节，SHA256 为
`79dca167a08a88ca03d5a8270b41a846b8df6e090f92096721499a552e2d03d5`。
这只是当前一个资产的基线，不能外推到百万点静态场景或长时动态场景。

## 外部一手资料

| 编号 | 来源 | 本稿采用的结论与限制 |
| --- | --- | --- |
| S01 | [8th Wall：World Tracking Issues](https://8thwall.org/docs/troubleshooting/world-tracking-issues) | 单个水平地面持续估计，低灰度对比/纹理不足等影响追踪；本稿据此不把现路径认作通用多平面系统 |
| S02 | [8th Wall：Open Source](https://8thwall.org/docs/open-source) | 分发 SLAM binary 与 MIT framework 区分；分发说明列出 Maps/VPS 不包含。不能预设预建图已有接口 |
| S03 | [8th Wall：XrController.configure](https://8thwall.org/docs/api/engine/xrcontroller/configure) | 有图像目标数据及尺度等接口线索；固定包的目标生成、运行和追踪质量尚需实验 |
| S04 | [8th Wall：pipelineModule](https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule) | 提供相机位置、旋转、投影、追踪状态等；完整相机时间同步能力不能只从字段名推断 |
| S05 | [Google：WebXR compared to ARCore](https://developers.google.com/ar/develop/webxr/arcore-comparison) | 支持的安卓 Chrome 路径可用 ARCore；原生与 WebXR 功能集合不同，扩展仍需能力探测和真机验证 |
| S06 | [MDN Browser Compatibility Data：XRSystem](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/XRSystem.json) | 当前数据不支持将 iPhone Safari 视为通用手机 WebXR 路径；实施时还需运行时检测，不能靠 UA 或 Vision Pro 结论 |
| S07 | [WebKit：Safari 26.0](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) | 官方已说明 WebGPU 在包括 iOS 的 Safari 26 发布；这不保证设备性能，也不等于 WebXR 支持 |
| S08 | [Apple：Saving and loading world data](https://developer.apple.com/documentation/arkit/saving-and-loading-world-data) | ARKit 有原生世界数据保存/恢复路线；需要重定位，不是普通网页直接获得此 API |
| S09 | [Apple：Tracking and visualizing planes](https://developer.apple.com/documentation/arkit/tracking-and-visualizing-planes) | 系统表面路线的官方入口；具体平面范围、分类与设备能力需在选定原生实现中确认 |
| S10 | [Google：Cloud Anchors](https://developers.google.com/ar/develop/cloud-anchors) | host/resolve 和共享持久体验可作为候选；需要服务与对应平台集成，不是共享坐标字符串 |
| S11 | [AprilRobotics：AprilTag](https://github.com/AprilRobotics/apriltag) | 标记姿态估计的候选基础；本项目没有实现浏览器检测或坐标融合，也没有验证其手机预算 |
| S12 | [1 Euro 作者主页](https://gery.casiez.net/1euro/) | 速度自适应滤波与 jitter/lag 的调参取舍；不能由输出更平滑推断空间误差更小 |
| S13 | [3DGS 原始项目](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) | 静态各向异性高斯与参考实现来源；论文硬件的速度不能用作手机保证 |
| S14 | [Hierarchical 3D Gaussians](https://repo-sam.inria.fr/fungraph/hierarchical-3d-gaussians/) | 静态大场景层级 LOD 的研究依据；本稿的动态 FTC LOD 仍是研究候选 |
| S15 | [Spark 官方仓库](https://github.com/sparkjsdev/spark) | WebGL2/THREE.js、静态格式及多对象排序可作为对照；不能据其“动态”特性假定支持本项目 FTGS 时间模型 |
| S16 | [PlayCanvas 高斯入口](https://developer.playcanvas.com/user-manual/gaussian-splatting/) | 候选渲染/工具链，先做同条件比较，再决定是否替换现有模块 |
| S17 | [Niantic SPZ 实现](https://github.com/nianticlabs/spz) | 需按版本处理压缩、坐标与 SH；当前公开实现包含 v4 ZSTD 路径，旧 gzip 版本不能一概混用 |
| S18 | [PlayCanvas SOG 格式](https://developer.playcanvas.com/user-manual/gaussian-splatting/formats/sog/) | 量化属性的图像/元数据容器；不能由 CDN 按普通图片做有损重压 |
| S19 | [Khronos 高斯扩展源规范](https://raw.githubusercontent.com/KhronosGroup/glTF/main/extensions/2.0/Khronos/KHR_gaussian_splatting/README.md) | 当前 Status 标明 ratified；采用前仍要固定规范/工具版本、验证目标 loader，不推断动态高斯自动兼容 |
| S20 | [WebGPU importExternalTexture](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/importExternalTexture) | 可以核验外部媒体纹理的输入类型；不应把它当任意 WebGLTexture/GPUBuffer 的通用零拷贝互操作接口 |
| S21 | [COLMAP 官方仓库](https://github.com/colmap/colmap) | 离线 SfM/MVS 的研究工具线索；不代表已有手机网页重定位后端 |
| S22 | [hloc 官方仓库](https://github.com/cvg/Hierarchical-Localization) | 视觉定位工具线索，拟用于自建地图路线的对照；未做本项目场地验证 |
| S23 | [ORB-SLAM3 官方仓库](https://github.com/UZ-SLAMLab/ORB_SLAM3) | 视觉/视觉惯性及多地图路线线索；接口、运行、数据和许可均需独立评估 |
| S24 | [SplaTAM 原作者项目](https://spla-tam.github.io/) | RGB-D 高斯 SLAM 研究线索；不将论文结果转换为手机浏览器的性能/能力保证 |

### 使用这些资料时的约束

- 浏览器/SDK/格式更新很快：真正开工前重新核对所选版本，不直接把此表当设备支持保证。
- 本地固定包为 `@8thwall/engine-binary@1.0.0`，其 [LICENSE](../../ar/vendor/xr/LICENSE) / [PACKAGE-LICENSE](../../ar/vendor/xr/PACKAGE-LICENSE) 才是项目实际依赖的许可文本。它不是框架 MIT 的同义词；其中用途/分发等条款需在商业路线决定前确认。本稿不作法律许可结论。
- 新渲染库/格式目前只是候选：没有下载大型外部样本，没有采用第三方“更快/更省”宣传数值作为本项目目标。
- 方案中关于跨 API 合成、桌面模式成本、迭代顺序和资源模型的建议，是结合当前代码的工程判断，不是外部文档已保证可行的结果。
- 更强地图、深度和云服务涉及新增能力与数据流，必须各自验证；不从“能开相机/能 hit-test”推导其余能力。
