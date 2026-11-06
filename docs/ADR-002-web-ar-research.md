# ADR-002: 4DGS 人物网页 AR 可行性调研

状态：研究快照，调研日期 2026-11-05。后续已实现内网 HTTPS 与独立立方体原型，见 ADR-003；真实地面和绕行验收仍待完成。

用户目标是 iPhone 和安卓优先通过网页使用，显示后置相机拍到的环境，把动态人物放在现实地面上，并通过真实走动从不同角度观看。以下保留原始调研轮次的结论；当时没有修改播放器、服务器或网络配置，没有安装 AR SDK，也没有启动公网隧道。

## 结论

目标技术上可行。现有 FTC 解码、分段播放和 WebGL2 高斯渲染可以复用，需要新增空间追踪、放置标定、相机投影与实景合成。建议先验证“自托管 8th Wall Distributed Engine Binary 的世界追踪 + 现有 WebGL2 渲染器”，保留 Android 标准 WebXR 作为独立候选适配器。这里的推荐是工程选型判断，尚非真机验证结论。

iPhone 本身的 ARKit 具备世界追踪和平面检测能力，但 Safari 当前缺少标准 WebXR 入口。仅依靠 WebXR 会覆盖不了 iPhone 浏览器。第三方网页追踪引擎通过相机、运动传感器和自身视觉算法提供另一条路径。[S1][S2][S3]

“摄像头画面 + 人物图层 + 陀螺仪旋转”不能满足真实绕行观看。需要同时估计手机的位置和朝向，也就是 6DoF 位姿，并维持一个稳定的现实世界坐标系。

## 候选路线

| 路线 | iPhone 网页 | 安卓网页 | 放置与绕行 | 主要取舍 |
| --- | --- | --- | --- | --- |
| 自托管 8th Wall 引擎二进制 | 官方列出 Safari 16.4+ | 官方列出 Chrome 等 | 提供世界追踪、命中测试、米制尺度模式；需实测平面结果与漂移 | 两端统一入口，SLAM 闭源且维护承诺有限 |
| 标准 WebXR + ARCore | Safari 当前不支持 | 支持 ARCore 的机型与兼容浏览器 | 原生追踪提供 hit-test；按能力申请 anchors 等 | 系统追踪路径清晰，不能独自完成两端覆盖 |
| Zappar Universal AR Instant World Tracking | 官方列为支持 | 官方列为支持 | 可以固定锚点、围绕观看；所选距离决定坐标尺度 | 是备选网页 SDK，不能把 Instant 放置等同于自动识别地面与精确米制标定 |
| AR.js / 图像或标记追踪 | 可作为浏览器回退方案 | 可作为浏览器回退方案 | 用已知尺寸纸面图案提供参考坐标 | 需要实体图案和目标可见性管理，不能承诺任意环境自由地面追踪 |
| ARKit / ARCore 原生 App | 原生支持 | 原生支持 | 跟踪、平面、可选深度能力较完整 | 用户需安装 App；原生 4DGS 渲染和发布成本更高，本轮不优先 |

能力与边界来自官方资料。[S1-S8] 实际设备要运行能力检测和真机验证，不能用“安卓”或“支持 WebGL”直接推断 AR 功能可用。

### 8th Wall 在 2026 年的变化

旧的托管编辑平台已于 2026-02-28 结束访问。2026-03-02 的官方说明给出新的 8thwall.org 工具和分发方式。新的引擎可用 `@8thwall/engine-binary` 或独立下载自托管，不需要把本项目搬到旧 SaaS 编辑器。[S4][S9]

必须区分两种包：公开源码的 MIT 框架不包含 SLAM；要做本项目的无标记世界追踪，需要包含 SLAM 的二进制。二进制有独立许可与署名要求，不能称为“完整开源的 MIT SLAM”。官方许可说明允许作为更大应用或体验的一部分集成，但对改造、竞争性引擎等用途有限制，实施前应锁定实际分发版本并保留对应许可。[S4][S10]

维护方面，迁移 FAQ 只给出过“维护至 2026 年 3 月”的过渡承诺，公开 release notes 顶部仍列 2025 年版本。这些资料不构成持续维护保证，也不能据此断言所有社区组件都已停止维护。因此先做短周期真机验证，追踪适配器与 4DGS 渲染器解耦，避免 SDK 深入播放器核心。[S10][S11]

## 推荐架构

```text
手机后置相机 + 运动传感器
           |
           v
追踪适配器：8th Wall / Android WebXR
    | 相机位姿、投影、命中结果、追踪状态
    v
放置状态机 + 人物模型到现实世界的变换
    |                       |
    | 当前相机与放置变换     | FTC 解码与 Worker 排序
    v                       v
同一 GPU 渲染流程：实景背景 + 4DGS 人物
           |
           v
屏幕上固定在现实地面的动态人物
```

这台电脑继续提供网页、追踪引擎静态文件和 FTC 数据。相机追踪与人物渲染在手机本地运行，不要求由电脑 GPU 为每部手机远程出图。对于所选 SDK，应在验证时检查网络请求，确认相机数据和运行时依赖的实际流向；本轮未通过抓包确认第三方引擎行为。

建议追踪适配器只向播放器提供以下数据：相机的 world/view 矩阵、projection 矩阵、渲染目标与 viewport、背景图像的合成方式、当前追踪状态，以及屏幕点击到世界空间的命中结果。模型变换独立保存，不能每帧跟随相机重放置。

## 现有项目需要改什么

### 1. 增加可信 HTTPS 入口

当前 `http://192.168.0.100:8765/` 适合普通播放器。远端手机访问这个 HTTP 地址时，不满足网页相机和 WebXR 的安全上下文要求。手机上的 localhost 指手机本身，不能代替电脑地址。[S2][S12]

网页优先、降低终端接入门槛时，建议使用浏览器已信任的 HTTPS 域名。原型可考虑临时 HTTPS 隧道指向当前机器；正式使用改为固定域名和反向代理。Cloudflare Quick Tunnel 的官方文档允许为本地服务生成临时网址，但该入口可以被持有网址的人访问，并依赖网络，不能继续称为纯局域网分发。[S13]

如果必须完全留在内网，可以配置内网 HTTPS 并给每台手机安装和信任本地 CA，但终端配置成本更高。仅把地址改成 https，或者忽略未受信任证书错误，不是面向普通用户的可靠接入方案。实际采用哪种入口留到实施阶段确定，本轮未发布当前素材。

服务器还要允许加载 AR SDK 的 JS、WASM 等静态资源。现有严格 CSP 也需要按真实资源依赖调整脚本、Worker、WASM 编译、媒体和连接策略；不能把原播放器的策略原样用于 AR 页面。

### 2. 由 AR 追踪驱动相机

现在 `camera()` 使用鼠标/触摸修改的虚拟 pose、固定 FOV 和居中的投影。AR 模式要使用引擎给出的相机位置、旋转和标定投影，包含焦距、主点、屏幕裁切和横竖屏对应关系。

8th Wall 的官方 pipeline 输出包含 `position`、`rotation`、4x4 `intrinsics`、追踪状态与相机纹理，其 `run()` 支持 WebGL2。这为复用现有自定义渲染器提供了接口依据，但本轮尚未验证共用 GL 上下文的实际表现。[S14][S15]

现有顶点着色器只使用单一 `uFocal`，并把投影中心放在屏幕中心。需要让高斯中心投影和协方差投影共同适配真实相机矩阵，不能只替换 eye/right/up/back。排序相机也要与人物模型的放置旋转、尺度处于一致坐标系。

AR 模式下，手指用于放置、调整人物大小和朝向；真实相机视角由手机运动驱动。退出 AR 后恢复普通轨道查看器。

### 3. 实景合成与渲染循环

目前播放器每次 draw 都清成不透明黑色，PostProcessor 默认绑定自己的 framebuffer。这会盖掉相机背景，或覆盖 WebXR runtime 提供的 framebuffer。

8th Wall 路径建议优先验证同一 WebGL2 上下文：先画 SDK 提供的相机背景，再画高斯人物，避免每帧把相机图像读回 CPU。保留不透明 canvas 也可能适用，关键是不能在人物绘制前清掉已画好的背景。若选择相机 video + 透明 canvas 的分层方案，则要正确处理 alpha、裁切对齐、分辨率和时间同步。

WebXR 路径则使用 session 的帧循环、view projection、runtime framebuffer 和 viewport；相机背景通常由 XR compositor 处理，不应重复打开另一份摄像头流。[S16]

共用上下文时要显式管理 GL 状态，防止背景模块改变 texture unit、VAO、blend、framebuffer 后影响人物绘制。现有 GPU timer 与 Worker 排序也要在这一流程中重新测量。

### 4. 地面放置和稳定锚定

安卓 ARCore 的平面能力可以用于地面放置，iPhone 原生 ARKit 也有水平面检测；水平面不自动等于语义上的“地板”，桌面同样是水平面。网页中应让用户用取景框明确指向地面。[S1][S3]

建议流程是点击开始、授权后置相机及必要的运动权限、提示慢慢移动手机、显示可放置标记、点击确认、保存人物放置变换。确认后停止持续追随命中点，只在用户选择重新放置时改变位置。

8th Wall 提供 `hitTest()`，返回位置、旋转、距离与结果类型；文档列出 feature point、estimated surface、detected surface 等，但这不保证目标手机每次都有高质量平面结果。先记录实际返回类型和稳定性，再决定是否提供保守的高度微调回退。[S17]

WebXR 的 anchors 等扩展按支持情况申请。无锚点扩展时也可先保存本次会话参考空间中的固定变换验证体验，不能因此承诺跨会话持久锚点。单人本地放置是首版范围；多手机共享同一物理位置、跨天恢复位置属于后续独立功能。

### 5. 人物素材需要一份空间标定

读取 ID01.ftc 头部后，确认它记录五段播放信息与展示相机，但没有明确的 `metersPerUnit`、脚底 pivot 或人物放置平面。展示相机的 up 和 roll 不能代替一份可靠的模型空间标定。

需要新增统一的人物坐标说明：向上方向、模型单位到米的比例、脚底参考点、初始正面方向，必要时还要去除重建中残留的背景或原地面高斯。AR 引擎给出的米制相机坐标并不会自动把任意重建单位变成正确的人物身高。8th Wall 本身也要选择并验证 absolute scale 模式。[S18]

五段必须共享同一个放置根变换，切段和循环不能换基准。人物原始动作的走动、抬脚和跳跃要保留；不要把每帧最低点强行吸到地面，否则会改变表演。

### 6. 真实性和性能分阶段推进

首版保留相机背景、稳定落地、正确比例、完整动态播放和物理绕行。接触阴影可先用低成本近似。真实桌椅遮住虚拟人物需要额外的环境深度、几何或分割能力，不能从 hit-test 能放置直接推断已经支持遮挡。WebXR 与 ARCore 的功能并非完全对应，深度等扩展需要按终端能力选择。[S19]

当前人物外观来自重建时的光照和 SH，普通 FTC 不是完整的可重光照材质。环境色温、曝光和近似阴影可以逐步改善融合，但不能承诺人物会自动响应房间每盏灯。

AR 的相机、视觉追踪与 4DGS 会争用手机 CPU/GPU、内存和带宽。原播放器桌面模拟得到约 60 FPS 不能作为 AR 真机帧率承诺。延续手机画质档、GPU 插值与着色、Worker 排序节流；先以真机持续 30 FPS 为拟议验收目标，再向 60 FPS 优化。避免每帧相机 readback、重复全分辨率中间缓冲和不必要的另一套 3D 引擎。

## 本轮实际验证与未验证事项

已核对当前播放器的相机、着色器、黑底清屏、渲染目标和 CSP，以及 FTC 头部字段。已在本机 Chrome 的现有播放器中固定第 1 秒，绕人物的展示竖直轴检查 0、90、180、270 度，四个方向都可见人物，图像保存为 `test-results/ar-view-coverage.png`。

这是一个时刻的桌面渲染检查，说明素材并非只能显示正面，不能证明全部 10 秒、所有近距离、全部观察角度的重建质量合格。AR 引擎、相机权限、地面检测、锚定漂移和真机 AR 性能均尚未实测。

## 建议实施顺序与验收

1. 追踪独立验证：提供可信 HTTPS，只放一个已知尺寸立方体。在 iPhone Safari 和目标安卓 Chrome 上验证授权、地面命中、走动后的固定位置和 tracking-lost 恢复。先确认当前版本二进制可用、来源与许可文件完整。
2. 渲染桥接：复用 FTC 和 GPU 渲染，加入标定、外部相机矩阵、背景合成、放置变换和退出恢复。相机图像不经过每帧 CPU 复制。
3. 素材与性能：测试全部五段、背面和侧面、近距离、循环和动作落地；测量加入追踪后的 GPU、排序延迟、帧率和发热。
4. 体验完善：缩放、旋转、重新放置、跟踪受限提示、软阴影；真实遮挡和跨设备共享另行立项。

拟议验证方式：在地面放参考标记，人物放置后绕行一圈并回到起点，记录脚底位置偏移、过程中漂移和跟踪丢失情况。可先把 5-10 cm 的回到起点偏差、5 分钟播放不崩溃、持续至少 30 FPS 设为讨论用目标；这些是建议指标，不是 SDK 保证或本轮测得结果。低纹理、反光、暗光地面必须覆盖，跟踪失败时提供重新扫描或放置入口。

若自托管 SLAM 在任一目标设备上不能稳定工作，再评估 Zappar 的实际追踪质量，或接受安卓 WebXR 与 iPhone 原生壳的分流。不要在手机追踪未通过时先大规模改造高斯渲染。

## 一手资料

以下网页均于 2026-11-05 查阅。产品能力会变化，实施时要固定 SDK 版本和终端版本。

- S1 Google，ARCore 支持设备：https://developers.google.com/ar/devices
- S2 Google，WebXR requirements：https://developers.google.com/ar/develop/webxr/requirements
- S3 Apple，Tracking and visualizing planes：https://developer.apple.com/documentation/arkit/tracking-and-visualizing-planes
- S4 8th Wall，Open Source / 二进制与开源框架区别：https://8thwall.org/docs/open-source
- S5 8th Wall，Browser Requirements：https://8thwall.org/docs/troubleshooting/browser-requirements
- S6 Zappar，Instant World Tracking：https://docs.zap.works/universal-ar/threejs/tracking/instant-world-tracking/
- S7 AR.js，官方功能说明：https://ar-js-org.github.io/AR.js-Docs/
- S8 MDN，当前 WebXR XRSystem 兼容性数据：https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/XRSystem.json
- S9 8th Wall，2026-03-02 迁移说明：https://8thwall.org/blog/8th-wall-open-source
- S10 8th Wall，迁移 FAQ 与维护/许可说明：https://8thwall.org/docs/migration/faq
- S11 8th Wall，公开 Release Notes：https://8thwall.org/docs/engine/release-notes
- S12 MDN，getUserMedia 安全上下文要求：https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia
- S13 Cloudflare，Quick Tunnels：https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
- S14 8th Wall，pipeline 相机输出：https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule
- S15 8th Wall，run 与 WebGL2 参数：https://8thwall.org/docs/api/engine/xr8/run
- S16 MDN，XRWebGLLayer：https://developer.mozilla.org/en-US/docs/Web/API/XRWebGLLayer
- S17 8th Wall，hitTest：https://8thwall.org/docs/api/engine/xrcontroller/hittest
- S18 8th Wall，configure 与 absolute scale：https://8thwall.org/docs/api/engine/xrcontroller/configure
- S19 Google，WebXR 与 ARCore 能力对比：https://developers.google.com/ar/develop/webxr/arcore-comparison
- 补充 Apple，AR Quick Look 的输入格式：https://developer.apple.com/documentation/arkit/previewing-a-model-with-ar-quick-look
- 补充 8th Wall，引擎加载与自托管：https://8thwall.org/docs/engine/overview
- 补充 二进制原始许可：https://raw.githubusercontent.com/8thwall/engine/main/LICENSE

AR Quick Look 主要接收 USDZ / Reality 等输入，现有自定义 FTC 动态高斯和 WebGL shader 不能作为这些格式直接交给它。因此它不是当前项目无需改造即可获得 iPhone AR 的捷径。
