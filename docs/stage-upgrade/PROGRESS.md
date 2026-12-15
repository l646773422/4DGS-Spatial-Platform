# 实施进展

**当前状态**　M0 至 M5 的自主工程与本机测试已完成。先看[交付总览](M5.md)或直接双击 [Start-Lumina.cmd](../../Start-Lumina.cmd)。PICO 真实沉浸会话及人工画面签收保留为待验收，详见[逐项指南](MANUAL-ACCEPTANCE.md)。以下按实际开发顺序保留阶段记录。

## 2026-12-14 · M1 启动

已复核 [任务书](GOAL.md)、冻结设计、交叉审阅及 M0 系列报告。基线为 a1e5a3c 加原有工作树修改。Blender 4.5.3 LTS、glTF-Transform 4.5.1、FFmpeg 9.1 可运行，Anchor v3 文件摘要与 M0 一致。既有 60 个非 ADB 脚本及其通过记录已核对。

[本轮测量](evidence/m1-start.json) 覆盖 2 个无舞台窗口、3 个双目灰盒窗口和 2 个模拟会话。五组 360 帧窗口的桌面 P95 均为 16.8 毫秒。30 槽 Canary、逐眼遮挡与 Alpha 检查均通过。截图保留于 test-results/stage-upgrade/m1-start/。

按 GOAL 第 2 节进入 M1。真机及人工视觉待验收，ADB 无在线设备。保留 [历史结论](M0.5.md)。下一步集成统一时钟、空间根、存档、渲染目标和桌面看片台。

## M1 集成与复核

已打通 XR 和桌面单目导演台共用的 XRObjectScene、XRObjectRenderer、StageDirector、StageRoot 与 ShowClock。桌面入口为 /ar/xr/studio.html?stage=studio，头显入口为 /ar/xr/?stage=studio&showcase=1&content=id01。排练厅是检查基准，四个主题在此阶段尚未交付。

- [旧设备抖动与对照](PICO-JITTER.md)和[深度代理实验](DEPTH-PROXY.md)已归档。模拟会话的八次进出、异步加载退出与重入见 test-results/stage-upgrade/switch/。
- 桌面 RTX 5070 Ti 和 SwiftShader 的 HDR 色卡、Alpha、MR 房间测试已通过。正式导演台首轮已确认五机位、ID01、姿态、子弹时间、镜片、响指与 VR/MR。短录像第一次输出为空，正在调整编码时序。初轮画面见 test-results/stage-upgrade/m1-studio/montage.jpg。
- 调整了 r170 预热回调生命周期、显存中的深度附件、异步贴图取消、焦点恢复和地面微调。在既有 60 项快照回归之外，需以最新树补跑混合探针、导演台、实际 v3 文件、上下文恢复及切换测试。原有回归中 test-ar 的 HTTPS 系统根证书设置待重测。
- 下一步先完成 M1 报告与证据，再进入旗舰。设备佩戴与主观审批留待最终集中验收。


## M1 工程检查通过，接续 M2

[M1 报告](M1.md)已保存截图、录屏和时间序列。原 60 个非 ADB 脚本复测全部通过。短片空文件定位为特效结束后无音频时间戳，已用录制期间独立的零值音源修复。v3 演员 1080p 长片解码得到 394 帧，观看副本长 13.87 秒。最终双眼探针五组各 360 帧及两个模拟会话均通过，真机与主观体验待验收。

下一阶段仅制作 prism-nova，接入入口为 ar/xr/objects/stage/stage-set.js，资产目录 ar/content/stages/，输出脚本位于 tools/stages/。多视图和录制复用 tools/stages/film.cjs。

## M2 工程交付，接续 M3

[旗舰报告](M2.md)含三维源文件、九机位、实录和性能。修改集中于 tools/stages/、ar/content/stages/、ar/xr/objects/stage/、演员轮廓光和 scene.js 输入。Direct 与 Float 模拟双眼含面板 54,988 三角形、24 次提交每眼。常规窗口 60 Hz 低于目标，PICO 和人工体验待验。下一步以 StageDirector 负责独立开场时间与交互，接入 stage-set.js、桌面与 XR 入口，先验证 15 种组合。

## M3 联调

已接入 ar/xr/objects/stage/ 下的 opening.js、intro.json、intro-score.js、intro-set.js 及虫洞、铰链书、晶花、卡片、标题、输入模块。studio 和头显均可选预设、模式与低运动，片头只在选用生产舞台时加载。旗舰的 15 项时间线与 15 项浏览器组合均已通过，模拟 XR 通过，实速五条音轨首测 14 个声画点的偏差均小于 16 毫秒。桌面可导入 JSON 热改标题，测试了中断、超时、子弹时间、上下文恢复。实录发现浏览器录制前几百毫秒有一次编码队列停顿，已加预热并逐帧核验。等待复查返修后的片段与归档。

## M3 工程交付，接续 M4 第一套

[M3 报告](M3.md)已归档，桌面最终实速 14 个声画节点最大偏差 16.17 毫秒。返修后五段视频音画有效。原 8 种效果与默认零舞台加载保留。修正了响指脉冲时钟、字幕采样纹理的字节估算与录像预热。下一步只制作 celestial-pavilion 的专属几何、IBL、镜水、金色花瓣与月下山雾，按旗舰同标准拍摄和回归。

## M4 · 天宫镜水工程交付

[第一套报告](M4-pavilion.md)含九视角、实录、两轮返修和回归。新增 build_celestial_pavilion.py、venue.js、celestial-pavilion.js、pavilion-*.js；统一多舞台接地参数、灯光与时钟，改进机位与录制。已有两套舞台在生产目录。下一套只做 abyssal-aurora，沿用六区和三层接地契约；verify-set.py 可验证每套的 switch、matrix、media、budget。

## M4 · 深渊极光工程交付

[第二套报告](M4-abyss.md)与九机位、两段视频、两轮返修及专项指标已归档。新增 build_abyssal_aurora.py、abyss_monoliths.py、abyssal-aurora.js 与三个 abyss 专用模块。artifacts.py 已校验前三套镜头和 45 个组合的记录。下一步制作 cyber-observatory，完成后统一审核所有资产。

## M4 · 赛博星轨及四套舞台工程交付

[第三套报告](M4-observatory.md)和[四套汇总](M4.md)完成。新增 build_cyber_observatory.py、observatory_rings.py、cyber-observatory.js、observatory-*.js 与对应测试。artifacts.py 已验证 36 张高清图、13 段视频、60 个组合和双目记录。修复回环随机端口有时被拒的问题。M5 继续演员与联效接入、质量控制、压力与回归、统一验收入口和发行包。PICO 佩戴与主观画面待验收。

## M5 · 联调与交付复测中

完成 ar/xr/review.html 的 60 组合选择与分设备记录、看片台及头显直达、四台冷切换与空间控制、GPU 查询与迟滞降级、舞者标定工具及离线发布测试。已生成 [质量](M5-QUALITY.md) 和 [发布](M5-RELEASE.md) 证据。真实 Chrome 30 分钟与 20 轮并行压力测试、旧版 60 项与新增矩阵复测正在运行。恢复时检查 test-results/stage-upgrade 下 soak、m5-regress、m5-stage，继续处理复测与验收包。

## M5 · 发布候选与复测

发行版为 4dgs-1ad3523dfd37，297 个文件。三前缀静态验证和解压到中文空格路径后的真实浏览器启动均通过。已交付 [快速启动](QUICK-START.md)、[人工验收](MANUAL-ACCEPTANCE.md)及 [50 秒连续录制](evidence/m5/show.mp4)。120 次入场采样、56 个实时音画落点、四台异宽双眼 Direct 和 Float 通过。首轮 60 项基线通过，另跑与发行目录摘要一致的 60 项。待收齐最新桌面五机位、耐久、回归结果及报告。

## M5 · 暂停精度补丁和正式发行复验

首轮 Chrome 长测 1,800.91 秒，20 轮、19 次换台、107,166 个间隔通过。追测天宫镜水时捕获同姿态水面两处各一色阶的差异，已在桌面保留排序完成后的稳定 FTC 静帧，12 个姿态、36 张对照帧一致，10 个操控项均触发重绘。最终静态包 4dgs-26761708da09，ZIP 为 dist/LUMINA-Stage-Review-4dgs-26761708da09-f38d8a24.zip，解压实跑通过。保留旧版数据在 evidence/m5/paused-before。最终版本 60 脚本、复测 m5-ship-ui、m5-ship-view 以及单独 30 分钟正式长测在运行。接续位置为 test-results/stage-upgrade/soak/desktop-full-1797232898228。

## M5 · 正式版回归结束

15:30，发行版 4dgs-26761708da09 的 60 个原有脚本全部通过。receipt.py 逐个核对源文件、静态目录、ZIP、隔离快照与舞台测试日志，复核 79 个舞台用例全部通过，保留 122 条记录中的 6 次历史失败。正式版额外复查 32 项，覆盖 120 次入场、56 个声画落点及 40 组机位测量。详见 [M5 回归](M5-REGRESSION.md)与[验收步骤](MANUAL-ACCEPTANCE.md)。待归档独立长测 20 轮及释放结果。

## M5 · 正式交付 4dgs-26761708da09

最终桌面会话在 15:51:49 结束。1,800.90 秒，20 轮、19 次换台、107,617 个间隔，未见崩溃、GL 错误或同台分配增长。开测至结束文件未变，55 个运行文件与发行清单相符。已在 [M5-SOAK](M5-SOAK.md) 归档正式版统计、逐帧数据、[资源图](evidence/soak/desktop-ship/chart.svg)与[结束画面](evidence/soak/desktop-ship/final.jpg)，独立重算通过。首次开场最长 383.4 毫秒，换台最长 333.3 毫秒。普通桌面未达到 72 FPS。

[总报告](M5.md)、[录像](evidence/m5/show.mp4)、[离线 ZIP](../../dist/LUMINA-Stage-Review-4dgs-26761708da09-f38d8a24.zip)和[测试步骤](MANUAL-ACCEPTANCE.md)已就绪。恢复位置为验收台，先用桌面核对观感和交互，再通过 Start-PICO.cmd 进入真实会话。设备授权、真实双眼、手势与透视、72 Hz、热稳定、正式演员和主观签收仍待验，保留 M0.5 原始结论。
