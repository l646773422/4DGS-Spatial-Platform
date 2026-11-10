# ADR-009: WebXR 多视图 4DGS MR 播放

状态：Accepted，2026-11-10。用户要求纯 Web 接入，PICO 能力验证已通过后授权进入真实内容阶段。

## 决策

新增 `/ar/xr/` 播放入口，使用 WebXR immersive-ar + plane-detection + local-floor，复用现有 FTC/Actor/Worker 管线。WebGL2 两次绘制分别提交左右眼，使用运行时完整投影和每眼 viewport；默认 75% XR 目标分辨率，完整点数与数据精度保持。

从能力验证页提取同仓库最小空间适配层 `ar/spatial/`。WebXRSessionHost 持有 SDK 对象、帧循环、参考空间和目标；业务帧只有数值矩阵、空间身份、时间、平面边界和输入射线。Graphics binding 内部同步借用当帧 framebuffer，不将它保存进业务状态或跨 await 使用。

SpatialPlacement 不依赖 DOM、追踪 SDK 或 GL，按空间身份校验射线与候选。手柄和手部选择使用同一流程。PICO 原始方向字符串保留并统一方向大小写；平面基底朝向在放置边界归一。默认人物世界竖直；选择面与落点后显式确认，之后保持固定变换。重新定位保留旧落点至确认替换，空间 reset 失效旧位置。

交互区分 press / drag / release / select。按下捕获平面或面板控件，只有当前输入按住时拖动所选平面上的落点，松开后锁定；普通悬停不修改它。拖动经过按钮不触发按钮，固定落点标记与预览框共用同一快照。参考空间 reset、追踪丢失或输入移除会取消捕获，过期的 release/select 不得重新创建位置。

ActorPlayer 增加 prepareFrame 与 drawView。头部中心视图驱动一次内容时间和排序调度；左右眼各自计算 SH 观察位置，绘制同一份时间/模型快照。原 draw 方法委托到这两个方法，手机入口沿用现有调用。生成的解码器和排序实现没有修改。

Renderer 适配器管理 GL/Actor 资源，通过小型内容接口暴露 load/setPlaying/read。加载取消、重试、切换和释放继续由现有内容管线与资源 owner 负责；会话退出释放全部驻留模型，追踪丢失只挂起内容时间。空间操作不复制模型数据，UI 只降频读取摘要。

PICO 真机会暂停 window.rAF，而 XRSession.rAF 持续运行。共享任务让步采用绘制机会优先 + 50 ms 新任务兜底，确保异步内容准备不依赖被暂停的 DOM 帧源。取消同时释放帧请求与计时器；此平台条件进入回归检查。

## 取舍

两次绘制容易验证，增加每眼顶点与透明混合开销。共享排序避免立即增加第二套 Worker；近距离及快速转头的透明顺序质量仍须真机检查。浏览器 framebuffer 和每眼分辨率决定实际填充开销，轻量验证页 90 Hz 不作为 4DGS 性能承诺。

保留已有手机控制器与兼容入口，先让两个 WebXR 入口复用边界；不把整库迁移列为本次接入前置。平面检测和会话固定变换满足本轮目标，环境深度遮挡、持久锚点和多对象透明排序分别作为后续能力。

USB 或无线 adb reverse 的 localhost 在该 PICO 版本中实测为安全上下文，可用于开发验证；普通局域网 HTTP 不适用这一结论。无线 adb、端口映射和服务不等同于生产发布。

## 验证

空间数学测试覆盖平面法线、空间身份、选择与确认、支点、重选和 reset。真实 WebGL2 + 真实两份 FTC 的多视图测试覆盖 framebuffer/viewport、每眼 SH、同帧时间、暂停循环、换内容和释放。能力验证页回归、原手机/普通预览的真实 FTC 与非对称投影检查一并通过。真机运行数据单独存入 `test-results/xr-player/`，不将模拟输入标成物理验收。

接口与操作见 [WebXR 播放说明](../ar/xr/README.txt) 和 [原架构契约草案](architecture/CONTRACTS.md)。
