4D Editing Results — Luca 4D offline player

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
服务端口 8765，只提供播放器、FTC 数据和 /health，不提供目录浏览或上传。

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
需要支持 WebGL2、Web Worker 和原生 gzip 解压的浏览器，建议使用桌面电脑。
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
