# AGENTS.md — 协作者与 AI Agent 开发规范

> 本文档面向所有参与本项目的开发者及其 AI Agent（Codex / Claude / Antigravity / Cursor 等）。  
> **核心目标**：让任意团队的 AI Agent 在阅读本文件后，能够直接完成各类 3DGS / 4DGS 高斯资产的格式转换与封装、向统一主页接入新演示功能，并严格遵守仓库防膨胀与代码质量红线。

---

## 1. 项目概览与运行架构

这是一个**纯前端 WebGL2 + WebXR（零原生 App 依赖）的实时 3DGS / 4DGS 空间渲染、交互与舞台演出平台**，同时支持 PICO 等 WebXR 头显、手机端 AR 和桌面浏览器，**完全支持局域网 / 离线运行（禁止依赖外部 CDN）**。

### 五个核心页面入口

所有页面位于 `ar/` 下，使用相对路径组织，可在 `/ar/`、`/4dgs/` 或独立静态站点根目录运行：

| 入口名称 | 路径 | 职责说明 |
|---|---|---|
| **统一主页** | `/ar/home/`（[ar/home/index.html](ar/home/index.html)） | **全站统一总入口**。顶部导航栏 + 卡片矩阵导航至各核心功能，未来所有新功能与 Demo 均在此注册入口。 |
| **沉浸式交互示例** | `/ar/xr/`（[ar/xr/index.html](ar/xr/index.html)） | 经典 WebXR 房间摆放与交互场景（原 4DGS / 数字资产场景）：支持标定房间原位演出、展示桌与可抓取静态 3DGS 道具、响指入场/退场、VR 雪景转场、虚拟手、以及**本地 `.gsseq / .ply / .i3dv` 序列直读**。 |
| **演出编排台** | `/ar/xr/editor/`（[ar/xr/editor/index.html](ar/xr/editor/index.html)） | PC 上编排舞台、演员、道具、特效与音乐，通过序章、动作、曲线、三段音轨和动态舞美编排演出，预览 PICO 光效与预算，保存剧目并设置默认首映。 |
| **星穹剧场** | `/ar/xr/premiere.html?profile=v2`（[ar/xr/premiere.html](ar/xr/premiere.html)） | 从剧目库读取默认首映，支持 WebXR 观演与桌面影院。静态站点提供五套内置剧目。 |
| **普通 AR（手机端）** | `/ar/?experience=ar`（[ar/index.html](ar/index.html)） | 面向手机端浏览器的 Ground AR 与桌面预览，同样支持本地 `.ftc` 与 `.gsseq / .ply / .i3dv` 序列加载。 |

辅助诊断入口：`/ar/xr-check/`（头显 WebXR 能力诊断）、`/ar/xr/player.html`（播放诊断）、`/ar/bench/`（渲染核性能基准）。

---

## 2. 仓库目录地图

```text
.
├── README.md                    # 面向人类的项目使命与快速上手文档
├── AGENTS.md                    # 本文件：AI Agent 与协作者完整技术规范
├── serve.py                     # 主 HTTP/HTTPS 局域网服务（自动合并本地可选资产包）
├── show_store.py               # 双服务端共享剧目库、目录合并与编辑鉴权
├── show_blueprint.py           # ShowBlueprint v1 / v2 校验及内置剧目派生
├── show_media.py / show_http.py # 本地媒体索引、原子写入与 HTTP 分段读取
├── show_image.py               # 规范化 PNG 校验、尺寸限制与图片引用
├── local-shows/ / local-media/ # 每个工作区独立的剧目库与素材库，不入 Git
├── ftc_uploads.py               # FTC1 校验与标定模块
├── upload_storage.py            # 本地/COS 存储抽象（上传接口默认关闭）
├── start-lan.ps1 / stop-lan.ps1 # Windows 一键启停 8765(HTTP) + 8443(HTTPS) 局域网服务
├── Start-PICO-WiFi.cmd          # PICO 头显 Wi-Fi 直连服务（443 端口，默认跳转 /ar/home/）
├── 4D-Editing-Results.html      # 独立离线单文件 FTC 播放器
├── ar/                          # Web 前端核心应用（静态可重定位站点）
│   ├── home/                    # 统一主页面（导航栏 + 功能入口卡片）
│   ├── xr/                      # WebXR 应用层
│   │   ├── index.html           # 沉浸式交互示例（经典房间交互）
│   │   ├── premiere.html        # 星穹剧场（新场景/特效 Demo）
│   │   ├── editor/             # PC 端可视化演出编排台
│   │   ├── show-blueprint.js   # 校验、编译、时间求值、预算及增量更新分级
│   │   ├── show-timing.js      # 长序与主场时间换算、音轨选择
│   │   ├── show-motion.js      # 关键帧与素材动作求值
│   │   ├── objects/             # 沉浸式交互场景控制器、手势、物理、特效与 stage/ 舞台组件
│   │   └── premiere/            # 星穹剧场独立运行时、运镜、音频、交互
│   ├── spatial/                 # WebXR 会话宿主（webxr-host.js）、数学与状态隔离
│   ├── content/                 # 内置最小闭环资产（id01、5 件桌面道具、雪景天空盒、5 座舞台）
│   │   └── optional-assets.manifest.json  # 可选本地扩展资产清单（不入 Git，存在即自动加载）
│   ├── gaussian-renderer.js     # 核心 WebGL2 3DGS/4DGS 渲染器（支持 FTC / PLY / SOG2 / 4DV1 / Anchor）
│   ├── ply-sequence-source.js   # 本地 .gsseq / .ply / .i3dv 序列嗅探与校验
│   ├── ply-sequence-worker.js   # PLY / SOG2 / 4DV1 解码与 4096 桶深度排序 Worker
│   ├── anchor-sequence-worker.js# i3DV Anchor (I3V1/I3A1) 解码与排序 Worker
│   └── vendor/                  # 本地打包第三方运行时（Three.js、Rapier、MediaPipe Hand）
├── src/                         # FTC1 离线解压与排序源码（需经 build-ar-core.py 同步至 ar/generated/）
├── scripts/                     # 运维、证书、ADB 与辅助启动脚本
├── tools/
│   ├── shows/                  # validate-show.cjs 蓝图与锁定项检查
│   ├── converters/              # 各类上游高斯格式 → .gsseq / 标定 转换器（重点！）
│   ├── build/                   # 核心构建、静态发布打包与资源准备脚本
│   ├── bench/                   # 跨平台内核基准测试与设备观测脚本
│   ├── tests/                   # 单元测试与 Playwright UI 回归测试
│   └── stages/                  # 星穹剧场舞台构建、Wi-Fi 服务与专项测试
└── docs/                        # 架构决策记录（ADR）、调研与文字版验收记录
```

---

## 3. 高斯资产封装规范（面向产出高斯的 AI Agent 必读）

> **给其他小伙伴的 Agent 的第一建议**：  
> 如果你的任务是把上游训练产出的 3DGS / 4DGS 放到本平台中展示，**首选封装为 `.gsseq` 单文件容器**，直接在「沉浸式交互示例（`/ar/xr/`）」或「普通 AR（`/ar/`）」点击 **「打开本地序列文件 (.gsseq / .ply / .i3dv)」** 即可本机零上传秒播！

### 3.1 格式选型速查表

| 上游产出类型 | 推荐目标格式 | 现有转换脚本 | 说明 |
|---|---|---|---|
| 逐帧标准 3DGS `.ply` | `.gsseq` **v1** (`ply`) 或直接选文件夹 | `python tools/converters/pack-ply-sequence.py` | 无损，体积较大；支持跳帧编号 |
| PlayCanvas `.sog` (v2/v3) 序列 | `.gsseq` **v2** (`sog-quantized`, `SOG2`) | `node tools/converters/pack-sog-gsseq-v2.cjs` 或 `scripts\pack-sog.ps1` | 紧凑量化，支持 SH0~SH3，绕过运行时 WebP 解码 |
| FreeTimeGS++ `PCG1 + NPZ` | `.gsseq` **v2** (`sog-quantized`, `SOG2`) | `node tools/converters/pack-pcg-gsseq-v2.cjs` | 纯 Node.js，支持每帧可见性掩码 |
| GS4D (`LatinSolo-Person4D` `.gs4d`) | `.gsseq` **v4** (`chunk-4dv`, `4DV1`)（首选）或 **v2** (`SOG2`) | `node tools/converters/pack-gs4d-gsseq-v4.cjs` / `pack-gs4d-gsseq-v2.cjs` | v4 采用 256 点 Morton 分块量化，SH0~SH3 无聚类损失 |
| 任意自定义逐帧高斯基元（新算法） | `.gsseq` **v4** (`4DV1`) 或 **v1** (`ply`) | 参考 `tools/converters/pack-gs4d-gsseq-v4.cjs` | **新算法最推荐先导出标准小端二进制 `.ply` 走 v1 验证，再按 v4 规范量化压缩** |
| i3DV Anchor (`.i3dv`, `I3V1`) | `.gsseq` **v3** (`i3dv-anchor`, `I3A1`) | `node tools/converters/pack-i3dv-gsseq-v3.cjs` | WebGL2 GPU MLP 实时推理渲染 |
| 连续时间轴 4DGS（速度 + 高斯时间脉冲） | `FTC1` (`*.ftc`, `ftc1-chunk-gzip`) + `config.json` | 见 `ar/content/id01/config.json` & `tools/converters/calibrate-ar-asset.cjs` | 适用于内置内容库与独立离线播放器 |
| 静态可抓取 3DGS 道具 | `.ply` + `.obj` + `physics.obj` + `collider.json` | `python tools/converters/calibrate-mobile-objects.py` | 挂入 `ar/content/objects/catalog.json` |

---

### 3.2 通用 `.gsseq` 容器二进制协议

实现源码：[ar/ply-sequence-source.js](ar/ply-sequence-source.js)

所有 `.gsseq`（v1 / v2 / v3 / v4）共享同一个随机访问单文件容器结构（**Little-Endian 小端序**）：

```text
Offset 0..3   : Magic = "GSEQ" (uint32 LE = 0x51455347)
Offset 4..7   : headerLen (uint32 LE, 4 <= headerLen <= 16 MiB)
Offset 8..8+L : UTF-8 JSON Header（建议用空格 padding 到 8 字节对齐，便于 TypedArray 零拷贝读取）
Offset 8+L..  : 连续排列的各帧载荷（每帧起始偏移建议 8 字节对齐）
```

**JSON Header 必备字段**：
```json
{
  "version": 4,
  "codec": "chunk-4dv",
  "compression": "none",
  "name": "my-sequence",
  "fps": 25,
  "frames": [
    { "sourceFrame": 0, "offset": 1024, "byteLength": 524288, "points": 32000 }
  ]
}
```
- **允许的 `(version, codec)` 组合**（严格校验）：
  - `(1, "ply")`
  - `(2, "sog-quantized")`
  - `(3, "i3dv-anchor")`（帧项可附带 `"anchors": N`，头部可选 `"maxSlots": 10`）
  - `(4, "chunk-4dv")`
- `compression` 必须为 `"none"`（或省略，默认为 `"none"`）。
- 每帧的 `offset >= 8 + headerLen`、`byteLength > 32` 且 `offset + byteLength <= fileSize`。
- **可选精确标定字段 `actorCalibration`**：若提供，须满足 [ar/content.js](ar/content.js) 中的 `validateActorConfig` + `actorContract`（含 `digestScope: "payload"`、正交右手基底 `sourceRight/sourceUp/sourceFront`、`pivot`、`referenceHeight`、`bounds`、`groundingTime`、`footContacts`）。省略时播放器会自动对首帧采样估算脚底与朝向。

---

### 3.3 各版本帧载荷（Frame Payload）二进制细则

#### A. `.gsseq` v1 (`codec: "ply"`) 与独立 `.ply` 文件夹
实现源码：[ar/ply-sequence-worker.js](ar/ply-sequence-worker.js) (`parsePlyHeader`)
- 仅支持 `format binary_little_endian 1.0`。
- 必须包含顶点属性：
  - 位置：`x`, `y`, `z`
  - 四元数：`rot_0`, `rot_1`, `rot_2`, `rot_3`（顺序为 **`[w, x, y, z]`**，渲染前自动归一化）
  - 对数尺度：`scale_0`, `scale_1`, `scale_2`（运行时取 `exp(scale)`）
  - 球谐直流：`f_dc_0`, `f_dc_1`, `f_dc_2`（颜色 `rgb = clamp(0.5 + 0.28209479177387814 * f_dc, 0, 1)`）
  - 不透明度：`opacity`（logit 空间，运行时取 `sigmoid(opacity) = 1 / (1 + exp(-opacity))`）
- 可选高阶球谐：`f_rest_0` .. `f_rest_{N-1}`，支持的数量严格为 **`0`（SH0）/ `9`（SH1）/ `24`（SH2）/ `45`（SH3）**，按通道分组排列（先 R 的全部系数，再 G，再 B）。
- 若 PLY 使用了 Mip-Splatting 抗锯齿，请在头部添加注释行：`comment antialiased`（或 `comment antialiased 1`）。
- 若直接拖入文件夹，文件名中的帧号按正则 `frame[_-]?(\d+)` 或末尾数字自然排序，**天然兼容跳帧编号**。

#### B. `.gsseq` v2 (`codec: "sog-quantized"`, Payload Magic `SOG2`)
实现源码：[ar/ply-sequence-worker.js](ar/ply-sequence-worker.js) (`parseSogQuantizedFrame`)、参考打包器：[tools/converters/pack-gs4d-gsseq-v2.cjs](tools/converters/pack-gs4d-gsseq-v2.cjs)
- **48 字节帧头**（Little-Endian）：
  - `0..3`: Magic `"SOG2"` (`0x32474F53`)
  - `4..7`: `count` (`uint32`, 高斯点数 > 0)
  - `8..11`: `shNCount` (`uint32`, 高阶球谐码本条数；SH0 时为 0)
  - `12`: `shBands` (`uint8`: `0`→0系数, `1`→3, `2`→8, `3`→15)
  - `13`: `quatEncoding` (`uint8`: `0` 或 `1`，参见 shader 中 smallest-three 编码约定)
  - `14`: `flags` (`uint8`: bit1 `0x02` 表示 `antialiased`)
  - `15`: reserved (`0`)
  - `16..27`: `meansMin[3]` (`float32[3]`，对数压缩域最小值)
  - `28..39`: `meansMax[3]` (`float32[3]`，对数压缩域最大值)
  - `40..47`: reserved (`0`)
- **4096 字节全局 LUT** (`float32[1024]`, 即 256×4)：索引 `i*4 + {0: scale, 1: sh0, 2: shN, 3: alpha}`。
- **逐点数据**（共 `count * 20` 字节）：
  - `meansLabel`: `uint16[count * 4]`（前 3 通道为 XYZ 16-bit 量化值，解码：`v = min + q/65535 * (max-min)`，`pos = v >= 0 ? exp(v)-1 : 1-exp(-v)`；第 4 通道为 `shN` 码本索引）
  - `quatMeta`: `uint8[count * 4]`
  - `scale`: `uint8[count * 4]`（查 LUT 通道 0）
  - `sh0`: `uint8[count * 4]`（RGB 查 LUT 通道 1，A 查 LUT 通道 3）
- **高阶球谐码本**（仅 `shBands > 0`）：`uint8[shNCount * ceil(shCoeffs * 3 / 4) * 4]`。

#### C. `.gsseq` v3 (`codec: "i3dv-anchor"`, Payload Magic `I3A1`)
实现源码：[ar/anchor-sequence-worker.js](ar/anchor-sequence-worker.js)、参考打包器：[tools/converters/pack-i3dv-gsseq-v3.cjs](tools/converters/pack-i3dv-gsseq-v3.cjs)
- 输入源为单帧 `.i3dv`（Magic `I3V1`），打包后每帧为 `I3A1`（Magic `0x31413349`，32B 帧头 + FP32 Anchor 坐标 + FP16 50 维特征与尺度纹理 + Uint8 crop 权重与尺度倍率 + 16×340 RGBA32F GPU MLP 权重纹理）。
- 浏览器端通过 WebGL2 实时执行 MLP 推理与逐子高斯精确排序。

#### D. `.gsseq` v4 (`codec: "chunk-4dv"`, Payload Magic `4DV1`) — **推荐用于高质量 SH0~SH3 动态序列**
实现源码：[ar/ply-sequence-worker.js](ar/ply-sequence-worker.js) (`parseChunk4dvFrame`)、参考打包器：[tools/converters/pack-gs4d-gsseq-v4.cjs](tools/converters/pack-gs4d-gsseq-v4.cjs)
- 点按 **Morton 空间顺序** 排列，每 **256 点** 分为 1 个 Chunk（`chunkCount = ceil(count / 256)`）。
- **32 字节帧头**（Little-Endian）：
  - `0..3`: Magic `"4DV1"` (`0x31564434`)
  - `4..7`: `count` (`uint32`)
  - `8..11`: `chunkCount` (`uint32`, 必须等于 `ceil(count / 256)`)
  - `12`: `shBands` (`uint8`: `0 | 1 | 2 | 3`)
  - `13`: `flags` (`uint8`, bit1 `0x02` = `antialiased`)
  - `14`: `chunkFloats` (`uint8`, 必须为 `20`)
  - `15..31`: reserved (`0`)
- **Chunk 参数表** (`float32[chunkCount * 20]`, 每 Chunk 5 个 RGBA32F texel)：
  - `[0..5]`: `posMin[3]`, `posMax[3]`
  - `[6..11]`: `scaleMin[3]`, `scaleMax[3]`（log 空间）
  - `[12..17]`: `colorMin[3]`, `colorMax[3]`（RGB `[0, 1]` 空间）
  - `[18..19]`: `shMin`, `shMax`（高阶 SH 标量范围）
- **逐点打包数据** (`uint32[count * 4]`, 16 字节/点)：
  - Word 0 (Position): `11-bit X | 10-bit Y << 11 | 11-bit Z << 21`（chunk 内线性反量化）
  - Word 1 (Rotation): `2-bit largestIdx | 10-bit a | 10-bit b | 10-bit c`（smallest-three，映射到 `[-1/√2, 1/√2]`）
  - Word 2 (Log-Scale): `11-bit Sx | 10-bit Sy << 11 | 11-bit Sz << 21`（chunk 内线性反量化后取 `exp`）
  - Word 3 (Color & Alpha): `8-bit R | 8-bit G << 8 | 8-bit B << 16 | 8-bit Alpha << 24`（RGB chunk 内线性反量化，Alpha 全局 `[0, 1]`）
- **逐点高阶 SH**（仅 `shBands > 0`）：`uint8[count * shCoeffs * 3]`，每通道按所在 chunk 的 `[shMin, shMax]` 反量化。

#### E. `FTC1` (`*.ftc`, `ftc1-chunk-gzip`) 与 `config.json`
实现源码：[src/ftc-calibration.js](src/ftc-calibration.js)、[ar/content.js](ar/content.js)
- 用于连续时间轴 4DGS（支持速度场 `velocity_model`、时间中心 `times`、持续时间 `durations`、边缘门控 `marginal_gates`、256 点分块量化 + gzip）。
- 内置目录位于 `ar/content/<id>/`，包含 `model.ftc` 与 `config.json`（含 `asset`, `sha256`, `referenceHeight`, `pivot`, 正交右手基底 `sourceRight/sourceUp/sourceFront`）。
- 标定工具：`node tools/converters/calibrate-ar-asset.cjs <model.ftc> <config.json>`。

#### F. 静态可抓取 3DGS 道具（`ar/content/objects/<id>/`）
实现源码：[ar/objects/assets.js](ar/objects/assets.js)、打包工具：[tools/converters/calibrate-mobile-objects.py](tools/converters/calibrate-mobile-objects.py)
- 必备四件套：`<name>.ply`（静态高斯）、`<name>.obj`（原网格）、`physics.obj`（碰撞网格）、`collider.json`（质量、质心 `com`、惯量 `inertia`、凸包 `hulls`），注册到 `ar/content/objects/catalog.json`（含 SHA-256 校验）。

### 3.4 坐标系、尺度与渲染注意事项
- **世界坐标系**：右手系，**Y 轴向上（Y-up），单位为米（m）**，人物默认参考身高 `1.6 m`。
- **自动朝向校准**：当 `.gsseq` 未携带 `actorCalibration` 时，Worker 自动按可见点分位数检测是否 Y-down（如 COLMAP/OpenCV 相机系）并翻转至 Y-up，同时以脚底 0.5% 分位点作 `pivot`。如果你的算法是 Z-up（如 Blender 导出），建议在转换器中直接旋正到 Y-up 或写入精确的 `actorCalibration`。
- **透明裁剪阈值**：Worker 跳过 `alpha < 1/255` 的不可见点以节省排序与绘制开销。
- **PICO 头显帧率预算**：建议单帧可见高斯数控制在 **3 万 ~ 15 万点**以内（优先使用 `.gsseq` v4 或 v2 以减少带宽和显存占用）。

### 3.5 ShowBlueprint v2 演出编排

创建新剧目时，先从编排台「复制剧目」或 `GET /api/shows/<id>` 取得完整蓝图。在副本上改编，保留未涉及的字段。结构以 [JSON Schema 2020-12](ar/xr/show-blueprint.schema.json) 为准，跨字段规则见 [编译与求值器](ar/xr/show-blueprint.js) 和 [服务端校验器](show_blueprint.py)。[设计方案](docs/show-editor/DESIGN.md) 记录基础架构。当前操作和验收步骤见[演出升级清单](docs/show-editor/SHOW-UPGRADE-ACCEPTANCE.md)。

内置剧目派生为 v2。旧 v1 剧目仍可直接打开，缺少曲线、动作标记、长序或舞美字段时保持兼容行为。编排台首次改动新增字段时升级到 v2。修改 `ar/xr/show-blueprint.schema.json` 或 `ar/xr/show-defaults.json` 后运行 `node tools/shows/sync-blueprint.cjs`，同步生成 `ar/xr/show-blueprint-data.js`。浏览器 ES 模块使用相对路径导入这份 JS，禁止使用 JSON import attributes，以兼容旧版 PICO Chromium。

#### 存储与素材

| 位置 | 写入与读取规则 |
|---|---|
| `ar/content/stages/<stageId>/show.json` | 五座舞台的内置剧目均由此派生。**禁止为编排修改舞台的 `show.json` 和 `manifest.json`**。以舞台 ID 保存只会创建外置覆盖稿。「恢复默认」删除覆盖稿。 |
| `local-shows/items/<id>.json` | 每个文件保存一个 UTF-8 蓝图，最多 256 KiB。`schemaVersion` 为 1 或 2，`id` 须与文件名一致。`local-shows/_index.json` 保存 `defaultShowId` 和 `updatedAt`。 |
| `local-media/audio/<id>/` | 编排台在 PC 端重采样后上传 `track.pcm` 与元数据，服务端校验字节数和 SHA-256，生成 `track.json`。PCM 为 48 kHz 双声道小端 int16，最长 180 秒。 |
| `local-media/images/<id>/` | 在 PC 选 PNG、JPEG 或 WebP。编排台自动缩小至最长边 ≤ 1024 px，保留透明通道。服务端校验 PNG、尺寸、字节数与 SHA-256，保存 `image.png` 和 `image.json`。单图上限 2 MiB。 |
| `local-media/sequences/<id>/` | 把完整文件命名为 `actor.gsseq`。主服务后台索引，生成含 `version`、`codec`、`bytes` 和 `sha256` 的 `manifest.json`。在「主演员」点「刷新本地序列」查看。v1–v4 走 `RangeFile`，远程 v5 走 `RemoteSequence`。 |

剧目与本机媒体 ID 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`。禁止使用 `index`、`default`、`presets`、`new`、`builtin`、`con`、`prn`、`aux`、`nul`、`com1` 至 `com9` 及 `lpt1` 至 `lpt9`。演员、道具等元素 ID 在同一剧目内须唯一且保持稳定。实验字段用 `x-` 前缀。

两个外置目录都位于仓库根目录，已被 Git 忽略。主服务与 443 只读服务应从**同一工作区**启动。两者都用 `GET /api/local-media` 列出已索引的媒体，通过 `/ar/content/local-media/` 按需读取，使用强 ETag 和 `Range`。本地剧目、音轨、图片和序列均不随静态包发布。导出蓝图只含媒体引用，异机播放须另行同步所引用的素材。

图片上传走主服务 `POST /api/local-media/images`，沿用下方同源与 Bearer 校验。请求正文是 `image/png`，`X-Image-Meta` 为 `encodeURIComponent(JSON.stringify({width,height,bytes,originalName,sha256}))`。引用服务端返回的 ID。两端均可读取 `/ar/content/local-media/images/<id>/image.png`，支持 `/4dgs/` 前缀。443 服务只读。引用缺失时应补齐素材后再保存。

#### 编排规则

- `stage.mode` 固定为 `vr`。`stage.id` 只能选 `celestial-pavilion`、`prism-nova`、`abyssal-aurora`、`cyber-observatory`、`neon-arena`。`cast` 恰有一位主演员，`source` 选 `{"kind":"catalog","assetId":"id01"}` 或 `{"kind":"local-media","mediaId":"dance-01"}`。
- `StageRoot` 原点在舞台地面中心，右手系，+Y 向上，+Z 朝观众，长度用米，`yaw` 用弧度。`cast[0].position` 表示表演包络中心。`actorWorldTransform()` 读取素材标定与 `performanceCenter`，避让宽度取 `travelWidth`。不要再次补偿 `id01` 的横移。
- 展示桌固定比例。桌面道具只写 `tableId` 与桌面局部 `slot: {x, z, yaw}`，禁止同时写 `position` 或 `yaw`。落地道具写 `tableId: null` 及舞台局部 `position`、`yaw`。`decor` 在 PICO 档静止，`grabbable` 参与碰撞，单次只能持有一件。
- 主场谱面由 `timeline.duration` 控制，范围为 5–180 秒，`bpm` 为 40–220，`clipPeriod` 大于 0。从 0 秒、`awakenAtSec`、`petalAtSec`、`freezeAtSec`、`releaseAtSec`、`dissolveAtSec` 到结束，相邻节点至少相隔 0.2 秒。演出首拍由苏醒节点推导。音频 `offsetSec` 为负时留静音前奏，`fit` 支持 `trim`、`loop`、`pad`。
- 特效和分幕的 `start/end`、桌子、道具与舞美的 `appear/dissolve` 接受绝对秒数或相对锚点。可用 `start`、`awaken`、`petal`、`freeze`、`release`、`dissolve`、`end` 及带符号的秒数偏移，如 `"awaken+0.5"`、`"end-1"`。编译时钳制到演出区间，结束须晚于开始。保留相对表达式，拖动主节点时才能联动。
- 每类特效最多一个。`motif` 可选 `default`、`prism`、`tide` 或 `orbit`。禁用 `star-core` 和 `floating-emblem` 会分别停用点火与摘取目标。用 `compileCueSheet()` 和 `evaluateBlueprintAtTime()` 共用同一套时间与交互逻辑。
- `entryMode` 默认 `statue-awaken`。其余三种为 `blackout-drop`、`spotlight-reveal`、`wormhole-arrive`。默认短场星核 3.45 秒关闭交互，视觉飞行最晚 4.50 秒着陆。关闭星核、切换到其他入场方式或启用长序时，不保留星核命中目标。
- `opening.enabled` 默认关闭。开启时 14 秒序章替换 0 到 `awakenAtSec` 的开场，播放总长为 `timeline.duration + 14 - timeline.awakenAtSec`。默认 28 秒变为 36 秒，首拍 14 秒，定格 24 秒，释放 26 秒。蓝图仍存主场秒数。用 `presentationLine()`、`presentationTime()`、`mainTime()` 换算，勿手动平移关键帧、动作或音轨。
- `opening` 可填 `title`、`subtitle`、透明 `logo` 和最多两页 `pages[{title,body,image}]`。艺人信息用 `artist.{name,portrait,signature,tags,radar}`，图片字段只填 ID。最多五个标签。雷达值依节奏、力度、柔韧、表现、空间排列，五项范围均为 0–100。仅填写有授权的素材和资料，缺图用剪影，无签名或评分时留空。签面与艺人卡不得展示技术指标或资产 ID。
- `curves.particleDensity` 和 `curves.lightIntensity` 各最多 128 个关键帧。每帧写 `id`、`at`、`value`、`interpolation`。时间可用相对锚点，同轨求值后相距小于 0.000001 秒会被拒绝。倍率范围 0–2，1 沿用原值。当前帧决定到下一帧的 `linear`、`smooth` 或 `step` 插值。时间轴默认按首拍前后每 `15 / bpm` 秒吸附，按住 Alt 临时关闭。
- `actionCues` 最多 96 条。每条写 `id`、`sourceId`、`sourceSha256`、`actorClipTime`、`duration`、`kind`、`side` 和 `take`。素材用 `catalog:id01` 或 `local-media:<id>` 与实际 SHA-256 绑定。动作选 `lift/sleeve/low/open`，侧向选 `left/right/both`，段落选 `first/second/both`。素材时间随主演片长和重播速率映射。换素材或版本时旧动作停用，核对姿态后再绑定。
- `audio.mainTrack` 优先于旧 `audio.source`，主曲可选舞台原声、本地音轨或静音。可选 `audio.introTrack`、`audio.transitionCue` 接受 `{"kind":"local-media","mediaId":"track-id"}` 或 `{"kind":"none"}`。留空时长序用合成前奏和空间风铃。普通短场沿用原曲，暗场骤亮有 1.85 秒过渡。三段共用同一时钟和最多两个 8 秒浮点窗口，计入保留的原声缓冲与音效后 PCM 总峰值 ≤ 24 MiB。
- `widgets` 最多 24 件，可选 `scoreboard`、`halo-ring`、`basketball-hoop`、`balloon-cluster`、`crystal-shards`、`top-light-rig`。写 `id/type/position/yaw/scale/color/appear/dissolve`，按需设 `intensity`、`speed` 和计分牌 `countdown`。同类实例批绘，每台每眼额外 ≤ 8 次绘制且 ≤ 15,000 个三角面，静态高斯点消耗为 0。心动竞技场用程序化舞台，音频和混响引用星穹棱镜已登记的离线资源，勿复制音频。
- PICO 上展示桌和道具按**实例**计点，总计 ≤ 60,000，单件 ≤ 20,000，桌面上限为 300,000。每眼最多两次额外绘制，双眼每帧共用至多一次道具排序。主曲及窗口预算为 18 MiB。`picoVerdict` 为 `block` 时禁止设为默认首映。

#### 人与 AI 协作

1. 保存原版作对照。尊重 `by` 和 `notes`。对 `cast`、`tables`、`props`、`widgets`、`effects`、`timeline.acts`、`actionCues` 和两条关键帧曲线中 `locked: true` 的元素，AI 不得改值、改 ID、删除或自行解锁。同步保留相关父级位置和时间锚点的意图，避免间接改变人工摆位。
2. 在仓库根目录用支持 JSON 模块导入的 Node.js 运行以下检查。第二条命令按 ID 比较已锁定项。出错时按 JSON Pointer 修正，检查输出的 `budget`。结构错误、锁定项回归或 PICO 阻断均返回非零退出码。

```powershell
node tools/shows/validate-show.cjs .\draft.json
node tools/shows/validate-show.cjs .\draft.json --against .\previous.json
```

3. 导入编排台预览或通过主服务保存。写入需要同源请求及 `Authorization: Bearer <token>`。新建用 `PUT /api/shows/<id>`、`If-None-Match: *`、`revision: 0`。更新用同一路径和最新 GET 的 `If-Match` 强 ETag，保留读到的 `revision`，由服务端递增。删除也要 `If-Match`。遇到 `412` 先取新版本、比较并合并，禁止无条件覆盖。设默认用 `PUT /api/show-default`，正文 `{"id":"dance-01"}` 并带已保存剧目的 ETag。
4. `.\start-lan.ps1` 在控制台显示含 `#token=` 的本机链接。`test-results/editor-session.json` 也包含该凭据，请勿提交、贴入日志或分享给观众。`serve.py --allow-lan-edit` 会额外打印授权链接，仍需令牌。`adb reverse` 回环访问同样需要凭据。Wi-Fi 443 不接受剧目或媒体写入。静态站点可预览五套派生剧目并导入、导出 JSON。

---

## 4. 向统一主页与场景接入新功能

未来新增的独立实验场景、新特效 Demo 或工具，请按以下规范接入，**不要再往 `ar/xr/index.html`（沉浸式交互示例）里堆砌杂项控件**：

1. **独立子目录**：在 `ar/xr/<feature>/` 或 `ar/<feature>/` 下放置你的独立 HTML/JS/CSS，全部采用相对路径，**禁止外链 CDN 字体或脚本**。
2. **注册到统一主页**：在 [ar/home/index.html](ar/home/index.html) 的：
   - 顶部 `<nav class="main-nav">` 添加导航链接（或精简归类）；
   - `<section class="portal-grid">` 新增一张标准 `.portal-card` 卡片（写清定位、核心能力标签与入口按钮）。
3. **提供返回主页按钮**：新页面顶部导航栏必须包含返回统一主页的链接（如 `<a href="../home/">← 主页</a>`）。
4. **验证静态打包兼容**：所有新增 JS 的 `import` 必须为相对路径（`./` 或 `../`），确保 `python tools/tests/test-package-ar.py` 通过。

---

## 5. Git 仓库防膨胀与提交红线（严格执行！）

本项目曾因在文档中提交大量验收 PNG/JPG/MP4 导致 `.git` 膨胀到近 1 GB。**所有协作者和 AI Agent 必须严守以下红线**：

1. **严禁向 Git 提交任何测试截图、录屏、大音频或压缩包**：
   - `docs/**/evidence/**` 下**绝对禁止**提交 `.png` / `.jpg` / `.jpeg` / `.webp` / `.mp4` / `.mov` / `.wav` / `.mp3` / `.gz`（已在 `.gitignore` 中拦截）。
   - 验收与回归证据只保留轻量的 `.md` 文字总结或小体积 `.json` 指标（单文件应 `< 200 KB`）；视觉截图与录屏统一输出到已忽略的 `test-results/` 目录。
2. **严禁向 Git 提交原始训练产出与大型高斯资产**：
   - `.gsseq` / `.gseq` / `.gs4d` / `.sog` 以及新增的几十 MB 级 `.ply` / `.ftc` / 16K 天空盒 **不得提交入库**。
   - 公开仓库仅保留最小闭环资产（`id01`、5 件轻量桌面道具、`snow-sunrise` 雪景天空盒、`stages` 舞台资源）。
   - 若有团队共享的大型扩展素材（如 `menggu-dance`、额外天空盒、`human_100k`），请通过网盘 / COS / Release 资产包分发，并在 [ar/content/optional-assets.manifest.json](ar/content/optional-assets.manifest.json) 登记；放入本地 `ar/content/` 后 `serve.py` 会自动发现，无需修改已追踪的 `catalog.json`。
3. **严禁引入指向本机绝对路径的 Git Submodule 或脚本硬编码**：
   - 禁止在 `.gitmodules` 或源码中写死 `D:\...` / `/Users/...` 路径（可作为环境变量兜底的除外，不得阻塞他机运行）。
4. **单文件体积警戒线**：提交前检查 `git status` 和暂存文件大小，任何新增文件超过 **2 MiB** 前必须先确认是否真的属于必要运行时代码/核心资产。

---

## 6. 本地开发与提交前必跑验证清单

### 性能优化必须通过目标真机 Bench

- **PICO 沉浸式交互示例默认使用「清晰 · 100%」。后续渲染性能优化以此档为验收目标。** 基线和候选均须在真机上保持 XR 图层与人物绘制比例为 1，核对模型画质、刷新率和实际帧缓冲尺寸。用 `node tools/bench/bench-xr.cjs <标签前缀> --require-clear` 检查报告，转头验收加 `--require-turns`。稳帧、原生等档位可单独对照，不能替代清晰档或用降采样计入收益。
- 新增性能优化必须保留可复现的独立对照方式，优先接入 `ar/bench/features.js` 和 `ar/bench/experiments.js`。验收前保留原生产默认值。性能证据必须来自受影响的目标真机，头显以 PICO 为准。桌面 GPU、模拟 XR、录屏、单次采样和肉眼观感只供诊断。
- 同一真机、同一素材、同一画质与轨迹，预先选定主指标，关闭和开启交错至少五对。核对逐帧数据、实际开关、工作量、长帧、显存、画质与 GL 错误。内核对照运行 `node tools/bench/bench-device.cjs <批次> --require-win`。缺测、未收敛、证据不足或有回退均不得按性能收益接收。
- 涉及 WebXR 交付、合成、分辨率或交互的改动还须在对应真机沉浸模式中配对复测。转头撕裂、双眼观感等须由佩戴者验证，应用回调和录屏无法替代。真机不可用时标记「待真机验收」，保留现有默认值。
- 按 [性能验收手册](docs/benchmark/RUNBOOK.md) 归档提交或工作树版本、配置、真机、批次、报告路径、指标与未通过项。原始数据只放 `test-results/bench/`。

**星穹剧场单独验收。** 头显首映默认 Direct、请求图层比例 0.85，轻量重试 0.60。`&xrQuality=clear` 单测图层和演员均为 1。`&reflection=auto` 只用于验证稳态有 GPU 余量时的 256×256 倒影。保留 `AdaptiveQuality`。退出后下载本场实测，按准备、序章、开场、苏醒、定格与释放、尾声检查 `segments`，保留 `full` 和 `steady`。72 Hz 和 90 Hz 稳态 P95 分别不得超过 13.89 ms 和 11.11 ms。

### 启动服务
```powershell
# 1. 启动主局域网 HTTP(8765) + HTTPS(8443) 服务
.\start-lan.ps1
# 统一主页地址：https://<本机LAN-IP>:8443/ar/home/

# 2. PICO 头显 Wi-Fi 直连（443 端口，打开 https://<本机LAN-IP>/ 自动进入主页）
.\Start-PICO-WiFi.cmd
```

### 提交前必跑回归测试
修改后端路由、内容目录、打包工具或核心解码器后，至少运行以下命令确认全绿：

```powershell
python tools/tests/test-serve.py
python tools/stages/v2/test-entries.py
python tools/tests/test-package-ar.py
node tools/tests/test-xr-scene-preset.cjs
node tools/tests/test-experience.cjs
node tools/tests/test-gsseq-packers.cjs
node tools/tests/test-ply-sequence.cjs
node tools/tests/test-xr-vr-environment.cjs
node tools/tests/test-content-catalog.cjs
```

涉及剧目库、蓝图或编排台时，另跑以下专项测试。Chrome 端到端流程、依赖和真机检查见[逐项验收清单](docs/show-editor/ACCEPTANCE-CHECKLIST.md)。

```powershell
python tools/tests/test-show-store.py
python tools/tests/test-editor-launch.py
node tools/tests/test-premiere-baseline.mjs
node tools/tests/test-show-blueprint.mjs
node tools/tests/test-blueprint-runtime.mjs
node tools/tests/test-editor.mjs
```

涉及演出升级时，按[专项清单](docs/show-editor/SHOW-UPGRADE-ACCEPTANCE.md)补跑首映、三段音轨、图片、舞美、模拟双眼、编排与 20 轮切换测试。浏览器测试使用已安装的 Chrome 和本机 Playwright。升级证据只写到已忽略的 `test-results/show-upgrade/`。

### 修改 `src/` 后的同步步骤
若修改了 `src/worker.js`、`src/frame-sort.js` 或 `src/ftc-calibration.js`，必须依次执行：
```powershell
python tools/build/embed-worker.py
python tools/build/build-ar-core.py
```

---

## 7. 防回归红线与自动门禁表（`/correct` 持续维护）

所有曾反复出现的 XR 性能撕裂、画质回退与标定错误，均按「架构消除 → 静态检查 → 行为测试 → 文档」优先顺序固化为自动门禁：

| 规则 / 禁止项 | 架构单一归属 | 自动门禁（静态 / 行为） |
|---|---|---|
| 禁止仅靠 `gl.linkProgram` / `renderer.compile` 充当 Adreno 预热；所有舞台、开场变体与原生特效必须在加载期用真实 `RGBA` 写掩码执行 `1×1` 实体绘制（`VkPipeline` + 贴图/mipmap 一次就绪） | `ThreeStageHost.primePipelines()`（[three-stage-host.js](ar/xr/objects/stage/three-stage-host.js)）与 `XRObjectRenderer.prewarmOverlays()`（[renderer.js](ar/xr/objects/renderer.js)） | `node tools/tests/test-prewarm-zero-compiles.cjs`（监控 `gl.draw*`、`gl.linkProgram`、`texImage2D`、`generateMipmap`，断言 `0` 冷管线、`0` 迟传大贴图） |
| 禁止在舞台/开场运行期修改材质 Vulkan 管线状态（`.depthWrite`、`.depthTest`、`.depthFunc`、`.blending`、`.transparent`、`.colorWrite`） | 材质创建期固定状态，或预建双材质由 `primePipelines()` 一并预热 | `node tools/tests/test-xr-perf-guards.cjs`（已接入 `python tools/tests/test-package-ar.py`）+ `test-prewarm-zero-compiles.cjs` |
| 禁止在 XR `rAF` 检查点内同步调用 `localStorage.setItem` | `XRCrashRecorder.scheduleFlush()` 离帧合并落盘，仅在异常/退场时同步持久化（[crash-recorder.js](ar/xr/objects/crash-recorder.js)） | `node tools/tests/test-prewarm-zero-compiles.cjs`（拦截 `Storage.prototype.setItem`，断言检查点同步写入为 `0`） |
| 禁止将脚底贴地拟合与接触阴影硬编码限定在单一编码（如仅 `sog-quantized` 漏掉 `chunk-4dv`） | [sog-floor.js](ar/sog-floor.js) 统一按点 Alpha 适配 `sog-quantized` 与 `chunk-4dv` | `node tools/tests/test-xr-perf-guards.cjs`（已接入 `test-package-ar.py`） |
| 禁止将 `depth=1` 透明开场黑幕盖在已开始淡入的自然光舞台天空上 | [intro-set.js](ar/xr/objects/stage/intro-set.js) `stageOwnsSky` 交还天空控制权 | `node tools/tests/test-theatre-browser.cjs` + PICO 1:1 实拍核验 |
| 禁止在 PICO / 离线包中关闭硬件 MSAA 或引入外部 CDN | [desktop-target.js](ar/xr/objects/stage/desktop-target.js)、[webxr-host.js](ar/spatial/webxr-host.js) | `node tools/tests/test-pico-exact-mode.cjs` + `python tools/tests/test-package-ar.py` |
