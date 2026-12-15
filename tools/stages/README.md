# 灰盒与离线依赖

在仓库根目录运行。安装目录为 `dist/stage-tools`，不会修改全局 PATH。Node 需可用 Playwright，或将 `PLAYWRIGHT_MODULE` 指向已有的 Playwright 模块目录。Chrome 默认使用 Windows 安装位置，可设置 `CHROME_EXECUTABLE`。

## 构建与验证

```powershell
.\tools\stages\setup.ps1
python tools/vendor-three.py
python tools/test-serve.py
python tools/test-package-ar.py
python tools/package-ar.py
node tools/test-ar-release.cjs
node tools/test-three-hybrid.cjs --baseline
node tools/test-three-hybrid.cjs
```

本地已有压缩包时可以使用 `python tools/vendor-three.py --archive dist/stage-tools/three-0.170.0.tgz`。发布校验固定完整清单摘要。升级 Three 时须核对导入、许可证和锁文件。舞台 `catalog.json` 的 files 数组为每个资源登记 path、bytes、sha256、license，license 指向同目录清单内的许可证文本。每个 items 条目需有独立 id 和包含 GLB 的 resources 路径列表。

灰盒使用 `dist/I3DV_Anchor_690_v3.gsseq`。回环服务器只额外公开该文件和四个诊断文件，未将整个 dist 路径加入发布目录。桌面回归自动创建临时端口。使用 `--quick` 可只检查管线，不产生帧率结论。

## PICO

保持头显佩戴、解锁和浏览器前台，USB 已授权。以下 PowerShell 示例用于只连接一台头显的情况。第一个终端运行回环服务，第二个终端配置 ADB 转发。

```powershell
python tools/stages/serve-probe.py
```

```powershell
adb reverse tcp:18768 tcp:18768
$socket = ((adb shell cat /proc/net/unix | Select-String '@weblayer_devtools_remote_' | Select-Object -First 1).Line -split '@')[-1].Trim()
$port = adb forward tcp:0 "localabstract:$socket"
$env:XR_CDP = "http://127.0.0.1:$port"
```

在头显打开 `http://localhost:18768/probe.html`。脚本只选择探针页，或经 XR_LANDING 指明且空闲的项目入口。逐条运行并在头显处理 WebXR 提示。每次由页面按钮发起用户激活，真实会话使用 WebXRSessionHost 的设备视图与外部帧缓冲。先取得无舞台数据。灰盒需配对测试 AR 和 VR，stencil=1 用来比较模板开销。任何一项失败均不放行。

```powershell
node tools/stages/pico.cjs 'path=direct'
node tools/stages/pico.cjs 'path=float'
node tools/stages/pico.cjs 'stage=probe&path=direct'
node tools/stages/pico.cjs 'stage=probe&path=float'
node tools/stages/pico.cjs 'stage=probe&path=float&stencil=1'
node tools/stages/pico.cjs 'stage=probe&path=direct&vr=1'
node tools/stages/pico.cjs 'stage=probe&path=float&vr=1'
```

仅复查 PICO 浏览器 GPU 时，加 `desktop=1`，例如 `node tools/stages/pico.cjs 'desktop=1&stage=probe&path=float'`。该分支使用 1024×512 应用自有缓冲、模拟视图，文件名前缀为 pico-browser。不可将其计为 XR 帧率、透视合成或真实层的模板验收。所有诊断输出写入 `test-results/stage-upgrade/`。受控虚拟手使用内置 GLB 和关节示范姿态，仍需在人眼中检查透视、眩晕和交互。

结束后用 `adb forward --remove "tcp:$port"`、`adb reverse --remove tcp:18768` 清理本次映射，停止回环服务器。


## Direct 抖动对照与复核

```powershell
node tools/test-stage-jitter.cjs
node tools/test-stage-jitter.cjs --browser
node tools/stages/analyze-jitter.cjs docs/stage-upgrade/evidence/probe-runs.json
node tools/stages/compare-jitter.cjs
```

`--browser` 负例在桌面模拟采样中途切到后台再返回。脚本应先输出该条样本的 FAIL，随后输出拒收成功的 PASS。八轮对照默认使用桌面 Chrome。已完成上方 PICO 连接准备时，可用 `node tools/stages/compare-jitter.cjs --pico` 复测头显浏览器的模拟双目路径，不发起沉浸会话。

对照输出到独立的 `compare-*` 子目录。将输出的目录路径传给 `node tools/stages/analyze-jitter.cjs` 可按原始记录重新统计。可设置 `STAGE_PROBE_OUT` 更改结果根目录。每轮保留时间戳、原始 JSON 与可用的 PNG，失败或中断记录也保留。复测应另开一组。任何中断、隐藏、长达 1 秒的空档或窗口不完整，均不能通过有效计时检查。未通过的轮次可从 `failure` 与 `trace.interruptions` 查看原因。图形、帧率与沉浸验收仍各自单独判定。

[历史 PICO Direct 抖动与本轮对照](../../docs/stage-upgrade/PICO-JITTER.md)

## XR 舞台切换回归

```powershell
node tools/test-stage-switch.cjs
```

使用模拟双眼与正式入口的 ID01 跳舞演员，验证默认关闭时无舞台资源请求、下载中退出、Direct 和 Float 手势撤场再重构、重入与关闭后的资源释放。默认测试内置排练场。生产舞台资产齐备后可指定 `--stage=prism-nova` 等已登记的舞台 ID。截图和逐项诊断写入 `test-results/stage-upgrade/switch/`，可通过 `STAGE_SWITCH_OUT` 调整目录。

## Cycles 舞台与拍摄

在根目录执行。先运行 setup.ps1，Playwright 和浏览器路径同上。仅在要再生成资产时运行前两步，会重写对应主题的生成文件。首次烘焙保留中间 EXR 和未压缩 GLB 在 dist/stage-build/。

```powershell
& "dist/stage-tools/blender-4.5.3-windows-x64/blender.exe" -b --factory-startup --python-exit-code 1 --python tools/stages/build_prism_nova.py -- --size 2048 --samples 16
python tools/stages/publish.py prism-nova
python tools/test-package-ar.py
node tools/test-stage-reconstruction.cjs --stage=prism-nova
foreach ($clip in 'stills','tour','switch') { node tools/stages/film.cjs --stage=prism-nova --actor=v3 --clip=$clip }
python tools/stages/archive.py prism-nova
node tools/test-stage-budget.cjs --stage=prism-nova --vsync
node tools/test-stage-budget.cjs --stage=prism-nova
```

模型编批、UV、Cycles、HDR 和保存源工程由 scenery.py 提供。几何坐标按运行时米制 Y 向上书写，导入 Blender 后转 Z 向上。发布脚本量化几何并内嵌烘焙纹理，更新本地目录摘要。拍摄默认采用 dist/I3DV_Anchor_690_v3.gsseq，也可用 --actor=id01。合成素材全程留在本地。

## 开场编排与录制

[默认脚本](../../ar/xr/objects/stage/intro.json)是编辑模板。时刻从片头算起，单位为秒。每段内 tunnel、book、card、title、impact 按时间递增，未用的幕保持省略。duration 必须晚于最后一个事件。粒子倍率与声音增益均为 0–1。颜色依次是冰色、次色、金色。interaction.timeout 为等待手势的秒数，界面暂停和失焦不计时。sound.tuning 为基准音 A 的赫兹值。声效在本地生成，导入的演出音乐从亮台后独立起拍。

在桌面右边选择预设与交互方式，I 重播，K 跳过，S 响指，Enter 直接触发节点。点击卡片可以翻面。播放时导入新的 JSON 会在原片头时刻更新文字。只需复测演员时可去掉 URL 中的 intro，或加 preview=1。正式片头用 /ar/xr/studio.html?stage=prism-nova&intro=wormhole-full&mode=hybrid，首次点击或按键可解锁浏览器声音。头显用 /ar/xr/?stage=prism-nova&showcase=1&intro=wormhole-full&mode=hybrid。设备侧用户点启动后解锁音频，抬左掌唤出控制条，右手捏合或控制器指向卡片触发。运动敏感时可加 motion=reduced。

内嵌字体的来源和许可证见 [font-source](font-source/README.md)。任意输入会优先用子集并回退本机字体。新片名包含子集外生僻字时，用 UTF-8 文本执行 python tools/stages/font-subset.py --text 标题.txt 并重新打包。子集工具自动维护目录中的摘要。

```powershell
node tools/test-intro-timeline.cjs
node tools/test-intro-title.cjs
node tools/test-intro-vault.cjs
node tools/test-intro-book.cjs
node tools/test-intro-presets.cjs
node tools/test-intro-presets.cjs --shots
node tools/test-intro-presets.cjs --live
node tools/test-intro-recovery.cjs
node tools/test-intro-xr.cjs
$env:STUDIO_OUT='test-results/stage-upgrade/film/intro'
foreach($p in 'wormhole-full','wormhole-express','holo-totem','stage-materialize','instant'){
  node tools/stages/film.cjs --stage=prism-nova --clip=intro --actor=v3 --intro=$p
}
Remove-Item Env:STUDIO_OUT
python tools/stages/archive-intro.py
```

矩阵测试逐幕定位并实际播放结尾，正常速度同步检查另跑 --live。弱设备可在 --stage 后追加 --tier=lite --path=direct 复测。录制保留两秒预热，归档时剔除，并用 FFprobe 保存原视频帧间隔和音量检查。

## 四套舞台的独立重建与验收

每套有自己的源脚本、场景比例和光照。发行目录中的模型均由脚本生成。重新烘焙会更新该套 sources 下的 blend、运行资产和 catalog.json，保留手调的工程请先另存。

| 舞台 | 入口脚本 | 配套制作模块 | 独立检查 |
| --- | --- | --- | --- |
| prism-nova | build_prism_nova.py | nova-atmosphere.js、nova-gate.js | test-nova-atmosphere.cjs、test-stage-grounding.cjs |
| celestial-pavilion | build_celestial_pavilion.py | pavilion-sky.js、pavilion-water.js、pavilion-lamps.js | test-pavilion-sky.cjs、test-pavilion-water.cjs、test-pavilion-lamps.cjs |
| abyssal-aurora | build_abyssal_aurora.py | abyss_monoliths.py、abyss-sky.js、abyss-light.js | test-abyss-stones.cjs、test-abyss-sky.cjs、test-abyss-light.cjs |
| cyber-observatory | build_cyber_observatory.py | observatory_rings.py、observatory-sky.js、observatory-lift.js | test-observatory-rings.cjs、test-observatory-sky.cjs、test-observatory-lift.cjs |

在仓库根目录运行。先按上文设置 Chrome 与 Playwright，以及本地 dist/I3DV_Anchor_690_v3.gsseq。仅验收已有产物时从 verify-set.py 开始。每个 verify-set.py 执行约三分钟。测量时退出其它占用 GPU 的应用，监控显示刷新率与浏览器焦点。

```powershell
$name='cyber-observatory'
$script=$name.Replace('-','_')
& "dist/stage-tools/blender-4.5.3-windows-x64/blender.exe" -b --factory-startup --python-exit-code 1 --python "tools/stages/build_$script.py" -- --size 2048 --samples 16
if ($LASTEXITCODE) { throw "Blender" }
python tools/stages/publish.py $name
if ($LASTEXITCODE) { throw "Publish" }
python tools/stages/verify-set.py $name
if ($LASTEXITCODE) { throw "Verification" }
python tools/stages/artifacts.py
```

可在 verify-set.py 后指定 --suite wave、matrix、switch、media、budget，分别检查重构、15 个组合、模拟双目、媒体、桌面常规与取消限速两种帧时。归档的原始数据在 test-results/stage-upgrade，交付媒体与摘要在 docs/stage-upgrade/evidence 对应子目录。artifacts.py 会另用 FFprobe 验证九机位、两段视频和五个片头，核查 SHA-256、舞台数量、Blender 文件、全部组合与模拟双目预算。它不连接头显。


## M5 快速复验

在仓库根目录运行 [Start-Lumina.cmd](../../Start-Lumina.cmd) 可直接看片。USB 体验用 [Start-PICO.cmd](../../Start-PICO.cmd)，它只操作已经授权的 PICO。详见[逐项验收步骤](../../docs/stage-upgrade/MANUAL-ACCEPTANCE.md)。若系统有多套 Python，设置 PYTHON 指向能启动项目的 Python 3.10+。测试用真实 v3 为 dist/I3DV_Anchor_690_v3.gsseq。

已有原版的 60 项非 ADB 工程回归使用独立快照。需原有的模型、备份首页和实景录像夹具。test-ar.cjs 还验证已有项目 HTTPS 服务与系统证书。已签收的历史证据和当前输出放在不同目录。下列命令从投放前检查到 ZIP 解压实跑。打包器发现目标有额外或手改文件时拒绝覆盖，可用 --output 选择全新目录并对后续命令传 --root。

```powershell
python tools/stages/review.py --verify
python tools/stages/test-review.py
node tools/stages/test-review-server.cjs
python tools/test-package-ar.py
node tools/stages/test-actor-contract.cjs
python tools/package-ar.py
node tools/test-ar-release.cjs
python tools/stages/bundle.py --test
python tools/stages/regress.py --suite m5-final --timeout 420
python tools/stages/accept.py --section core probe matrix xr
python tools/stages/accept.py --suite m5-extra --section integration
python tools/stages/accept.py --suite m5-budget --section budget
node tools/stages/pause-check.cjs
python tools/stages/artifacts.py
```

- accept.py 将每条命令、用时、日志 SHA-256 与退出码放入 test-results/stage-upgrade 下的 UTC 时间戳目录。core 包含时间线、着色器、资源、界面和恢复测试。probe 使用真实浏览器与异宽视图，matrix 检验 120 个组合样本，xr 用模拟会话走生产入口。integration 还会解压 ZIP、测文件读取竞态、声画同步与 216 张遮挡掩码。用 `--section xr --only prism-nova-pill-direct` 单独复查。budget 整帧完成后回读 1 像素，分别测普通与解除限速的五机位。对照测量请确保浏览器焦点、显示刷新率和 GPU 负载一致。
- [pause-check.cjs](pause-check.cjs) 在天宫镜水反向切换后，逐字节比较 12 个桌面 FTC 暂停姿态各自的三张 PNG。保持暂停，依次验证改变机位、灯光、画质等参数仍会重新绘制，最后恢复播放。
- [receipt.py](receipt.py) 汇总正式结果并按 UTC 先后保存历史失败与复测。传入 `--regress` 指定 regress.py 的时间戳目录，`--bundle` 指定 test-results/stage-upgrade/bundle 下对应版本子目录，`--runs` 后依次给出所有 accept.py 时间戳目录。只接受脚本全部执行完毕、最后一次成功、摘要匹配的测量。另查 [M5-REGRESSION](../../docs/stage-upgrade/M5-REGRESSION.md)。
- 真机耐久使用 [pico-soak.cjs](pico-soak.cjs)。连接并佩戴已开放 USB 调试的 PICO，确保 18768 空闲，执行 `node tools/stages/pico-soak.cjs --full --open`，在头显点「进入透视会话」。选机可设置 XR_ADB_SERIAL，选浏览器调试套接字可设置 XR_DEVTOOLS_SOCKET。先用 --smoke 排查连接。使用 Direct 轻量档开始，再对照 XR_SOAK_PATH=float 和 XR_SOAK_TIER=high。请保留原始 trace、设备温度与测试时刻。运行 `node tools/stages/soak-check.cjs` 只检查工具行为。
- 浏览器声明的时间与实际设备发声可能有差异。桌面重测 `node tools/test-intro-presets.cjs --live --stage=prism-nova`，其它主题同理。实际演示通过导演台文件输入加载原创曲目和演员，按演出时钟执行连续切换。使用下列命令在 test-results/stage-upgrade/m5-film 下生成未经后期处理的 WebM 和动作记录。归档 MP4 只裁录制启动的前两秒并转换为 30 FPS H.264/AAC。

```powershell
node tools/stages/score-demo.cjs
$env:STUDIO_OUT="test-results/stage-upgrade/m5-film"
node tools/stages/film.cjs --clip=show --stage=prism-nova --actor=id01
Remove-Item Env:STUDIO_OUT
python tools/stages/archive.py --show
```

