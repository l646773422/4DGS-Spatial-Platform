# 首映资产构建与私有剧目

以下命令在仓库根目录的 PowerShell 执行。工具版本见构建收据，Python 3.12 环境的依赖在 `tools/stages/v2/audio-requirements.txt`。

## 舞台和配乐

```powershell
$stage = 'celestial-pavilion'
$script = 'tools/stages/build_' + $stage.Replace('-', '_') + '.py'
$py = 'dist/stage-tools/lumina-audio/Scripts/python.exe'
& 'dist/stage-tools/blender-4.5.3-windows-x64/blender.exe' -b --factory-startup --python-exit-code 1 -P $script -- --premiere --device OPTIX --samples 256 --size 2048 --no-render
& $py tools/stages/publish-v2.py $stage
& $py tools/stages/v2/score.py $stage
& $py tools/stages/v2/test-scores.py $stage
python tools/package-ar.py
```

`dist/stage-v2/<stage>/` 保留 Blender 源场景、浮点 EXR、降噪结果、材质源、未压缩模型和发布收据。光照采样 256，反射环境采用 32 样本和降噪。缺少 OptiX 会回退 CPU，具体设备以 cycles.json 为准。两个发布器均按路径合并条目，请串行运行。V1 的 `publish.py` 会重写整个舞台记录，仅用于历史版复现。

## 可选私有剧目

新 v5 仅从独立目录按白名单挂载到同源 `/ar/content/cast-ext/`。默认发布保持关闭，既有本地文件选择器接受 v1–v4。不能将私有录像放进公共 ar 目录。下例从原始 v3 I3A1 包创建**新文件**。目标标识符须未被占用。

```powershell
python tools/stages/v2/pack-v5.py dist/I3DV_Anchor_690_v3.gsseq dist/private-cast sample
python tools/stages/review.py --cast-ext dist/private-cast --port 0
```

首页自动选择清单首项。其他条目用 `?profile=v2&cast=<id>` 点名。既可用桌面，也可追加 `--pico`。扩展源非匿名上传接口，仅在本机回环和已授权 USB 反向通道提供。加载前逐项核验文件长度与 SHA-256。容器头为 GSEQ、4 字节小端 JSON 长度、UTF-8 索引。每帧 offset 相对头尾，previous 为真时省略 87040 字节权重，只允许与前一帧的权重哈希相同。跳播可直接寻址最近的原始权重块。每次 HTTP 取数不超过 8 MiB，重组单帧上限 32 MiB。源或 ETag 改变时拒绝混播。

## 五幕剧本与落脚标注

原始编舞须为 45–90 秒的 v3 Anchor，提供对应录音和 `choreography.json`。先运行 `node tools/stages/v2/contacts.cjs <source.gsseq>` 取得候选。算法在采集坐标中聚类双脚，排除过散、远离地面、跨帧跳动及标签断裂，按时间间隔平滑位置。人工复核左右、衣摆误检、接触起落和转身交换后，才可将 reviewed 设为 true。自动候选不能直接签收。

- `schemaVersion` 为 1。`musicSHA256` 是同录音频文件的 SHA-256 小写十六进制。`musicOffsetSec` 是动作第 0 帧对应的原曲时间，`bpm` 取原曲速度。演出前置 6 秒唤醒。原曲没有足够前奏时使用本台引子。正片时长与演员一致。
- `breathsSec` 是按时间递增的换气点，`climaxSec` 为高潮帧时间。最后一处高潮前的换气点须在第 5 秒之后、高潮前至少半秒。高潮后至少保留 5 秒。依次呈现唤醒、独舞、屏息、高潮和尾声，演员时间连续。
- `footContacts` 逐帧以秒为单位，每个条目含 `time`、`left` 或 `right`。每只脚记录源空间足底位置 `position: [x,y,z]` 和 `confidence`。双侧均需可信标签，渲染仅采用高于 0.8 的接触点，间隔大于 100 ms 不插值。
- 执行 `python tools/stages/v2/pack-v5.py <source.gsseq> dist/private-cast concert --music <music.m4a> --choreography <choreography.json>`，也可传入 Opus/Ogg。打包在私有目录生成经哈希登记的 48 kHz 双声道 PCM 伴随文件。播放端同时保留当前和下一段 8 秒窗口。在有效素材接入前，`test-symphony.cjs` 只使用明确标记的诊断夹具测试切换与资源生命周期。

## 发行与复核

使用已安装的 Python 3.10+、Node 24、FFmpeg、ImageMagick、Chromium 和 Playwright。播放发布包只需要 Python、浏览器，头显 USB 另需 ADB。仓库内重跑图形检查前设置 `PLAYWRIGHT_MODULE` 和 `CHROME_EXECUTABLE`。音频重建使用上面的 Python 3.12 环境。以下命令从项目根目录执行，需要本地 dist 原始演员、构建工件、已生成的校准音频、Y4M 测试片和 HTTPS 测试证书。这些输入不进便携包。

```powershell
python tools/package-ar.py
python tools/stages/v2/test-entries.py
python tools/stages/v2/regress-https.py --suite v2-n4-legacy
python tools/stages/accept.py --suite v2-n4-stage --section core probe matrix xr integration budget
python tools/stages/v2/receipt.py n4
python tools/stages/v2/verify.py
$env:STUDIO_OUT='test-results/lumina-v2/n4/lifecycle'
node tools/stages/v2/endurance.cjs --probe
$env:STUDIO_OUT='test-results/lumina-v2/n4/soak-full'
node tools/stages/v2/endurance.cjs
Remove-Item Env:STUDIO_OUT
python tools/stages/v2/finalize.py
```

- `receipt.py` 比较开工前保存的 106 份源文件哈希和 5 处固定入口或 Canary，并核对逐项日志与退出码。多轮会全部保留，最后一次必须通过。旧版回归的局域网自测使用本机地址 192.168.0.100 和现有测试证书，其他环境需同步调整本机地址、信任与夹具。
- `verify.py` 实跑 10 域，末尾自动执行 `python tools/stages/bundle.py --test`。单独重打包也应使用该命令。ZIP 中的 SHA-256 指纹由 release.json 和启动器内容确定，每次验证均解压至含中文与空格的独立目录，测试 3 个 URL 前缀和两个版本的入口。未改动的旧包不会被覆盖。
- `endurance.cjs` 不加参数时按实际经过时间计时。探针版会跳播，无法代替长测。长测在单个页面内做 4 场完整预热，之后每次必须从开场到谢幕，直到额外时长达到 1,800 秒。采集的是应用层分项账本，CPU 堆取显式回收后的样本，浏览器与显卡驱动的额外分配不计入应用追踪值。长测输出目录可自选，换目录复核时传 `finalize.py --run <目录>`。
- 影片重录时为每台依次以 `STUDIO_OUT` 选定 `test-results/lumina-v2/n4/{art,pbr,mirror,recording,cadence}/<stage>`。对应工具为 `test-art.cjs <stage>`、`test-pbr.cjs <stage>`、`test-reflection.cjs <stage>`（天宫和棱镜）、`record-show.cjs --stage=<stage>`、`test-cadence.cjs <stage>` 和追加 `--xr` 的第二遍。最后使用 `python tools/stages/v2/archive.py n4 n4 <stage>` 核对并收集。完整归档后再执行 `finalize.py`。
- 真机授权后可单独运行 `node tools/stages/v2/test-premiere-pico.cjs`，仅 VR 追加 `--vr`。平面复测用 `test-flat-pico.cjs`，追加 `--portable` 从已解压至 `test-results/lumina-v2/n4/unpacked` 的 ZIP 运行完整演出并严格要求连续音源。单独追加 `--portable --visibility` 用于有系统前后台切换的恢复测试，保留帧间隔和每次音源变化的真实时刻。
