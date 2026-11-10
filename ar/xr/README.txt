4DGS WebXR MR 播放器 · 2026-11-10-webxr-4dgs-v3

入口
/ar/xr/，同样支持 /4dgs/xr/。网页直接加载现有内容清单和 FTC，不需要安装应用或加载 8th Wall。
初始默认 ID01；可用 ?content=menggu-dance 选择 MengguDance，也可在页面和空间面板内切换。

无线 adb 与本机回环
已连接 USB 时：powershell -ExecutionPolicy Bypass -File .\tools\open-xr-player-adb.ps1 -Wireless
已知无线地址时：powershell -ExecutionPolicy Bypass -File .\tools\open-xr-player-adb.ps1 -Device 192.168.0.92:5555
脚本检查/启动仅监听 127.0.0.1 的本地 Python 服务，建立 adb reverse 并打开 http://localhost:18765/ar/xr/。
该回环地址在已测试的 PICO 4 Ultra OS 5.15.7 / PicoBrowser 4.0.38 中是安全上下文，无需修改证书库。直接使用电脑局域网 HTTP 地址不等价，局域网直连部署请继续使用可信 HTTPS。
USB 线拔掉前须确认 IP:port 对应的 adb 设备为 device。头显进入休眠或改变网络后需唤醒并重连；端口反向映射可能需要重新建立。
tools/serve-xr-player.py 使用原项目 Handler 的静态路由和诊断接口，仅使用本地内容库，启动不读取 COS/dotenv 配置。正式 COS 服务继续使用 serve.py。

操作
1. 在进入前选择内容与渲染分辨率。默认 75%，只调整 XR 渲染目标分辨率，保留完整高斯与原始数据精度。
2. 进入 MR 并允许真实平面与空间权限。素材下载、解码、GPU 准备与空间显示并行；素材未就绪仍可选面和微调落点。
3. 射线指向真实网格，按住扳机/捏合可在所选平面上拖动落点，松开后锁定。普通悬停不改变位置；再次按住网格可重新拖动。拖动时捕获当前输入，经过空间按钮不会误触按钮；越出平面时保留最后有效落点。
4. 素材就绪后点“确认放置”。人物固定在当前参考空间，默认展示高度 1.6 m、保持世界竖直，初次朝向面向选择时的观察者。
5. 确认后菜单自动收起；“展开菜单”可恢复调整。透明区域不截获射线，不遮挡人物。
6. 可调大小、朝向、保持竖直/随平面、播放暂停、网格显隐、内容切换。“重新选面”保留原位置，确认新落点才替换；“取消移动”可返回。
7. 结束会话释放模型、Worker 和 GPU 资源。参考空间 reset 清除旧落点并保留已准备素材与大小/朝向设置，要求重新放置。
8. “保存并退出”及网页“保存运行记录”复用 /ar/report。此版无真实环境深度遮挡或跨会话位置恢复。

实现边界
ar/spatial/webxr-host.js 独占 WebXR 会话、参考空间、帧循环和实际 framebuffer；业务只接收普通帧、每眼视图、平面和输入快照。
ar/spatial/math.js 与 placement.js 不依赖 DOM、WebXR、XR8 或 GL；放置校验 spaceId，手部/手柄均以标准三维射线进入同一逻辑。
PICO 的原始平面方向值另行保留，统一方向值转为小写。水平面的向下法线归一为向上；其他面朝观察者一侧取法线，保持右手基底。没有虚构平面或平面语义。
ar/xr/player-renderer.js 管理 ActorPlayer 的 GL 生命周期，应用通过 load / setPlaying / read 接口使用它。
每个 XR 帧只用头部中心视图推进时间、求值模型和调度一次排序。每眼用自己的投影、视图、视口和模型空间视点绘制，共用该帧的时间和模型变换。
ARGaussianRenderer.draw 可接受当前图形适配器的临时 framebuffer/viewport；未提供时保持原手机/普通画布行为。
ActorPlayer.draw 作为兼容入口复用 prepareFrame + drawView。未重写手机的会话及界面。
真机发现 PICO 沉浸时 window.requestAnimationFrame 会暂停，但 XRSession.requestAnimationFrame 继续运行。通用 yieldToBrowser 保留绘制机会优先，并加入 50 ms 的新任务兜底，防止下载/解码复制/上传停住；正常手机绘制仍优先沿用 rAF。
能力验证页通过薄包装复用同一个 WebXR host 和基础图形后端，仍不引入高斯播放器。

检查
node tools/test-xr-placement.cjs
node tools/test-xr-check.cjs
node tools/test-xr-check-ui.cjs
node tools/test-xr-player-ui.cjs
node tools/test-ar-human.cjs
浏览器检查沿用 PLAYWRIGHT_MODULE / CHROME_EXECUTABLE / TEST_ORIGIN 配置。
新的播放测试用模拟 WebXR + 真实 WebGL2 + 全部真实 ID01/MengguDance FTC 分段，验证 XR 目标与不同视口、每眼 SH 视点、时间一致性、显式放置、固定支点、暂停/循环、换素材与资源释放。
真机观察脚本 tools/observe-xr-player-adb.cjs 仅连接显式任务页面，不注入 XR/位姿/输入模拟。需先转发对应的 weblayer_devtools_remote_<浏览器进程ID> 到本机 19644；--start 会结束旧任务会话并启动新播放器。
真机记录写入 test-results/xr-player/pico-latest.json。模拟测试结果与真机性能结论分别保留。
v3 已由 PICO 4 Ultra 用户确认“按住跟随、松开固定，正常”；确认记录见 test-results/xr-player/pico-trigger-drag-user-verified-v3.json。拖动经过按钮、不同输入争用与空间重置后的过期释放另有自动回归覆盖。
