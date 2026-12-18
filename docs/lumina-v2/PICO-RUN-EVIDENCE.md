# 星穹剧场 PICO 单场取证

目标是找出亮场前后最后完成的步骤、主演的目标帧和实际提交的帧，并用同一场的时间戳核对 Android 日志。这一轮不改画质，不做性能验收。

## 准备主服务

在仓库根目录记录 `git rev-parse HEAD`。协调者确认没有正在进行的演出后重启使用本工作区的主服务。由 LAN 脚本启动时依次运行 `.\stop-lan.ps1` 和 `.\start-lan.ps1`。只向观众提供剧场地址，不要分享控制台打印的编辑链接或 `test-results/editor-session.json`。

```powershell
curl.exe --silent --show-error --head http://127.0.0.1:8765/ar/content/catalog.json |
  Select-String 'HTTP/|X-Show-Store|X-Report-Endpoint|X-Server-Revision'
adb devices -l
```

应返回 200 且两个能力头均为 1。主服务从 Git 工作区启动时还会返回 `X-Server-Revision`，应与准备时记录的提交号一致。旧服务在媒体可写时也可能返回前两个头，须确认服务已加载新代码。头显应信任同一主服务的 HTTPS 证书。独立 443 服务和静态站不收报告，故障可从原浏览器导出。

## 只跑一次

1. 在 PowerShell 中选择头显。下列命令保留现有日志，从最近一条起持续记录。在另一终端记下系统弹窗、亮场、异常、退场等动作的设备时间。

   ```powershell
   $device = Read-Host '输入 adb devices 显示的头显序列号'
   $out = Join-Path 'test-results' ('pico-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
   New-Item -ItemType Directory -Path $out -Force | Out-Null
   git rev-parse HEAD | Out-File "$out/commit.txt" -Encoding utf8
   adb -s $device shell date '+%Y-%m-%d_%H-%M-%S_%z' | Out-File "$out/clock.txt" -Encoding utf8
   adb -s $device logcat -v threadtime -b main -b system -b events -b crash -T 1 |
     Out-File "$out/logcat.txt" -Encoding utf8
   ```

2. 用 PICO 浏览器重新加载 `https://<电脑局域网地址>:8443/ar/xr/premiere.html?profile=v2&show=latin-neon-arena&crashLog=1`。保留舞者「随剧目默认」，确认 `latin-solo` 已完成本地媒体索引。复现从头显文件选择的场次时才手动选同一序列，报告中的 `source` 会变为 `file`。不要追加 `cast`、`content`、画质或节拍参数。
3. 预检完成后只点一次「步入星穹剧场」，批准 XR 请求。互动序章在待机牌前响指一次或点「开演」，不拖动进度。该剧目的长序亮场在演出第 24 秒，观察 23.5、24、24.5 秒，至少演至 34 秒，正常时从剧场内退出。若自行退场，保持现场，不要重复入场。
4. 退场或异常后保留浏览器与日志至少 20 秒，再用 Ctrl+C 停止日志。若标签页消失，重开同一协议、主机、端口与浏览器配置，先在大厅记下 `runId` 和首错，点「导出故障记录」。不要先清理站点数据。有需要时再次访问同源主服务可补传未确认记录。无结束记录的场次标为待确认。

## 还原与判读

主服务将接收的 JSON 写入 `test-results/ar-reports/`。先用第一条命令核对剧目、版本、素材指纹和本次开始时间，再用确定的 `runId` 导出帧明细。只有服务器确认保存后，大厅才显示「已送达电脑」。看到「上报未确认」或「仅存本机」时先导出。若只有浏览器下载的 `LUMINA-fault-<runId>.json`，以该文件为输入即可。

```powershell
node tools/stages/v2/read-premiere-run.cjs --show latin-neon-arena
$run = Read-Host '输入本场 runId'
node tools/stages/v2/read-premiere-run.cjs --run $run --frames |
  Out-File "$out/run.json" -Encoding utf8
# 仅有浏览器导出文件时
node tools/stages/v2/read-premiere-run.cjs ".\test-results\LUMINA-fault-$run.json" --frames
```

- 核对 `build` 为 `premiere-v2-evidence-2`。`context` 记录剧目修订、来源与摘要、模式、实际帧缓冲和双眼视口。`context.serverRevision` 是服务启动时的 Git 提交号，无法取得时省略。它不会反映启动后的修改或未提交的文件。`sample:` 表示抽样指纹。用 `context.started.wallMs + 帧.nowMs - context.started.nowMs` 估算设备墙钟毫秒，对照检查点和日志。日志含设备信息，仅本地保留。
- `actions` 汇总互动点火、暂停、继续、跳序、重播和换场的记录。`quality` 列出记录中的模型质量、演员比例、自适应级别和浮点累积状态。缺少字段时该值未知。
- 先看 `stopReason`、`stopIntent`、`nativeEnd`、`firstFatal` 与 `firstFailedFrame`。`frame-errors` 锁定连续三帧失败的第一帧，`secondary` 记录清理异常。`native-end` 表示原生会话先结束。`incomplete`、缺少存活标记或单次已恢复的帧错都不足以认定原生崩溃。
- `frames` 的 `eyeMask` 表示完成绘制的眼睛，`actorEyeMask` 表示实际提交主演绘制的眼睛，左为 1、右为 2、两眼为 3。`drawnFrame` 为空时没有确认提交的序列帧。对照 `targetFrame`、`lastCompletedStep`、`errorAfterStep`、`sequence.queue` 和 `lastAllocation`，检查第 17 帧之后的读取、解码、排序、扩容与绘制。`actor-stall` 表示演出推进时持续至少一秒落后超过十帧，单独出现不能确定原因。
- 核对同一渲染进程的 PID、Activity 结束、`PrimaryMainFrameRenderProcessGone` 和 `SIGTRAP` 时间。`released` 后的 `survival` 计划在 1、5、10、15 秒触发，以实际 `elapsedMs` 为准。计时器被系统暂停也会造成延迟。若另需定位 GL 错误，单独复测时加 `&glTrace=1`，该读取可能影响时序。
- 本机每个应用最多保留六场，每场紧凑 JSON 上限 60,000 个 UTF-8 字节，保留三天。上报成功以 HTTP 201 和保存回执为准，未确认的最新记录最多尝试四次。看到 `truncated` 时结合服务器同场较早的报告复核。存储被禁用或配额耗尽时，尽量在当前页面直接导出。
