# 分析依据与资料

> 核验日期 2026-11-06。代码基线 `72ee5ec`；设计建议是本项目的推论，引用材料不代表作者推荐本稿全部模块和接口。返回 [总览](README.md)。

## 1. 本地证据

| 来源 | 本稿据此判断的事实 |
| --- | --- |
| [ar/app.js](../../ar/app.js) | 导入内容/Actor/GL/地面/稳像，直接操作 DOM/SDK，持有全局状态与预览循环，编排开始/放置/切换/诊断 |
| [ar/actor.js](../../ar/actor.js) | 导入具体 renderer 与 generated core，下载/解码/上传、时间与绘制结合；通用数学从 GL/地面模块导入 |
| [ar/gaussian-renderer.js](../../ar/gaussian-renderer.js) | 专用 GPU 资源与绘制；显式绑定默认 framebuffer，需新 target 契约才能泛化 |
| [ar/gl-renderer.js](../../ar/gl-renderer.js)、[ar/ground.js](../../ar/ground.js) | 数学与具体绘制/地面估计混合 |
| [ar/content.js](../../ar/content.js) | 纯规则、清单选择和 fetch 同文件；与发布工具存在同类校准校验 |
| [tools/build-ar-core.py](../../tools/build-ar-core.py)、[tools/embed-worker.py](../../tools/embed-worker.py) | HTML/Worker 的字符串提取与嵌入链路，尚非单向模块构建 |
| [src/worker.js](../../src/worker.js)、[src/frame-sort.js](../../src/frame-sort.js) | Worker 消息、数据转移、解码与排序的现路径 |
| [serve.py](../../serve.py)、[tools/package-ar.py](../../tools/package-ar.py) | LAN host、报告和发布校验/路径/打包职责；并非已规划的生产业务后端 |
| [ADR-005](../ADR-005-4dgs-ar-integration.md)、[ADR-007](../ADR-007-pose-stabilization-and-view-mode.md)、[ADR-008](../ADR-008-portable-release-review.md) | 已有实现与验证边界；不因本稿提出更通用接口就变为已支持 |
| [roadmap/README.md](../roadmap/README.md)、[BACKLOG.md](../roadmap/BACKLOG.md) | 后续候选需求，本稿不是再次批准或实施这些功能 |

## 2. 架构一手资料

1. [Alistair Cockburn — Hexagonal Architecture（原始文章）](https://alistair.cockburn.us/hexagonal-architecture)：将应用与具体输入输出设备隔离，使用户界面、脚本和测试能通过端口驱动同一应用。本稿据此提出端口/适配器，而非要求六个模块或六边形结构。
2. [Robert C. Martin — The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html)：源码依赖指向内部策略，跨边界传递适合内层的数据。本稿采用依赖方向与小 DTO，不要求照搬固定层数。
3. [Martin Fowler — Presentation Domain Data Layering](https://martinfowler.com/bliki/PresentationDomainDataLayering.html)：分离显示、领域与数据来源；逻辑模块不必等同物理部署层。本稿进一步按用例/领域职责拆分，避免无限扩大的横向层。
4. [Martin Fowler — Monolith First](https://martinfowler.com/bliki/MonolithFirst.html)：讨论服务边界不稳定时的拆分成本，同时承认观点的条件与局限。本项目采用模块化单体的直接理由是现有规模和部署需求，并不保证以后拆服务很容易。

## 3. 平台硬约束

5. [WHATWG HTML — Tracking user activation](https://html.spec.whatwg.org/multipage/interaction.html#tracking-user-activation)：瞬时激活会到期，部分 API 会消耗激活。不能把它当可保存或重放的业务 token。
6. [W3C WebXR — User intention / Session initiation](https://www.w3.org/TR/webxr/#user-intention)：沉浸会话申请存在用户意图/激活约束，设备支持查询也不等于已取得权限。
7. [W3C Device Orientation and Motion — requestPermission](https://www.w3.org/TR/orientation-event/#dom-deviceorientationevent-requestpermission)：相关权限请求存在激活前提。本稿将真实手势调用链保留为应用 API 的同步入口；这是保守的跨平台工程约束，不声称一次手势能完成任意多步授权。

这里不新增某款手机、某 SDK 或浏览器的兼容性承诺；实际支持矩阵仍需 adapter 契约与真机验证。既有渲染/定位技术调研见 [roadmap/SOURCES.md](../roadmap/SOURCES.md)，本稿主要处理通用软件边界。
