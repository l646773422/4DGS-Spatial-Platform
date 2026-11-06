4D Editing Results — Luca 4D offline player

网页 AR 立方体原型（2026-11-05）
2026-11-06 更新：修正地面放置条件，使用真实相机射线与引擎估计地面求交，新增重扫定位和高度微调。
用户加打印纸纹理后已能定位和放置，接受作为第一步功能验证；靠近纸张的漂移仍是已知限制，见 ADR-004。
AR：https://192.168.0.100:8443/ar/
首次证书安装：http://192.168.0.100:8765/ar/setup/
详细说明与测试边界：AR-TESTING.txt
PC 和已连接的 OPPO Find N5 已完成 CA 信任；iPhone 首次使用需安装描述文件并开启完全信任。
已验证安卓第一步定位与放置；近距离漂移和 iPhone 完整测试仍待后续检查。
原型目前只放立方体，未接入 4DGS 人物。原播放器地址和功能保持原样。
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
排序检查：node tools/test-sort.cjs
浏览器回归：node tools/test-player.cjs（使用这台机器的 bundled Playwright）。
浏览器结果和对比截图位于 test-results/；架构取舍见 docs/ADR-001-mobile-rendering.md。

原始离线使用方式

解压 ZIP，用新版 Chrome / Edge / Firefox / Safari 双击打开 4D-Editing-Results.html。
点击“选择文件”，选择同目录中的 ID01.ftc，即可播放。也可以将该文件拖入播放器。
不需要网络、不需要安装软件或启动服务器。请先解压，不要在压缩包预览中打开。
需要支持 WebGL2、Web Worker 和原生 gzip 解压的浏览器，建议使用桌面电脑。
HTML 仅包含播放器代码，视频仅保存在独立的 ID01.ftc 中，没有重复嵌入。
浏览器的本地文件权限限制要求手动选择 FTC。如果通过本地 HTTP 服务打开，则自动读取同目录 FTC。

操作：拖动旋转；右键 / Shift 拖动平移；滚轮前后移动。
W/S 前后，A/D 左右，Q/E 升降，Z/C 滚转；Alt 拖动原地转头。
空格播放/暂停，R 复位，F 全屏。触屏：单指旋转，双指平移/缩放/滚转。

Extract the ZIP, then open 4D-Editing-Results.html in a current desktop browser.
Click Choose file and select ID01.ftc, or drag that file into the page.
Fully offline: all decoder/renderer code is in the HTML; the video is stored only in ID01.ftc.
Browser file permissions require choosing the FTC when opening via file://.
When served over HTTP, the player automatically loads the FTC from the same folder.
Drag to orbit; right/Shift-drag to pan; scroll to dolly; Alt-drag to look around.
WASD move, Q/E descend/ascend, Z/C roll, Space play/pause, R reset, F fullscreen.
Touch: one-finger orbit; two-finger pan, pinch and twist.
Initial preparation decodes all five clips for uninterrupted 10-second looping.
This is an interactive 4D Gaussian video, not a pre-rendered MP4.

FTC SHA256: 79dca167a08a88ca03d5a8270b41a846b8df6e090f92096721499a552e2d03d5
