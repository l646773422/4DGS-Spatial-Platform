# VITURE Luma Ultra 接入沉浸式 4DGS AR

2026 年 12 月 1 日

**拿到应用可消费的 6DoF，并打通双眼渲染和光学透视后，就能先做出固定在真实空间里的 4DGS。** 首版可以用手动锚点或实体标记放置，把手势、自动找桌面、旧地图重定位留到后面。我们已有的模块能减少算法开发，接入时要让它们使用同一空间坐标，并对齐传感器与渲染时间。

**如果最终要眼镜和 Neckband 独立运行，优先验证 Pro Neckband 上的 VITURE Unity XR。** 如果当前想最快复用网页和现有的 4DGS 渲染，优先验证 Windows 上的 VITURE Liquid。两条路径用同一个物理落点和 ID01 做验收。

## 6DoF 到手后还要接什么

| 能力 | 首个固定物体验证 | 接完整项目需要什么 |
|---|---|---|
| 头部位姿 | 位姿要随真实平移与转动变化。用米制会话坐标，记录追踪状态和重置。 | 追踪丢失暂停更新或隐藏内容。坐标重置后重新定义或恢复锚点。 |
| 双眼显示 | 用运行时的每眼视图、投影和提交目标。分别闭眼看标记，侧移时看视差。 | 用 XR 的帧时机更新内容。双眼共用同一个动画时刻、模型变换和首版排序，并各自绘制。 |
| 真实环境 | Luma Ultra 的环境光透过镜片。现场看见真实桌沿和虚拟物体同时存在，验证背景与显示模式。 | 在眼镜上实看 4DGS 的透明边缘、暗部和对比度。精确遮挡属于另一个目标，需要场景几何和渲染支持。 |
| 空间落点 | 手动定一个落点，或用 SDK 的 ArUco 标记验证公制位置。 | 自动贴桌面需要可用平面或自建几何。跨会话回到原位才需要旧地图重定位。 |
| 相机与手势 | 固定物体验证可以先用 SDK 追踪，输入用简单按钮。 | 独立手势模块需要确认 RGB 帧来源、时间戳、内外参、有效深度或尺度，再输出追踪空间里的关节、射线、捏合事件。也可以优先适配 VITURE 原生关节。 |

我们的 WebXR host 已经把设备结果整理成 `spaceId`、时间、头部矩阵、每眼视图、平面和输入快照。业务拿这些普通数据做放置，图形层在 XR 回调里借用本帧的绘制目标。**设备 SDK 如果只把头部姿态传给网页，还缺浏览器提供的 XR 会话和双眼提交。** [当前 WebXR host](../ar/spatial/webxr-host.js) · [项目图形契约](../docs/architecture/CONTRACTS.md) · [WebXR 设备规范](https://immersive-web.github.io/webxr/)

光学透视下，眼睛直接看到环境，眼镜叠加虚拟图像。RGB 的价值是给手势、标记、定位或录制模块供帧。网页要单独确认能否获得实际 RGB。现有 WebXR host 未请求原始相机扩展 `camera-access`，原手机路径读取的 XR8 相机背景也不会由光学透视自动提供。现有 WebGL 里的透明混合规则仍需用眼镜实看，特别是暗色 Gaussian 和透明轮廓。 [WebXR 环境合成模式](https://immersive-web.github.io/webxr/#xrenvironmentblendmode-enum) · [WebXR 原始相机扩展](https://immersive-web.github.io/raw-camera-access/) · [现有高斯绘制](../ar/gaussian-renderer.js)

## 现有模块的复用范围

- **4DGS。** WebXR 路线可以沿用 `ActorPlayer`、FTC 解码 Worker、排序和 WebGL2 绘制。原生路线可以共用 FTC 文件、内容配置、解码和排序算法，以及动画时间与缩放约定。当前渲染器依赖 WebGL2，Unity 中要把双眼渲染和 GPU 资源提交适配到原生图形管线。先放静态立方体，再接真实 ID01，可以定位瓶颈在空间还是在播放器。 [ActorPlayer](../ar/actor.js) · [双眼绘制](../ar/xr/player-renderer.js) · [Unity 每眼渲染参数](https://docs.unity3d.com/6000.0/Documentation/ScriptReference/XR.XRDisplaySubsystem.XRRenderParameter.html)
- **手势。** 手机端的 MediaPipe 握捏和抓取路径从相机图像估计关节，再用相机投影和尺度把手放回世界空间。当前头显页读的是 WebXR 的关节和射线。要复用手势业务，可以把 VITURE 关节或自己的识别结果适配成同一组世界坐标和交互事件。先测本机原生关节，确认捏合射线打到已知立方体，有缺口再接 RGB 推理。 [手机相机手势](../ar/objects/session.js) · [WebXR 关节输入](../ar/spatial/hand-joints.js) · [VITURE Unity SDK](https://www.viture.com/developer/unity-sdk/unity)
- **建图和旧地图。** `/ar/relocalize/` 用 `getUserMedia()` 抽帧，按 case1 的内参交给 `web-slam` 做单帧重定位。换眼镜后要校准实际拍摄模式的相机内参，并在同一帧时刻对齐 SDK 的追踪空间与相机；相机若和头部刚性固定，还需要相机到头部外参。旧地图负责恢复房间坐标，运行时 6DoF 负责驱动每一帧头部更新。 [现有重定位输入](../ar/relocalize/app.js) · [Android 外置相机支持条件](https://source.android.com/docs/core/camera/external-usb-cameras)

在需要旧地图时，可以用同一采样时刻的两个位姿求取空间变换。这里 `A_from_B` 表示把 B 坐标变换至 A。

```text
tracking_from_camera = tracking_from_head × head_from_camera
map_from_tracking = map_from_camera × inverse(tracking_from_camera)
```

如果重定位结果质量不足，继续使用当前会话的临时落点。要把已有锚点并入地图或跟随重定位修正，需要按项目空间标识更新，避免把旧空间的位姿用到新空间。 [现有空间重置逻辑](../ar/spatial/webxr-host.js)

## 三条设备路径

| 路径 | 已确认 | 待验 |
|---|---|---|
| **Luma Ultra + Pro Neckband，Unity XR APK** | 官方 SDK 支持这套组合的 6DoF、手部骨架、RGB 和 ArUco，有无线 ADB 和样例。查到的最新版为 0.9.0。 | 双眼显示和对齐、追踪丢失时的处理、眼镜 RGB 与位姿的同步、真实 ID01 的帧时间和内存。公开 Unity 文档未找到与 WebXR `plane-detection` 等价的接口。 |
| **Luma Ultra 直连 Windows，Liquid Beta** | 官方内置 WebXR 浏览器，支持 Luma Ultra 和 6DoF、手势。当前电脑的 Windows 11 和 RTX 5070 Ti 满足对应要求。 | 确认连接口由 NVIDIA 驱动。用项目页面确认 `immersive-ar`、透视、左右眼、真实平面和网页关节输入。 |
| **Neckband 浏览器直接运行** | Pro 可用 Chrome。初代 One 自带 TV Bro。Pro 的 SpaceWalker 能固定浏览器窗口。 | 没有查到官方确认该浏览器可取得 Luma Ultra 的沉浸式会话。Google ARCore 清单未列 VITURE，VITURE 的通用 Glasses SDK 浏览器版明确排除 Luma Ultra。浏览器可否获取眼镜 RGB 也需单独实测。 |

[VITURE Unity SDK](https://www.viture.com/developer/unity-sdk/unity) · [Liquid Windows 手册](https://www.viture.com/academy/liquid/windows) · [Pro 的 Chrome 支持](https://www.viture.com/academy/blog/spacewalker-3-0-a-new-era-for-the-viture-pro-neckband) · [初代 Neckband 手册](https://www.viture.com/academy/neckband/one) · [Luma Ultra 兼容表](https://www.viture.com/en-US/product/viture-luma-ultra-xr-glasses) · [Google ARCore 清单](https://developers.google.com/ar/devices) · [Glasses SDK 支持矩阵](https://www.viture.com/en-US/developer/glasses-sdk/glasses)

原生项目按 SDK 发布日志选版本。Neckband ROM `0.3.3+` 的 RGB 相机需要 Unity SDK `0.8.0+`。 [Unity SDK 官方版本记录](https://www.viture.com/en-SG/release-updates/unity-sdk)

## 首轮真机验收

1. **把一个方块固定在实物旁。** Pro Neckband 走 Unity 官方 Hands Demo 或 Marker Tracking Demo。用实体胶带作为对照，左右平移、前后移动、环绕并回到起点。轮流闭眼确认双眼。测试一轮追踪丢失和重置。若先试 Liquid，用 `/ar/xr-check/` 的「仅测透视与双眼」验证基础能力。该页的基础几何相对启动位姿固定，实体落点放置仍走平面命中。
2. **换成一个循环播放的 ID01。** 首轮沿用固定落点，观察人物脚底、近距离双眼透明边缘和走动时的稳定性。分别记录 XR 帧时间、加载准备时间和峰值内存。浏览器的完整平面验证通过后，可直接用 `/ar/xr/player.html` 做这一步。
3. **接一个捏合动作和所需的空间能力。** 拿稳定的射线点击暂停或放置。当前 `/ar/xr/` 统一场景要求 `local-floor` 与 `hand-tracking`，它用真实水平面放置 4DGS。若平台没有平面，首版保持手动或标记落点。等需要重新进入房间后恢复位置，或多设备使用同一空间坐标时，再接旧地图。

[WebXR 验证页](../ar/xr-check/README.txt) · [项目 XR 场景](../ar/xr/README.txt) · [VITURE 原生示例和部署](https://www.viture.com/developer/unity-sdk/unity)

### 浏览器验证入口

在当前项目电脑运行以下 PowerShell 命令。浏览器和电脑连同一 Wi-Fi。当前 IP 为 `192.168.0.100`。局域网 WebXR 用可信 HTTPS，项目测试证书可从证书安装页导入。

```powershell
python serve.py --host 192.168.0.100 --port 8765 --https-port 8443 `
  --cert .tls/server.pem --key .tls/server-key.pem --local-storage
```

- WebXR 诊断先测基础会话和双眼，再测必需平面。可保存 JSON。 [内网 WebXR 诊断](https://192.168.0.100:8443/ar/xr-check/) · [证书安装页](http://192.168.0.100:8765/ar/setup/)
- 网页预览可作为 WebGL2 和素材加载对照。用 ID01，点「桌面预览」。 [ID01 普通预览](http://192.168.0.100:8765/ar/?experience=ar&content=id01)
- Pro Neckband 走无线 ADB 时可尝试 `adb reverse` 和 `localhost`，用项目已有回环服务。按设备显示的配对端口和连接端口操作。以 Neckband 浏览器报告的安全上下文和 XR 会话结果为准。 [项目回环服务](../tools/serve-xr-player.py) · [无线 ADB 官方流程](https://www.viture.com/developer/unity-sdk/unity)

## 验证状态

本机已通过项目服务与 FTC Range 请求、入口分流、验证页平面数学和空间放置规则测试。上次 ADB 查询未发现连入的 Neckband。VITURE 的双眼透视、真机位姿质量、浏览器相机与性能仍待设备验证。
