# PICO 独立离线演出 App 打包设计

制作和现场操作见[制包与安装手册](RUNBOOK.md)。[B3110 验收记录](ACCEPTANCE.md)列出已验证的成品、探针结果和待佩戴项目。下文保留设计时的基线和后续规划。

## 已确认的产品决议（2026-12-17）

1. **采用路线 A。** 从桌面图标启动 Android 宿主，经 `127.0.0.1` 只读 Range 服务在 PICO Browser 打开门厅，点击一次「进入剧场」并按系统提示授权。首轮同时提供路线 B 的 OS 6 内嵌 WebView 探针。
2. **双形态分发。** 签名后不超过 1,792 MiB 的小剧目可交付单个 APK。超限大剧目或多序列交付 `Show.apk`、`offline-manifest.json`、`offline-manifest.sig` 与每片最多 1 GiB 的数据。一次验签导入私有存储后即可拔 U 盘。保留画质、分辨率、手势和透视，禁止为装进单包而降档。
3. **首批目标为 PICO Space Pro**（Swan / B3110，OS 6.3.1，Android 16，arm64-v8a），验收星穹剧场和真实拉丁舞大序列。断网回环 WebXR、后台存活与双眼观感须由佩戴者在该机型验证。

## 1. 交付边界与环境基线

### 观众拿到什么

| 交付物 | 适用场景 | 初次部署与日常操作 |
| --- | --- | --- |
| `Show.apk` | 选定剧目及宿主均在单包预算内 | 文件管理器安装一次。资源在 APK 内原位读取，首启无需解包整站 |
| `Show.apk`、`offline-manifest.json`、`offline-manifest.sig`、`media-*.bin` 同目录 | 单条 1 至 4 GiB 以上序列、多剧目巡展 | 通过 U 盘一次导入所选版本，或由布展脚本部署。验完后可移除介质，演出时只需头显 |
| 同签名的基础 APK 与资源 split APK 集合 | 有 ADB 或受管安装器的批量部署，后续可选 | 一次安装事务提交全套。普通文件管理器逐个点击不适用 |

默认只展示星穹剧场和勾选的剧目，经典交互示例另选。编辑、上传、素材同步、训练和编排都留在制作端。运行时不用电脑、ADB、端口反转、局域网、域名、远程许可服务、CDN 或用户安装的根证书。APK 仍需 Android 代码签名。系统固件、XR 合成器及已安装的兼容浏览器属于设备前提。若现场没有合格运行时，安装检查应明确拒绝，不能要求观众联网补组件。

本方案承诺应用断网可用。浏览器自身的更新或联网行为由系统控制。要求整机完全无外联的场地应断网并验证冷启动。主题素材的离线再分发权须在制包前确认。

### 只读核查记录

2026-12-17，工作树 `letumoon/offline-pico-package`，基准 `3c3955e`。通过文件、命令路径、`adb shell getprop`、`dumpsys package`、`cmd package`、`dumpsys webviewupdate`、`df` 和挂载信息核对。未读取头显内的用户文件，未安装、启动或停止应用，未更改网络、权限、端口转发或现有服务。

| 对象 | 观测值 | 结论边界 |
| --- | --- | --- |
| 在线头显一台 | Pico B3110，`ro.product.device=swan`，系统显示 6.3.1，Android 16 / API 36，单一 ABI `arm64-v8a`，页大小 4096 B | 用作 Swan 首测机。未把代号推断为 PICO 4 或 4 Ultra |
| 浏览器 | `com.picoxr.browser` 5.0.0，versionCode 1037744977，targetSdk 35。MAIN/LAUNCHER 为 `.platform.BrowserActivity` | 仅确认组件存在。运行时用包名限定 VIEW，避免锁死内部类名 |
| 回环 URL | 查询 `ACTION_VIEW` + `CATEGORY_BROWSABLE` 及 `http://127.0.0.1:8765/ar/xr/premiere.html`，唯一匹配 `com.picoxr.browser/com.google.android.apps.chrome.IntentDispatcher` | 查询不产生导航。尚无明文 HTTP、XR 授权或首帧通过的证据 |
| 系统 WebView | `com.android.webview` 138.70.18-rc.g723b1361，targetSdk 35 | 与浏览器包分开记版本。版本号无法证明当前 APK 有沉浸权限 |
| 存储 | `/data` 为 f2fs，`/sdcard` 经 FUSE。两处均报约 448G 总量、356G 可用 | 同一容量不可相加。未探测安装器最大文件、单应用配额、OTG 文件系统或可写目录 |
| Windows 制作机 | Python 3.15.2、Node 24.22.1、ADB 35.0.2。SDK 平台 28、29、34、35、36，Build Tools 30.0.2、34.0.0、35.0.1、36.0.0 | `ANDROID_HOME` 有效。`java`、`javac`、`gradle`、`sdkmanager` 未在 PATH 中解析 |
| JVM 与缓存 | `JAVA_HOME` 指向 OpenJDK 24.0.1，另有 JDK 17.0.16。找到 Gradle 8.7 分发和 AGP 8.5.1 JAR | 仅确认文件存在。尚未验证完整离线构建依赖、签名身份或可安装性 |
| 项目数据 | 本工作树无 `local-shows/`、`local-media/`。内置 `id01/model.ftc` 为 23,470,898 B，重算 SHA-256 与配置一致 | 可以从内置剧目起步。下文拉丁、蒙古、敦煌为容量与跨片测试场景，未在此工作区验证这些素材 |

目标矩阵按 **机型 × 固件 × 浏览器或 WebView 版本** 建档。Swan、PICO 4、PICO 4 Ultra 各自验收，后两者本次未接入。仓库[既往测试](../lumina-v2/PROGRESS.md)记录过 B3110 支持查询成功但 XRSession 一直未返回，也记录了 HTTPS Wi-Fi 下的测试。两者都不能替代这次断网验收。

## 2. 路线选择与启动过程

### 同一套准入条件

所有路线都须在清空页面缓存后独立冷启，实际取得 AR 与 VR 会话、手部关节和双眼帧，连续读跨 4 GiB 的素材并恢复中断，保持现有画质。以下比较依据平台文档和仓库实现，尚未制作原型。

| 路线 | 主要收益 | 代价与淘汰条件 |
| --- | --- | --- |
| A. Android 宿主 + 回环 HTTP + PICO Browser，首选 | 继续走项目已用的浏览器、同源模块、Worker、fetch、WebXR 和诊断路径。宿主只负责内容交付 | 有应用切换与浏览器界面。若断网拒绝回环、沉浸时宿主被冻结或目标固件丢失手势，停止该机型发版 |
| B. PICO OS 6 宿主内嵌 WebView | 同一 Activity 控制返回和全屏，服务与页面同生命周期。可复用相同的文件表与 HTTP 响应器 | 需逐机验证 WebXR 权限、合成路径、UA 分支、音频、Worker 和实际画质。普通 Android WebView 不具备本项目可假定的 XR 保证 |
| C. 自带 Wolvic 类浏览器运行时或 GeckoView + XR 集成 | 可固定内核版本和应用外观 | 嵌入 GeckoView 还需设备 XR 后端、输入、合成、权限和更新维护。未证明 PICO 透视与手势等价前不投入量产 |
| D. PWA + Service Worker + OPFS | 更新网页方便，可缓存小资源 | 存在首次装载、离线安装、站点配额、清除和逐段响应问题。清站点数据后没有独立介质可冷启，无法作为唯一交付物。见 [MDN 存储配额](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) |

[PICO Web 平台说明](https://developer.picoxr.com/document/web/)将 OS 6 的 Web App Runtime、PICO Browser 和 WebView 都列为支持 WebXR 的运行时。因此 Swan 首轮同时做 B 的最小验证，优先复用同一回环站点，明文策略仅准许回环并做负例测试。若要求单应用或 A 的后台生命周期失败，且 B 达到同一验收线，则该机型选 B。若回环本身被禁，B 可再试应用内 HTTPS 虚拟源拦截，请求须完整传递 HEAD、Range、状态码与 Worker 资源，禁止信任任意证书。任一路线缺少关键能力均标记不支持。旧固件单独判定。

### A 的运行边界

`LauncherActivity` 注册 `MAIN` 和 `LAUNCHER`，提供本地图标，管理导入、版本选择与返回。`ShowService` 持有一次运行所用的只读内容快照、套接字和文件描述符。浏览器独占 WebGL2、XR 会话、音频和交互。宿主不创建第二个 XR 会话，不转码，不代理合成帧。

1. 点击桌面图标。Activity 检查内容版本和浏览器包，显示剧名、空间需求或缺片提示。首次导入和完整性检查完成后，才在 Activity 可见时启动服务。
2. 服务立即进入前台并显示可停止的通知，绑定 IPv4 `127.0.0.1`。在同一监听套接字就绪后，自测目录 HEAD、一个 JS 模块和一个精确的媒体区间。失败留在启动页。
3. Activity 用 `ACTION_VIEW`、`CATEGORY_BROWSABLE` 和 `setPackage` 打开会话地址。对 Android 包可见性只声明必要的 `<queries>`。失败或解析到未知包时显示诊断，禁止把授权地址发给任意浏览器。
4. 门厅完成能力探测和剧目预检后启用「进入剧场」。保留 [app.js](../../ar/xr/premiere/app.js) 在点击事件中先调用 `audio.unlock()` 和 `host.start('premiere', mode)` 的顺序。不可先等待下载、校验或异步权限弹窗再请求 XR。
5. 结束 XR 后回到选剧页，允许重播、换剧和导出。关闭站点或停止服务时取消读请求，释放快照，失效本次会话地址。

### 为什么回环不需要用户导入 TLS 证书

[Secure Contexts 的判定算法](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy)将 `127.0.0.0/8` 列为潜在可信来源。直接打开顶层 `http://127.0.0.1:<port>` 预期可进入安全上下文，避免 DNS、局域网 IP 和证书信任链。该例外不加密流量，也不适用于普通局域网 HTTP。宿主的明文网络配置无法改变另一个应用中浏览器的策略。

第一轮用正式路径逐层判断，任何一层失败均保留错误名和阶段。

| 层 | 通过证据 |
| --- | --- |
| 来源 | 断网后最终 URL 未被升级、重定向或拦截。`window.isSecureContext === true`，实际执行 `crypto.subtle.digest` 并比对已知摘要 |
| 加载与计算 | 同源 ESM、动态 import、普通及实际用到的模块或 Blob Worker 均执行并回传校验值。WebAssembly、WebGL2、KTX2 和音频探针可用。实际请求返回 206 和完整头。以上能力都要独立测试 |
| 沉浸 | `navigator.xr` 存在，分别检查 `isSessionSupported`，在两次真实用户点击中分别申请 `immersive-ar`、`immersive-vr`。按[WebXR 用户激活规则](https://www.w3.org/TR/webxr/#user-activation)完成授权，记录会话、`local-floor`、首个有效 pose、双眼视图与连续帧 |
| 交互 | [WebXRSessionHost](../../ar/spatial/webxr-host.js) 对剧场要求 `local-floor` 并可选 `hand-tracking`。对手势演出仍须验证 `inputSources[].hand`、关节姿态、手势识别、真实透视与 VR 切换。单独 VR 会话无法证明 MR。禁止靠临时启用实验标志通过 |

### 浏览器在前台时如何维持播放

依据 [Android 前台服务启动规则](https://developer.android.com/develop/background-work/services/fgs/launch)，由可见 Activity 发起 `startForegroundService`，服务立即 `startForeground`，不把大文件校验放在提升前。服务设 `exported=false`。声明 `INTERNET`、`FOREGROUND_SERVICE`，按版本处理通知渠道及通知权限，应用内始终提供停止按钮。

API 34 及以上拟以 `specialUse` 描述「用户主动开启、持续向本机 XR 浏览器提供离线演出素材」，声明 `FOREGROUND_SERVICE_SPECIAL_USE` 与 `android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE`。须核实[服务类型适用条件](https://developer.android.com/develop/background-work/services/fgs/service-types)及目标渠道审核。音频由浏览器播放，不冒用 `mediaPlayback`。`dataSync` 有[运行时限](https://developer.android.com/develop/background-work/services/fgs/timeout)，不作为常驻手段。

前台服务仍可能被系统或用户终止。`onPause` 只代表切到浏览器。结合活动连接、最近读取、页面存活探测和用户停止动作判断退出，禁止仅凭失焦停服。建议首版每 15 秒读取极小的同源状态，空闲宽限至少覆盖最长节目与息屏恢复，初设 10 分钟，真机验证计时器冻结。通知「停止」立即生效。服务被杀后不从后台偷偷拉起浏览器。网络中断时页面终止加载并提示从图标重开，新会话重新预检和授权。旧版文件不可拼接续播。冷启、摘戴、休眠、内存压力和系统强停分别记录。

## 3. 大文件存储与 Range 读取

### 先决定装在哪里

| 约束 | 制包行为 |
| --- | --- |
| ZIP32 | 目录偏移、单项大小等受 32 位字段限制，条目数也有上限。[Android 签名验证源码](https://android.googlesource.com/platform/frameworks/base/+/master/core/java/android/util/apk/ApkSigningBlockUtils.java)明确拒绝 ZIP64 APK。禁止把 ZIP64 或多个小条目当作突破总偏移上限的办法 |
| 2 GiB 风险 | 有符号 32 位路径可能在工具链、安装器或读取环节溢出。首版建议**签名后 APK 最大 1,792 MiB**，预留打包与安装余量。这是产品保护值，未测得 Android 统一的 2 GiB 安装上限 |
| 渠道 | [PICO 上传规则](https://developer.picoxr.com/document/distribute/upload-a-build/)列出 APK 3 GB、主 OBB 1 个且最大 4 GB，资源页可另传至多 30 个文件。[Google Play 传统扩展包](https://developer.android.com/google/play/expansion-files)为 main 和 patch 各最多 2 GB。渠道用 GB 标注，不能据此推断某台 PICO 侧载一定成功 |
| 多剧目或单条超限 | `auto` 先计算全部依赖、对齐填充与签名余量。构建前预计超限或成品越限就把大媒体移入伴随包并重新验证。强制 `apk` 模式超限须报错并列出最大文件。分片默认 1 GiB，可经 FAT32 介质运输，逻辑长度使用 64 位 |

**单 APK** 在 `assets/offline/` 下放未压缩媒体或只含原始字节的 `.bin`，配置 `androidResources.noCompress` 覆盖 gsseq、ftc、pcm、bin 和所有需直接定位的扩展名。小型 JS、HTML 可压缩，按需读入有界缓存。签名前按 ZIP 本地头数据起点给大媒体设置 4096 B 对齐，逐项核对 `dataOffset % 4096 == 0` 和 `STORED`。若用自定义打包步骤，先填充对齐、再签名、再只读验证。常规 [zipalign](https://developer.android.com/tools/zipalign) 末位 `4` 指 4 字节，`-P 16` 针对未压缩 so，均不能证明普通资产已按 4 KiB 对齐。其他页大小设备单独测试。对齐是读取优化目标，非 Range 正确性前提。

**伴随包** 只承载数据。APK 固化前端、可信公钥、兼容协议和预期版本信息。原始分片按摘要引用，签名清单指定逻辑文件到片段的映射。U 盘按顺序导入应用私有存储，边读边哈希并写入最终分片的临时名，只在校验后原子改名。无需解压，也不在头显重新合并为巨型文件。移动介质拔出后仍能运行。导入需要一次复制，私有目录只保留一份有效数据。安装暂存、同机 Downloads 源文件与回滚版本另计空间。

**受管变体** 可将每片放进同包名、同版本、同证书、不同 split 名的资源 APK，安装前验证 split 依赖和唯一资源名。或把原始数据按渠道约定放入 `main.<expansionVersion>.<package>.obb`，仅对由安装器正确就位、`getObbDir()` 可读且可随机定位的设备启用。扩展文件必须在本地完整提供。避免 Play 下载器、运行时联网和要求用户手动写 `Android/obb`。对可被外部替换的介质，首选导入私有存储，若原位使用则需分块认证并锁定已验证内容。

### 文件映射和传输

把每个公开路径解析成 `LogicalFile(bytes, mime, sha256, spans[])`。每个 `Span(logicalStart, length, blobId, blobOffset)` 指向已打开的只读对象。表内区间使用左闭右开，首段从 0 开始，连续无重叠，末尾恰为 `bytes`。每次相加都做溢出和物理边界检查。Kotlin 使用 `Long`，JS 元数据须为安全整数，禁止用位运算截断文件偏移。

- APK 用 [AssetManager.openFd](https://developer.android.com/reference/android/content/res/AssetManager#openFd(java.lang.String)) 取未压缩条目，读取 [startOffset 和 length](https://developer.android.com/reference/android/content/res/AssetFileDescriptor)。原始 APK 文件描述符上的物理地址是 `startOffset + blobOffset + (logicalPosition - logicalStart)`。外置裸片的 `startOffset=0`。若通道已经以条目为基准，不能再加一次起点。
- 区间请求二分定位第一片，按交集顺序输出，每个请求单独持有位置和剩余长度。优先原始文件通道到 SocketChannel 的 [transferTo](https://developer.android.com/reference/java/nio/channels/FileChannel#transferTo(long,long,java.nio.channels.WritableByteChannel)) 或可用的 sendfile。循环处理短写、背压和取消。若返回零且套接字可写仍无进展，切换到绝对位置读与复用的 64 KiB 缓冲。禁止共享可变 seek 游标、整段 mmap 或把整片读入堆。
- “零拷贝”指无整包解压、无整条序列副本，并尽量走内核传输。浏览器网络栈、帧重组、解码和 GPU 上传仍有复制。记录快路径字节数、回退次数、内存峰值和读延时。限制并发与排队，给音频和元数据预留通道。浏览器取消时立即释放本次流，不能关闭其他请求持有的文件。

例如一条 5 GiB 序列按 1 GiB 分片。`bytes=4294967292-4294967303` 跨越 4 GiB，依次取第 4 片尾 4 B 与第 5 片首 8 B。对外只有一条 `206`，`Content-Range: bytes 4294967292-4294967303/5368709120`，`Content-Length: 12`。强 ETag 在整条序列所有区间上相同。

### HTTP 合约

复用 [show_http.py](../../show_http.py) 的单区间语义和 [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5)。实体 ETag 固定为双引号包裹的逻辑文件小写 SHA-256。`HEAD` 返回与对应无区间 GET 一致的长度、类型、ETag、`Accept-Ranges: bytes`，无正文。全量 GET 为 200，匹配的普通条件请求可返回 304。支持闭区间、开放尾部、后缀及尾端钳制。无效、越界或多区间按仓库约定返回 416、`Content-Range: bytes */N` 与零长度。`If-Range` 只在强匹配时续读，失配按整件 200 流式响应，客户端会取消并报版本变化。

[RangeSource](../../ar/xr/premiere/remote-sequence.js) 每次最多 8 MiB，超时 20 秒，后续请求带 `If-Range`。它要求同源、无跳转、精确区间、稳定强 ETag、无内容编码或 identity。设置确定的 `Content-Length`，避免分块传输和动态压缩。媒体 URL 禁止查询串和片段。v1 至 v4 走 `RangeFile.slice`，v5 走 `RemoteSequence`。PCM 使用同一个读取器。8 MiB 是单请求上限，帧和索引可跨请求，内存预算仍须按最大重建帧计算。

## 4. 从剧目生成离线包

### 制作入口和输出

示例用两个真实内置 ID。`--check-only` 只解析和预检，正式构建去掉该参数，`--classic` 另加交互入口。

```powershell
python tools/offline-pico/package.py --show neon-arena --show prism-nova --default neon-arena --format auto --target pico-space-pro --output "$HOME/LuminaReleases/demo-01" --check-only
```

编排台在 PC 已保存剧目旁提供「生成 PICO 离线包」。操作员选择剧目、首映、目标机型和是否带经典交互，界面显示依赖、预计安装峰值、阻断原因与进度。首版导出只含 ID、revision、ETag 和选项的任务单，由本机工具关联打开。完整版的本机制作服务在可见授权会话内调用同一 CLI，限回环、同源、Bearer、固定参数和指定输出根目录，禁止任意命令、路径、密钥和用户上传的脚本。静态站点只导出任务单。签名由制作端密钥库完成，令牌和私钥不进入任务单、日志或 APK。

### 解析依赖并固化快照

1. 在选定工作区按 [ShowStore](../../show_store.py) 的顺序取 `local-shows/items/<id>.json` 覆盖稿，缺省才调用 [derive](../../show_blueprint.py) 派生内置剧目。也可从已授权的制作服务读取同一版本。核对 ID、revision、ETag 与默认项，去重后保留选择顺序。读前读后版本不一致就中止。对无外置媒体的剧目允许空媒体库，对缺失 ID 禁止补默认演员。
2. 对源站先复用 [package-ar.py](../../tools/build/package-ar.py) 的目录、引擎、道具、Three、五舞台及入口校验。保留 `STAGE_IDS` 与公开站点拒收本地序列的约束。只在独立输出树生成裁剪目录，绝不把 `.gsseq` 拷入公开 `ar/`，不改舞台 `show.json`、`manifest.json`，不把裁剪结果送入要求五台齐备的公开站点校验。
3. 以下表为依赖边，逐项展开到无新资源。每条边保留剧目 ID、JSON Pointer、来源文件与逻辑 URL。按内容摘要去重物理存储，保留各 URL、MIME 和授权说明。同路径不同内容、大小写冲突、目录逃逸、符号链接、外部 URL 或无法解析的动态路径都阻断发布。
4. 从只读源流式构建，固化所有 JSON 的最终 UTF-8 字节，按最终路径重读、验签、验摘要、回放 HTTP 请求。先在专属临时目录写完，再发布到新的版本目录。取消或失败不得覆盖上个可用包。

| 起点 | 必须展开的引用和边界 |
| --- | --- |
| 剧场入口 | `xr/premiere.html`、CSS、相对 ESM、动态 import、`new URL`、Worker、生成的 FTC 核、排序与序列解码器、Three、Meshopt、Basis/KTX2 转码 JS 与 WASM、Rapier、本地字体与许可证、`objects/stage/intro.json`、两种 `premiere/audio/probe`、每个选中舞台的 `xr/review/<stage>.jpg`。保留 `show-blueprint-data.js`，不引入 JSON import attributes |
| `stage.id` 与 `mainTrack(audio)` 引用的舞台 | 从 `content/stages/catalog.json` 取唯一条目，保留其 `resources`、`files` 和递归引用的 license、`_shared/lumina-sc.woff2` 与 OFL。普通舞台保留普通和 premiere 两套 GLB/HDR，因为 [selection](../../ar/xr/objects/stage/assets.js) 在读节目单时也走普通选择。保留 `show.json`、原声、所有 stinger 的 Ogg/M4A 和混响 IR。校验 GLB 不外链 |
| `neon-arena` | 取程序化描述与节目单，其 `resources` 已指向 `prism-nova/audio/` 的主曲、8 组短音效与 `space.wav`。按引用保留音库与许可证。仅为共享音频无需把棱镜整座舞台列成可选项。独选竞技场的测试应确认不含棱镜 GLB |
| `cast[0].source` | catalog 取配置、相对 `asset`、FTC 与标定。本机演员取 `local-media/sequences/<id>/{manifest.json,actor.gsseq}`。按 [runtime.prepare 和 mount](../../ar/xr/premiere/runtime.js) 保留非空 4DGS 目录和默认 `id01` 全套，即使全部主演来自本机。拒绝 `?cast=` 临时替换绕过选择 |
| `tables` 和 `props` | 按资产 ID 解析对象目录里的 PLY、OBJ、physics、collider，展示桌另取 [table.js](../../ar/xr/objects/table.js) 固定的 `display-table.ply`。即使无道具，[loadCatalog](../../ar/objects/assets.js) 仍拒绝空 items。MVP 保留内置五件轻量道具和桌子，扩展只带所需项。预算按实例计数 |
| 音轨和图像 | [trackSlots](../../ar/xr/show-timing.js) 解析 `mainTrack ?? source`、`introTrack`、`transitionCue`。每条本机音轨取 `audio/<id>/track.json` 和 `track.pcm`。`imageSlots` 覆盖片头 logo、页面图片、艺人肖像和签名，取 `images/<id>/image.json` 与 `image.png`。所有非空 ID 必须可解码，即使运行时有剪影回退 |
| 经典交互可选 | `xr/index.html`、`xr/objects/` 可达模块、手部及物理资源、预设、五件道具和展示桌、`content/environments/catalog.json`、雪景的全景或六面及校验元数据。包含所有仍能从该入口切换到的环境、演员和舞台，或将菜单严格限定为已打包集合 |

解析器用 HTML/CSS/JS 依赖图加显式动态资源规则，再用断外网的浏览器回放核对。仅靠正则或一次首屏请求会漏掉后半程音效、流程分支和 Worker。只带需要的运行时及其许可证。去掉 PC 编辑器、测试、bench、证书安装页、远程上传、无关演员、开发样例和整套 review 页面，保留上表缩略图。可选目录遵循 [read_catalog](../../show_store.py) 的有效项规则，禁止整目录兜底复制。

### 打包时拦截坏素材和超预算

| 校验层 | 拒绝条件 |
| --- | --- |
| 蓝图 | 调用 Python `validate` 与 JS `validateShowBlueprint(show, catalog)`、`compileCueSheet`。运行 `node tools/shows/validate-show.cjs <快照>`，有原版时加 `--against <原版>`。保留 v1/v2、作者、备注、锁定项与锚点。超 256 KiB、结构错误、资源缺失、锁定变化、`picoVerdict=block` 均失败。核对动作绑定的 sourceId 与 SHA，标出停用项，不自动重绑 |
| 资产 | 按 [show_media.py](../../show_media.py)、[show_image.py](../../show_image.py) 校验 PCM 48 kHz 双声道 int16、小端、长度为 4 的倍数且不超 180 秒，PNG ≤ 2 MiB 且最长边 ≤ 1024。对成品实际解码音频、图片、GLB/HDR 与 FTC，校验标定、文件长度和目录 SHA。元数据 fingerprint 仅供源站索引，不作为可移植凭据 |
| GSEQ v1 至 v4 | `scan_sequence` 只验证基本头和摘要。额外复用 [sequence_info](../../tools/stages/actor_contract.py)、[inspectGsseqFile](../../ar/ply-sequence-source.js) 和 `parseFrameHeader`，检查 4 B 至 16 MiB 的 JSON 头、版本和 codec、compression、绝对偏移、长度、帧间重叠、点数、SH 和全帧解码。若含 `actorCalibration`，单独核验 `digestScope=payload`，不可拿整个容器 SHA 替换 |
| GSEQ v5 | 单独复用 `indexFrames` 与 `RemoteSequence.frame`，头 ≤ 8 MiB，`blockBytes=8388608`，偏移相对载荷、连续到文件尾。逐帧重建相邻权重，校验帧和权重 SHA、Anchor、点数与长度。禁止套用旧版绝对偏移校验 |
| 剧场预算 | [showBudget](../../ar/xr/show-blueprint.js) 检查每件 ≤ 20,000 点、总计 ≤ 60,000 点、每眼叠加 ≤ 2 次、舞美 ≤ 8 次绘制和 15,000 面、主曲及窗口 ≤ 18 MiB。另算保留原声和音效后的 PCM 总峰值 ≤ 24 MiB。不能把文件压缩大小当作解码峰值 |
| 序列与设备 | 用只读测试站对每个 ID 运行 [runPremierePreflight](../../ar/xr/premiere/preflight.js)。它只抽样，打包器须另用全帧结果算 `sequencePeaks` 和 `sequencePlan`，覆盖目标机真实纹理上限、半精度支持、帧槽、排序和重建峰值。现有 `plan.overBudget` 为警告，发行包升级为阻断。`error`、`unknown`、超纹理或缺目标档资料不得标为该机型已验收。高点数提示单列，实机通过前只出测试包 |

诊断报告列出 `showId / JSON Pointer / 文件或帧号 / 期望值 / 实际值`。制包工具不更改帧率、SH 阶数、点数、标定或音频内容。测试至少注入一张损坏 PNG、一段中间帧损坏的序列、一个被替换的合法同长度文件与一个超预算剧目，逐一验证阻断。

### 清单和信任链

`offline-manifest.json` 采用版本化 UTF-8 JSON。以下为结构节选，展示本工作树已核对的 FTC 行。完整清单还含所有目录、剧目和运行时文件，`shows` 每行记录 revision、stageId、蓝图逻辑路径与 ETag，`blobs` 每行记录位置、长度和 SHA，`targets` 绑定测试档及其版本。

```json
{
  "schemaVersion": 1,
  "packageId": "org.example.lumina",
  "release": 7,
  "runtimeApi": 1,
  "defaultShowId": "neon-arena",
  "classic": false,
  "files": [
    {
      "path": "/ar/content/id01/model.ftc",
      "mime": "application/octet-stream",
      "bytes": 23470898,
      "sha256": "79dca167a08a88ca03d5a8270b41a846b8df6e090f92096721499a552e2d03d5",
      "spans": [
        {"logicalStart": 0, "length": 23470898, "blobId": "id01", "blobOffset": 0}
      ]
    }
  ]
}
```

先重算所有原文件摘要并与来源元数据对照。分片和重新生成的目录各自计算 SHA-256，再按 spans 重读每个逻辑文件对照源摘要。签名覆盖清单最终字节，`offline-manifest.sig` 使用独立内容密钥的 ECDSA P-256/SHA-256，APK 固定可信公钥与允许的 keyId。清单不自包含摘要，外层交付收据另记 APK、清单及签名文件摘要。禁止把来源提供的公钥直接当成信任根。

安装时先限长、验签，再解析和校验版本、包名、路径、片段范围。拒绝重复键、未知协议、降版、缺片及摘要不符。单 APK 依靠系统签名和制包后复读，首装或换版执行一次内容校验。伴随包在导入时完成片级和逻辑级校验，提交前持久化并原子切换活动版本。常规冷启只复核签名、版本、文件身份和长度，提供「完整校验」重扫。若要求运行中检测静默损坏，清单另签分块哈希表，首次读取该块先验证再交付，测量额外读放大。全链路摘要校验保证版本一致，无法替代授权或防拷贝措施。

## 5. 前端只读契约与观众体验

### 保持已有的加载协议

宿主直接服务已签名快照，无 Python 进程、数据库、写 API 或动态扫描。下表是**逻辑路由**。发行版给整站统一加第 6 节的会话前缀，鉴权后才匹配表中路径。可用同一套路由夹具对照 [serve.py](../../serve.py)、[show_store.py](../../show_store.py) 和 Android 实现。

| 请求 | 应答与调用约束 |
| --- | --- |
| `HEAD /ar/content/catalog.json` | 200，`X-Show-Store: 1`，不发 `X-Report-Endpoint: 1`，带实际 GET 长度。GET 返回合法 `schemaVersion/defaultContent/items`。这是 [openLibrary](../../ar/xr/show-library.js) 的关键分支，缺头就会尝试派生全部五座舞台并禁用本机序列 |
| `GET /api/shows` | `{items,defaultShowId,writeEnabled:false}`。items 每行含 `id,title,subtitle,description,stageId,revision,etag,builtin,overridden`。仅列已选剧目，默认项排首。客户端自行设置 `dynamic:true`，含义是能读 API |
| `GET /api/shows/<id>`、`GET /api/show-default` | 前者直接返回完整蓝图和与列表一致的强 ETag，后者返回 `{"defaultShowId":"…"}`。未知 ID 404 |
| `GET /api/local-media` | `{audio:[],images:[],sequences:[]}`，按所选引用填充。序列含 `id,bytes,sha256,version,codec`。音轨和图像遵循 [LocalMedia.listing](../../show_media.py)，不泄漏绝对路径。`documentAt` 默认限 262144 B，制包检查实际编码长度 |
| `/ar/content/local-media/` 下的 GET、HEAD | `sequences/<id>/actor.gsseq`、`audio/<id>/track.pcm` 支持精确区间。保留同目录元数据文件，`track.json` ≤ 8192 B。`images/<id>/image.png` 必须精确返回 `image/png`，避免 [artwork.js](../../ar/xr/premiere/artwork.js) 回退到剪影 |
| `/ar/content/stages/`、`/ar/content/objects/`、运行时代码 | 只提供清单所列内容，资源路径相对目录解析。正确返回 `text/javascript`、`application/wasm`、`application/json`、`font/woff2`、`audio/ogg`、`audio/mp4` 等 MIME 与 `nosniff`。支持已知 Worker 版本和资源摘要查询参数 |
| `/ar/xr/premiere.html?profile=v2&all=1&show=<id>` | 打开选定首映。`all=1` 显示包中所有选项，避免 [app.js](../../ar/xr/premiere/app.js) 的 FEATURED 名单遮住其余剧目。`/ar/home/` 为包内主页，经典版另提供 `/ar/xr/`。目录直接解析 index，不重定向媒体 |

### 最小适配点

保留场景、蓝图格式、时钟、手势、现有 WebXRSessionHost、着色器、帧排序、WASM 和解码器。以下改动仅规划在后续实现中，默认关闭，普通站点与 `/4dgs/` 的行为保持原样。

- 离线页面在模块执行前标明运行模式。提供相对导入的 `apiURL(path)`。在线仍返回根路径。离线时，若辅助模块位于 `ar/xr/offline/api.js`，用 `new URL('../../../api/', import.meta.url)` 得到带会话前缀的 API 基址，只拼接相对的 `shows` 或 `local-media`。接入 `show-library.js` 的两处读取，以及 `premiere/app.js`、`premiere/remote-sequence.js` 的本机媒体索引请求。原有媒体路径已从 `import.meta.url` 推导，可直接保留 `allowedPath`、`same-origin` 和 `redirect:'error'`。
- 隐藏编辑、上传、临时选角和外部链接。离线主页只能回到已封装入口。使用 library 和 blueprint 的 `nextShow()` 路径循环选剧，单剧隐藏换剧。禁止通过任意参数跳过蓝图、切到清单外舞台或打开 `trace=lan`。不删减共享的五舞台定义。离线启动预检失败或未完成时禁用入场并显示具体原因。
- [asset-cache.js](../../ar/asset-cache.js) 会另写 Cache Storage 或 IndexedDB。离线模式对这层持久缓存禁用读写并返回缓存未命中，响应使用 `Cache-Control: no-store`，避免会话路径变化造成 FTC、PLY 多份残留。保留运行时帧池、音频窗口和 GPU 资源生命周期。
- 剧场关闭上报头，经典模式同时关闭 [objects/app.js](../../ar/xr/objects/app.js) 中的 reportUrl、手动 POST 及 LAN trace。保留 [XRCrashRecorder](../../ar/xr/objects/crash-recorder.js) 本地环形快照和退出后的 JSON 下载。该记录器会取 `location.href`，持久化前即须去掉会话前缀、完整 URL、敏感文件名及错误栈中的路径。不能只在导出时脱敏。

### 从进场到退出

图标与启动页显示品牌、剧名和版本。已部署单剧直接进入门厅，多剧默认选中首映。门厅提示「已离线就绪」「请允许手势追踪」或「素材损坏，请重新导入第 N 片」。画质保留剧场 Direct 默认 `renderScale=0.85`、`xrQuality=clear` 的 1.0 和原有 AdaptiveQuality 策略，记录实际变化。`0.60` 只供用户明确选择低负载重试。经典示例仍为「清晰 · 100%」。不增加根据包大小或设备负载自动降档的代码。

「退出演出」结束会话、音频与任务并回门厅。「返回主页」回包内菜单。若固件支持，经用户点击明确打开宿主返回 Activity，只受理返回页面，不接收路径或命令。若浏览器拦截深链，提示从系统任务栏或桌面图标返回。宿主已有活动会话时展示「继续 / 停止 / 导出诊断」。不能承诺关闭外部浏览器标签或劫持系统返回键。

「导出诊断」在网页生成脱敏 JSON，合并上次异常、会话阶段、有效画质、帧统计、最近错误与构建版本，用户主动下载。宿主另以环形日志记录导入、服务退出、区间状态与字节计数，通过系统保存文件界面导出。用非敏感运行编号关联。宿主不能直接读取浏览器 localStorage。端口变化、进程崩溃或用户清缓存可能丢失网页记录，应在退出前提供下载。测试下载不可用时显示可抄录的诊断码。全程不上传头手轨迹、相机数据、音频或用户素材。

## 6. 安全、安装和版本维护

### 仅授权本次播放

回环隔离了局域网，头显上的其他应用仍可连接。防护目标是阻止跨站读取、任意本机探测和路径逃逸。持有 APK、系统调试权限、浏览器历史或已解锁头显的人员仍可能取得素材，敏感演出需另定设备管理和版权策略。

1. 只在 `127.0.0.1` 监听。第一次用端口 0 让系统选空闲端口，后续优先尝试上次成功端口以复用该来源的 XR 授权。绑定冲突时重新申请，不连接或停止占用者，不开放 `0.0.0.0`、IPv6 通配地址或网络发现。端口改变会形成新来源，需重新确认权限。不同应用不能把本地端口当作身份凭据。
2. 每次服务启动生成至少 128 位密码学随机值。实际入口形如 `http://127.0.0.1:<port>/s/<nonce>/ar/xr/premiere.html?profile=v2&all=1&show=neon-arena`。所有静态资源和 API 都须匹配该前缀，裸路径、过期值与猜测值返回 404。服务退出即失效。令牌不进入分析、日志、缓存键持久库或 Referer。浏览器历史可能留 URL，应缩短有效期。禁止用跨端口共享的 Cookie 作为唯一凭据。
3. 要求唯一且精确的 `Host: 127.0.0.1:<port>`。拒绝跨源 Origin、跨站 Fetch Metadata、绝对形式代理请求、重复关键头、编码斜线、点段、反斜线、NUL、重复解码和歧义路径。无 Origin 的顶层导航仍须匹配会话。路由只能从内存白名单查 ID，不拼系统路径。限制请求头、连接数、超时和单连接待发字节。GET/HEAD 以外一律 405，无 CORS 放行、目录列表、上传、`/ar/report`、`/api/show-default` 写操作或编辑令牌。
4. 设置 `Referrer-Policy: no-referrer`、`Cross-Origin-Resource-Policy: same-origin`。CSP 以 self 为主，拒绝外部连接、嵌套页面、插件和任意 base。仅按实际依赖允许 Blob Worker、Blob 图片、data 图片及 WASM 编译。对加载器动态代码先做兼容测试，禁止全局放开远程脚本。保留 `xr-spatial-tracking=(self)`，按入口最小化摄像头权限。不要额外启用未经回归的跨源隔离。检查实际网络请求，包括动态字体、音频回退和 Service Worker。
5. 生产版关闭 Web 调试和可滥用的导出组件，数据目录不参与云备份。只接收签名清单中的资源，外置内容不可覆盖可执行前端或原生库。使用系统文件选择器而非索要全盘权限。对同机恶意应用、历史记录或来源复用风险不可接受的场地，选择通过验收的单应用内嵌方案。

### 两种安装体验

**现场无电脑。** 在允许侧载的头显上，用文件管理器打开已签名 APK 并完成系统安装确认。若固件、企业策略或应用列表限制未知来源，需要事先配置允许的分发渠道，不能宣称可绕过。单 APK 点图标即可进入。大包插入 U 盘后点「导入演出」，用 SAF 选择包含清单与全部分片的普通子目录。若不支持树授权，尝试多文件选择或先用文件管理器复制到普通子目录，再由应用导入。遵循 [Android 11 存储限制](https://developer.android.com/about/versions/11/privacy/storage)，不请求卷根、Downloads 根或 `Android/obb`。无可用选择器且文件管理器无法交付内容时，标明该固件无电脑大包部署未通过。

导入时显示可用空间、总字节、剩余分片和取消按钮。介质被拔出时只保留已验片和尚未激活的清单，重选后按摘要续传。验证完成后提示可拔盘。安装峰值按「当前已用之外需要的新 APK 与系统暂存 + 尚未拥有的唯一分片 + 同机暂存源 + 校验及系统余量」计算。假定拉丁、蒙古、敦煌分别为 3、2、1.5 GiB，三条互不共享的序列分成 3、2、2 片，净增 6.5 GiB 加其他资源。从 U 盘直导只写这一份，在 Downloads 另存完整源则还要 6.5 GiB。空间不足不自动删除旧节目。

**布展电脑。** 拟提供 `deploy.ps1 -Serial <设备> -Bundle <版本目录>`。脚本按目标设备核对 ABI、签名、版本、存储和文件摘要。单包走 `adb -s <设备> install -r Show.apk`，资源 split 使用 `install-multiple -r`。大包的一键路径优先采用经该固件验证的资源 split，或将分片 `adb push` 到可写的本应用专属外部暂存目录，再由用户可见的宿主导入已签内容并出具校验结果。若该目录受限，则推到 `Download/Lumina/<release>/` 后提示一次系统选取。脚本不可把推送完成当作激活成功，不执行 root、静默授权、覆盖未知文件或 `adb reverse`。安装后的独立性测试必须拔线。

### 升级、回滚与清理

同一产品固定包名与签名身份，递增 versionCode。允许并存的不同展览使用不同 applicationId、图标名和私有目录。每套内容有单调递增的 release 和兼容的 runtimeApi。升级 APK 先结束当前演出，确认新壳仍能读旧内容。不可兼容时作为新版本并行部署。预检失败保留原安装，禁止自动卸载重装。

内容版本使用 `staging → verified → active → retired`。持久化活动指针后再回收旧片。运行中的请求始终引用原快照，换版须等演出结束。保留上一个已验证且兼容的版本供操作员显式回退，禁止导入任意旧清单绕过版本检查。单 APK 回退通过发布更高 versionCode、搭载已验证旧内容的修复包完成。清理只删除本应用已知、无引用的临时片与退役版本。卸载后检查外部安装源、OBB、浏览器站点数据和已导出的日志，提示由用户按需移除，不清空整台设备的浏览器数据。

## 7. 实施顺序与验收

### 分阶段交付

| 阶段 | 交付内容 | 进入下一阶段的条件 |
| --- | --- | --- |
| P0 可行性 | 最小 Android 宿主、真实回环探针、内置一场、少量跨片测试数据。Swan 同时试 PICO WebView | 在目标固件断网取得实际双眼帧、手势、透视、声音与 206。验证 Launcher、浏览器切换、返回和持续服务。失败先判断来源、权限、生命周期或合成问题，再决定用 A 或 B |
| P1 单 APK MVP | PC CLI、签名构建、只读路由、单舞台、id01、可容纳的真实 v4 序列、独立图标和本地诊断 | 从全新安装完成一场并可重进，冷启不解包整站。与现有站点同画质配对验收，五舞台源站回归通过 |
| P2 大包与多剧目 | 多片、跨 4 GiB 随机读、v1 至 v5、三段音轨、图像、剧目切换、U 盘导入、ADB 部署、断点续传及回滚 | 真实大素材完整播放，跨片字节一致。损坏、缺片、拔盘、断电和存储不足均不会破坏旧版。发布支持的安装方式矩阵 |
| P3 完整版 | 编排台入口、可选经典交互、受管 split 或 OBB、设备分档及升级维护 | 每个声明支持的机型、版本、入口与分发方式独立通过下表。完成内容授权与渠道合规审查 |

### 拟增目录与工具

| 拟增位置 | 职责 |
| --- | --- |
| `tools/offline-pico/` | Python CLI、资源图与清单、分片、签名编排，Node 校验桥与浏览器回放，Windows 部署脚本 |
| `android/offline-pico/` | 独立 Gradle Wrapper、Android 应用模块、Activity、前台服务、只读 HTTP 路由、文件范围读取、版本存储、导入与诊断 |
| `ar/xr/offline/` | 可选离线模式、API 基址、返回和导出。只用相对导入，在现有调用点接入。包内 `home` 在输出树生成 |
| `tools/tests/offline-pico/` | HTTP 对照、闭包负例、跨片合成夹具、构建产物检查、设备验收脚本 |
| 仓库外版本目录及 `test-results/offline-pico/` | 前者存发布物，后者存原始日志、截图和报告。Git 只留轻量文字和小型指标，不提交私钥、APK、OBB、序列、录屏或本机路径 |

制作机首轮可选 JDK 17、Gradle 8.7、AGP 8.5.1、compileSdk 34、Build Tools 34.0.0 做侧载探针，见 [AGP 8.5 兼容表](https://developer.android.com/build/releases/agp-8-5-0-release-notes)。正式版根据最低实测系统和渠道 targetSdk 要求选择匹配的新版工具链并锁定，不能用低 targetSdk 绕过服务限制。显式设置构建进程 JDK，检查 Wrapper 校验值、依赖锁和本地仓库。需要 Python、支持项目 ES 模块的 Node、Chrome/Playwright、Android SDK、aapt2、zipalign、apksigner 和受保护的签名密钥。ADB 只用于可选部署与验收。首版采用 JVM 文件通道，无需 NDK。仅在实测证明有必要时再引入原生 I/O。

制作机完全断网构建另需预置 SDK、Gradle 分发、插件、依赖和浏览器。用 `--offline` 在干净构建目录验证可复现性，记录源码版本、依赖锁、目标档、清单摘要和构建报告。运行时始终不依赖这些工具。

### 回归和真机签收单

以下是发行验收单。各项结果与对应构建绑定，未经实测的项目保留待验收状态。

- [ ] **源站兼容。** 运行 [AGENTS.md](../../AGENTS.md) 第 6 节全部适用测试，至少包含 `python tools/tests/test-package-ar.py`、`test-serve.py`、`test-show-store.py`、`test-show-blueprint.mjs`、`test-blueprint-runtime.mjs`、`test-premiere-baseline.mjs` 和编辑器回归。在 `/ar/`、`/4dgs/`、独立根目录验证静态站，五台齐备。公开构建继续拒收本地序列。
- [ ] **产物。** 校验 APK 签名、ZIP 结构、STORED、大文件偏移和分片哈希。对每座舞台做一次独选，再测仅本机演员、同台不同剧、共享音库、覆盖稿和默认剧目。阻断未列明的请求、外链、缺许可证和无效指针。浏览器断外网且空缓存回放，确认没有隐藏的 404 或图像静默回退。
- [ ] **Range。** 与原文件逐字节比较首尾、后缀、随机、跨片、2 GiB 与 4 GiB 前后、精确 8 MiB、超长帧拆读、并发音频、取消与短写。检查 200/206/304/416、HEAD、错误 ETag、`If-Range` 失配和 v5 随机跳到引用前帧权重的帧。记录读延时分布、最大单次读取、进程内存和播放时存储增量。
- [ ] **隔离。** 另一台机器无法访问端口。错误 Host、跨源、过期前缀、目录穿越及所有写方法均失败。端口抢占时只换端口，旧 URL 不再读到新内容。检查实际导出的诊断中无令牌、完整 URL 或素材内容。
- [ ] **真正离线。** 每个目标机型记录系统、浏览器、WebView、ABI、刷新率和安装渠道。首次安装后关闭无线连接、拔 USB、无端口映射、无预先访问、无用户 CA，重启并从图标启动。单 APK 与 U 盘大包分开测，验证移除 U 盘后首映、换剧和返回。
- [ ] **功能。** 佩戴者完成舞台入场、序章翻页、点火与摘取、跟拍、定格、释放、回看和退出。分别核实透视、VR、手势、控制器、声画同步、片头图和三段音轨。经典版另测摆放、抓取、雪景与手部交互。权限拒绝时应明确说明，不能自动切桌面影院充数。
- [ ] **生命周期。** 建议连续演出至少 60 分钟并切换 20 轮。覆盖暂停、摘戴、锁屏、系统菜单、应用切换、浏览器崩溃、宿主被回收、显式停止与重启。核实无失控常驻服务、文件描述符增长、跨版本串读和无提示卡死。记录最长中断及恢复方式。
- [ ] **画质与性能。** 按[验收手册](../benchmark/RUNBOOK.md)用同一头显、浏览器版本、剧目摘要、轨迹和画质对照现有服务与离线宿主，预先选定主指标，交错至少五对。剧场分测 Direct 0.85 与 clear 1.0，保持原 AdaptiveQuality 和反射设置。核对实际图层、演员比例、双眼 framebuffer、渲染路径、点数、SH、长帧、GL 错误、内存与温度。保存分段、`full` 与 `steady`，72 Hz 稳态 P95 ≤ 13.89 ms，90 Hz ≤ 11.11 ms。经典版执行 `node tools/bench/bench-xr.cjs <标签前缀> --require-clear --require-turns`。佩戴者确认双眼清晰度、色彩、转头撕裂和舒适性。无真机数据标为「待真机验收」。
- [ ] **交付维护。** 同签升级、异签拒绝、兼容性不符、缺片、伪造签名、同长度损坏、低空间、导入中断、回滚和卸载残留逐项复测。每条结果绑定构建、设备、时间、报告路径与未通过项。没有配对证据不得宣称性能提升。
