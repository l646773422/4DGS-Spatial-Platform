# 《水月引》舞台重构验收记录

2026-12-17 在 `main` 的 `584fefcb64b2` 工作树上，使用本机 Blender 4.5.3、Chrome、Playwright 和模拟双眼 WebXR 验收。桌面、编排台、离线包与模拟 XR 通过。**PICO 真机待验收。** 本次没有提交或推送。

## 如何看这一版

从本工作区启动主服务后，打开 `/ar/xr/premiere.html?profile=v2&show=opening-antigravity`。编排台入口为 `/ar/xr/editor/?show=opening-antigravity`。本地草稿不随 Git 或静态包分发，未修改默认首映。

- 按原版强 ETag 将本机 `local-shows/items/opening-antigravity.json` 从修订 1 保存至 2。保留交互式 Antigravity 序章，仅设置 `entryMode = theatre-lights`、`timeline.continuous = true`、`audio.fit = loop`，并关闭 `floating-emblem`。和备份比对锁定项通过。蓝图预算为 16,896,000 字节 PCM，`picoVerdict = pass`。
- 五座舞台的五份 `show.json`、已有的 `manifest.json` 和 Antigravity 目录的六份源码，修改前后共 12 个 SHA-256 一致。旧剧目缺省使用有限时长。贴脸徽记与摘取目标在旧剧目中也不再出现。
- 启幕提示采用「打响指 · 启幕」。本次保留候场点击和翻书。入场后的普通桌面点击只唤出控制条。主场手势可唤起花瓣和风铃，沙盒可独立开关。

## 舞台资产

用 Blender 程序化构建三级玄岩台、石栏、双亭、斗拱、梁枋、瓦垄和两侧回廊。Cycles 使用 OptiX、2048 像素、256 采样烘焙 AO 与间接光，经 OIDN 降噪。石材、漆木、瓦和金属的表面细节由程序生成。发布使用 Meshopt 与 KTX2 UASTC，同步写入两版 GLB、HDR 和目录校验值。未引入外部 CC0 模型、贴图或音频，沿用[原有许可](../../ar/content/stages/celestial-pavilion/LICENSE.txt)。

| 相对 `ar/content/stages/celestial-pavilion/` | 三角面 | 字节数 | MiB |
|---|---:|---:|---:|
| `premiere/stage.glb` | 49,660 | 7,784,896 | 7.42 |
| `stage.glb` | 49,660 | 4,577,656 | 4.37 |

独立发布测试保留了其余 103 条记录。28.2 秒的舞台诊断计入运行时灯景等几何，高档为 59,430 面、30 次绘制，模拟轻量档为 59,038 面、29 次绘制。55 秒与 75 秒各为 59,454 面。这里计量的是舞台网格，演员高斯点单独绘制。没有据此推算头显帧率。

## 逐帧目检

在 `%TEMP%\stage-overhaul-shots\` 逐张检查了 12 张 1440 × 810 截图。原图仅保留在本机。另有轻量档样本 `lite-*.png`、旧版对照 `baseline/` 与片段接缝 `cycle/`。

| 文件序号 | 时间 | 观察与核对 |
|---|---|---|
| 01 | 候场 | 黑色星幕、月白标题、暗金眉标、渐隐细线和星点。无圆角底板和按钮边框。另查了启幕时的失焦、向上雾化与收黑。 |
| 02–04 | 6.5、15.6、20.65 秒 | 星尘穿梭与洞窟棱镜书两张 PNG 与改动前哈希相同。片名仅有 248 个像素相差一个色阶，肉眼无可见变化。 |
| 05 | 24.1 秒 | 23.8 秒和 24.1 秒全画面 RGB 峰值均为 0。主场从首拍起建筑与演员已完整在位，无扫描或透明雕像。 |
| 06–07 | 24.8、25.8 秒 | 顶光先照亮舞者与地面，随后亮起近远宫灯、台缘和暖色倒影。追光柱在轻量档仍清楚可见。 |
| 08 | 28.2 秒 | 廊下暖光与青灰屋面分层，双亭中间留出圆月与远山。月影随水纹破碎，石面接缝和微光可见。 |
| 09–10 | 55、75 秒 | 舞者保持实体，演出和音乐继续，无定格、消散或结束遮罩。28、28.2、40、55、75 秒的相机矩阵和投影矩阵完全相同。 |
| 11 | 暂停在 75 秒点击右侧宫灯 | 点击前后画布 PNG 哈希相同。灯笼没有上跳，水面无扩散金环，镜头前无橙黄漂浮物。 |
| 12 | 拖离座位 | 顶部出现暗金提示。按钮、双击、滚轮越界后复位均恢复原矩阵。模拟 XR 左右越界分别出现方向指引和地面光弧，回座后淡出。 |

全场四组灯光共用同一时钟，依次控制追光、宫灯及台缘、建筑及水面、月色和远山。高档在 24.1、24.8、25.8、28.2 秒的画面均值分别为 0、18.42、38.38、78.11。关闭辉光并模拟 Direct 轻量档后，同一组读数为 0、20.39、40.87、77.27，26.65 秒另测得 51.93。

## 连续播放与边界

- 本机 Chrome 实时连续播放 76.004 秒，共检查 4,507 帧。没有时钟回退、序章重播、主场机位漂移、音频调度缺口或 GL 错误。一次性序章和亮场使用单调递增的播放时钟，演员单独对原始片长取模。原声两段乐句在强拍前交叉淡化。最多占用两个 8 秒音频窗口，实测 PCM 峰值 20,031,360 字节。
- **动作素材存在可见接缝。** 内置 `id01` 长 10 秒。对照 `cycle/33.999.png` 与 `cycle/34.001.png`，尾帧在画面左侧，首帧回到右侧，手臂姿态也不同。时间和音乐连续，每次绕回首帧时舞者仍会换位。保留了方案要求的原速取模和原标定，未给演员叠加横移。若要求姿态也无缝，需要首尾位置与姿态匹配的动作源。
- 编排台在隔离库内打开真实草稿的副本，切回短场保存，再切回连续亮场保存，重新读取核对字段。五座舞台共切换 20 次、长短场切换 20 次，记录 41 个状态。预热后同一舞台与场次组合的资源计数无增长，未丢失上下文。退出演出后，舞台的纹理、几何和音频窗口占用归零，监听器解除。大厅为下一次音频解锁保留一份噪声缓冲，调用 `audio.dispose()` 后 PCM 占用归零。
- `adb devices` 未发现头显。实机仍需核对 Direct 0.85 与轻量重试 0.60、72/90 Hz 刷新率和长帧、转头与双眼舒适度、暗场黑位、手势、回座方向、长时间循环和音频接缝。保留原画质策略与 AdaptiveQuality，未作真机性能结论。

## 复查方法

最后一批 34 项回归全部通过。另跑了真实浏览器连续播放、模拟 WebXR、独立重发和离线包检查。`4dgs-9c5ba660fe50` 通过 15 个入口、780 次本地请求，未引入外部运行时请求。58 个改动的 JS、MJS、CJS 文件经 `node --check` 通过，5 个 Python 文件经 `py_compile` 通过。蓝图同步可重复执行，`git diff --check` 通过。

以下命令在仓库根目录执行。浏览器用例读取本地 Chrome 和 Playwright，并在临时剧目库写入测试副本。

```powershell
$env:PLAYWRIGHT_MODULE = (Resolve-Path 'dist/object-deps/playwright/package').Path
$env:CHROME_EXECUTABLE = Join-Path $env:ProgramFiles 'Google/Chrome/Application/chrome.exe'
$env:SHOW_UPGRADE = '1'
node tools/shows/sync-blueprint.cjs
node tools/shows/validate-show.cjs local-shows/items/opening-antigravity.json
node tools/tests/test-show-blueprint.mjs
node tools/tests/test-show-opening.mjs
node tools/tests/test-show-venues.mjs
python tools/tests/test-show-store.py
python tools/stages/v2/test-entries.py
python tools/tests/test-package-ar.py
node tools/stages/v2/test-pbr.cjs
node tools/tests/test-theatre-lights.mjs
node tools/tests/test-theatre-browser.cjs --live --draft=local-shows/items/opening-antigravity.json --shots="$env:TEMP\stage-overhaul-shots"
node tools/tests/test-theatre-xr.cjs --draft=local-shows/items/opening-antigravity.json
node tools/tests/test-editor-soak.cjs
```

本机指标位于 `test-results/show-upgrade/` 下的 `upgrade-theatre/{frames,live,release,network}.json`、`upgrade-theatre-xr/result.json`、`upgrade-soak/result.json` 与 `.audit/final/summary.json`。构建参数与面数见 `dist/stage-v2/celestial-pavilion/publish.json`。这些生成物均不入库。
