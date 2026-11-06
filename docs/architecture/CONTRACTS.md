# 接口、状态与生命周期契约草案

> Proposed，2026-11-06。以下 TypeScript 为接口草图，省略 DTO 细节，不是可直接编译的实现或已发布 API。名称用于统一设计讨论。返回 [总览](README.md)。

## 1. 边界数据与唯一所有者

| 数据 | 权威所有者 | 寿命 / 可否保存 | 其他模块如何使用 |
| --- | --- | --- | --- |
| 内容描述与校准 | content domain；应用持有已校验版本 | 内容版本；可保存稳定引用 | 不可变值，不接触 fetch/Worker |
| `SceneDocument` | application 通过 scene domain 提交 | 文档修订；可保存 | 只读快照、命令携带 expectedRevision |
| 时间设置 | timeline domain 规则，由 application 提交 | 会话或文档；按产品策略保存 | runtime 将逻辑时间映射到单调时钟 |
| `PlacementIntent` | placement domain 规则，由 application 提交 | 可保存策略、定位器、相对变换 | 不保存 SDK 会话对象 |
| `RuntimeAnchorBinding` | 空间 runtime/adapter | sessionEpoch + referenceSpaceId 范围；不可当持久锚点 | 只向匹配空间输出已解析变换 |
| 选择/加载进度/可用动作 | application read model | 当前操作；不当权威场景 | UI 订阅降频变化 |
| 抽屉、焦点、拖动预览 | presentation | 界面寿命；偏好可单独保存 | 确认编辑再提交命令 |
| Worker/CPU buffer/GPU 数据 | asset runtime 与具体 adapter | lease/设备代次；不保存 | 只用资源 token，owner 负责退役 |
| 相机、帧源、图形设备 | 当前 session 的作用域 | 会话/设备寿命；不保存 | 一个活跃 owner；provider 驱动帧回调 |
| 当前帧/合成目标 | frame source / graphics binding | 仅当前回调有效 | 同步借用，不跨帧保存 |

领域状态不包含 Promise、DOM、Worker、媒体流和 GPU/SDK 对象。应用控制器可持有操作 Promise 和取消逻辑，但这些不进入可序列化 store。读模型是派生视图；更改读模型不得反向篡改业务文档。

建议的稳定数据形状：

```ts
// ID、矩阵、结果值属于 kernel；以下均为不含平台对象的 DTO。
type AssetKey = { hash: string; family: string; schema: number; variant: string };
type ContentRef = { asset: AssetKey; calibrationVersion: number };
type Node = { id: string; revision: number; content: ContentRef; localTransform: Transform; visible: boolean };
type SceneDocument = { schemaVersion: number; id: string; revision: number; nodes: readonly Node[] };
type PlacementIntent = {
  nodeId: string;
  policy: 'manual-plane' | 'surface' | 'image' | 'resolved-locator';
  locator?: VersionedLocator; // 命名空间、格式版本、稳定 ID；不含访问凭据
  offset: Transform;
};
type SpaceIdentity = { sessionEpoch: number; referenceSpaceId: string };
type DeviceIdentity = { id: string; api: 'webgl2' | 'webgpu' | 'cpu'; generation: number };
```

`AssetKey` 是实际内容字节与表示版本的身份，不以可变化 URL 作为身份；布局版本进入 variant/表示描述。校准版本属于 `ContentRef`，因此不能把新模型与旧脚底基准混用。URL、授权头和获取凭据留在 resolver，禁止写入共享场景。无需跨设备复现的偏好与场景协议分开。

类型归属也遵守依赖图：`AssetKey/ContentRef/Transform` 等仅含稳定身份与数值的最小值类型放在 kernel，校验/业务规则仍归各 domain；Node/SceneDocument 归 scene，PlacementIntent 归 placement，SpaceIdentity/DeviceIdentity 归 frame-contracts。application-api 与端口使用自己的边界 DTO 或这些稳定值类型，不 import 领域实现。程序化内置内容可用生成器版本与参数的确定性摘要作为身份，不要求先生成网络文件。

### 坐标与时间约定

- 业务世界使用米、秒、弧度，右手坐标、Y 向上；矩阵列主序，列向量，`worldFromLocal` 表示 local → world。内容源坐标在导入/校准边界显式转换。
- 普通预览世界与空间会话世界是不同参考系。任何空间变换必须带 `SpaceIdentity`；只有已知转换才能相乘，不能默认两个会话原点一致。
- 设备/SDK 的投影、视图与相机背景对齐由 host/graphics adapter 保留；深度范围、反向 Z 和 viewport 由 graphics binding 协商，不能通过修改投影“统一”后破坏相机对齐。
- 逻辑播放时间与跟踪/显示的单调时间分开，诊断中的墙钟仅用于日志。排序/求值请求写明采样时间、相机版本和空间/设备代次。

## 2. 应用 API：显式命令与读模型

```ts
// application-api：UI、脚本和测试驱动的唯一业务入口。
type Outcome<T> =
  | { kind: 'completed'; value: T }
  | { kind: 'failed'; error: AppError }
  | { kind: 'cancelled' };
interface OperationTicket<T> {
  readonly id: string;
  readonly finished: Promise<Outcome<T>>;
  cancel(): void;
}
interface ApplicationApi {
  read(): ReadModel;
  subscribe(listener: (model: ReadModel) => void): () => void;
  selectContent(input: SelectContent): OperationTicket<SelectionResult>;
  prepareSession(profileId: string): OperationTicket<StartReadiness>;
  startFromGesture(): OperationTicket<SessionSummary>;
  stopSession(): OperationTicket<void>;
  editTransform(input: EditTransform): Outcome<SceneRevision>;
  placeNode(input: PlaceNode): Outcome<SceneRevision>;
}
```

`finished` 完成表示业务操作已经完成、失败或取消，不能仅表示“进入队列”。进度在读模型中以 operationId 关联；UI 控制器临时持有 ticket，不能把它塞进持久状态。同步命令也明确返回版本冲突和无效前置条件，不默默忽略。

`ReadModel` 至少区分 desiredSelection 与 activeContent、sessionStatus 与 trackingStatus、加载状态与 playbackStatus；可用动作带稳定原因码。进度事件有界、可合并，UI 订阅应按变化批处理，诊断使用更低采样频率；帧数据不走该订阅。

### 用户手势是不能异步搬运的平台约束

普通命令可排队，`startFromGesture()` 是明确例外：UI 在原始点击处理器内直接调用 application API；application 必须在第一次 await、任务调度或事件分发之前，进入注入的 host gateway，调用需要手势的权限/会话 API。该入口本身返回 ticket，不先等下载或 SDK 准备。

`prepareSession()` 提前加载代码、探测兼容和准备无权限资源，完成后 UI 才启用开始按钮。gateway 的平台方法仍在真实手势栈中执行，UI 不直接调用 XR8 或浏览器权限 API。不设计可保存、伪造或重放的 `UserActivationToken`。

一次手势不保证能满足所有后续授权步骤；某些 API 会消耗激活或稍后才具备前置条件。此时进入 `awaiting-user`，由明确的“继续”按钮触发下一步，不在网络 await 后假装仍保留激活。规范依据见 [REFERENCES.md](REFERENCES.md)。

首次启动创建一个逻辑启动操作，后续“继续”调用推进该操作并返回同一 ticket，不并行创建第二个启动流程。每一步都复核当前状态和启动代次；业务方法不能靠注入的假手势值绕过平台判断。

## 3. 出站端口与能力规划

按消费方需求划分端口，下面是最小职责清单；仅为已用能力实现相应端口。

| 端口族 | 输入 / 输出 | 所有权与失败约束 |
| --- | --- | --- |
| `CatalogSource` | 清单定位 → 已验证候选元数据 | 取消可中断请求；未信任 JSON 在边界校验 |
| `ContentResolver` | 内容引用/获取策略 → 字节流或分块 lease | URL/鉴权由 adapter 管；限制字节量、超时、缓存 |
| `RepresentationDecoder` | 版本化字节 → 特定 family 的 CPU 表示 lease | 不创建相机/图形设备；输出大小受预算约束 |
| `AssetRuntime` | 内容描述、表示/设备计划 → 已准备资源 lease | 负责 decode/upload 的调度、背压与部分失败清理 |
| `SessionGateway` | 已准备计划 + 真实手势 → 会话获取结果 | 可返回需再次手势；迟到 session 也必须关闭 |
| `SessionControl` | 已获取 session lease → 启动/停止/生命周期通知 | 单活跃 session；停止必须收回循环/资源所有权 |
| `SpatialQuery` | 当前参考系与射线 → 候选快照；locator → 解析结果 | 每个结果带空间身份、质量和时间；不写业务文档 |
| `SceneRuntime` | 已提交业务快照对应的运行 DTO → 编译后的帧快照 | 不修改 domain；不依赖 UI；交换快照有修订号 |
| `GraphicsBackend` | 匹配设备的帧目标 + 运行快照 → 绘制/统计 | 管全局合成与 GPU 退役，不把原始句柄传回应用 |
| `DocumentStore` | 版本化快照 + expectedRevision → 保存结果 | 明确本地/远端冲突；不保存运行资源 |
| `Clock` / `IdSource` | 时间/ID 请求 → 值 | 测试可替换；业务不隐式读取全局时间 |
| `TelemetrySink` | 结构化采样、故障与操作摘要 → 有界输出 | 不阻塞帧；失败不阻止核心查看；默认不含相机图像 |

其中 runtime 可实现 `AssetRuntime/SessionControl/SceneRuntime`，再消费 decoder/graphics/frame source 等细粒度端口；适配器不反向 import runtime。端口 DTO 只依赖 kernel/frame-contracts；领域对象由 application 映射。暂不需要的端口不提前实现空壳。

能力描述包含：内容 family/schema/layout，静态/时间语义，图形 API/设备身份，所需 target/合成方式，空间跟踪/候选/locator 能力，以及内存与质量约束。application 的 planner 取这些能力的**可行交集**，输出带理由的 profile；不使用 `supportsAR: true` 或浏览器 UA 一项包办。

拒绝条件举例：decoder 无支持版本；表示无匹配 renderer；provider 提供的 WebGL 目标无法由所选 WebGPU 后端使用；所需定位器无法解析；准备资源超过预算。可降级项须由产品策略明确，例如降画质或转普通预览；不能静默以估计地面替代真实平面语义。

## 4. 逐帧路径与资源借用

```ts
// frame-contracts：不暴露 WebGLFramebuffer、GPUTexture、XRFrame 等平台类型。
type TargetToken = { id: string; device: DeviceIdentity; frameId: number };
type FrameContext = {
  frameId: number;
  displayTimeSeconds: number;
  space: SpaceIdentity;
  views: readonly ViewData[]; // 每视图投影/视图矩阵、viewport 与 target token
};
interface FrameSource {
  // callback 同步消费当前帧；异步任务只可复制需要的普通值。
  attach(callback: (frame: FrameContext) => void): FrameSubscription;
}
interface GraphicsBackend {
  render(frame: FrameContext, scene: RuntimeSceneSnapshot): void;
}
```

target token 只能被同一 graphics binding 中已注册且匹配 `device.id/api/generation/frameId` 的后端解析。root 把兼容的 host 与 renderer factory 连接到同一 binding；真实目标留在该适配器家族内部。这里的 token 不是跨 API 通用纹理，也不是全局服务查找器。跨平台共享资源必须有专门 bridge 和验证，不能用类型断言实现。

当帧 source 拥有调用时机。SDK/WebXR 的帧和目标只在其允许的回调范围内借用；运行时不得将它们放进下一帧队列。多视图在本次 frame 内分别提交；不能只为普通单目 canvas 设计隐含默认 framebuffer。

热路径顺序：读取最近已提交运行快照 → 使用当帧相机/空间与逻辑时间 → 可见性/求值 → 后端合成 → 采样统计。绘制中不 await 网络、解码、持久化或排序；排序以有界在途请求异步更新，按有效性判断是否接受结果。超过允许误差时采用已定义策略：保留上一排序、隐藏不可信内容或降级，不能无限积压请求。

模型动态求值、排序和绘制是否在 GPU 上，由具体后端决定；高频数据保留在适配器的紧凑缓冲中，不经过 UI store。边界的 DTO 不意味着每帧复制全部模型。合成对象间的透明顺序由后端负责，不通过业务层节点遍历顺序代替。

图形状态契约须声明绑定目标、viewport、深度、blend、颜色空间/预乘 alpha、清屏权与状态恢复。8th Wall 共享上下文应由专用 adapter 遵守其契约；不在通用运行时加入 `bindFramebuffer(null)` 等平台假设。

## 5. 操作相关性、并发和内容切换

不同版本只解决不同问题，不能用一个 `currentVersion` 使所有工作互相失效：

| 标识 | 失效范围 |
| --- | --- |
| `operationId/requestId` | 一次用户操作 / 一个子任务的进度与完成 |
| `selectionGeneration` | 选择被替换后，旧准备结果不可成为当前内容 |
| `documentRevision/nodeRevision` | 编辑或替换资源提交的冲突检测 |
| `sessionEpoch/referenceSpaceId` | 会话结束、重定位参考系改变后的候选/锚点/位姿 |
| `device.generation` | 上下文/设备丢失后的 GPU 资源、上传、目标 |
| `AssetKey/layoutVersion/chunkId` | 缓存命中、解码结果与分块结果对应的实际表示 |

每个任务校验相关的最小集合。收起面板不取消下载；换设备不一定丢弃有效内容字节；重扫定位不得接纳旧空间候选。取消信号用于节省工作，版本检查用于保证正确性，两者不能互相替代。

以切换内容 A → B → C 为例：

1. application 记录 desiredSelection=C、生成新的 selectionGeneration，取消 B 的业务请求；A 是 activeContent，尚不立即伪装为 C。
2. planner 校验 C、校准版本和设备兼容；runtime 按预算获取字节、解码、上传，在作用域内登记每项资源。
3. B 的不可取消回调迟到时检查 token，只清理它自己的资源，不改变 C 的进度、错误或场景。
4. C 就绪后重新检查 selectionGeneration、目标节点、预期修订、会话和设备代次，原子提交内容引用 + 校准 + 运行资源映射。应用读模型更新 activeContent。
5. A 从新帧快照移出；后端按最后使用进度安全退役 A，释放对应预算。

prepare → commit → retire 不意味着始终保留双份资源。预算允许时可保留 A 到 C 就绪；低内存配置可先卸载/隐藏 A，再准备 C，UI 明示过渡。失败后恢复 A 可能需要重新加载，不能承诺零成本回滚。

切换期间的变换编辑采用明确 `ReplaceAssetPolicy`：默认基于提交时最新变换保留用户操作，但重新验证尺寸/支点约束；依赖旧校准的变换须重算或返回冲突。禁止用开始加载时捕获的旧场景覆盖后续编辑。场景提交按文档/节点范围顺序化，下载与解码可并行；没有阻塞帧循环的全局事务锁。

## 6. 会话与内容状态机

| 会话状态 | 进入条件 / 允许动作 | 离开条件 |
| --- | --- | --- |
| `idle` | 无会话 owner；可准备 | 选定 profile → preparing |
| `preparing` | 无需权限的代码/能力准备；可取消 | 就绪 → awaiting-user；失败 → failed |
| `awaiting-user` | 显示开始/继续按钮 | 真实手势 → starting；取消 → stopping |
| `starting` | 正在申请/获取会话；所有结果带启动代次 | 获得并接管 → running；需下一步 → awaiting-user；失败/取消 → stopping |
| `running` | 唯一会话/帧源拥有者；追踪质量另行变化 | 平台挂起 → suspended；停止/失败 → stopping |
| `suspended` | 不绘制过期帧；保持或释放资源按 host 契约 | 恢复并重验证空间/设备 → running；停止 → stopping |
| `stopping` | 拒绝新帧提交；取消工作并回收资源 | 全部 lease 已收回 → idle 或 failed |
| `failed` | 清理结束后的错误读模型 | 重试先按 idle/preparing 流程，不复用未验证句柄 |

失败发生在任意活跃状态都先执行 stopping；清理未完成时不能宣称已可重新开启相机。取消后的权限弹窗/会话申请可能仍会返回：gateway 必须关闭迟到对象，应用忽略其状态写入。超时只改变当前操作结果，不把底层工作假定为已经物理消失。

`stopSession().finished` 必须等 owner 确认不再有活动会话/帧回调、已取得资源已释放，才报告 completed。无法取消且尚未返回的会话获取会继续占用启动互斥权，读模型保持 stopping/说明等待或重新加载；不能因超时释放互斥权后又接纳迟到会话。内容取消 ticket 可先报告取消，但原作用域继续负责迟到资源清理，并有独立的资源诊断记录。

内容资源状态独立为 `unloaded → resolving → decoding → uploading → ready → retiring → unloaded`，每步可失败/取消并进入清理。CPU 缓存可跨会话有效，GPU ready 只对匹配设备代次成立。播放状态独立为 playing/paused/seeking；追踪独立为 unavailable/limited/normal，恢复策略不改逻辑时间含义。

## 7. 资源获取、释放和故障恢复

资源管理采用分层作用域：app → session → asset/worker operation → frame borrow。可跨 session 的字节缓存属于 app，有单独预算；不能通过错误的父子关系使停止会话删除所有有效缓存。

- 每项资源只有一个释放 owner；其他模块借用或持有显式引用 lease。成功获取立即登记，部分失败按逆序释放，release 幂等且重复调用不重复销毁。
- ArrayBuffer 转移到 Worker 后原 owner 不再读取；返回或销毁有明确协议。取消后也处理迟到消息的 ownership；SharedArrayBuffer 不作为基线依赖，后续采用时另写同步和部署契约。
- GPU 退役由后端决定安全时机；不为通用资源接口强制 `glFinish`、同步 readback 或每帧等待 fence。设备丢失直接使旧代次 token 无效，由 owner 清理 CPU 账目并按策略重建。
- 停止先关闭未来回调入口、停止帧派发并取消在途任务，再按 backend/host 契约释放资源与关闭会话。若 SDK 要求在设备活着时销毁资源，则先销毁这些资源；不能写死“一律先停 SDK”。最终收回会话和图形设备的唯一 owner。
- 空间 reset/recenter 发布新的 space identity，失效候选/显示滤波历史；可重绑定的定位器重新解析，不可恢复的会话锚点要求重新放置。不能悄悄把旧变换当作新世界坐标。
- 可恢复图形故障尝试有限次数重建；不支持、校验失败、权限拒绝等不自动无限重试。SDK 无法干净关闭的情况标为需重新加载，不再叠加另一个全局实例。

## 8. 持久化、协议与外部数据

保存包使用 `schemaVersion + producerVersion + documentId + revision`，内容引用包含 hash/表示版本，定位器包含 provider namespace/版本。读取先验证再迁移；未知新版本明确拒绝或只读，不能悄悄丢字段。迁移保持原始副本，写入采用原子替换或存储事务；远端保存另定义 expectedRevision 冲突协议。

对象变换、播放设置、locator 和 UI 偏好可以分别存储；缓存索引不是权威内容库。SDK session ID、GPU token、Worker message ID、相机帧和一次性凭据不写入场景。业务 snapshot 与运行时 snapshot 是不同协议，不能直接 JSON.stringify 全局状态作为保存方案。

消息边界一律校验协议版本、类型、长度、有限数值、资源预算和所属操作；解码器失败不能继续把部分数组交给 renderer。输入内容可携带元数据，不能携带执行插件；插件由受信任构建/注册入口提供。文件/URL 校验、报告大小限制、鉴权和日志脱敏由对应 adapter 完成。

## 9. 错误传播与恢复动作

`AppError` 建议字段为 code、stage、operationId、scope、retryability、userAction，以及限量开发细节。领域错误表达规则失败；adapter 将平台异常映射为稳定错误码；application 决定影响范围和恢复动作；presentation 负责可读文案。

| 故障 | 影响范围 | 默认动作 |
| --- | --- | --- |
| 当前内容准备失败 | 对应选择操作/节点 | 保留旧内容或显示可重试占位，取决于预算策略 |
| 追踪暂时受限 | 当前空间显示 | 限制放置/隐藏不可信内容，保留业务文档；不误报解码失败 |
| 设备/上下文丢失 | 当前设备资源 | 失效 GPU 代次，重协商/重建；CPU 缓存按预算保留 |
| 会话权限拒绝 | 本次启动 | 结束操作，给设置/再次点击说明，不自动反复弹窗 |
| 存储冲突 | 保存操作 | 返回冲突版本，用户/策略选择合并或另存 |
| 诊断上传失败 | 本次报告 | 可本地导出，不终止查看 |

通知是已发生事实或进度，用显式订阅传递；关键因果流程由命令/调用表达，不依赖全局事件总线猜测谁会响应。所有订阅、计时器和回调都归资源作用域管理。
