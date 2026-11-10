WebXR 能力验证页 · 2026-11-10-webxr-probe-v1

用途
独立验证 PICO 4 Ultra / 其他 WebXR 头显的 immersive-ar 透视、真实平面、双眼视图和手柄射线。
不请求 FTC、4DGS Worker 或 8th Wall 引擎。页面没有模拟平面、预设地面或伪造头显位姿。

入口与启动
运行项目根目录的 start-lan.ps1。复用现有 HTTPS 证书和 Python 服务。
局域网入口：https://<电脑局域网 IP>:8443/ar/xr-check/
/4dgs/xr-check/ 为同一静态页的别名。部署到子目录时使用相对资源路径。

USB / adb
设备充电开机、通过 USB 连接并允许 USB 调试后，在项目根目录运行：
powershell -ExecutionPolicy Bypass -File .\tools\open-xr-check-adb.ps1
多设备时加 -Serial <PICO序列号>。脚本用项目 CA 校验 HTTPS 服务，建立 8443 的 adb reverse，再打开浏览器；不依赖 HTTP 8765 回环端口。
头显访问 https://localhost:8443/ar/xr-check/。当前开发证书包含 localhost / 127.0.0.1。
若头显未信任项目 CA，将电脑上的 ar/setup/root-ca.cer 复制到头显并按系统设置安装 CA。配置说明在现有 /ar/setup/。
端口反向映射不会自动安装证书；WebXR 实际能力还取决于头显浏览器和权限。使用 PICO Browser 打开。
本机 HTTP 8765 回环地址可能被其他开发工具占用，应以正确的 HTTPS /health 响应（service=luca4d-lan）确认服务。

测试方式
1. 点击“进入 MR · 必需平面”。该模式 requiredFeatures 为 local-floor、plane-detection。
2. 允许权限，确认真实房间可见。环顾房间；绿色轮廓和 20 cm 网格仅来自 detectedPlanes。
3. 左眼视图绘制 L，右眼视图绘制 R。轮流闭眼检查标记与近、中、远三个固定测试图形。
4. 手柄射线命中网格时显示黄色落点，扳机在该平面放置 20 cm 线框立方体。点击另一处可换面/换点。
5. 走动绕看。放置使用当前参考空间的固定变换，参考空间 reset 会清除旧位置并要求重新放置。
6. 右侧空间面板可确认透视和双眼效果、清除放置、保存并退出。若获准 DOM Overlay，也提供屏幕退出按钮。
7. 若必需平面模式被拒绝，查看错误后可手动启动“仅测透视与双眼”。基础模式可使用 local 参考空间；这不代表平面或地面高度已满足完整测试。

如何解读
“会话已运行”只证明 immersive-ar 成功；是否看见真实环境由人工确认。
“双眼已提交”证明两个不同眼视图已绘制；视觉效果由人工闭眼检查确认。
“等待平面数据”指接口存在但当前集合为空；“未观测到接口”与其分开。还会区分收到的平面数与有位姿的可绘制平面数。
手柄和手部射线分别计数。只有真实输入 select 事件才计入选择次数；只有实际命中真实平面才计入放置次数。
平面语义与方向由浏览器报告，未知时保留未知。原始网格与固定变换不能保证系统没有物理漂移，须真机绕看验收。
帧率为 XR 回调间隔中位数估计，不是 GPU 性能计时或已验证的显示刷新率。

诊断
“保存到本机服务”与空间面板“保存并退出”发送一份手动触发的 JSON 至现有 /ar/report。
记录在 test-results/ar-reports/；纯静态部署没有这个接口时回退为下载 JSON。
记录构建、浏览器、安全上下文、必需/可选/实际启用能力、合成模式、参考空间、每眼矩阵和 viewport、眼距、平面摘要、输入计数、放置位置、人工确认及受限事件历史。
不读取或保存透视像素；不自动上传。相机、左右眼和输入的坐标都属于当前 session + spaceId。

代码边界
webxr-host.js 独占会话、参考空间、帧循环、XR 对象及目标；输出普通帧/位姿/输入/平面快照。
math.js 提供与平台无关的射线、平面边界和坐标运算。
app.js 只用快照处理选面、放置和确认；probe-renderer.js 管理每视图绘制、透明合成、空间控件与 GL 资源。
此次没有将手机或 4DGS 播放器迁移到这些接口。

验证
node tools/test-xr-check.cjs
node tools/test-xr-check-ui.cjs
浏览器测试沿用项目约定的 PLAYWRIGHT_MODULE、CHROME_EXECUTABLE、可选 TEST_ORIGIN 环境变量。
未设 TEST_ORIGIN 时自动启动仅监听 127.0.0.1 的临时测试服务，结束时停止。
UI 测试注入测试专用 XR 运行时，使用真实 WebGL2 离屏 framebuffer 验证双眼不同 viewport、透明清屏、真实平面选择、空间按钮、权限失败、参考空间重置、追踪丢失、取消和释放。
自动检查不能代替 PICO 4 Ultra 的透视、平面覆盖、实际立体感和物理追踪稳定性验收。

接口依据
https://www.w3.org/TR/webxr/
https://immersive-web.github.io/plane-detection/
https://immersive-web.github.io/webxr-samples/proposals/plane-detection.html

PICO 真机记录（2026-11-10）
设备 PICO 4 Ultra / A9210，系统 5.15.7，PicoBrowser 4.0.38 / Chromium 125。
本次 HTTPS 初始被未信任证书拦截；改用仅监听电脑 127.0.0.1:18765 的服务，并 adb reverse tcp:18765 tcp:18765。头显 http://localhost:18765/ar/xr-check/ 实测 isSecureContext=true、WebXR 和 immersive-ar 可用；未忽略证书错误，也未改系统证书库。普通局域网 HTTP 不属于此 USB 回环结果。
用户在头显允许首次空间权限后，完整模式获得 viewer / plane-detection / local / hand-tracking / local-floor；合成模式 alpha-blend。
左右眼各绘制一份视图，目标 3840×1920，运行时眼距 66 mm；用户通过空间面板确认透视和双眼效果。
收到并成功定位 11 个真实平面，原始方向为 2 个 Horizontal、9 个 Vertical，语义标签为空。此版本返回的方向首字母大写，后续通用适配层应保留原值并显式归一化；不要仅凭方向字符串推断地面/桌面。
捕获真实手部射线的选面与放置事件，以及真实手柄射线、扳机 select 和空间按钮命中。最终计数 28 次选择、12 次放置；有记录的平面放置使用手部，手柄直接选面放置未验证。
五秒稳态采样增加 449 个 XR 回调，中位回调频率约 90 Hz，WebGL 错误码 0、页面 errors 为空。此数值只属于轻量验证页，不是 GPU 耗时或 4DGS 性能结果。
桌面/斜面覆盖与绕看物理精度未测量。头显会话留在运行状态，USB 断开重连后须恢复端口映射。
汇总 test-results/xr-check/pico-adb-status.json；服务端原始记录 test-results/ar-reports/20261110T062158Z-1404ca29.json。
