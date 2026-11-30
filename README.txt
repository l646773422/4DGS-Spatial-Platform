4D Editing Results — Luca 4D offline player

手机旧地图定位实验（case1）
通过 HTTPS 打开 /ar/relocalize/ 或 /4dgs/relocalize/。点击“开始相机”，竖屏对准 case1 桌位的显示器与桌沿。定位成功时在地图原点绘制桌面方块。移开镜头后隐藏不再匹配的投影并继续尝试定位。方块来自旧地图，运行时不检测 AprilTag。
页面分别记录点击到相机首帧、地图位姿、方块实际绘制的时间。点击“保存记录”下载 JSON。点“8th Wall 对照”打开测试立方体入口，从同一位置和方向开始，在启动详情里读取“首次定位就绪”。比较同一手机的结果，保留页面是否已预热及相机权限状态。地图实验只使用后摄和 web-slam；时间差由真机对照确定。
对照试验可在两条地址中使用相同的 bench 参数分组。定位就绪或退出时，页面会把该轮启动摘要发到本机 /ar/report。比较“方块首次出现”和“首次定位就绪”，以每轮按下开始按钮为计时起点。每轮重新打开页面并从同一视角交替测试。
web-slam 固定到本机仓库的提交。当前 submodule URL 为 D:/Projects/i3DV/web-slam。还原时在可访问该本地仓库的机器执行 git -c protocol.file.allow=always submodule update --init web-slam。取得远端地址后可更新 .gitmodules。
在 web-slam 子模块中 npm ci 生成 OpenCV runtime。已有本地 web-slam 依赖时，可直接使用它。准备本机 case1 的命令如下。
python tools/prepare-mobile-map.py --case-map D:/Projects/i3DV/web-slam/datasets/case1/build/map.json --opencv-dir D:/Projects/i3DV/web-slam/vendor
预备脚本复制子模块的定位接口和 Worker，并复制 case1 地图、OpenCV.js 与许可证。地图和生成的运行时只供本机 HTTPS 服务，普通静态发布包排除实验入口及其本地数据。真实相机帧由设备内 Worker 处理，诊断记录只有尺寸、耗时及求解结果摘要。
开发回归：设置 MAP_CAMERA_FIXTURE 为 case1 的 Y4M 虚拟摄像头素材路径，运行 node tools/test-mobile-map.cjs。虚拟摄像头使用有现场纹理的录像帧和真实 OpenCV 求解，适用于验证相机接线和显示时序。

上传暂时停用（2026-11-11）
AR 菜单与原独立播放器移除上传入口，直接打开 /ar/upload/ 或 /4dgs/upload/ 显示暂停说明，表单默认隐藏并禁止提交；普通 AR 原有“打开本地 FTC”继续在设备端读取文件。
HTTP / HTTPS 上传接口默认关闭：GET /ar/api/uploads（及 /4dgs/api/uploads）返回 enabled=false，POST 返回 403，不读取、校验或保存上传内容。已有内容清单、配置、下载与分享链接继续可读。若之后决定恢复，可显式启动 serve.py --enable-uploads；旧上传页面只有在服务明确返回 enabled=true 后才显示表单。
当前本地开发服务使用 --local-storage 维持原有本地内容库，启动时不读取 COS/dotenv 配置；无线 adb 的回环服务同样默认关闭上传。
检查：python tools/test-uploads-paused.py、node tools/test-upload-paused-ui.cjs；覆盖两套地址、隐藏入口、程序化提交拦截、本地 FTC 选择与旧内容读取。保留的上传校验/进度/COS 测试通过显式开启的临时服务验证；可选旧上传 UI 测试需服务带 --enable-uploads。

统一 AR / WebXR 入口（2026-11-11）
手机和头显统一打开 /ar/ 或 /4dgs/。安全上下文中检查 navigator.xr.isSessionSupported('immersive-ar')：支持则自动转到当前 WebXR 页面，不支持则加载原普通 AR；仅存在 navigator.xr 或只支持 VR 不会进入透视播放器。不按设备名称或 User-Agent 分流。
检测异常或 2 秒未返回时使用普通 AR，之后迟到的结果不再跳转。跳转保留内容等查询参数与 URL 片段，使用 replace 避免返回键重复进入分流页；自动检测不申请 XR 会话，进入 MR 和空间授权仍由用户点击触发。
XR 页面可点“使用普通 AR”返回原体验，也可通过 /ar/?experience=ar 或 /4dgs/?experience=ar 手动固定普通 AR。/ar/xr/、/4dgs/xr/ 和能力验证页仍可直接打开。无线 adb 启动脚本现在也打开统一入口 http://localhost:18765/ar/。
检查：node tools/test-experience.cjs、node tools/test-ar-entry-ui.cjs、python tools/test-serve.py，覆盖两种入口、能力与机型不一致、无 API、仅 VR、拒绝/异常/超时及迟到结果、参数保留、普通 AR 手动入口与实际选面放置流程。浏览器测试使用模拟能力/追踪与真实页面，不能代替头显真机验收。

WebXR 4DGS MR 播放（2026-11-10）
新入口 /ar/xr/（同样支持 /4dgs/xr/），接入真实 ID01 / MengguDance FTC。按住扳机/捏合可在真实平面上拖动落点，松开后锁定；普通悬停不改位置。拖动经过空间按钮不会误触；确认后双眼播放。支持大小、朝向、世界竖直/随平面、暂停、重新放置和换内容。确认后空间菜单自动收起，可用“展开菜单”恢复。
共享 ar/spatial/ 提供会话/帧/空间/射线/平面契约、放置逻辑和图形适配。高斯每个显示帧更新一次时间和排序，左右眼分别使用各自投影、视口与 SH 视点；手机原 draw 入口保持兼容。渲染默认 75% XR 分辨率，保留完整素材精度和点数。
无线验证可运行 powershell -ExecutionPolicy Bypass -File .\tools\open-xr-player-adb.ps1 -Wireless，或指定 -Device <IP:5555>；脚本使用仅监听本机的回环服务和 adb reverse，打开 http://localhost:18765/ar/xr/。PICO 休眠/换网后需唤醒重连；普通局域网 HTTP 不等同于 localhost 安全上下文。
PICO 沉浸时可能暂停 window.requestAnimationFrame；通用任务让步现在优先等绘制机会，并以 50 ms 的新任务兜底，避免素材下载、复制和显卡上传永久等待。检查 tools/test-task-scheduler.cjs 包含该真实平台条件的回归。
真实素材双眼/生命周期检查 tools/test-xr-player-ui.cjs，空间规则检查 tools/test-xr-placement.cjs；操作和代码边界见 ar/xr/README.txt，架构决策见 docs/ADR-009-webxr-4dgs-player.md。
v4 增加“重新扫描房间”请求入口，记录请求中、返回与失败，正常返回后保留素材并要求重新放置。当前 PICO 5.15.7 / Browser 4.0.38 虽暴露接口，但真实浏览器点击被拒绝，需走系统“设置 → 房间标定”；不会将接口存在或 Promise 返回标成建图成功。生命周期检查 tools/test-xr-room-capture.cjs。

独立 WebXR 能力验证（2026-11-10）
入口 /ar/xr-check/（同样支持 /4dgs/xr-check/），使用现有 HTTPS 服务。独立测试透视、真实平面网格、双眼 L/R 与近中远图形，以及手柄射线、扳机选面和 20 cm 立方体放置；不加载 4DGS 或 8th Wall。
完整模式要求 local-floor 与 plane-detection；失败后可手动选择基础模式，两类结果分别记录。沉浸模式有空间状态面板和可用射线点击的确认、清除、保存退出按钮，不依赖 DOM Overlay。诊断区分 API 缺失、空平面、有平面但无位姿、双眼已绘制和人工视觉确认。
USB 连接并允许调试后，运行 powershell -ExecutionPolicy Bypass -File .\tools\open-xr-check-adb.ps1，校验 HTTPS 服务、建立端口反向映射并打开 https://localhost:8443/ar/xr-check/。使用 PICO Browser；首次需信任现有项目 CA，证书文件为 ar/setup/root-ca.cer。页面使用现有 HTTPS 服务；脚本不依赖可能被其他工具占用的 HTTP 回环端口。
保存记录复用 /ar/report，位于 test-results/ar-reports/；也可下载 JSON。检查 node tools/test-xr-check.cjs 和 node tools/test-xr-check-ui.cjs；自动 XR 测试使用真实 WebGL2 与模拟平台，不能代替头显透视、真实平面和立体感验收。操作说明与代码边界见 ar/xr-check/README.txt。

本次打开本地 FTC 与手动转正（2026-11-10）
/ar/、/4dgs/ 的开始页及“更多选项”增加“打开本地 FTC”。手机从“文件”选择已下载的 .ftc；选中后进入现有预览或 AR 的选面、选点、确认放置流程。相机已开启时替换内容无需重新启动相机或建图。仅保留当前页内的一份 File 及检查结果，不上传、不写入 localStorage / IndexedDB / CacheStorage，也不创建分享链接；刷新后需重新选择。切换到网络内容后，当前页内容列表仍可选回这份本地文件。
本地读取在 Worker 内按段进行，主线程不先读完整文件；检查、解码与画面准备沿用紧凑进度和分批上传，相机/建图继续并行。在线内容列表失败或尚未返回时，也可选择本地文件。仅支持现有解码器的 FTC1、ftc1-chunk-gzip、256 点量化分块和 2–64 段时间轴；单文件最多 256 MiB、单段 100 万点、合计 200 万点及 512 MiB 字段原始数据。这些是分配前的格式/资源上限，不保证每台手机能承载上限素材。文件头检查不通过或取消选择不会替换已播放内容；本地解码恢复重新读取当前 File，不发起下载。
初始坐标方向优先使用文件头的 camera.up，缺失时尝试从相机位置、目标与 roll 推断；缺少有效信息时回退到 Y-up。这不能保证模型语义上的头脚与正面正确。解码时在 Worker 内采样各段 20% / 50% / 80% 时刻的可见点，估计接触点及参考尺寸，无额外全量解码。参考尺寸同时受最大可见轴向范围约束，避免自动 up 猜错、测得高度接近零时把内容放得过大。默认仍为 0.1×；本地显示尺寸是参考范围，并非人物准确身高。
放置后打开“调整 → 转正”，可前转/侧转 90°、转身 180°，以及前后/左右倾斜微调；原“朝向”滑块保留。“恢复自动方向”清除三轴手动角度，保持大小和落点。旋转围绕当前放置支点实时作用于整个高斯模型，不重新解码或上传；转正后的接触位置可继续用“贴面”和“位置”调整，不声称自动识别人脚。手动重试保留手动角度；切换内容或刷新清除。
本地内容即使带 trace=1 也不会自动发送加载追踪；用户主动保存诊断时仍可导出方向等当前状态，不包含原始文件数据。构建标识 2026-11-10-local-ftc-v10。
检查：node tools/test-local-ftc.cjs 验证两份真实模型的文件头与坐标约定、资源限制和旋转支点；node tools/test-local-ftc-ui.cjs 在手机视口中验证 ID01 / MengguDance 本地读取、可交互转正、无模型请求/上传/持久存储、恢复、无效文件保护及在线内容列表独立性，并故意移除 ID01 的相机方向信息，验证手动转正实际传给渲染器的矩阵。Chrome 与 TEST_BROWSER=webkit 的桌面 WebKit 均通过；Windows WebKit 测试通过本机 HTTPS、忽略测试证书错误、绕过代理，并仅为模拟 XR8 场景补齐其缺失的相机能力检查，不验证实际相机采集。截图与报告在 test-results/local-ftc/；模拟追踪不代替手机真机 AR 验收。

素材失败自动恢复（2026-11-10）
配置或下载遇到临时网络错误、传输中断/长度不符，以及 HTTP 408/425/429/500/502/503/504，最多自动重试两次，通常分别等待 1 秒和 2 秒；服务器 Retry-After 可延长等待至最多 30 秒。重试绕过模型 HTTP 缓存，已验证的配置可复用。权限、文件不存在及配置不合法等明确错误直接提示，不无限重试。
解码、Worker 或画面准备失败时，每个 Actor 自动恢复一次：取消旧任务、释放 Worker 和部分 GPU 资源，重新下载并准备素材；运行中的排序 Worker 失败同样共用这一次恢复额度。下载请求或单段准备在前台连续 30 秒无进度会中止并进入重试，有实际进度时重置等待，后台时间不计入超时。
重试耗尽后，在紧凑加载详情内显示“重试素材”。手动重试只重建内容资源并重新获取配置/素材，保留相机、定位、已选平面/落点/锚点、缩放、朝向和播放状态；切换内容或关闭相机会取消下载、等待计时和准备任务。错误只标记实际失败阶段，不把被阻塞的后续步骤也标成失败。
检查：node tools/test-load-retry.cjs 验证重试次数、缓存模式、永久错误、请求/正文超时、取消和前后台 watchdog；node tools/test-content-retry-ui.cjs 使用真实 FTC 与模拟追踪，注入 503、坏 gzip CRC、GPU 上传失败和运行中 Worker 崩溃，验证自动/手动恢复、会话与锚点保持及取消。浏览器测试使用手机同一 HTTPS 服务，例如 TEST_ORIGIN=https://192.168.0.100:8443；若 localhost 被其他开发工具占用，应核对 /health 和页面构建版本。构建标识为 2026-11-10-content-retry-v9。

MengguDance 解码整页卡死修复（2026-11-09）
同一手机上旧 ID01 可播放，而 MengguDance 在第一段约 5% 处会使整页无法交互；此时尚未开始首次显卡上传。桌面 Chrome 和 Windows WebKit 的原解码路径未复现整页锁死，因此没有把问题确定归因于某个 Safari 缺陷。
Worker 改用本地固定版本 pako inflate 2.2.0，以 8 KiB 压缩输入和 64 KiB 输出块解压，约 4 ms 后让出任务，保留 gzip CRC、截断及输出长度检查；移除这条路径中的 Blob.stream / DecompressionStream / Response。FTC 字段直接分批构建渲染数据，跳过 FTP2 整段中间副本，MengguDance 第一段减少约 42.5 MiB 的一次分配/复制；同时去掉逐点创建四元数和 SH 子数组的临时对象。建图与解码仍并行，完整点数和精度不变。
两份素材共 9 段的 FTP2 输出、排序输入与显卡数据，均与改动前的 SHA-256 基线一致。新增 tools/test-decode-webkit.cjs 检查 Windows WebKit 下全部 9 段解码和页面输入；tools/test-decode-ui.cjs 检查并行建图、加载中交互和取消。用户已在同一台手机打开 v8 版本，确认 MengguDance 能正常加载且页面可操作；这确认改动有效，不单独证明解压实现或内存峰值哪一项是唯一根因。
排查入口可附加 ?content=menggu-dance&trace=1&v=8。仅 trace=1 时，每 250 ms 向本站 report 接口保存一份当前加载摘要，最多 120 份，完成或失败后停止，不记录相机画面；包含构建版本、浏览器、内容、Worker 解码器与通道、追踪状态和帧数，记录位于 test-results/ar-reports/。常规地址不开启自动记录。新构建标识为 2026-11-09-worker-gzip-v8。
pako 源文件与固定版本/哈希位于 src/vendor/，许可证随独立播放器 Worker 嵌入，并生成到 ar/generated/PAKO-LICENSE.txt，静态发布包包含该许可证。

并行加载与页面响应（2026-11-09）
FTC 解码对常见 16 位数据使用直接读取，混合位宽按字节提取；每 256 点共享的反量化参数只转换一次，半精度光照直接查表还原，减少重复运算和中间数组。原始素材与显示精度不变，ID01 和 MengguDance 的全部 9 段已与优化前的 FTP2 解码结果逐字节核对。
AR 的引擎、相机、建图和素材准备并行进行，下载完成即开始 Worker 解码，不等待定位。500 ms 正常追踪门槛只用于选面与显示，不控制素材准备。内容未就绪时仍可操作菜单、选面和调整落点；确认放置等待内容就绪。
缓存读取、下载缓冲合并和分段复制使用 256 KiB 切片，约 2 ms 或 1 MiB 后让出浏览器任务；显卡纹理与排序索引同样分批上传，每次数据上传不超过 256 KiB，每轮约 2 ms 或 1 MiB 后让出绘制及输入。纹理预分配后逐行上传，每轮恢复 SDK 共享 WebGL 上下文的像素解包状态。排序使用前后两个缓冲，整份新顺序准备完成后才切换，不在绘制中暴露半份排序。单次浏览器或驱动调用不可抢占，这些预算约束应用提交的连续工作量，并非所有设备帧率的保证。
素材详情区分具体通道的 gzip 解压（实际输出 MiB）、量化/半精度转换、分段数据整理、渲染数据构建与画面上传；诊断与保存记录的 actor.segments 包含各通道解压/转换耗时、渲染数据构建、显卡上传和首次排序耗时。加载进度刷新合并至约 80 ms 一次，阶段完成或失败即时报告。切换内容或关闭相机时，中止下载、复制、Worker 和未完成的 GPU 上传，并释放部分已建资源。
检查：node tools/test-decode.cjs；node tools/test-task-scheduler.cjs；node tools/test-decode-ui.cjs。浏览器测试使用真实四段 MengguDance、模拟追踪、4 倍 CPU 节流和每次上传额外 1 ms 开销，验证定位仍为 INITIALIZING 时已在解码/上传、定位完成后加载期间菜单与选面仍可响应、上传切片大小、持续绘制，以及上传中切换内容和关闭相机。此检查不代替 iPhone 真机验收。

启动与定位等待信息（2026-11-09）
顶部追踪状态现在可点击；等待时显示当前阶段和秒数，底部给出一句当前阻塞信息。点顶部状态或菜单“启动与定位”，展开实际完成状态与阶段耗时，包含运动权限、引擎脚本、追踪模块、相机启动、首份位姿、空间定位、位姿稳定、可用平面和并行的内容准备。
相机区分 requesting / hasStream / hasVideo / onStart；空间定位显示引擎真实 trackingStatus / trackingReason；相机已启动但无有效位姿、位姿回调中断、引擎 INITIALIZING、NORMAL 后连续 500 ms 的显示稳定检查、定位正常但无平面、内容尚在下载/解码，分别显示原因与下一步建议。空间点为 0 不能证明纹理不足或定位失败，界面不会把建议写成已确定的根因，也不模拟 SLAM 百分比。
当前步骤等待 8 秒后突出显示详情入口；追踪相关步骤等待 15 秒后，详情中提供手动“重新定位”，不会自动重扫或重载。进入后台/引擎暂停的时间不计入前台等待，恢复后继续记录。完成后仍保留紧凑取景界面。
详情中可“保存启动记录”，复用现有诊断保存/下载机制，记录首次定位就绪的前台总耗时、首次阶段明细及当前回调/空间点/平面数量，不记录相机图像。首次耗时不被后续重扫或恢复覆盖；并行阶段耗时不可直接相加。当前改动补充可观测性，具体真机慢在哪一步仍需实际记录判断。
检查：node tools/test-startup-status.cjs；node tools/test-startup-ui.cjs。后者模拟权限、模块、相机、首次位姿、INITIALIZING、500 ms 门槛、回调中断、后台暂停、手动重扫和独立素材等待。接口依据 https://8thwall.org/docs/api/engine/xr8/addcamerapipelinemodule 与 https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule 。

手机紧凑界面（2026-11-09）
AR 取景页顶部只保留内容选择、追踪状态和图标入口。选面时底部仅显示一行提示；选点时只显示“确认放置”，操作区约 88 px 高；放置后缩成约 62 px 的工具条，提供位置、调整和播放/暂停。移除独立“换面”入口，用“位置”回到平面上的落点选择。
“调整”包含大小、朝向和贴面校准；点击“贴面”在同一面板内展开距离校准，完成或关闭时恢复此前的播放状态。点击空白处、关闭按钮或 Escape 可关闭调整；打开本地 FTC、加载详情、诊断、返回开始页和关闭相机收进“更多选项”。诊断数据与引擎署名/许可不占用常驻取景画面。
高斯内容在所有表面统一默认 0.1×，新内容、新会话及“恢复默认”同样使用 0.1×；1.6 m 展示基准的内容默认显示高度为 0.16 m。调整已放置内容的位置时保留用户设定的缩放。
加载中仅显示小型进度入口，加载成功后自动消失，仍可从菜单回看；失败时展开具体步骤。手机控件保留至少 44 px 触控高度，布局兼容窄屏、横屏及顶部/底部安全区。手机表单字号为 16 px，保留浏览器缩放能力。
UI 检查：node tools/test-compact-ui.cjs；覆盖 320×568、402×684、430×800、844×390 可视区、模拟安全区、按需面板、焦点/关闭行为和真实高斯渲染。截图与尺寸测量位于 test-results/compact-ui/；不代替 iPhone / 安卓真机验收。

点击网格选面与启动流程（2026-11-09）
在原 /ar/ 或 /4dgs/ 页面点击“开始 AR”，原地对准一块有纹理的区域并小幅左右平移。应用只等待追踪稳定，不要求步行距离或绕场一周；真实视觉追踪仍取决于纹理、光线和设备。
素材下载、解码和显卡准备与引擎启动、建图并行进行。手机会在欢迎页预热引擎模块，不提前开启相机；版本化 FTC 优先复用浏览器缓存。脚本、引擎和其他静态资源带内容 ETag，未改动时可用 304 校验缓存，更新后仍重新获取。各阶段保留独立进度，显卡准备分批让出浏览器任务。
定位就绪后，画面显示可点击的网格，直接点击目标平面即可选中；不再通过地面、桌面、斜面、墙面标签切换，也不再需要额外点“锁定表面”。
地面使用原引擎 Y=0 估计。其他平面由引擎 worldPoints 的空间特征点拟合，至少 12 个支持点、足够的二维展开范围、残差约束和三次观测后才显示；单个特征点、线状点集或低置信度点不会单独产生平面。拟合每 300 ms 最多使用 240 个点、输出最多四个平面，缺失的观测在 1.2 秒后过期。网格是估算区域，不是系统原生平面检测或精确的桌边识别。
流程为“定位就绪 → 点击网格选面 → 选中平面高亮并调整放置点 → 确认放置”。选中平面以蓝色高亮，圆环和中心标记表示放置点；在平面上点击或滑动可调整落点，也可点击另一块网格重新选择表面。滑出网格时落点停在平面边界，不切换到其他表面。确认前只显示平面与落点，点“确认放置”后才显示高斯人物或物品。所有表面上的高斯内容默认缩放均为 0.1×，完整 FTC 内容共享同一根变换。
斜面、墙面可选择“随表面方向 / 保持世界竖直”。缩放围绕内容原有参考点进行；“贴面校准”沿所选平面的法线微调，不把墙面或斜面强制改回世界 Y 轴。
底部“位置”统一回到选面、选点流程，保留当前定位、用户手动缩放、已解码模型和显卡资源；重新选面时清除旧贴面偏移。“调整”打开大小、方向和贴面校准，播放直接从工具条操作。已放置位置不会跟随手机移动；追踪受限时隐藏，恢复后继续使用原世界位置。
“返回内容”保留相机和当前追踪，界面明确提示相机保持开启；点“继续 AR”直接恢复，不刷新页面或重扫。需要结束拍摄时，在菜单点“关闭相机”。关闭或刷新后仍需新的追踪初始化，不把上一次 XYZ 当作可恢复的真实锚点。
“定位异常：重扫”放在诊断中，仅用于持续漂移等情况。重扫会清除旧平面、放置位置和贴面偏移，避免混用新旧坐标原点。
关闭相机或开始新会话时，贴面距离及滑条同步归零；桌面预览返回后开始 AR，诊断中的重扫按钮会恢复可用。桌面预览同样支持点击/滑动平面调整放置点，调整期间视角固定；确认后拖动可查看内容角度。画布获得键盘焦点后按 Enter 或空格可选择画面中央偏下的网格。
数学检查：node tools/test-surface-discovery.cjs；node tools/test-surfaces.cjs；node tools/test-ground.cjs。浏览器检查：node tools/test-surface-ui.cjs（使用与上传测试相同的 PLAYWRIGHT_MODULE、CHROME_EXECUTABLE 和 TEST_ORIGIN 环境变量）。
自动检查使用合成空间点、模拟相机位姿与真实 FTC 解码、WebGL 绘制，验证蓝色选面高亮、点击与鼠标/触摸滑动调整落点、确认后才显示内容、四类平面、边界限制、法线偏移、固定锚点、会话及显卡复用、模型下载与引擎准备并行，以及上述三项状态修复；不代表手机上的平面拟合精度、定位精度或初始化耗时已实测。

FTC 上传与共享（2026-11-08）
此功能现默认停用，以下为保留实现及恢复说明。显式运行 python3 serve.py --enable-uploads 后，可直接进入 /ar/upload/；播放页不再展示上传入口。
选择 .ftc 后点击“上传并共享”。支持当前 AR 播放器使用的 FTC1 分段序列（2～64 段），每份最多 256 MiB；暂不接收单段 FTC、FTZ 或 FTP 文件。
服务端检查 FTC1 魔数、JSON 头部、版本/编码、必需字段与量化长度、连续时间轴/分段边界，以及全部 gzip 块的长度与 CRC；解码总量限制为 512 MiB、200 万点，每段最多 100 万点。
校验通过后根据相机信息与采样的可见点估算方向、展示高度与脚底，默认展示高度 1.6 m。这不是人工标定；可在 AR 中调整缩放、朝向和贴地高度。
成功后自动加入内容下拉列表，其他用户刷新即可选择；页面也提供分享链接、复制链接和 FTC 下载。相同文件按 SHA-256 去重并复用分享链接。
未配置 COS 时，上传内容保存在项目 uploads/<内容 ID>/，服务重启后保留；目录已从 Git 排除，请随服务器数据一起备份。只有校验完成的整份内容才会加入清单。
同一服务的 /ar/ 和 /4dgs/ 共用内容库。所有能访问该服务的用户均可上传和使用；跨设备分享请使用服务器的局域网地址或已部署的域名，不要分享 127.0.0.1。
这是 serve.py 的服务端功能。dist/4dgs/ 纯静态发布包不包含上传数据或上传后端，部署到纯静态托管不会提供上传能力；要在线共享，需部署新版 Python 服务，并配置 COS 或持久化 uploads/。手机 AR 仍需要可信 HTTPS。
接口：GET /ar/api/uploads 返回 enabled 及上传能力；仅 enabled=true 时接受 POST，同地址以 application/octet-stream 发送文件，X-File-Name 为 URL 编码的原文件名，返回 item、shareUrl、downloadUrl。/4dgs/api/uploads 同样可用。
回归：python3 tools/test-uploads.py；加上真实素材路径可验证该文件，例如 python3 tools/test-uploads.py /path/to/MengguDance.ftc。
浏览器端到端：TEST_ORIGIN=http://127.0.0.1:8765 node tools/test-upload-ui.cjs /path/to/MengguDance.ftc；可通过 PLAYWRIGHT_MODULE 和 CHROME_EXECUTABLE 指定本机浏览器依赖。截图在 test-results/uploads/。

加载与处理进度
播放页分别显示“读取配置 / 下载素材 / 解码素材 / 准备画面”的进度条。下载按实际接收字节显示百分比与 MiB；解码按分段及数据块显示进度；显卡纹理上传与首次排序单独显示。就绪后自动收起，可展开查看各阶段结果。
内容列表、运动权限、空间追踪引擎和相机启动也有阶段提示。无法确定总量时使用等待动画与已用时间，8 秒没有新进度时明确提示仍在等待当前步骤，不模拟百分比。
上传页显示“传送文件 / 检查已有内容 / 校验与展示配置 / 保存到内容库”。传送与云端保存按实际读取字节报告，保存确认前仍显示进行中；校验报告已完成分段数。取消或失败时停留在对应步骤。
POST 上传接口在 Accept: application/x-ndjson 时返回实时 progress 事件，最后一行为 result 或 error；开始流式响应后的业务失败由 error 事件携带状态。未指定该 Accept 时保留原 JSON 接口。反向代理应关闭此接口的响应缓冲，服务也会设置 X-Accel-Buffering: no。
进度检查：node tools/test-load-progress.cjs；python3 tools/test-upload-progress.py；浏览器慢下载、等待、错误与手机布局：node tools/test-loading-ui.cjs（与上传 UI 测试相同的浏览器依赖环境变量）。截图在 test-results/loading/，相机与引擎进度通过模拟回调检查，不代表真机 AR 验收。

腾讯云 COS 存储
首次准备：python3 -m venv .venv，然后 .venv/bin/python -m pip install -r requirements.txt；Windows 使用 .venv\Scripts\python.exe。
启动：.venv/bin/python serve.py。自动读取项目根目录的私有 .env，系统环境变量优先；不会把配置值发给浏览器。字段模板见 .env.example，.env 和 .venv 均已从 Git 排除。
同时设置 COS_SECRET_ID、COS_SECRET_KEY、COS_BUCKET（包含 appid）和 COS_REGION 后，自动使用 COS；配置不完整时明确报错，不会悄悄退回本地。全部未配置时保留本地存储模式。
COS_IMAGE_ENV_PREFIX 复用 shepherd_boy 的环境隔离规则；未设置时依次使用 APP_ENV、ENV、development。对象仅放在 4d-editing/<环境>/ftc/<内容 ID>/，不改动参考项目的图片目录、桶 ACL 或 CORS。
每份内容包括 model.ftc、config.json、item.json。先保存模型和标定配置，最后写入 item.json 才加入共享列表。失败的中间文件不显示，重试会使用相同 SHA-256 路径完成保存。
COS 模式从云端恢复共享清单和配置，本地只保留上传校验期间的临时文件；更换服务器或使用空 uploads/ 仍可读取相同环境的内容。已有本地素材不会自动迁移或删除，重新上传同一份文件即可存入 COS，原内容 ID 与分享路径保持一致。
浏览器继续访问本站的分享和下载地址，由 Python 服务从 COS 流式读取（支持 Range、ETag），模型流量会经过后端；无需桶公开读权限或浏览器跨域配置。COS 保存不会让页面自动变成公网服务，仍需部署 Python 后端。
密钥至少需要此前缀下的 cos:PutObject、cos:GetObject 及列举目录的 cos:GetBucket 权限。使用腾讯云官方 cos-python-sdk-v5，单次 PUT 适用于本项目 256 MiB 上传上限。
官方接口说明：https://cloud.tencent.com/document/product/436/65820 、https://cloud.tencent.com/document/product/436/65821 、https://cloud.tencent.com/document/product/436/65823 。
COS 存储回归：python3 tools/test-cos-storage.py，使用内存 SDK 替身验证保存失败重试、环境隔离、分页清单、空本地目录恢复与 HTTP Range，不读取真实凭据或写云端数据。

通用软件架构重设计（2026-11-06，讨论稿，尚未开工）
模块边界、依赖规则、接口与资源生命周期、迁移及决策草案：docs/architecture/README.md
目标为模块化单体与可替换适配器；仅供后续评审，不变更当前运行架构。

后续演进构思（2026-11-06，讨论稿，尚未开工）
总览、能力边界、桌面篮球/预建图路线与阶段门：docs/roadmap/README.md
157 项候选事项（渲染、定位、架构、UI、工程、内容及长期方向）：docs/roadmap/BACKLOG.md
代码基线与一手资料核验：docs/roadmap/SOURCES.md
优先级和工作量仅供后续讨论，不代表已批准实施或承诺排期。

网页 AR 人物与立方体原型（2026-11-06）
已接入 ID01.ftc 的真实 4DGS 动态人物，默认显示人物，保留“内容 → 测试立方体”。
10 秒循环、暂停、0.1～5 倍缩放滑条和朝向调整可用；1 倍显示高度为 1.6 m，5 倍为 8 m，支持“恢复 1×”。
缩放围绕脚底基准进行，保留已放置位置与手动贴地高度；不重新解码或上传人物纹理。
PC 与 OPPO Find N5 的真实素材预览通过；安卓预览约 60 FPS（691×620 内部渲染），真实相机下人物已加载。
用户最新反馈安卓整体基本可用，下一步准备 iPhone 真机验证；此前的抖动与遮挡已加稳像和收起选项，仍未做量化稳定性 A/B。
已增加右上角“收起界面 / 展开控制”，收起后仅保留小型追踪状态与展开按钮。
诊断 → 稳像提供“标准 / 增强 / 关闭”；默认标准，增强更平稳但会增加跟手延迟。
稳像仅处理显示位姿，不修改世界锚点；追踪恢复等待 500 ms，孤立的大幅位姿跳变会暂时隐藏。
稳像与收起功能此前通过自动检查和安卓虚拟预览；新增缩放条通过 PC 浏览器回归，本轮安卓 CDP 连接不可用。真实移动仍未做量化 A/B，持续定位漂移仍可能发生。
重新进入：同一 Wi-Fi 直接打开 https://192.168.0.100:8443/ar/，PC 保持开机且服务运行。
iPhone 首次用 Safari 打开 http://192.168.0.100:8765/ar/setup/，安装描述文件并在“设置 → 通用 → 关于本机 → 证书信任设置”启用完全信任，然后进入 HTTPS AR，允许相机和运动访问。
人物与 8th Wall 相机共享 WebGL2，GPU 负责运动、时间透明度、投影、协方差、SH 和透明混合；Worker 负责解码和深度排序。
显示高度由用户选择，素材没有真实米制标定；脚底为离线估算。
放置后点“贴地校准”，人物切到落地参考动作并暂停；用 1 cm 按钮或滑条调低/抬高，再点“完成”。
此为本次世界坐标中的手动高度校准，不会改变人物身高，也不会让人物跟随相机；重扫定位后高度校准归零。
贴地校准交互已获用户确认可用，量化贴地精度未测；见 docs/ADR-006-ground-height-calibration.md。
稳像和 UI 收起的实现与限制见 docs/ADR-007-pose-stabilization-and-view-mode.md。
实现与验证边界见 docs/ADR-005-4dgs-ar-integration.md。

立方体阶段记录
2026-11-06 更新：修正地面放置条件，使用真实相机射线与引擎估计地面求交，新增重扫定位和高度微调。
用户加打印纸纹理后已能定位和放置，接受作为第一步功能验证；靠近纸张的漂移仍是已知限制，见 ADR-004。
AR：https://192.168.0.100:8443/ar/
首次证书安装：http://192.168.0.100:8765/ar/setup/
详细说明与测试边界：AR-TESTING.txt
PC 和已连接的 OPPO Find N5 已完成 CA 信任；iPhone 首次使用需安装描述文件并开启完全信任。
已验证安卓第一步定位与放置；近距离漂移和 iPhone 完整测试仍待后续检查。
立方体对照入口：https://192.168.0.100:8443/ar/?content=cube 。原播放器地址和功能保持原样。
start-lan.ps1 会自动使用已生成的 HTTPS 证书，同时启动 8765 和 8443。
IP 变化或服务器证书过期时运行 setup-https.ps1 更新；私钥位于 .tls/，不会通过网页提供。

手机 / 局域网版本（2026-11-05）
当前这台电脑的 Wi-Fi 地址：http://192.168.0.100:8765/
iPhone 用 Safari、安卓用 Chrome，连接同一 Wi-Fi 后打开上面的地址。
电脑换 Wi-Fi、IP 改变后，以启动日志 server.log 中的新 LAN 地址为准。
服务在本机运行；电脑需保持开机并避免睡眠。无需手机安装 App。

启动：在本目录用 PowerShell 运行 .\start-lan.ps1
停止：在本目录用 PowerShell 运行 .\stop-lan.ps1
也可在前台运行 python serve.py，按 Ctrl+C 停止。
服务端口 8765，提供播放器、FTC 数据、上传共享 API 和 /health，不提供目录浏览。

画质选项
Auto / 自动：手机从 DPR 1 开始，按帧率调整内部渲染分辨率。
Mobile / 手机：固定 DPR 上限 1、最长边 1440、最多 120 万像素。
Fast / 流畅：固定 DPR 上限 0.8、最长边 960、最多 65 万像素。
High / 高清：DPR 上限 2、最长边 2560、最多 400 万像素。
所有档位保留完整模型和 SH 着色；只调整内部渲染分辨率与排序频率。
显示目标 60 FPS，实际帧率取决于终端 GPU、浏览器与发热状态。
点击底部 FPS 或右上角 ? 可查看性能信息、下载 JSON 测试信息。
GPU 计时扩展不可用时 GPU 时间显示 null，不会因此阻止播放。

渲染优化
GPU 每帧按当前视角、当前时间执行运动、透明度、裁剪、投影、协方差、SH 和混合。
后台 Worker 负责深度排序，手机档最多每秒 30 次，Fast 24 次，High 60 次。
GPU 显示不再等待排序回复；极快视角变化时可短暂使用稍早的透明排序。
排序缓存时间索引和临时内存；平移、缩放、滚转不重建深度投影。
运行时只对当前段持续排序，视角稳定后最多预热下一段。
初次加载仍会准备全部五段，模型纹理约 63.3 MiB，另有 CPU、驱动与画面缓冲。
此版本没有改为流式下载，也没有把深度排序迁移到 GPU。
局域网 HTTP 不能直接使用 WebGPU 计算；后续全 GPU 排序需可信 HTTPS 与单独实现 WebGPU 渲染/计算路径。

真机测试建议
先用 Auto 播放与旋转，再比较 Mobile、Fast、High 的帧率。
检查双指平移/缩放/滚转、横竖屏、时间轴跳转、循环和切后台恢复。
连续播放几分钟后记录机型、系统/浏览器版本、画质和帧率，或下载测试信息。
本机 Chrome 移动视口测试不能替代 iPhone / 安卓真机性能测试。
原版 HTML 保存在 backup/4D-Editing-Results.original.html。

开发维护
后台 Worker 可读源码在 src/worker.js，排序模块在 src/frame-sort.js。
修改后运行 python tools/embed-worker.py，把 Worker 重新嵌入单文件 HTML。
然后运行 python tools/build-ar-core.py，更新 ar/generated/ 的共享 Worker 与常驻片段调度器。

内容目录与独立发布
内置 MengguDance：ar/content/menggu-dance/model.ftc（40.38 MiB，4 段、4 秒循环）。网页入口 /ar/?content=menggu-dance，也可在内容列表选择 MengguDance，再用桌面预览或手机 AR 放置。
该内容使用独立 config.json，源竖直方向为 -Y，正面朝向已通过桌面预览检查；默认缩放 0.1×，脚底与展示高度为估算值，可在“调整”中微调。
AR 启动时读取 ar/content/catalog.json，并按内容 ID 动态生成下拉选项；默认内容可用 ?content=id01 选择，旧 ?content=human 仍映射到默认 4DGS 内容。
每份 4DGS 内容使用独立的 ar/content/<id>/ 目录。config.json 保存标定信息和相对模型地址，model.ftc 保存素材，catalog.json 中的 defaultHeight 控制默认展示高度。
新增内容时，将模型和配置放入新目录，再在 catalog.json 增加唯一的 id、type=4dgs、name、config 和 defaultHeight；不需要修改渲染器或资源路径。
当前 ID01 可运行 node tools/calibrate-ar-asset.cjs 重现配置。其他内容可传入模型和输出配置路径：node tools/calibrate-ar-asset.cjs ar/content/<id>/model.ftc ar/content/<id>/config.json。
应用资源均按相对 URL 解析，可挂载到 /ar/、/4dgs/ 或独立域名根目录。serve.py 保留 /ar/ 和 /ID01.ftc 作为旧局域网入口的兼容别名。
运行 python3 tools/package-ar.py 生成 dist/4dgs/。该目录是独立静态站点，默认不包含局域网证书安装页；release.json 记录内容版本、每个文件的大小和 SHA-256。
打包会校验清单、模型哈希和固定版本 XR 引擎，缺文件或哈希不一致时拒绝发布。可用 --output、--version 和 --include-lan-setup 调整输出。
标定的脚底基准、参考高度与坐标轴也会校验；坐标轴须为正交右手单位基底。
清单与配置在加载时重新验证，模型 URL 带 SHA256 版本参数，避免换素材后误用旧模型缓存；正式静态托管的 HTML/JS 应允许重新验证或采用版本化更新。
输出目录仅允许新目录、空目录或完整未改动的旧发布包。已有其他文件或手工修改时会拒绝覆盖，请选择新的输出目录。
内容与路径检查：node tools/test-content-catalog.cjs；本地 HTTP 与模型 Range 检查：python3 tools/test-serve.py。
发布保护检查：python tools/test-package-ar.py；先打包再运行 node tools/test-ar-release.cjs，验证实际发布包在根目录和 /4dgs/ 下的素材、Worker、XR 和 SLAM 加载。
这项发布检查不开启真实相机，不能替代 iPhone / 安卓的定位、绕行和性能验证。审查记录见 docs/ADR-008-portable-release-review.md。

排序检查：node tools/test-sort.cjs
浏览器回归：node tools/test-player.cjs（使用这台机器的 bundled Playwright）。
浏览器结果和对比截图位于 test-results/；架构取舍见 docs/ADR-001-mobile-rendering.md。
AR 人物回归：node tools/test-ar-human.cjs；模拟追踪加真实人物：node tools/test-ar-placement.cjs --human。
稳像算法检查：node tools/test-pose-stabilizer.cjs；其噪声改善数字来自合成输入，不代表真机改善比例。
tools/test-ar-ui-adb.cjs 只运行虚拟预览检查安卓 UI，不开启真实相机，用户会话活跃时跳过。
需要用户配合排查抖动时，先建立 ADB forward 19223，再运行 node tools/sample-ar-pose.cjs 12 被动采样原始/显示位姿。
首次从 Git 克隆后运行 python tools/fetch-ar-engine.py 下载固定版本引擎，再运行 .\setup-https.ps1 生成本机证书。
引擎二进制、证书私钥、设备安装文件和 test-results/ 不进入 Git；引擎许可和校验清单保留。

原始离线使用方式

解压 ZIP，用新版 Chrome / Edge / Firefox / Safari 双击打开 4D-Editing-Results.html。
点击“选择文件”，选择 ar/content/id01/model.ftc，即可播放。也可以将该文件拖入播放器。
不需要网络、不需要安装软件或启动服务器。请先解压，不要在压缩包预览中打开。
需要支持 WebGL2 和 Web Worker 的浏览器；gzip 解压代码已内置，离线播放器建议使用桌面电脑。
HTML 仅包含播放器代码，视频仅保存在独立的 model.ftc 中，没有重复嵌入。
浏览器的本地文件权限限制要求手动选择 FTC。如果通过本地 HTTP 服务打开，则自动读取 ar/content/id01/model.ftc。

操作：拖动旋转；右键 / Shift 拖动平移；滚轮前后移动。
W/S 前后，A/D 左右，Q/E 升降，Z/C 滚转；Alt 拖动原地转头。
空格播放/暂停，R 复位，F 全屏。触屏：单指旋转，双指平移/缩放/滚转。

Extract the ZIP, then open 4D-Editing-Results.html in a current desktop browser.
Click Choose file and select ar/content/id01/model.ftc, or drag that file into the page.
Fully offline: all decoder/renderer code is in the HTML; the video is stored only in model.ftc.
Browser file permissions require choosing the FTC when opening via file://.
When served over HTTP, the player automatically loads ar/content/id01/model.ftc.
Drag to orbit; right/Shift-drag to pan; scroll to dolly; Alt-drag to look around.
WASD move, Q/E descend/ascend, Z/C roll, Space play/pause, R reset, F fullscreen.
Touch: one-finger orbit; two-finger pan, pinch and twist.
Initial preparation decodes all five clips for uninterrupted 10-second looping.
This is an interactive 4D Gaussian video, not a pre-rendered MP4.

FTC SHA256: 79dca167a08a88ca03d5a8270b41a846b8df6e090f92096721499a552e2d03d5
