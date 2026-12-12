# AI-to-AI 内核性能 Benchmark 执行手册（Runbook）

> **受众：后续接手性能优化或基准验证的 AI Agent。**  
> **人类用户不会手动运行 Benchmark 命令。** 每一次性能优化从基线采集、代码改动、回归验证到 A/B 裁决，必须由 AI Agent 端到端独立执行，并直接基于归档报告给出可审计的结论。

设计原理与架构背景见 [DESIGN.md](./DESIGN.md)。

---

## 1. 铁律（Agent 强制约束）

1. **先采基线再改代码**：未在改动前跑出 baseline 归档目录（或未用双 worktree 交错 ABBA 对比），不得宣称优化带来性能收益。
2. **严禁使用软渲染数据**：本机配有真实硬件 GPU（如 RTX 5070 Ti）。`tools/bench-kernel.cjs` 默认自动拒绝 SwiftShader / WARP / llvmpipe，**严禁传 `--allow-software-gl` 用于正式性能结论**。
3. **改 FTC 源头必须重建生成产物**：修改 `src/worker.js` 或 `4D-Editing-Results.html` 后，必须先运行 `python tools/build-ar-core.py`，否则 `bench-kernel.cjs` 会在启动校验阶段报错退出。
4. **独立起 `serve.py` 必加 `--local-storage`**：手动拉起服务时务必使用 `python serve.py --host 127.0.0.1 --port <port> --local-storage`（不加该参数会加载 `.env` / COS 配置导致启动失败或阻塞）。
5. **严禁伪造“假胜利”**：
   - `INCONCLUSIVE` / `UNDERPOWERED` **不是** `WIN`；
   - 任何硬断言失败（GL error、空帧、检查点未收敛、工作量守卫触发 `playback-advance-regressed` / `unready-repeat-surge` / `sort-staleness-angle-regressed`）一律视为 **`REGRESS`**，不可豁免；
   - 有损优化（float16 / SH 降阶 / 裁剪 / LOD）必须显式传 `--lossy`，并同时向用户汇报**节省的 ms / 显存**与**损失的 `fgPsnrDb` / `fgMae` / `maskMismatchRatio`**。
6. **所有结论必须附可溯源证据**：最终汇报必须包含：基线与候选目录路径、`compare-summary.json` 的 `overallVerdict`、主指标 `base -> cand (pct%, 95% CI)`、工作量守卫状态、以及画质检查点结果。

---

## 2. 标准 AI 性能优化闭环（Windows PowerShell 5.1 命令）

> 注意：本仓库工作环境为 Windows PowerShell 5.1，命令串联请用 `;` 并检查 `$LASTEXITCODE`，不要使用 bash 的 `&&`。

### 阶段 0：快速确认基准自身健康（仅在改动过 bench/埋点时运行）
```powershell
node tools/test-bench-kernel.cjs
```
预期：Test 1（`serve.py` Range 206 + 分片上报）、Test 2（PNG 像素指标）及 M1–M5 五项自验证全部 PASS。

### 阶段 1：改动前采集基线（按优化目标锁定管线）
```powershell
# 示例：针对特定管线的标准档 3 轮初筛基线
node tools/bench-kernel.cjs --tag base-myopt --tier standard --pipelines ftc,static --runs 3

# 或全 4 条管线标准档
node tools/bench-kernel.cjs --tag base-myopt --tier standard --runs 3
```
记录终端输出的归档目录：`test-results/bench/<YYYYMMDD-HHMMSS>-pc-base-myopt`。

### 阶段 2：实施优化 + 功能回归校验
```powershell
# 若修改了 src/worker.js 或 4D-Editing-Results.html，务必先重建生成产物
python tools/build-ar-core.py

# 跑仓库既有回归测试
node tools/test-ply-sequence.cjs
python tools/test-uploads.py
```

### 阶段 3：改动后初筛对比（3 轮趋势筛查）
```powershell
node tools/bench-kernel.cjs `
  --tag cand-myopt `
  --tier standard `
  --pipelines ftc,static `
  --runs 3 `
  --compare test-results/bench/<baselineDir> `
  --primary gpuRenderPassMs,cpuFrameMs
```
- 查看 `test-results/bench/<candDir>/compare/compare-summary.json` 与 `compare-report.md`；
- 3 轮模式下统计状态会标注 `UNDERPOWERED`（仅用于快速排除明显退化或确认方向正确）；
- 若画质检查点出现告警，查看 `compare/diffs/*.png` 定位像素差异。

### 阶段 4：正式 ABBA 交错配对验收（宣称 `WIN` 前必跑，≥ 5 对）
为彻底消除前后时段温度、睿频与系统后台抖动，正式验收必须用 **双 worktree + 双端口 + ABBA 交错配对**：

```powershell
# 1. 为基线 commit 建立临时只读 worktree（假设 HEAD 为基线）
git worktree add ..\bench-baseline-wt HEAD

# 2. 分别在两个空闲端口拉起基线与候选 serve.py（务必加 --local-storage）
$pBase = Start-Process python -ArgumentList 'serve.py','--host','127.0.0.1','--port','18801','--local-storage' -WorkingDirectory '..\bench-baseline-wt' -PassThru -WindowStyle Hidden
$pCand = Start-Process python -ArgumentList 'serve.py','--host','127.0.0.1','--port','18802','--local-storage' -WorkingDirectory '.' -PassThru -WindowStyle Hidden

# 3. 执行 5 对（或 --pairs 7）ABBA 交错配对运行并自动生成对比裁决
node tools/bench-kernel.cjs `
  --tag verify-myopt `
  --origin http://127.0.0.1:18801 `
  --ab-origin-b http://127.0.0.1:18802 `
  --pipelines ftc,static `
  --scenarios micro-render-pass,core-mono-orbit,core-closeup-overdraw,core-stereo `
  --pairs 5 `
  --primary gpuRenderPassMs,cpuFrameMs

# 4. 务必清理后台服务与临时 worktree
Stop-Process -Id $pBase.Id, $pCand.Id -Force -ErrorAction SilentlyContinue
git worktree remove ..\bench-baseline-wt --force
```

> 若本次属于有损画质权衡优化（如 float16、SH 降阶、LOD），在步骤 3 中追加 `--lossy`。

---

## 3. 优化方向 → 推荐场景与主指标速查表

AI 在做单点优化时，不要盲跑全量 4 管线全场景，优先按目标瓶颈选择对应组合：

| 优化类型 | 推荐 `--pipelines` | 推荐 `--scenarios` | 推荐 `--primary` | 额外必看护栏字段 |
| --- | --- | --- | --- | --- |
| Shader / 纹理格式 / Float16 / SH 降阶 | 受影响管线 | `micro-render-pass,core-closeup-overdraw,stress-resolution-sweep` | `gpuRenderPassMs` | `memoryLedger.totalAllocatedBytes`、`fgPsnrDb`、`alphaMae` |
| 排序算法 / Radix / Worker 调度 / Buffer 复用 | `ftc,gsseq-v2,gsseq-v1` | `core-fast-turn,core-mono-orbit,edge-pose-teleport` | `sortWorkerMs,cpuFrameMs` | `sortAngleDeg.p95`、`orderAgeMs.p95`、`sortsDroppedWindow` |
| 静态 `ObjectRenderer` 排序 / `reuseSort` / 图集 | `static` | `core-mono-orbit,core-stereo,stress-scale-instances,stress-scale-assets` | `cpuFrameMs,gpuRenderPassMs` | `reuseSortCrossFrameRate`、`reuseSortRightEyeRate`、`atlasRebuilds` |
| `.gsseq` 解码并发 / 流式上传 / 槽位淘汰 | `gsseq-v2,gsseq-v1` | `core-static-camera,edge-seek-wrap`（配 `--regime streaming`） | `cpuFrameMs` | `uploadMiBPerSec`、`unreadyRepeatRatio`、`playbackAdvanceRatio` |
| 视锥裁剪 / 近平面大 splat 防护（R07 / R09） | 全受影响管线 | `edge-empty-sparse,edge-near-flythrough` | `gpuRenderPassMs,cpuFrameMs` | `expectEmpty` 像素严格为 0、`degenerateDepthCount` |
| 冷启动 / 解析 / 首帧上传 | 全受影响管线 | `core-static-camera`（配 `--cold --runs 3`） | 查看 `coldStarts[]` | `fetchMs`、`decodeAndUploadMs`、`ttfrMs`、`syncGetErrorMs` |
| XR 双目共享 / 人物+静态同屏并发 | `ftc,static` | `core-stereo,core-mixed-actor-objects` | `cpuFrameMs,gpuRenderPassMs` | `drawnFrames`、`glErrors` |

---

## 4. CLI 完整参数参考

### 4.1 `tools/bench-kernel.cjs`
| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--tag <name>` | `bench` | 归档目录名后缀 |
| `--tier <smoke\|standard\|full>` | `standard` | 场景档位；`smoke` ~1.5 分钟，`standard` 默认，`full` 含实例/资产缩放与 4K 分辨率扫描 |
| `--pipelines <csv>` | `ftc,gsseq-v2,gsseq-v1,static` | 指定运行的管线子集 |
| `--scenarios <csv>` | 随档位 | 精确过滤场景 ID（如 `micro-render-pass,core-fast-turn`） |
| `--runs <N>` | `3` | 单归档重复轮次（每轮独立新浏览器 context） |
| `--quick` | 关 | 快捷预设：`--tier smoke --runs 1 --duration-scale 0.5` |
| `--duration-scale <f>` | `1.0` | 缩放模式 A 时长与模式 B 帧数（调试期可用 `0.5`，正式验收务必用 `1.0`） |
| `--cold` | 关 | 每轮清空 Cache Storage/IDB 并在资产请求附加 `?cold=1`（`Cache-Control: no-store`） |
| `--regime <streaming\|resident>` | `streaming` | `.gsseq` 槽位模式：`streaming` 注入受控 `maxSlots` 强制淘汰；`resident` 全常驻 |
| `--uncapped` | 关 | 给 Chromium 传 `--disable-gpu-vsync --disable-frame-rate-limit` |
| `--headed` | 关 | 改用有头窗口模式（默认 `--headless=new` 已确认支持 RTX 5070 Ti 且 `visibilityState='visible'`） |
| `--no-coi` | 关（默认开 COI） | 关闭 COOP/COEP 5µs 计时头 |
| `--expect-gpu <regex>` | 无 | 强校验 `UNMASKED_RENDERER_WEBGL` 必须匹配正则（如 `--expect-gpu "RTX 5070"`） |
| `--origin <url>` | 自动启动 `serve.py` | 复用已运行的本地/远端服务 |
| `--ab-origin-b <url>` | 无 | 开启 ABBA 交错配对模式，指定候选版本服务地址 |
| `--pairs <N>` | `5` | ABBA 交错配对轮数（正式验收 ≥ 5，细微收益建议 7） |
| `--compare <baselineDir>` | 无 | 跑完后自动与指定基线目录对比 |
| `--primary <csv>` | `gpuRenderPassMs,cpuFrameMs` | 参与自动裁决的主指标（建议 1–3 个） |
| `--lossy` | 关 | 允许有损画质权衡（画质超阈值时判 `TRADEOFF` 而非 `REGRESS`，硬断言仍不可豁免） |
| `--inject <fault>` | 无 | 仅限自验证故障注入：`low-sort-hz` / `throttle-upload` / `degrade-shader` |

### 4.2 `tools/bench-compare.cjs`（离线重新对比已有归档）
```powershell
node tools/bench-compare.cjs `
  test-results/bench/<baselineDir> `
  test-results/bench/<candidateDir> `
  --primary gpuRenderPassMs,cpuFrameMs `
  --min-runs 5 `
  --paired `
  --out test-results/bench/cmp-custom
```
产出文件：
- `compare-summary.json`：机器可读全量统计、CI、工作量与像素指标（AI 优先解析此文件）；
- `compare-report.md`：Markdown 汇总表；
- `compare-report.html`：可视化汇总页；
- `diffs/*.png`：存在像素差异的关键帧 4× 放大差异图。

---

## 5. 五分类裁决解读（AI 决策树）

| `overallVerdict` | 含义 | AI 下一步动作 |
| --- | --- | --- |
| **`WIN`** | 主指标通过 95% Bootstrap CI + 双阈值（`≥3%` 且 `≥0.10ms`），工作量一致，所有硬断言与画质护栏通过 | 可以采纳优化并提交，把对比数据写入总结 |
| **`TRADEOFF`** | 主指标显著改善，但显存/排序陈旧度/`--lossy` 画质付出代价 | **必须向用户如实汇报收益与代价**，等待用户拍板是否接受权衡 |
| **`INCONCLUSIVE`** | 轮次不足（`UNDERPOWERED`）、变化小于噪声带或 95% CI 跨零 | 若是 3 轮初筛，升级为 `--pairs 5` 或 `--pairs 7` ABBA 交错复测；若交错复测仍跨零，视为无有效收益并放弃或重新设计优化 |
| **`REGRESS`** | 主指标退化、工作量缩水、排序陈旧度恶化、硬断言失败或非 `--lossy` 画质告警 | **禁止宣称收益**，优先查 `overallHardFailures` / `overallWorkloadFailures` / `overallQualityAlerts` 与 `diffs/*.png` 修复根因 |
| **`INVALID`** | 两侧 GPU 不一致、软件渲染（Tier C）或 `canaryDrift` 显著热漂移 | 检查是否误开后台高负载/GPU 降频，重新在一致环境下采集 |

---

## 6. 手机 / PICO 真机测试协议（局域网 HTTPS）

当需要验证移动端 / 头显 Adreno/Mali GPU 瓶颈时：
1. 启动局域网 HTTPS 服务（如 `start-lan.ps1` 或 `python serve.py --host 0.0.0.0 --port 8765 --https-port 8443 --cert .tls/cert.pem --key .tls/key.pem --local-storage`）；
2. 在手机/头显浏览器打开（或通过 ADB 拉起）：
   `https://<LAN-IP>:8443/ar/bench/?autorun=1&tier=standard&tag=pico-base&report=1`
3. 跑完后页面自动分片上传至开发机 `test-results/bench/<YYYYMMDD-HHMMSS>-mobile-pico-base-<id>/`；
4. 移动端无 `EXT_disjoint_timer_query_webgl2` 时，自动降级为 **Tier B**（`gpuRenderPassMs = null`），AI 应结合 `frameIntervalMs`、`jankOver16msRatio`、`cpuFrameMs` 及分辨率扫描趋势判断填充率与 CPU 瓶颈。

---

## 7. 常见故障速排

- **报错 `ar/generated/ftc-core.js is out of sync`**：运行 `python tools/build-ar-core.py` 同步生成产物。
- **报错 `Server at http://127.0.0.1:... did not become healthy`**：确认未遗漏 `--local-storage`，且 Python 进程可正常启动 `serve.py`。
- **报错 `PLY 解码 Worker 出错`**：检查 `serve.py` 中 `/ar/bench/?coi=1` 对应的 Worker COEP 响应头是否被改动；临时排查可传 `--no-coi`。
- **报错 `Refusing software WebGL renderer`**：检查 `CHROME_EXECUTABLE` 是否指向真实 Chrome/Edge，不要传 SwiftShader 参数。
- **`gsseq-v1` / `gsseq-v2` 显示 `SKIPPED (asset-missing)`**：本地 `dist/` 中缺少对应的 `.gsseq` 文件（`dist/` 已被 `.gitignore`），检查 `ar/bench/assets.manifest.json` 对应路径。
