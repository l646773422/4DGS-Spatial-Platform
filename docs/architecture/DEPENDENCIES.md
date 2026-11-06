# 功能与模块依赖设计

> Proposed，2026-11-06。现状以 `72ee5ec` 为基线；目标图不代表当前代码已经实现。返回 [总览](README.md)。

## 1. 当前依赖与变更耦合

以下只画可读应用模块和生成链路，省略 vendor 内部依赖。当前可读 AR 模块的 import 本身没有发现循环；主要问题是职责混合、全局资源和跨层依赖，不能将“没有循环”当成架构已经解耦。

```mermaid
flowchart TD
  App[ar/app.js] --> Actor[ar/actor.js]
  App --> GL[ar/gl-renderer.js]
  App --> Ground[ar/ground.js]
  App --> Content[ar/content.js]
  App --> Pose[ar/pose-stabilizer.js]
  Actor --> Core[generated/ftc-core.js]
  Actor --> Gaussian[ar/gaussian-renderer.js]
  Actor --> GL
  Actor --> Ground
  Actor --> Content
  Gaussian --> GL
  App -.直接使用.-> DOM[DOM / fetch / XR8 / rAF]
  Actor -.直接创建.-> Resources[fetch / Worker / GPU 资源]
  Build[tools/build-ar-core.py] -.文本切片.-> HTML[离线 HTML 源区段]
  Build -.读取.-> Worker[src/worker.js]
  Embed[tools/embed-worker.py] -.写入.-> HTML
  Embed -.写入.-> Worker
  Build -.生成.-> Core
```

| 代码证据 | 当前承担的职责 | 扩展时的连带影响 | 目标归属 |
| --- | --- | --- | --- |
| [app.js](../../ar/app.js) | DOM、全局状态、SDK 启动、预览循环、放置、内容切换、诊断 | UI 改动和会话资源清理混在一起；异步回调可接触同一状态 | presentation、application、session adapter、composition root |
| [actor.js](../../ar/actor.js) | 下载/校验、解码、渲染器创建、时间、变换、排序调度 | 换格式易牵动播放与 GPU；换渲染器需要改内容加载 | content adapter、asset runtime、timeline、scene transform |
| [gaussian-renderer.js](../../ar/gaussian-renderer.js) | 资源、绘制、共享 GL 状态，绑定默认 framebuffer | 不能直接承担任意 XR 目标；多对象透明合成没有独立边界 | graphics adapter 与 scene compositor |
| [gl-renderer.js](../../ar/gl-renderer.js) | 数学、相机变换、立方体和辅助网格 | 高斯复用数学却依赖具体立方体模块 | kernel/math 与独立 geometry renderer |
| [ground.js](../../ar/ground.js) | 矩阵求逆、屏幕射线、估计水平地面求交 | 通用数学被内容播放器从地面模块导入 | kernel/math、placement 规则、空间 adapter |
| [content.js](../../ar/content.js) | 清单规则、选择、fetch、校准校验 | 纯校验与网络策略一起变化 | domain/content、catalog port 与 HTTP adapter |
| [build-ar-core.py](../../tools/build-ar-core.py)、[embed-worker.py](../../tools/embed-worker.py) | 从 HTML/Worker 文本提取和嵌入代码 | 文本结构变动会影响多个生成产物，难确立唯一源码 | 模块源码 → 单向构建产物 |
| [serve.py](../../serve.py) | 静态路径、Range/缓存、报告、TLS/保活 | LAN 便利功能与内容协议混合，不能自然等同生产后端 | 本地 host、可选 report adapter、部署配置 |
| [package-ar.py](../../tools/package-ar.py) | 校验、路径安全、引擎核验、打包 | Python/JS 校准规则分开维护容易偏离 | publisher + 版本化 schema/夹具 |

## 2. 目标 import 白名单

约定 `A → B` 表示 A 可以 import B 的**公开入口**。下表是直接依赖白名单，不允许绕开 public API 深入目录；传递依赖也不意味着可以访问私有实现。

| 模块 ID | 允许直接依赖的内部模块 |
| --- | --- |
| `kernel` | 无 |
| `domain-content` | `kernel` |
| `domain-scene` | `kernel` |
| `domain-timeline` | `kernel` |
| `domain-placement` | `kernel` |
| `frame-contracts` | `kernel` |
| `application-api` | `kernel` |
| `control-ports` | `kernel`, `frame-contracts` |
| `application` | `kernel`, `domain-content`, `domain-scene`, `domain-timeline`, `domain-placement`, `application-api`, `control-ports`, `frame-contracts` |
| `runtime` | `kernel`, `control-ports`, `frame-contracts` |
| `adapters` | `kernel`, `control-ports`, `frame-contracts` |
| `presentation` | `application-api` |
| `apps-web` | `application`, `runtime`, `adapters`, `presentation` |
| `apps-offline` | `application`, `runtime`, `adapters`, `presentation` |
| `publisher` | `kernel`, `domain-content` |

`adapters` 是规则集合，不是允许适配器随意相互依赖的桶。各 adapter 只实现端口并依赖批准的平台库；多个 adapter 的组合在 root 完成。确有共用平台逻辑时，评审后提取该 adapter family 内部的私有库，不能从内容 adapter 偷用渲染 adapter 的内部类。`publisher` 内可有自己的文件系统 adapter；跨语言只共享 schema/测试向量，不将 Python 运行时依赖进浏览器。

外部依赖限制：`kernel/domain/application-api/frame-contracts/control-ports` 不使用 DOM、fetch、SDK、Worker、图形 API 或框架类型。application 允许注入端口，不直接取系统时钟/随机数/全局存储；需要时通过端口。runtime 可使用语言级集合和缓冲数据结构，平台 API 获取也交给端口/adapter。presentation 可使用 DOM/视图库，不能直接用网络、相机、定位和绘制 API。

composition root 通过 application 暴露的 factory 与依赖描述注入端口，不需要 import 所有领域内部类型。领域 public 规则、端口 DTO 和 API DTO 各为边界服务，允许有有意的数据映射；不为节省几行映射共享一个可写大对象。

## 3. 功能的真实前提

“必需”描述用例成立的条件；“可选”只在用户启用相应能力时加入。用例依赖能力，不依赖特定厂商实现。

| 功能 | 必需能力 | 可选依赖 | 应保持独立的能力 |
| --- | --- | --- | --- |
| 内容库/选择 | 清单读取、校验、选择用例 | 本地导入、远端搜索、缩略图 | GPU、相机、定位 |
| 普通预览 | 内容准备、可行绘制计划、普通帧源、场景 | 轨道控制、质量策略 | 空间 SDK、地图、账号 |
| 动态播放 | 时间规则、带时间语义的表示、相应 evaluator | 音频同步、循环/定位策略 | 空间定位；静态内容无需假时间轴 |
| 空间会话 | 宿主权限、会话/帧源、参考空间、可行图形组合 | 深度、平面、图像/地图能力 | 内容具体编码格式 |
| 放置/贴地校准 | 场景目标、候选来源、参考系、放置规则 | 平面/图像/手动高度；按策略择一 | 动态解码器、播放 UI |
| 缩放/旋转/撤销 | 场景命令、约束、修订记录 | 手势输入、编辑历史 | 相机；历史不能保存 GPU 资源 |
| 稳像/可见性策略 | 位姿输入、时间戳、空间 epoch、显示策略 | 原始/显示对照诊断 | 素材类型、抽屉是否展开 |
| 保存场景 | 版本化业务文档、存储端口 | 云同步、账号 | 活跃会话、图形设备 |
| 跨会话恢复 | 稳定定位器、对应 resolver、恢复策略 | 地图下载/鉴权服务 | 不能仅靠保存 XYZ；未解析前不可报告恢复成功 |
| 多对象 | scene 集合、资源预算、后端全局合成 | 批处理、空间层级 | 每对象各自一套相机/会话 |
| 多人共享 | 共享参考系解析、场景协议、时间/冲突策略 | 账号、服务端裁决 | 不与某个渲染格式绑定 |
| 诊断导出 | 结构化快照、限量事件、导出端口 | 报告接收服务 | 默认相机帧、上传权限 |
| 静态/离线发布 | manifest/schema、路径校验、构建器 | CDN、签名发布 | 浏览器 UI、相机、GPU |

“空间会话运行中”“内容已准备”“追踪正常”“动画播放”是正交事实，不能由其中一个推导全部。UI 根据可用动作读模型显示控件及不可用原因，不重复实现业务前置条件。

## 4. 横切能力的依赖方向

| 能力 | 放在哪里 | 约束 |
| --- | --- | --- |
| 错误与日志 | kernel 错误值；telemetry port；输出 adapter | 领域返回错误码/上下文；适配器清理资源；UI 将动作翻译为文案 |
| 配置 | root 读取并校验后注入 | 核心不读 location/localStorage/env；无全局可写 config |
| 能力探测 | host/graphics/spatial adapter；application 做规划 | 探测结果附范围/设备代次；支持 API 不等于用户已授权 |
| 缓存 | resolver/asset runtime 各自范围与预算 | 使用内容身份/表示/版本，不以 URL 作为唯一内容身份 |
| 事件 | 各模块有限公开通知，经显式订阅连接 | 不发布每帧原始数据；不用“某事件应该触发某事件”隐藏主流程 |
| 插件注册 | root 创建的可信能力 registry | 不执行内容文件提供的任意脚本，不开放全局 service locator |
| 安全边界 | 导入/网络/文件/报告的 adapter | 校验尺寸、版本、URL/路径、资源预算；外部数据不因类型声明而可信 |

## 5. 概念目录与公共入口

以下为后续迁移的目录建议，本轮不创建代码目录，也不要求立即拆包。

```text
apps/                   # web/offline/未来 native 的组合入口
src/
  kernel/
  domain/{content,scene,timeline,placement}/
  application-api/      # UI 可见的命令/查询/操作结果
  application/          # 按 select-content/start-session/place-node 等用例组织
  contracts/{control-ports,frame-contracts}/
  runtime/              # asset/session/frame/resource 的内部协作
  adapters/             # 按 HTTP、storage、codec、graphics、spatial/host 分家族
  presentation/         # 按内容库、观看、编辑、诊断等 feature 组织
schemas/                # manifest/scene/protocol；版本与正反例
tools/publisher/        # 构建和校验；不作为浏览器源码来源
```

每个模块一个显式公共入口；避免全仓 `index` 重导出产生隐性依赖。可选能力在 root 配置，不让应用代码通过动态字符串随意获取服务。首次可用 import 检查脚本/静态规则实现边界，选工具时再评审，不需要先引入复杂 monorepo 管理器。

## 6. 用变更范围检验设计

| 变更 | 应修改 | 应无需修改；否则审查边界 |
| --- | --- | --- |
| 增加一种静态模型格式 | schema/探测与 decoder adapter、表示兼容表、root 注册、夹具 | 放置流程、会话状态机、播放规则 |
| 换空间 SDK | provider/host adapter、能力映射、root profile、契约测试 | 内容 schema、场景编辑、UI 的厂商分支 |
| 增加渲染后端 | graphics adapter、表示上传、合成与目标兼容规划 | 保存文档、地面规则、UI SDK 调用 |
| 重做移动端 UI | presentation、API 读模型必要扩展 | 内容下载、会话清理、帧循环 |
| 增加桌面放置 | candidate source/placement policy、可用动作/引导 UI | 解码、GPU 纹理布局 |
| 本地存储换远端 | storage adapter、冲突/鉴权用例、root | 逐帧绘制；不能把网络 await 放入绘制 |
| 开启多对象 | scene 操作/预算、后端合成、交互选择 | 每种格式复制一份内容库/会话 |

当新需求改变业务语义，例如共享编辑冲突规则，修改 application/domain 是合理的。目标是让变化落在负责该语义的模块，而非承诺核心永不变化。
