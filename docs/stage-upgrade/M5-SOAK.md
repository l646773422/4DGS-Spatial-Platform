# M5 · 四台连续演出与资源耐久

## 正式版 4dgs-26761708da09 复测

**桌面耐久通过，PICO 真实沉浸与热稳定待验收。** 2026 年 12 月 14 日北京时间 15:21:48 至 15:51:49，正式版在桌面 Chrome 159、RTX 5070 Ti、ANGLE D3D11 上连续运行 1,800.90 秒。高精度 Float、HDR、1570 × 898 实际画布，使用本机 Anchor v3 舞者。前六轮与其它回归任务有时间重叠。未观测到崩溃、会话中断、上下文丢失或 GL 错误。**桌面约 60 Hz，未达到 72 FPS 与 P95 ≤ 13.9 毫秒。**

| 观测窗口 | 帧间隔数 | P50 / P95 / P99（毫秒） | 最大（毫秒） | 超过 50 毫秒 | 平均 Hz |
| --- | ---: | --- | ---: | ---: | ---: |
| 全程 | 107,617 | 16.70 / 16.80 / 16.80 | 383.4 | 54 | 59.76 |
| 稳态 | 76,157 | 16.70 / 16.80 / 16.80 | 133.3 | 7 | 59.96 |
| 完整片头 | 16,909 | 16.70 / 16.80 / 16.80 | 383.4 | 23 | 59.60 |
| 切台 | 3,391 | 16.70 / 16.80 / 16.90 | 333.3 | 24 | 55.59 |

每台重复五轮，每轮完成入场、灯光调节、镜片、慢放、定格、恢复及 VR → MR → VR。20 次片头实测 14.16–14.25 秒。19 次换台从撤场到重新揭幕耗时 3.15–3.40 秒。最长间隔发生在首轮片头第 22 个间隔。第 7 至 20 轮稳态没有超过 50 毫秒的间隔，片头与切台仍各有 14 个，分别最长 83.6 和 250.1 毫秒。并发负载可能影响早期表现，仍需在头显上单独检查每次换台。全程 CPU 渲染提交 P50 / P95 / P99 为 0.50 / 0.80 / 1.10 毫秒，9,389 个异步 GPU 样本为 3.02 / 4.73 / 6.70 毫秒。

![正式版桌面耐久与资源曲线](evidence/soak/desktop-ship/chart.svg)

321 个分配快照中，应用跟踪的 GPU 资源为 171.62–173.56 MiB。五次四台巡回中，各自相同舞台的轮末分配均逐字节一致。演员总分配固定为 137,418,800 字节。所有旧舞台均已释放。最后一轮结束时演员、舞台、导演、桌面目标均已销毁。389 个纹理、4,668 个缓冲、1,153 个程序、1,544 个 VAO、70 个 FBO、3 个渲染缓冲和 20 个查询逐个配对删除。2,306 个着色器中 1,616 个显式删除，垃圾回收后全部类型的未删除且仍可达对象为零。该账本不涵盖系统显存与驱动缓存。

原始目录为 `test-results/stage-upgrade/soak/desktop-full-1797232898228`。开测记录中 55 个运行文件的 SHA-256 均与正式发布清单相符，另有两个测试脚本。57 个文件在测试期间均未变动。解压后的逐帧记录 SHA-256 为 `cb48c0cd21b9e45747ca4062770766562061ee336cbcfa525375239020bbc0e8`。已从压缩归档独立重算并通过校验。

[完整统计](evidence/soak/desktop-ship/summary.json) · [环境和释放](evidence/soak/desktop-ship/run.json) · [文件摘要](evidence/soak/desktop-ship/files.json) · [逐帧数据](evidence/soak/desktop-ship/trace.ndjson.gz) · [结束画面](evidence/soak/desktop-ship/final.jpg)

## 开发期并发对照

**桌面实跑 1800.91 秒，20 轮演出、19 次换台通过。** 2026 年 12 月 14 日北京时间 14:50 至 15:20，Chrome 159、NVIDIA GeForce RTX 5070 Ti、ANGLE D3D11。真实 v3 演员全程使用 GPU MLP 和浮点累积。每轮完成 14 秒片头、两档灯光、镜片开关、慢放、子弹时间、恢复及 VR → MR → VR。没有崩溃、上下文丢失、GL 报错、后台暂停或缺失的绘制轮次。

**PICO 真实 WebXR 与热稳定性仍待佩戴验收。** 本次桌面浏览器约 60 Hz，测试期间有其他浏览器与回归任务并发。下表反映实际负载，不能据此判定独占基准达标，也不能推断 PICO 的 72 Hz 表现。模拟双眼使用桌面实绘和约 20 毫秒的模拟回调调度。

| 观测窗口 | 帧间隔数 | P50 / P95 / P99（毫秒） | 最大（毫秒） | 平均 Hz |
| --- | ---: | --- | ---: | ---: |
| [长测全程](evidence/soak/desktop-full/summary.json) | 107,166 | 16.70 / 16.80 / 16.80 | 716.8 | 59.51 |
| 长测稳态 | 75,829 | 16.70 / 16.80 / 16.80 | 166.6 | 59.81 |
| 完整片头 | 16,841 | 16.70 / 16.80 / 16.80 | 316.7 | 59.17 |
| 切台，含关闭与揭幕 | 3,388 | 16.70 / 16.80 / 33.20 | 716.8 | 54.32 |
| [最终桌面两轮](evidence/soak/desktop-final/summary.json) | 3,199 | 16.70 / 16.80 / 23.00 | 600.1 | 57.62 |
| [最终模拟 WebXR 两轮](evidence/soak/mock-xr-final/summary.json) | 2,486 | 21.50 / 22.50 / 23.50 | 112.9 | 46.02 |

每次完整片头实际耗时 14.17–14.44 秒。单次切台全程 3.16–3.67 秒，含退场、加载、预热和重新揭幕。最慢一个间隔为 716.8 毫秒，出现在第 20 轮切台。超过 50 毫秒的间隔共 104 个，其中稳态 34 个。全部长尾保留在原始记录。同步的 CPU 渲染提交 P50 / P95 / P99 为 0.60 / 1.20 / 1.80 毫秒，9,346 个异步 GPU 样本对应 2.79 / 4.03 / 4.71 毫秒。

![桌面耐久资源和逐时段帧间隔](evidence/soak/desktop-full/chart.svg)

### 开发期显存账本与释放

| 舞台 | 舞台账本 MiB | 稳定后应用合计 MiB | 轮末 Three 几何 / 纹理 | 稳态 P50 / P95 / P99（毫秒） |
| --- | ---: | ---: | --- | --- |
| 星穹棱镜 | 18.08 | 172.00 | 46 / 7 | 16.70 / 16.80 / 16.80 |
| 天宫镜水 | 19.64 | 173.56 | 49 / 8 | 16.70 / 16.80 / 16.80 |
| 深渊极光 | 17.70 | 171.62 | 49 / 8 | 16.70 / 16.80 / 16.80 |
| 赛博星轨 | 18.11 | 172.02 | 47 / 7 | 16.70 / 16.80 / 16.80 |

共 321 个分配快照。第 1 到第 2 轮，演员排序双缓冲从 (39,171 + 36,140) × 40 字节增长到 2 × 39,171 × 40 字节，增加 121,240 字节，达到该文件的上界。演员纹理与深度保持不变。首个四台循环结束后，演员账本固定为 137,418,800 字节，各舞台总分配逐字节稳定。全部五个循环 JS 堆的最低观测值依次为 40.49、50.26、51.12、50.98、50.52 MiB。

19 次换台全部核实旧舞台的几何、纹理与预热集合归零，借用帧缓冲未被保留。最后销毁导演、演员、舞台和桌面渲染目标后，逐一配对了 389 个纹理、4668 个缓冲、1153 个程序、1544 个 VAO、70 个 FBO、3 个渲染缓冲与 20 个查询。着色器共创建 2306 个，显式删除 1616 个。回收后各类未显式删除且仍可达的包装对象均为零。

### 开发期版本和证据

- [长测采集信息](evidence/soak/desktop-full/run.json) · [开测文件摘要](evidence/soak/desktop-full/files.json) · [逐帧原始数据](evidence/soak/desktop-full/trace.ndjson.gz) · [结束时截图](evidence/soak/desktop-full/final.jpg)。
- 长测期间磁盘上的用户配置、导入并发处理、上下文恢复、热降级后的片头粒子与 XR 换台时钟等代码有更新。浏览器持续使用已加载的模块，未重载、暂停或拼接。核心模块的变动清单见 `run.json` 的 `changed`。后续两轮桌面及两轮模拟 XR 短测各自独立归档。正式版的 30 分钟测试重新从零计时。
- 天宫的 FTC 暂停画面在反向重构后曾有两个像素各差一级，桌面现保留静止的 FTC 绘制缓冲。该分支不用于本次 v3 或 XR。模拟 XR 短测期间只改动了不由 XR 入口加载的 `studio/app.js`。此后再次完成桌面 v3 双轮复测。
- [首次桌面短测](evidence/soak/desktop-smoke/summary.json) · [首次双目短测](evidence/soak/mock-xr-smoke/summary.json) · [更新后桌面复测](evidence/soak/desktop-retest/summary.json) · [最终桌面截图](evidence/soak/desktop-final/final.jpg)。首次短测期间曾查出 r170 占位纹理未显式删除，修复后释放检查通过。

## 复现

从仓库根目录运行。使用本机 Node.js、Python、Chrome 和 Playwright。演员文件为 `dist/I3DV_Anchor_690_v3.gsseq`，79,781,788 字节，SHA-256 为 `0e1228e968dc4b59746dc74e971e57262ce99f29296e18c786f3135d04385256`。回环服务器将这一份数据映射到 `/actor.gsseq`。正式静态包无需携带此文件。

```powershell
$pw = Join-Path $HOME '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'
if (Test-Path $pw) { $env:PLAYWRIGHT_MODULE = $pw }
node tools/test-stage-soak.cjs --desktop --smoke
node tools/test-stage-soak.cjs --mock-xr --smoke
node tools/test-stage-soak.cjs --desktop --full
```

使用项目安装的 Playwright 时可省略前两行。Chrome 安装在自定义目录时可设置 `CHROME_EXECUTABLE`。短测约 55 秒，覆盖棱镜、天宫各一次。长测每 90 秒启动下一轮，若切换耗时更长就顺延，绝不跳帧快进或拼接窗口。测试在 `test-results/stage-upgrade/soak/` 中按环境、长度和时间戳新建目录。避免设置其他测试使用的 `STUDIO_OUT` 目录覆盖默认路径。

## PICO 实测入口

**待佩戴验收。** 需要已授权的 USB 调试、浏览器调试、手部追踪和透视访问。关闭其他测试窗口和后台压测，确认电量和活动空间充足。佩戴时保持浏览器在前台。可按下列顺序执行。

1. 在电脑连接一台已授权的 PICO。关闭已运行的 `serve-probe.py`，让出本机 18768 端口。若同时连接多台设备，指定 `$env:XR_ADB_SERIAL`。若浏览器有多个调试套接字，指定 `$env:XR_DEVTOOLS_SOCKET`，值不含开头的 `@`。
2. 在电脑运行下方命令。`--open` 会在头显打开测试专页。省略该参数可手动打开终端打印的完整链接。工具会创建临时回环服务、USB 反向端口和浏览器调试转发。启动器只清理自己创建的端口映射。
3. 在头显选择 **进入透视会话**，手动批准系统请求。等默认演员出现后，工具会自动换入真实 v3 文件并开始记录。保持佩戴，双手自然放下。本轮不需要手动操作菜单或导演控制。摘下设备、系统暂停、跟踪中断或中途退出均可能令本次测试无效。
4. 电脑显示结束后手动退出会话。结果保存在 `test-results/stage-upgrade/soak/pico-full-*/`。若下一次测试需要重新进入，先关闭上一次的测试专页。工具禁止自动选取多个同名页面或接管其他页面。

```powershell
node tools/stages/pico-soak.cjs --full --open
```

可先使用 `--smoke` 检查工具链。默认 `lite / direct`，可用下面的命令单独测量高档浮点路径。控制台中若观察到实际绘制回退成 Direct，则该次 Float 验收失败。各档结果单独保留。

```powershell
$env:XR_SOAK_TIER = 'high'
$env:XR_SOAK_PATH = 'float'
node tools/stages/pico-soak.cjs --full --open
```

已运行专用服务器及手动转发时，可以沿用 [ADB 调试流程](../../tools/stages/README.md#pico) 的 `XR_CDP` 地址。默认配置在头显打开 [专用入口](http://localhost:18768/ar/xr/?stage=prism-nova&showcase=1&preview=1&intro=wormhole-full&mode=auto&motion=normal&content=id01&tier=lite&path=direct&soak=1)，手动进入透视会话后再执行 `node tools/test-stage-soak.cjs --pico --full`。测试专页 URL 的档位必须和环境变量一致。工具仅连接本机转发、唯一指定专页、PICO 浏览器、真实 `XRSession` 和 `XRWebGLLayer`，要求 `immersive-ar`、`alpha-blend`、左右眼均已提交。

**真机门槛**为 30 分钟连续会话、20 次完整片头、19 次换台、每台五轮、没有中断或崩溃、账本进入稳定平台。正式真机结果同时核查全过程、稳态和分舞台稳态的平均频率 ≥ 72 Hz、P95 ≤ 13.9 ms。≥ 1 秒的提交空档单列并使真机长测失败。实机佩戴、双眼观感、舒适度和 MR 透视仍须人工确认。若设备不开放温度服务，热状态记为缺失。自动启动器每分钟只读取系统热状态和电池温度，电池温度无法推断 GPU 核心温度。手动使用已有调试转发时，仅在设置 `XR_ADB_SERIAL` 后采集温度。

## 量测口径

- 桌面使用正式 `studio.html`，高精度 Float、HDR，1920 × 1080 的浏览器窗口内实际画布为 1570 × 898。相机按四台一组，从正面、侧面、低机位、特写到后侧观察各一遍。每轮片头与交互均从正面开始，长稳态段采用该轮指定机位，结束切回正面。
- 运行前使用真实 FTC 演员启动页面，再由正式接口换入 10 帧、25 FPS 的 Anchor v3。每轮必须观察到全部 10 个源帧、绘制量持续增加、GPU MLP 展开持续增加。`wormhole-full / auto` 的结束事件须为 `complete`，时钟达到 14 秒。绘制帧还须实际覆盖虫洞、书、卡、标题和冲击波五个时间段。
- 每轮核查 65% 和 130% 灯光、镜片打开与关闭、0.35 倍速、定格及恢复、VR → MR → VR。定格期间同时检查导演时钟、演员时钟、播放器位置不变，恢复后均须前进。桌面 MR 房间为程序化预览，模拟 WebXR 使用异宽的 500 × 512 和 524 × 512 视口。
- 逐次记录正式 `XRObjectRenderer.render` 返回的眼数。主要帧间隔来自传入的 `frame.time`，保留跨切台的完整间隔。另存实际调用时刻差、渲染函数 CPU 提交用时，以及可用时异步返回的 GPU 查询。桌面最终 FXAA 与房间合成在渲染函数返回后执行，整体帧间隔包含这些工作，函数 CPU 与 GPU 查询的范围更小。GPU 样本依赖 `EXT_disjoint_timer_query_webgl2`，预热、被排除段或无效结果不补值。
- 全过程从演员首次预热完成开始。使用浏览器单调时间、真实日期、主机单调时间和提交间隔求和交叉核对时长。全部间隔采用升序最近秩统计 P50、P95、P99。稳态以每轮恢复 VR 后至切台前的持续演出为准。全量统计包含切台停顿和长尾。记录期间存在并行浏览器与回归任务，独占性能请查独立基准。
- 每轮记录搭建完成、入场结束、MR、VR 稳态和稳态期间约每五秒的应用账本。演员纹理、排序索引、深度、道具、舞台和桌面目标按生产账本计入。外部 XR 层仅估算单面颜色与深度，另列。驱动内部缓存、合成器交换链、系统总显存和瞬时解码峰值未知。JS 堆采样会受垃圾回收影响。
- 旧舞台释放时检查几何、纹理、预热集合与外部目标引用。桌面还用弱引用记录 GL 对象的创建与删除，在最后一次销毁后才请求垃圾回收，检查所有未删除对象是否仍可达。计时窗口内不强制 GC。Three.js r170 对未首次绘制的预编译程序会留待 GC 回收着色器包装对象，故 `Shader` 区分显式删除与回收后可达数，其余类型均要求明确的创建删除配对。头显不注入原型统计，也不会由脚本强制结束已授权会话。
- 真实 v3 的 10 个源帧有不同的锚点数。[MLP 输出](../../ar/anchor-mlp-gpu.js) 每锚点分配 10 个索引槽。[排序上传](../../ar/gaussian-renderer.js) 交替使用两块 uint32 缓冲，每块遇到更大排列才增长。采样保留第一次四台循环的所有变化，要求各轮末容量只能由真实文件帧的锚点数推导，且始终不超过 2 × 39,171 × 10 × 4 = 3,133,680 字节。纹理与深度分配全程不变。首个四台循环结束后，逐个采样检查演员分配和同台总分配按字节稳定。

## 复核原始记录

```powershell
node tools/stages/soak-report.cjs docs/stage-upgrade/evidence/soak/desktop-ship --verify
node tools/stages/soak-report.cjs docs/stage-upgrade/evidence/soak/desktop-full --verify
node tools/stages/soak-report.cjs docs/stage-upgrade/evidence/soak/desktop-final --verify
node tools/stages/soak-report.cjs docs/stage-upgrade/evidence/soak/mock-xr-final --verify
node tools/stages/soak-check.cjs --cdp docs/stage-upgrade/evidence/soak/desktop-full docs/stage-upgrade/evidence/soak/mock-xr-final
```

`trace.ndjson.gz` 逐批保留原始帧、导演事件和账本快照。每行 `batch` 的列序为区间编号、轮次、阶段、显示时间差、调用时间差、渲染提交用时、演员源帧、累计绘制数、累计 MLP 展开数、时钟源、自适应等级、延迟 GPU 计时。时间单位为毫秒。`run.json` 保存设备、分辨率、质量、时钟、释放状态和错误。`summary.json` 保存分阶段、分轮、分舞台及分周期统计。离线复核不启动浏览器。`files.json` 在支持的采集中记录工作树受测文件校验和。`node tools/stages/soak-chart.cjs <桌面结果目录>` 可从原始数据重绘统计图。

`soak-check.cjs` 使用模拟 ADB 验证设备授权范围、多设备歧义、端口冲突、重复映射保护和中断清理。在隔离的本机 Chrome 上，`--cdp` 会对测试页进行两次真实回环连接，确认断开后页面存活，且真机分支拒绝模拟会话。它会对内存中的原始记录副本注入截断、时序错误、错误眼数、缺失片段、GL 错误和未释放资源，验证判定会拒绝这些情况。[回环检查记录](evidence/soak/cdp-check.json)
