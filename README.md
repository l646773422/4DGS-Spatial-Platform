# 4DGS Spatial Platform

> **项目使命**：让各种 3DGS / 4DGS 实时动态资产摆脱繁琐的原生 App 安装与封闭引擎束缚，通过纯浏览器（WebGL2 + WebXR）即可在头显、手机与桌面端实时呈现、空间交互与舞台演出，成为团队共同探索下一代空间内容与交互体验的开放实验平台。

---

## 核心体验入口

所有功能均从**统一空间主页**进入，互不干扰、清晰导航：

| 模块 | 入口路径 | 适用设备 | 说明 |
|---|---|---|---|
| **统一空间主页** | `/ar/home/` | 全部设备 | 总导航入口，自动检测设备 WebXR 能力，一键进入各项体验 |
| **沉浸式交互示例** | `/ar/xr/` | PICO 等 WebXR 头显 | 经典 4DGS 房间交互：标定房间原位演出、展示桌与可抓取静态 3DGS 道具、响指入场退场、雪景 VR 维度转场、本地 `.gsseq / .ply / .i3dv` 序列直读 |
| **演出编排台** | `/ar/xr/editor/` | PC | 拖动演员和道具，编排特效与配乐，预览 PICO 预算并设置默认首映 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2` | WebXR 头显 / 桌面 | 在大厅选择本机剧目，或观看天宫镜水、星穹棱镜、深渊极光、赛博星轨四套内置演出 |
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

## 在 PC 上编排第一场演出

1. 用启动时打印的本机编辑链接进入「演出编排台」，在剧目下拉框选《水月引》（天宫镜水舞台），点「复制剧目」并改名。通过主页进入的新会话默认只读，仍可预览、导入和导出蓝图。
2. 在「舞台与光影」切换舞台、调整颜色。添加一张展示桌和一件柴犬道具，选中柴犬，按 `W` 拖到桌旁，按 `G` 贴桌。将行为改为「可抓取」，点「试抓」体验抛接。`E` 绕竖轴旋转，`R` 调整演员或道具大小。
3. 把「跟随光柱」的起始锚点设为 `awaken+0.5`，拖动时间轴上的「苏醒」菱形，光柱会始终晚 0.5 秒亮起。按空格播放或暂停。在「配乐与头显交互」里可切换原声、上传不超过 180 秒的音乐或用 Tap Tempo 测拍。
4. 切到「PICO 档」查看预算。展示桌也计入 60,000 点的总预算，单件最多 20,000 点。先「保存草稿」，再点「设为 PICO 默认首映」。在头显刷新星穹剧场，大厅会选中并置顶该剧目，点击入场。
5. 回到 PC，点「蓝图 JSON」导出可编辑的文件。`Ctrl+Z` 撤销，`Ctrl+Y` 重做。若提示磁盘版本已更新，可比较、合并独立修改，或将当前稿另存为副本。

剧目保存在 `local-shows/`，本机音乐和序列保存在 `local-media/`。使用自备演员时，将序列放到 `local-media/sequences/dance-01/actor.gsseq`，在主演员属性中点「刷新本地序列」，待索引完成后再次刷新并选择。拷贝到另一台机器时，需一并带上蓝图引用的媒体。上述本机内容不会进入 Git 或静态发布包。

仅在本机试用可运行 `.\start-lan.ps1 -Loopback -Port 18765 -HttpsPort 18443`。服务重启会更换编辑令牌。需要另一台 PC 协作时，可在可信局域网用 `python serve.py --local-storage --port 8765 --https-port 8443 --cert .tls/server.pem --key .tls/server-key.pem --allow-lan-edit` 启动主服务，将输出的 HTTPS 编辑链接仅交给授权编辑者。

详见[编排与真机验收清单](docs/show-editor/ACCEPTANCE-CHECKLIST.md)及[蓝图编写和协作规则](AGENTS.md#35-showblueprint-v1-演出编排)。

---

## 手动真机测试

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
- 星穹剧场四座三维舞台：`ar/content/stages/`

体积较大的可选扩展资产（如 `menggu-dance`、额外三套 16K 天空盒 `alps-peak` / `sunset-lake` / `milky-ridge`、`human_100k`）不随 Git 分发；获取扩展包后解压到 `ar/content/` 对应目录，`serve.py` 会依据 [ar/content/optional-assets.manifest.json](ar/content/optional-assets.manifest.json) 自动识别并加载。

---

## 参与协作与 AI Agent 指引

无论你是准备转换新的高斯资产、接入新的空间交互/特效 Demo，还是提交代码改进：

- 请先阅读 **[AGENTS.md](AGENTS.md)**（涵盖完整目录结构、全部高斯二进制封装规范、主页接入流程、测试命令及**严禁提交截图/录屏/大资产的防膨胀红线**）。
- 更多历史架构设计记录见 `docs/`。
