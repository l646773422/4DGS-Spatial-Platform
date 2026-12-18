# 4DGS Spatial Platform

> **项目使命**：让各种 3DGS / 4DGS 实时动态资产摆脱繁琐的原生 App 安装与封闭引擎束缚，通过纯浏览器（WebGL2 + WebXR）即可在头显、手机与桌面端实时呈现、空间交互与舞台演出，成为团队共同探索下一代空间内容与交互体验的开放实验平台。

---

## 核心体验入口

所有功能均从**统一空间主页**进入，互不干扰、清晰导航：

| 模块 | 入口路径 | 适用设备 | 说明 |
|---|---|---|---|
| **统一空间主页** | `/ar/home/` | 全部设备 | 总导航入口，自动检测设备 WebXR 能力，一键进入各项体验 |
| **沉浸式交互示例** | `/ar/xr/` | PICO 等 WebXR 头显 | 经典 4DGS 房间交互：标定房间原位演出、展示桌与可抓取静态 3DGS 道具、响指入场退场、雪景 VR 维度转场、本地 `.gsseq / .ply / .i3dv` 序列直读 |
| **演出编排台** | `/ar/xr/editor/` | PC | 拖动演员、道具与动态舞美，编排长序、动作、关键帧和三段音轨，预览 PICO 画面与预算 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2` | WebXR 头显 / 桌面 | 在大厅选择本机剧目，或观看雪原日出、辽阔草原、盛唐敦煌等八套内置演出 |
| **普通 AR** | `/ar/?experience=ar` | 手机 / 桌面 | 移动端平面放置 AR 与桌面预览，同样支持本地 `.ftc` / `.gsseq` / `.ply` / `.i3dv` 播放 |
| **性能 Bench** | `/ar/bench/` | 头显 / 桌面 | 主页下方「辅助工具」中的真机 WebXR 采样与固定轨迹内核基准，报告保存在局域网服务器 |

---

## 3 步快速启动

### 前置依赖
- **Python 3.10+**（用于本地 HTTP/HTTPS 服务）
- **Node.js**（仅转换、校验或测试时需要，蓝图校验与自动测试推荐支持 JSON 模块导入的 Node.js 24）
- **支持 WebGL2 / WebXR 的浏览器**（桌面端推荐 Chrome / Edge，头显端推荐 PICO Browser）

### 第 1 步：克隆仓库
```bash
git clone <your-repo-url>
cd 4D-Editing-Results
```

### 第 2 步：启动本地服务
- **方式 A · 通用局域网服务（桌面 + 手机 + 头显）**：
  ```powershell
  # Windows PowerShell（自动开启 8765 HTTP，若已有 .tls 证书同时开启 8443 HTTPS）
  .\start-lan.ps1

  # 或跨平台直接运行
  python serve.py --port 8765 --local-storage
  ```
  - 在控制台找到 `Local Show Editor`，用含 `#token=` 的完整链接打开可保存的编排台。请将链接保留在本机。
  - 本机桌面预览：`http://127.0.0.1:8765/ar/home/`
  - 局域网 HTTPS（头显 / 手机）：`https://<你的局域网IP>:8443/ar/home/`
  - 首次使用 HTTPS 时请先看[证书准备步骤](docs/show-editor/ACCEPTANCE-CHECKLIST.md#为头显准备-https)。`.\scripts\setup-https.ps1` 生成本机测试证书，会把 CA 加入当前用户的根证书库并重启服务。

- **方式 B · PICO 头显 Wi-Fi 快捷入口（443 端口）**：
  ```powershell
  .\Start-PICO-WiFi.cmd
  ```
  在同一工作区启动，使用与主服务相同的 `.tls` 证书。同 Wi-Fi 的 PICO Browser 打开 `https://<你的局域网IP>/` 即可从统一主页进入星穹剧场。该服务只读，主服务保存的内容刷新大厅后可见。

### 第 3 步：打开本地高斯资产直接体验
进入 **沉浸式交互示例**（`/ar/xr/`）或 **普通 AR**（`/ar/`），点击 **「打开本地序列文件 (.gsseq / .ply / .i3dv)」** 或 **「打开本地 3DGS 文件夹」**，即可直接从本机读取并播放，**文件全程留在本地设备，不上传服务器**。

---

## 先看一场 28 秒的首映

从主页打开「星穹剧场」，在大厅选《水月引》，点「步入星穹剧场」。可以全程静观。月签旁的星核在 3.45 秒自行出发，4.50 秒落到水面，6 秒随首拍苏醒。第二遍试着提前点火，在 12–16 秒摘取信物，观察 18 秒释放后舞者与湖面的呼应。

| 舞台 | 剧目 | 建议观察 |
|---|---|---|
| 天宫镜水 | 水月引 | 16–18 秒逆光剪影，第二次送袖引起水光，尾声金叶回到月轮 |
| 星穹棱镜 | 折光脉冲 | 两翼折光入环，舞者后方留暗，中心光推迟半拍 |
| 深渊极光 | 洄游的光 | 定格时微粒悬停，释放后第一圈气泡从脚下升起 |
| 赛博星轨 | 子午线的钟摆 | 举臂时双环对齐停一拍，校准光标与铜钟同步 |
| 心动竞技场 | Neon Arena | 黑镜圆台、弧形 LED 墙、节拍顶灯与可回拨的倒计时牌 |
| 雪原日出 | 冰原烈焰 | 第一声响板落下，阳光穿过垭口，在蓝冰上投下舞者的长影。回头可见落月 |
| 辽阔草原 | 长风 | 云隙照亮草坪，风过草浪，经幡和风马旗随风扬起 |
| 盛唐敦煌 | 反弹琵琶 | 明窗穿过尘埃，舞者的影子投在壁龛上。抬头看三兔共耳藻井 |

打开 `/ar/xr/premiere.html?profile=v2&show=snowfield-sunrise`，点「步入星穹剧场」，响指或按 `S` 揭幕。三台均使用「破晓」入场，首拍后持续循环，再次响指回到候场。另两台的 `show` 分别填 `steppe-horizon` 和 `dunhuang-grotto`。

雪原默认使用内置舞者。要用自己的拉丁实拍，可在大厅点「打开本机序列」选取 `.gsseq`。也可将文件放在 `local-media/sequences/latin-solo/actor.gsseq`，主服务索引后重新打开雪原，点「使用拉丁独舞」。选择只在当前页面生效。

在支持透视的会话中可以切换 VR 和 MR。幽灵手允许透过掌心查看舞者。播控条在播放时失焦且无操作约 3 秒后淡出，重新指向即可找回。只想看第五台时可打开 `/ar/xr/premiere.html?profile=v2&show=neon-arena`。

## 在 PC 上编排第一场演出

1. 用启动时打印的本机编辑链接进入「演出编排台」，在剧目下拉框选《水月引》（天宫镜水舞台），点「复制剧目」并改名。通过主页进入的新会话默认只读，仍可预览、导入和导出蓝图。
2. 在「舞台与光影」切换舞台、调整颜色。添加一张展示桌和一件柴犬道具，选中柴犬，按 `W` 拖到桌旁，按 `G` 贴桌。将行为改为「可抓取」，点「试抓」体验抛接。`E` 绕竖轴旋转，`R` 调整演员或道具大小。
3. 选「序章」开启 14 秒长序，依次预览洞口、书页、艺人卡和片名。长序替换原有 6 秒开场，默认整场变为 36 秒，14 秒直接进入主舞台。可选玉像苏醒、暗场骤亮、追光显影、虫洞抵达或破晓。自备剧照、肖像、签名和透明 Logo 只用获授权的图片。缺图时显示剪影，未填五维数值就不画雷达图。
4. 选「动作」核对举臂和送袖的素材秒数，选「曲线」双击轨道加帧、拖动调整倍率。把灯组关键帧放在 `release+0.375`，移动「释放」节点时它会跟着移动。吸附以首拍为基准，120 BPM 时每格 0.125 秒。按住 `Alt` 临时关闭吸附，按空格播放或暂停。
5. 在「三段音轨」配置序章曲、转场提示音和主舞台曲，可用 Tap Tempo 测拍。选「舞美」添加电子计分牌、柔光环、篮球架、气球簇、水晶碎片或顶灯阵列，调整位置、颜色和显隐窗口。
6. 在「PICO 档」检查没有全屏 Bloom 时的灯环、脚底与文字，查看预算。桌子与道具总计最多 60,000 个高斯点，单件最多 20,000 点。舞美组件使用独立网格预算。先「保存草稿」，再按需「设为 PICO 默认首映」。刷新头显大厅后即可看到已保存的剧目。
7. 回到 PC，点「蓝图 JSON」导出可编辑的文件。`Ctrl+Z` 撤销，`Ctrl+Y` 重做。若提示磁盘版本已更新，可比较、合并独立修改，或将当前稿另存为副本。

剧目保存在 `local-shows/`，本机音乐、图片和序列保存在 `local-media/`。编排台会把 PNG、JPEG 或 WebP 图片缩至最长边不超过 1024 像素，再以 PNG 写入 `local-media/images/`。使用自备演员时，将序列放到 `local-media/sequences/dance-01/actor.gsseq`，在主演员属性中点「刷新本地序列」，待索引完成后再次刷新并选择。拷贝到另一台机器时，需一并带上蓝图引用的媒体。上述本机内容不会进入 Git 或静态发布包。

仅在本机试用可运行 `.\start-lan.ps1 -Loopback -Port 18765 -HttpsPort 18443`。服务重启会更换编辑令牌。需要另一台 PC 协作时，可在可信局域网用 `python serve.py --local-storage --port 8765 --https-port 8443 --cert .tls/server.pem --key .tls/server-key.pem --allow-lan-edit` 启动主服务，将输出的 HTTPS 编辑链接仅交给授权编辑者。

详见[演出升级逐项验收清单](docs/show-editor/SHOW-UPGRADE-ACCEPTANCE.md)、[服务与编排台基础验收](docs/show-editor/ACCEPTANCE-CHECKLIST.md)和 [ShowBlueprint v2 编写规则](AGENTS.md#35-showblueprint-v2-演出编排)。已有 v1 蓝图可以继续使用。

---

## 手动真机测试

**星穹剧场**的头显路径默认请求 0.85 倍图层，使用 Direct 渲染。退出沉浸会话后点「保存本场实测」，检查 `full`、`steady` 和 `segments`。72 Hz 与 90 Hz 的稳态帧间隔 P95 上限分别为 13.89 ms 和 11.11 ms。需要单独验收清晰档时，在首映地址加 `&xrQuality=clear`，核对报告中的图层比例、演员比例和实际帧缓冲。PC 预览只用于检查构图和光效。

在同一 Wi-Fi 下用 PICO Browser 打开局域网 HTTPS 主页，从 **辅助工具 → 性能 Bench** 进入。填一个方便回查的标签，例如「近景转头-清晰-A」。每次测试单独保存，无需 USB。

**沉浸式交互示例**和**头显实测**默认使用「清晰 · 100%」。后续渲染性能优化以此档验收。需要对照其他档位时，在进入沉浸模式前手动切换「渲染分辨率」。

- **打开头显实测** 进入沉浸式交互示例。可加载已保存的房间或使用 VR 练习场。播放人物后先静止观看，再左右转头和靠近人物。正常退出沉浸模式，等页面显示保存位置。若同步失败，保留页面并点击「重新保存」。从普通交互入口进入不会开启 Bench。
- **开始内核测试** 在浏览器中执行固定轨迹，默认跑快速 FTC 测试，自动保存。这里的双眼绘制由脚本模拟。部分头显不支持 GPU 计时，表中会显示「—」。

运行 `serve.py` 的电脑将结果写到 `test-results/bench/<测试编号>/`。可按 `summary.json` 中的 `tag` 查找中文标签。

| 数据 | 文件 | 说明 |
|---|---|---|
| 头显实测 | `session.json`、`runs/frames-*.json` | 约每 10 秒保存一批，异常中断时保留已上传的部分。Bench 不上传本地序列、房间几何或手部关节轨迹 |
| 内核基准 | `runs/run-1.json`、`golden/` | 原始事件与基准画质截图 |
| 完整报告 | `summary.json` | 所有分片保存后生成。WebXR 的 `playback` 和 `turning` 分别统计人物播放和播放中转头时的应用回调间隔，无法直接测量头显合成器的最终显示帧率或撕裂 |

### 逐项回溯

在 Bench 顶部展开「渲染开关」可单独调整内核和头显选项，设置只对本次测试有效。「逐项性能回溯」使用独立的默认配置，每次只变一个开关。选择「全部内核项」跑一对初筛，或选中单项跑五对交错复测。页面显示的批次号用于在服务器上查找同组数据。

头显实测支持固定透视近景（1.1 m）和全身（2.5 m）。选择场景，打开头显实测后点「透视实测」，即可用同一个内置人物对比。渲染性能优化须经目标真机验收。详见 [真机验收手册](docs/benchmark/RUNBOOK.md)。

---

## 支持的高斯格式与转换工具

平台原生支持多种 3DGS / 4DGS 实时渲染格式，开箱提供多套零 CUDA 依赖的转换器（位于 `tools/converters/`）：

- **`.gsseq` v4 (`chunk-4dv` / `4DV1`)**：256 点 Morton 分块量化 + SH0~SH3，推荐用于高质量动态序列（`node tools/converters/pack-gs4d-gsseq-v4.cjs`）
- **`.gsseq` v2 (`sog-quantized` / `SOG2`)**：兼容 PlayCanvas SOG、GS4D 与 FreeTimeGS++ PCG（`tools/converters/pack-sog-gsseq-v2.cjs`、`pack-gs4d-gsseq-v2.cjs`、`pack-pcg-gsseq-v2.cjs`、`scripts/pack-sog.ps1`）
- **`.gsseq` v3 (`i3dv-anchor` / `I3A1`)**：WebGL2 GPU MLP 实时推理锚点高斯（`node tools/converters/pack-i3dv-gsseq-v3.cjs`）
- **`.gsseq` v1 (`ply`) & 逐帧 `.ply` 文件夹**：标准小端二进制 3DGS PLY 序列，兼容跳帧编号（`python tools/converters/pack-ply-sequence.py`）
- **`FTC1` (`*.ftc`)**：连续时间轴 4DGS 压缩格式（内置 `id01` 示例）
- **静态 3DGS 物理道具**：`.ply` + 凸包碰撞体，支持头显手势真实抓握与投掷

> **需要把你的新算法高斯接入本平台？**  
> 完整的二进制帧头、字节布局、坐标系/SH 约定与转换器开发模板均已详尽写入 **[AGENTS.md](AGENTS.md)**，直接让你的 AI Agent 阅读即可完成对接。

---

## 仓库内置资产与可选扩展包

为保证公开仓库轻量、快速克隆，Git 仓库内置**开箱即用的最小闭环资产**：
- 默认 4DGS 人物示例：`ar/content/id01/`
- 展示桌与 5 件可抓取静态 3DGS 道具：`ar/content/objects/`
- VR 16K 雪景天空盒：`ar/content/environments/snow-sunrise/`
- `ar/content/stages/` 包含八座舞台。心动竞技场由程序生成，复用星穹棱镜的离线音频与混响。

体积较大的可选扩展资产（如 `menggu-dance`、额外三套 16K 天空盒 `alps-peak` / `sunset-lake` / `milky-ridge`、`human_100k`）不随 Git 分发；获取扩展包后解压到 `ar/content/` 对应目录，`serve.py` 会依据 [ar/content/optional-assets.manifest.json](ar/content/optional-assets.manifest.json) 自动识别并加载。

---

### 重建雪原、草原和敦煌舞台

日常播放直接使用仓库内的 GLB、HDR 和音频。仅重建时需要 Windows 工具目录。构建脚本先找当前工作区的 `dist/stage-tools/`，再找 Git 主工作区的同名目录，也接受 `--tools-dir`。目录内包含 Blender 4.5.3、ffmpeg 9.1、`@gltf-transform/cli`、`@gpu-tex-enc/basis`、`sharp` 和 `lumina-audio` Python 环境，依赖见 [音频工具清单](tools/stages/v2/audio-requirements.txt)。

```powershell
python tools/stages/triptych.py snowfield-sunrise
$env:STUDIO_OUT = 'test-results/triptych/covers'
node tools/stages/covers.cjs snowfield-sunrise
```

另两台将参数改成 `steppe-horizon` 或 `dunhuang-grotto`。首次重建按锁文件校验并缓存 Poly Haven 原料到 `dist/stage-cache/`，之后加 `--offline` 即可断网重建。默认用 OptiX，CPU 模式加 `--device CPU`。烘焙中间产物保留在 `dist/stage-v2/`。

运行 `node tools/tests/test-triptych-visual.cjs` 和 `node tools/tests/test-triptych-xr.cjs` 可分别复查桌面与模拟双眼。两者使用 Playwright、Chrome 和原片 `dist/LatinSolo_Cropped_v2.gsseq`，也支持 `PLAYWRIGHT_MODULE`、`CHROME_EXECUTABLE` 和 `LATIN_GSSEQ` 指定路径。输出在 `test-results/triptych/`。PICO 帧率和佩戴体验需另做[真机验收](docs/benchmark/RUNBOOK.md)。

## 参与协作与 AI Agent 指引

无论你是准备转换新的高斯资产、接入新的空间交互/特效 Demo，还是提交代码改进：

- 请先阅读 **[AGENTS.md](AGENTS.md)**（涵盖完整目录结构、全部高斯二进制封装规范、主页接入流程、测试命令及**严禁提交截图/录屏/大资产的防膨胀红线**）。
- 更多历史架构设计记录见 `docs/`。
