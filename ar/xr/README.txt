WebXR 数字资产场景

入口
打开 /ar/xr/ 或 /4dgs/xr/ 进入统一场景。原 /xr/objects/ 链接会转到同一场景，并保留查询参数和片段。/ar/ 和 /4dgs/ 根据 immersive-ar 能力进入此场景或普通 AR。检测不请求 XR 会话。
“普通 AR”链接保留查询参数和片段并加入 experience=ar。原 FTC 播放、质量调整和诊断入口位于 /ar/xr/player.html，保留其独立控制。
场景需要 WebXR hand-tracking、local-floor 和 WebGL2。用右手指向菜单，捏合拇指与食指。可在「手部调试」或「手势」打开虚拟手或右手骨架。
进入场景前可选模型画质和渲染分辨率。模型画质默认高，渲染分辨率默认 75%。

放置和使用资产
首次编辑 VR 场景和每次进入透视场景时从空场景开始。要放置整套桌面，打开「放置数字资产」，在「可互动的物品」下选「展示桌 + 5 件物品」。指向地面预览桌子，再捏合确认落点。桌面距落点 75 厘米。桌子随确认的落点固定，yes_hand、Jake、Kunkun、Shiba 和 Squirtle 可以单独抓取。要撤掉这一套，从「场景资产」选中它，再点「移除整套」。

标定房间的原位演出
1. 在 PICO 完成房间标定，点「编辑标定房间」。编辑器开启真实透视，显示地面和墙面的网格。用射线摆好人物、展示桌与道具，在「特效设置」选好入场效果。
2. 点「保存场景」，等到「场景已保存」再退出。PICO 保存一个房间空间锚点，当前站点保存锚点句柄以及相对于它的布局。「继续编辑房间」会找回这套布局。「重新布置房间」从空场景开始，点保存时才替换旧布局。
3. 在「场景资产」里选择一个实例后，点「精调」调整大小和朝向。微调每次改变原尺寸的 1% 或旋转 1°，大步调整每次改变 10% 或 15°。点「完成调整」返回，所有修改随场景保存。点「保存并演出」可在当前房间直接候场。
4. 下次在同一房间、同一浏览器、同一站点（包括端口）点「加载并演出」。可以换站位或朝向。幕布上显示「等待好戏开幕」后，将右手拇指与中指贴合至金光亮起，再松开。等待 6 秒后虚拟右手会循环示范，观众可以随时打响指开演。使用 ?snap=quick 时做快速响指。
5. 第一个有效响指收起提示，人物和道具入场。入场完成后，4DGS 从第零帧播放。用右手拇指和食指在 3DGS 道具旁捏合即可拿起，也可用射线指向较远的道具，看到光点后捏合并移动。张开手指即可放下。演出中的移动仅对当场有效。长捏左手拇指和食指可调出结束会话按钮，再次进入即可重演。
6. 跟踪中断时隐藏内容，提示环视房间。找不到持久锚点时可返回原房间重试。「VR 练习场」仍使用虚拟场景，旧版按入场站位保存的布局可在练习场打开。

展示桌使用从 bg_tmp.ply 生成的 13,038 个高斯点，选中整套时才加载。运行 python tools/prepare-display-table.py 可以复现。

虚拟手默认关闭。打开「手势」中的「显示虚拟手」，可在透视场景和 VR 练习场查看跟随手势的双手模型。模型表面参与 3DGS 和 4DGS 的深度测试。透视画面中的真实手保留原画，虚拟手与真实手的重合程度取决于头显追踪。

1. 捏合“放置数字资产”，浏览“可互动的物品”和“播放动画”。点选一项，等加载结束后指向地面或桌面，看到圆环再捏一次。?content=menggu-dance 使选择器先打开动画分类，把该资产排在前面。
2. 右手拇指和中指贴合约 0.72 秒，等雾丝聚拢、散开并亮起金光。松开拇指和中指，切换入场或退场。4DGS 入场结束后开始播放。退场时，4DGS 在当前帧定格，桌上的 3DGS 同步隐去。过渡时可用响指反向播放当前效果。/ar/xr/?snap=quick 可切换到快速响指。
3. 静态 3DGS 使用既有 Mesh 派生碰撞体参与物理。透视场景使用头显提供的真实平面，缺少地面时使用头显参考地面。物品完全显现后，可以收拢手指抓起，张开手放下或投掷。弯起食指再快速伸直碰到物品，面板会显示“弹击命中”。弹击可在各抓取模式下使用。“手势”菜单提供射线抓取、指尖吸附、骨架显示等选项。
4. 单件 3DGS 和 4DGS 可以与展示桌同时摆放。桌上的物品跟随场景显隐，桌子保持可见。用「场景资产」选中已放的一项，再用主面板提供的操作调整或移除。可以将透视场景中的 4DGS 放在已放置的展示桌或头显检测到的平面上。
5. node tools/test-xr-objects-ui.cjs 使用模拟 WebXR 手关节、真实 FTC、静态物品和真实 WebGL2 验证这套流程。PICO 上的手势和混合绘制仍需真机验收。
6. 透视场景的“地面高度”可以每次抬高或降低 1 cm。地面网格、碰撞和摆放位置一起调整，地面上已有的资产随之移动。恢复默认可撤销偏移。重新进入场景或重置参考空间后使用头显报告的高度。
7. VR 编辑面板的「隐藏面板」和透视场景的「演出模式」会隐藏菜单与引导线。举起左手，张开拇指和食指，再捏住约 1 秒，可恢复菜单。松开后再捏住约 1 秒，可再次隐藏。在编辑或透视场景中，右手响指可以切换入场和退场。

在真实桌面上摆放
浏览器提供桌面时，选一件资产，指向桌面，看到圆环后捏合放置。打开「房间平面」可查看浏览器提供的平面网格、平面数量和可摆放的抬高平面数量。

PICO 原生 Scene Capture 将家具桌子作为带语义的三维盒子提供。网页通过 WebXR 读取浏览器提供的平面。PICO 4 Ultra OS 5.15.7 和 PicoBrowser 4.0.38 的既有真机记录中，浏览器提供的两个水平面的高度约为 0.07 m 和 2.98 m。记录里没有中间高度的桌面。
https://developer.picoxr.com/document/unity/scene-capture/?v=3.0.0
https://immersive-web.github.io/plane-detection/

入场与退场特效
在网页或头显的「特效设置」分别选择入场和退场。选择保存到当前浏览器。用「预览入场」从隐藏状态重播入场，用「预览退场」从完整人物重播退场。预览保留摆放位置和当前动画时间。
入场包含基础显现、星尘汇聚、全息扫描打印、地面法阵、水面升起、点阵到实体、碎片拼合。退场包含灭霸灰烬、萤火升空、谢幕鞠躬、反向隐去。
默认基础显现配灭霸灰烬。灰烬起点从暂停帧的模型几何估算。萤火汇成 4DGS 字样。鞠躬用定格人物的上半身形变。水波和折射为场景内的渲染效果。

响指采样
打开 /ar/xr/?snapTrace=1。先选“响指”或“普通捏合或张手”，再进入场景。举起右手，连续做三次对应动作，每次间隔约一秒。退出后点“保存样本到电脑”。记录从手腕进入追踪后开始，包含短时间内的右手关节坐标、追踪丢失和检测结果。保存文件位于 test-results/ar-reports/。

无线 adb 与本机回环
已连接 USB 时：powershell -ExecutionPolicy Bypass -File .\tools\open-xr-player-adb.ps1 -Wireless
已知无线地址时：powershell -ExecutionPolicy Bypass -File .\tools\open-xr-player-adb.ps1 -Device 192.168.0.92:5555
脚本检查/启动仅监听 127.0.0.1 的本地 Python 服务，建立 adb reverse 并打开统一入口 http://localhost:18765/ar/，由真实能力检测跳转。
该回环地址在已测试的 PICO 4 Ultra OS 5.15.7 / PicoBrowser 4.0.38 中是安全上下文，无需修改证书库。直接使用电脑局域网 HTTP 地址不等价，局域网直连部署请继续使用可信 HTTPS。
USB 线拔掉前须确认 IP:port 对应的 adb 设备为 device。头显进入休眠或改变网络后需唤醒并重连；端口反向映射可能需要重新建立。
tools/serve-xr-player.py 使用原项目 Handler 的静态路由和诊断接口，仅使用本地内容库，启动不读取 COS/dotenv 配置。正式 COS 服务继续使用 serve.py。

播放诊断操作
1. 在进入前选择内容与渲染分辨率。默认 75%，只调整 XR 渲染目标分辨率，保留完整高斯与原始数据精度。
2. 进入 MR 并允许真实平面与空间权限。素材下载、解码、GPU 准备与空间显示并行；素材未就绪仍可选面和微调落点。
3. 射线指向真实网格，按住扳机/捏合可在所选平面上拖动落点，松开后锁定。普通悬停不改变位置；再次按住网格可重新拖动。拖动时捕获当前输入，经过空间按钮不会误触按钮；越出平面时保留最后有效落点。
4. 素材就绪后点“确认放置”。人物固定在当前参考空间，默认展示高度 1.6 m、保持世界竖直，初次朝向面向选择时的观察者。
5. 确认后菜单自动收起；“展开菜单”可恢复调整。透明区域不截获射线，不遮挡人物。
6. 可调大小、朝向、保持竖直/随平面、播放暂停、网格显隐、内容切换。“重新选面”保留原位置，确认新落点才替换；“取消移动”可返回。
7. 结束会话释放模型、Worker 和 GPU 资源。参考空间 reset 清除旧落点并保留已准备素材与大小/朝向设置，要求重新放置。
8. “保存并退出”及网页“保存运行记录”复用 /ar/report。此版无真实环境深度遮挡或跨会话位置恢复。
9. 展开菜单后点“重新扫描房间”，请求系统的房间标定流程；网页也提供同名按钮。每个 MR 会话仅请求一次，再次请求需结束会话并重新进入。浏览器可以复用已有房间或忽略请求，界面仅报告“扫描请求已返回”，不将其视为扫描成功；未打开时可进入 PICO 系统“设置 → 房间标定”。
10. 等待扫描请求期间暂停人物与放置输入。请求正常返回后清除旧落点、展开菜单，需重新选面确认；已准备的模型、大小及朝向保留。请求被拒绝且未发生参考空间 reset 时保留原落点。退出会话后，旧请求的返回不会影响新会话。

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
node tools/test-experience.cjs
node tools/test-ar-entry-ui.cjs
node tools/test-xr-placement.cjs
node tools/test-xr-check.cjs
node tools/test-xr-check-ui.cjs
node tools/test-xr-player-ui.cjs
node tools/test-gaussian-clip-ui.cjs
node tools/test-xr-flick.cjs
node tools/test-xr-tabletop.cjs
node tools/test-xr-scene-preset.cjs
node tools/test-xr-objects-ui.cjs --preset-only
node tools/test-xr-room-capture.cjs
node tools/test-ar-human.cjs
浏览器检查沿用 PLAYWRIGHT_MODULE / CHROME_EXECUTABLE / TEST_ORIGIN 配置。
新的播放测试用模拟 WebXR + 真实 WebGL2 + 全部真实 ID01/MengguDance FTC 分段，验证 XR 目标与不同视口、每眼 SH 视点、时间一致性、显式放置、固定支点、暂停/循环、换素材与资源释放。
真机观察脚本 tools/observe-xr-player-adb.cjs 仅连接显式任务页面，不注入 XR/位姿/输入模拟。需先转发对应的 weblayer_devtools_remote_<浏览器进程ID> 到本机 19644；--start 会结束旧任务会话并启动新播放器。
--scan-room 会通过真实浏览器点击页面扫描按钮并观察结果；只在用户明确要求尝试系统扫描时使用，不自动完成或确认房间标定。
真机记录写入 test-results/xr-player/pico-latest.json。模拟测试结果与真机性能结论分别保留。
v3 已由 PICO 4 Ultra 用户确认“按住跟随、松开固定，正常”；确认记录见 test-results/xr-player/pico-trigger-drag-user-verified-v3.json。拖动经过按钮、不同输入争用与空间重置后的过期释放另有自动回归覆盖。

v4 扫描接口检查
PICO 4 Ultra OS 5.15.7 / PicoBrowser 4.0.38 实际暴露 initiateRoomCapture，完整会话 enabledFeatures 包含 plane-detection，仍收到 11 个平面。但通过真实浏览器按钮调用时抛出 InvalidStateError: Device does not support feature plane-detection，未成功拉起系统扫描。此结果只能证明该调用路径被浏览器拒绝，不能据此否定已验证的平面读取能力。
远程点击与真实手柄 select 调用得到相同错误；用户确认没有进入扫描。按钮对此明确显示“扫描未能打开”，并提示结束 MR 后使用系统“设置 → 房间标定”。原始结果分别见 test-results/xr-player/pico-room-capture-cdp-v4.json、pico-room-capture-controller-v4.json。接口存在与能主动拉起扫描分别判断。
接口依据：https://immersive-web.github.io/plane-detection/#plane-set
