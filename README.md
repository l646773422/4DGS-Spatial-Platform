# 4DGS Spatial Platform

> **项目使命**：让各种 3DGS / 4DGS 实时动态资产摆脱繁琐的原生 App 安装与封闭引擎束缚，通过纯浏览器（WebGL2 + WebXR）即可在头显、手机与桌面端实时呈现、空间交互与舞台演出，成为团队共同探索下一代空间内容与交互体验的开放实验平台。

---

## 核心体验入口

所有功能均从**统一空间主页**进入，互不干扰、清晰导航：

| 模块 | 入口路径 | 适用设备 | 说明 |
|---|---|---|---|
| **统一空间主页** | `/ar/home/` | 全部设备 | 总导航入口，自动检测设备 WebXR 能力，一键进入各项体验 |
| **沉浸式交互示例** | `/ar/xr/` | PICO 等 WebXR 头显 | 经典 4DGS 房间交互：标定房间原位演出、展示桌与可抓取静态 3DGS 道具、响指入场退场、雪景 VR 维度转场、本地 `.gsseq / .ply / .i3dv` 序列直读 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2` | WebXR 头显 / 桌面 | 面向下一步新场景、新光影与空间特效的剧场 Demo，内置天宫镜水、星穹棱镜、深渊极光、赛博星轨四座三维舞台，支持头显沉浸体验与桌面影院预览 |
| **普通 AR** | `/ar/?experience=ar` | 手机 / 桌面 | 移动端平面放置 AR 与桌面预览，同样支持本地 `.ftc` / `.gsseq` / `.ply` / `.i3dv` 播放 |

---

## 3 步快速启动

### 前置依赖
- **Python 3.10+**（用于本地 HTTP/HTTPS 服务）
- **Node.js 18+**（可选，仅在使用高斯转换器或运行自动测试时需要）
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
  - 本机桌面预览：`http://127.0.0.1:8765/ar/home/`
  - 局域网 HTTPS（头显 / 手机）：`https://<你的局域网IP>:8443/ar/home/`
  - 如需生成局域网 HTTPS 自签证书，请运行 `.\scripts\setup-https.ps1`（手机/头显首次访问 `http://<IP>:8765/ar/setup/` 安装并信任根证书）。

- **方式 B · PICO 头显 Wi-Fi 快捷入口（443 端口）**：
  ```powershell
  .\Start-PICO-WiFi.cmd
  ```
  启动后在同 Wi-Fi 的 PICO Browser 打开 `https://<你的局域网IP>/`，即自动进入统一主页。

### 第 3 步：打开本地高斯资产直接体验
进入 **沉浸式交互示例**（`/ar/xr/`）或 **普通 AR**（`/ar/`），点击 **「打开本地序列文件 (.gsseq / .ply / .i3dv)」** 或 **「打开本地 3DGS 文件夹」**，即可直接从本机读取并播放，**文件全程留在本地设备，不上传服务器**。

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
