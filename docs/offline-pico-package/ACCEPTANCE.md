# PICO Space Pro 离线演出验收记录

2026-12-17 · Swan B3110 · OS 6.3.1 · Android 16 / API 36 · arm64-v8a

**本轮完成两套签名测试包的构建、安装、启动自检和桌面断外网回放。** 两套演出都已在同一台 B3110 就绪。拉丁舞已导入私有存储，冷启动时传输目录为空。实际断网、外部浏览器沉浸会话、U 盘选择器和佩戴效果待验收。见[制包与安装手册](RUNBOOK.md)和[设计决议](DESIGN.md)。

## 本轮可安装版本

制品根目录为 `%TEMP%\lumina-offline-pico-out\`。两个子目录各有一份制作端 `receipt.json`。暂存目录可能被系统清理，布展前应将所需子目录和可信摘要一同归档到仓库外的受控位置。

| 项目 | `celestial\` | `latin\` |
| --- | --- | --- |
| 桌面名称 | 星穹剧场 · 水月引 | 星穹剧场 · 炽夜拉丁 |
| 首映和版本 | `celestial-pavilion`，revision 0 | `latin-neon-arena`，revision 1 |
| Android 包名 | `org.lumina.offline.celestial` | `org.lumina.offline.latin` |
| versionCode | 1797504066 | 1797504791 |
| `Show.apk` | 59,854,857 B | 44,231,907 B |
| 交付文件 | 只需 APK | APK、`offline-manifest.json`、`offline-manifest.sig`、`media-00001.bin`、`media-00002.bin` |
| 签名路由 / APK 内对齐内容块 | 279 / 279 | 279 / 278 |
| 预检 / PICO 剧目预算 | `ok` / `pass` | `warn` / `pass`，保留高负载提示 |

实拍 `latin-solo` 为 v2，250 帧，1,113,316,768 B。两片分别为 1,073,741,824 和 39,574,944 B。`auto` 估算整包 1,159,407,558 B，低于 1,792 MiB 上限。本轮对这套内容明确选用 `--format dir` 来验证导入与跨片。最大帧 5,458,264 B，最高 272,706 点。保守设备档的帧池估算 118,910,232 / 146,800,640 B。音频估计峰值 19,950,720 B。保留原序列、音轨、交互和渲染设置。

### 制作端 SHA-256

| 对象 | 摘要 |
| --- | --- |
| 两套测试 APK 的签名证书 | `0995ae60f99703a4d20859924afdabe07c2f7b135d113ba7e8cc8d19308fb2e8` |
| 水月引 APK | `227a7001fb6eba9539dcb180f50c575b903da595d837d0eb723dfa13a11c62ad` |
| 水月引内嵌清单 | `af972d6b4dacdd130c078ef9c0491bfec6180bec0af6b0d70fdbc4e338e73cd0` |
| 炽夜拉丁 APK | `f7e165349d38580e4b6d0bc4dddcf90fd25c244232dfdcebd4c219e07804b858` |
| 炽夜拉丁清单 | `be00bbb5f293dfbd46d2b45abf8190dbc2bdeee2a2306512d5e481364f51de9f` |
| `latin-solo` 逻辑文件 | `c052daf7a0f8eef317458b6f4105a24a2f968ad8196e58698a1c0a797f4c83af` |
| 第 1 片 | `426c77b33c30cdea23f996539f6a4ce403ff497f494500748a248f3d6caf5fb2` |
| 第 2 片 | `bc3ff8887cc18dd9f902752ac88b3d297e0cfdbc9e46965bddb357de71ac789c` |

采用本机测试签名身份，私钥只在制包机仓库外保存。两套 APK 经 `apksigner verify --verbose --print-certs` 验证 v3 签名。验包器已对照包名、版本、独立 P-256 内容签名和清单公钥摘要，检查 ZIP 本地头、STORED、4096 字节数据起点，逐片读取后重算逻辑 SHA-256。用最终校验器重新解析两套源数据，所有路由、摘要、片段、剧目和预算均与已签成品匹配。

## B3110 实测

- 安装完成后从设备反读 `base.apk`，与上表 SHA-256 一致。桌面 Activity 启动，目录 HEAD 200、核心 JS 200、首个媒体区间 206。系统能解析指向 `com.picoxr.browser` 5.0.0 的指定浏览器 Intent。本轮未替佩戴者操作外部浏览器或确认权限。
- 通过同签名的临时 `android:testOnly` 组件执行真实前台服务及导入代码。实测 `specialUse` 前台通知带停止操作，重开服务更换随机会话，旧地址返回 404。水月引实际空闲 600 秒后自动停止。复核结束时两个应用的服务均已停止，临时测试组件已移除。
- 首次传输发现 Swan 阻止应用访问 shell 创建的版本目录。改由宿主创建目录并复核 UID 后重建拉丁包。导入时核对签名、分片和完整逻辑文件，切换活动版本。核实并移除本轮电脑传送的临时副本后，重新启动服务，带 `If-Range` 读取 `1073741792–1073741855`，64 B 摘要与两片原件相同。未修改 Wi-Fi、系统授权或端口映射。
- 路线 B 在 `com.android.webview` 138.70.18-rc.g723b1361 中离屏载入两套已签页面。安全上下文、SHA-256 已知值、动态 ESM、经典及模块 Blob Worker、Basis WASM 编译、WebGL2、实际 206、Ogg 和 M4A 离线解码均通过。最大纹理 8192，支持 `Float16Array`。`navigator.xr` 可用，`isSessionSupported` 对 AR、VR 均返回真。但 2026-12-18 佩戴实测在 `org.lumina.offline.triptych` 内嵌 WebView 中三次点击进入沉浸会话（`16:38:59`、`16:39:04`、`16:39:11`），均在 `PicoWebViewActivity` 完成 `xrCreateInstance` 后 1 ms 于系统 WebView 自身（`--webview-draw-functor-uses-vulkan --in-process-gpu`）的 `ui/gl/gl_context_egl.cc:482` 报 `EGL_BAD_ACCESS` (3002) 并销毁实例，无法开启沉浸会话；同期切 `com.picoxr.browser`（独立 GPU 进程 + `XrHostActivity`）可正常拉起 `immersive-ar`。因此在系统 WebView 修复该 EGL 冲突前，宿主默认采用「启动后自动直达 `com.picoxr.browser` Custom Tab 选片大厅」，内嵌 WebView 仅保留在展开项中供后续系统 OTA 复测。浏览器目标档仍为 `pending-device`，仅按 4096 和全精度保守估算，不据此调整渲染。

## 自动验证和范围

本轮在 `letumoon/offline-pico-package` 上从 `3c3955e` 开始。`cf1ae11` 实现宿主，`f493d1c` 加入制包和离线前端，`cedf738` 合并已有的预检和剧目选择修复 `4a876a3`。`e2d7a10` 加入部署验证，`2e1743e` 更新已有的选择等待和工具栏焦点断言。`eadf0c4` 修复 Swan 目录权限，`0f33992` 修复 Node 大文件校验，`3a0f05b` 加入成品回放和真机探针。水月引使用 `e2d7a10` 宿主，炽夜拉丁包含 `eadf0c4` 的分片导入修复。

- **原站回归 40/40。** 包含 `python tools/tests/test-package-ar.py`、`python tools/tests/test-show-store.py`、`node tools/tests/test-premiere-console.cjs`，以及服务、入口、蓝图、序列、预检、剧场、编辑器端到端与长测。使用主工作区已有的 Playwright 和两个本地序列夹具。原基线的选择和上报能力用例先失败，合入配套修复后重跑。现有 UI 测试等候当前选择通过预检，再操作导航。已移除的相机控件改用可聚焦的「更多」按钮覆盖相同快捷键场景。五座舞台的 `show.json`、`manifest.json` 及整个 `ar/content/` 均无改动。
- **离线套件 16/16。** 对生产 JVM 响应器做 513 个不同偏移区段、2 GiB 与 4 GiB 交界、精确 8 MiB、随机并发、取消、停顿和短写测试。覆盖 GET、HEAD、200/206/304/416、强 ETag、If-Range、非法 Host、跨源、穿越与写入拒绝。验证 v1–v5，注入 PNG、PCM、帧头、中间帧、截断、重叠、相邻权重、清单、签名、收据、分片和 APK 故障。另测缺失、外链、覆盖稿、预算阻断、取消续传和部署目录归属。独选竞技场保留共享音库，不带棱镜 GLB/HDR。
- **制作机环境。** JDK 17.0.16、Android SDK 34、Build Tools 34.0.0、Python 3.15.2、Node 24.22.1。Gradle 8.7 / AGP 8.5.1 的本机离线缓存缺少 transform-api 和 ASM 等传递依赖元数据。两套正式测试包均走本机 SDK 的 aapt2、javac、D8 与 apksigner，未依赖 Maven 下载。已运行的局域网服务保持原状。

### 全新 Chrome 配置，拦截非本次回环请求

回放直接挂载签名 APK 和分片，逐条验证 HEAD、清单目录与强 ETag，拦截外部请求及写操作，禁用 Service Worker。核对剧目、渲染帧、GL 错误、控制台、心跳和诊断导出。以下请求数取单次记录，不能外推头显帧率。

| 演出或附加测试 | 观察结果 |
| --- | --- |
| 水月引 | 28 秒正常谢幕，200 次请求 |
| 炽夜拉丁 | 连续编排 46 秒，实播 51 秒，观察到 250/250 个帧号和两次循环，923 次请求、709 次媒体 206 |
| 其余四个内置舞台 | 各自独立制包后正常播放 28 秒至谢幕，连同水月引五台全部通过 |
| 五剧目加经典交互 | 379 条路由，418 次请求。切换五剧并载入经典入口 |
| 同台两剧、真实 Anchor v3/v5、PNG 与三段 PCM | 290 条路由，328 次请求，90 次媒体区间读取 |
| 真实 v4 单包 | 956,358,904 B 序列，自动选择单 APK，实播至谢幕，观察到 400/400 个帧号 |
| 真实超限 v1 | 5,975,601,232 B 序列，自动选择六片。1–5 GiB 五个交界的响应均与原件逐字节一致。28 秒播放到谢幕，1,394 次媒体 206。250 帧均已静态解码，回放仅观察到 43 个不同帧号，未证明流畅度 |

上述回放未见 HTTP 404、外部请求、控制台或 WebGL 错误。首次验证超限 v1 时，Windows 上的 `fs.openAsBlob` 把文件长度报告为 1,680,633,936 B，误报第 59 帧越界。已改用 64 位定位读取和每次最多 8 MiB 的运行时切片逻辑。新增稀疏文件测试覆盖 4 GiB 之后的有效帧。两套补充用 v1/v4 成品只用于电脑验证。

本机日志在已忽略的 `test-results/offline-pico/`。复核可查看 `verified-regress/results.txt`、`suite.log`、`*-release-replay.log`、`qa-v*-full-replay.log`、`small-probe.log`、`latin-probe.log` 及 `*-cold-probe.log`。附加测试包和临时输入已清理，`extra-receipts/` 留存测试收据。复测命令见[操作手册](RUNBOOK.md)。

## 待佩戴者确认

本轮两套测试包已安装。重新安装单包时将 `PICO_SERIAL` 设为 `adb devices -l` 中的目标序列号，在 PowerShell 执行一条命令。

```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" -s $env:PICO_SERIAL install -r "$env:TEMP\lumina-offline-pico-out\celestial\Show.apk"
```

1. 另测实体 U 盘导入时，选择配套目录或清单、签名和全部分片。检查缺片、拔盘中断、取消及恢复。出现「已离线就绪」再拔 U 盘。已安装的拉丁包可直接验证私有副本。
2. 拔掉 USB，佩戴者自行关闭 Wi-Fi 或开启飞行模式，重启头显后从桌面分别打开「水月引」和「炽夜拉丁」。点「启动剧场」，确认 PICO Browser 门厅显示正确剧名且预检完成。点「步入星穹剧场」，按系统提示授权。互动演出点「开演」或做响指。
3. 分别从真实点击进入 AR 和 VR，核对透视、双眼、地面参考、手部追踪、控制器、声音同步、转头、循环和退出重进。再用「OS 6 内嵌 WebView 探针」对照。不具备沉浸能力时记录提示和故障阶段。
4. 验证摘戴、息屏、任务切换、停止通知和重启。按[设计验收单](DESIGN.md)进行 60 分钟、20 轮切换和至少五对同画质对照。保持剧场 Direct 0.85、clear 1.0 及原自适应策略，0.60 只由使用者明确选择。保存本机脱敏诊断。佩戴和对照完成前，不做画质、性能或正式发行结论。
