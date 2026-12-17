# 空间演出三部曲 — Arena 联合评审决议稿（Final Design Resolution）

> 工作区：`C:\Users\123\orca\workspaces\4D-Editing-Results\snow-sunrise-triptych`（分支 `letumoon/snow-sunrise-triptych`）  
> 参评三方（跨三大家族独立盲写）：
> - Candidate A（Antigravity）：[ARENA-antigravity.md](./ARENA-antigravity.md)
> - Candidate B（Codex `gpt-6.3-astra`）：[ARENA-codex-astra.md](./ARENA-codex-astra.md)
> - Candidate C（AGY `claude-opus-5-5`）：[ARENA-agy-opus-5-5.md](./ARENA-agy-opus-5-5.md)

---

## 1. Arena 评比结论与合成说明（Synthesis Note）

### 1.1 逐项打分（1–10）

| 评审准则 | Antigravity | Codex `gpt-6.3-astra` | AGY `claude-opus-5-5` | 关键证据 |
|---|---:|---:|---:|---|
| 1. 视觉质感与导演美学 | 7.8 | 8.6 | **9.7** | Opus 5.5 提出「自然光即追光」统一母题（雪原 V 形垭口光带+贝加尔蓝冰镜+回头落月金星带+绿闪/22°日晕/幻日/钻石尘；草原云隙天窗+零几何远景草浪+2.5D云图；敦煌明窗皮影+四病害矿彩壁画+铅白氧化+藻井三兔），美学完整度断层领先。 |
| 2. 开源 CC0 资产与离线管线 | 7.5 | **9.4** | 9.2 | 两者均实调 Poly Haven API 核验资产；Opus 精准避开带树 HDRI 与 12 万面巨岩，Codex 强调实测 SHA-256 锁定、MikkTSpace 规范与 Blender 内置 Python 依赖边界。 |
| 3. PICO 72Hz & WebGL2/4DGS 工程正确性 | 7.2 | **9.6** | 9.1 | Codex 抓出三处生死级代码事实：① `webxr-host.js` 远平面仅 **30 m**；② 本机与服务端 `.gsseq` 脚底差 **32 mm**；③ `venue.js` `painted()` 丢 PBR 贴图。Opus 的 **8192 点无序乘性 256² 4DGS 太阳阴影通道**与 **地平线角动态岩影烘焙**是最强图形学创新。 |
| 4. 架构简洁性与仓库防膨胀 | 7.8 | 8.2 | **9.3** | Opus 避开了 `snow-sunrise` 与 16K 雪景环境 ID 重名坑；三台内置 + 经典/首映复用同一 GLB + 14 MiB 体积闸门 + `test-stage-registry.cjs` 守卫，比双版本离线装配包显著更易维护。 |
| 5. 可验证性与验收闭环 | 7.5 | **9.4** | 9.0 | Codex 补齐了 `test-entries.py`（44→65）、`measurement.js` `continuousSteady`、三层帧耗时下限对照与拉丁 250 帧关键帧抽查清单。 |

### 1.2 Base 选定与 7 项定向嫁接（Grafts）
- **选定 Base**：**Candidate C（`claude-opus-5-5` — `ARENA-agy-opus-5-5.md`）**。
- **协调者拍板开放决策**：**批准新增 `first-light`（破晓）入场模式**（通过统一辅助函数 `isNaturalReveal(entryMode)` 集中判断，完全保留既有 5 台 `show.json` 行为零变动）。
- **三方共识收敛点**：三方不约而同收敛于：① 真实 Poly Haven CC0 PBR/HDRI + Blender 4.5.3 雕刻/Cycles 烘焙 + KTX2(ETC1S/UASTC)+Meshopt；② 零 Alpha-Test 纯几何近景草叶；③ 绝不静默降画质/降分辨率；④ 敦煌采用原创克制古旧矿彩、不塑宗教佛像、不盗用受版权保护壁画照；⑤ Direct 模式下不依赖演员写深度，用演员平面做 A/C 分层。
- **定向嫁接进 Base 的 7 项精华**：
  1. **【嫁接自 Codex — 30 m 远裁剪硬防护】**：`ar/spatial/webxr-host.js` 远平面为 **30 m**。三座舞台所有**实体几何顶点到舞台原点距离严格 ≤ 22 m**（给观影区偏移留足余量）；46 m / 90 m / 180 m / 400 m 的冰川远环、山脊、丘陵、雪峰、远景毡房全部在 Sky Pass 内按每眼射线方向与虚拟圆柱半径求交合成（`.xyww` 远深度 `LEQUAL` 绕过远裁剪且保横移视差）。
  2. **【嫁接自 Codex — 修复本机/服务端 32 mm 脚底基准偏差】**：在 `ar/xr/premiere/runtime.js` 与 `ar/ply-sequence-player.js` 中，允许本机 `.gsseq` 在首映舞台显式请求双帧 `fitSogFloor` 拟合（与服务端 `RangeFile` 一致），无接触斑帧（如拉丁第 130/155 帧）平滑退回宽影不凭空补黑斑。
  3. **【嫁接自 Codex — `Deck` 保留完整 PBR 管线与米制坐标】**：绕开 `venue.js` `painted()` 只传顶点色的限制，三座新舞台的 `Deck` 材质必须保留 UV0/UV1、切线、KTX2 贴图与 `groundDancer`，并经 `stageInverse * modelMatrix` 还原米制坐标（绝不把 Meshopt 量化坐标当米）。
  4. **【嫁接自 Codex — 实测 SHA-256 锁文件 + `test-entries.py` & `continuousSteady`】**：`fetch_cc0.py` 对实际下载字节计算 SHA-256 锁定（禁止只信 API MD5）；`tools/stages/v2/test-entries.py` 按基础 44 条 + 每新增一台 GLB 舞台 7 条动态断言（8 台共 65 条）；`premiere/measurement.js` 增补持续演出段 `continuousSteady` 指标。
  5. **【嫁接自 Codex — 1920×1080 构图安全区与发丝对比度护栏】**：舞者头肩身后区域（标准机位中景）收掉高频岩缝与锐利山脊线，保证发丝、鞋跟、甩手指尖在浅色背景前轮廓清晰、无白边/锯齿。
  6. **【嫁接自 Antigravity — 冰镜中心踏舞区防过曝反差护栏】**：`snowfield-sunrise` 的贝加尔蓝冰镜中心踏舞区基底保持深邃沉稳（SDR 相对亮度约 `0.25–0.45`，仅太阳反光带核心高亮），防止舞者脚下泛白导致 4DGS 实拍演员发暗、接触影发灰。
  7. **【嫁接自 Codex — 大厅精选展示与入口直达】**：更新 `ar/xr/premiere/app.js` 的 `FEATURED` 与本地草稿配置，确保三座新舞台在大厅立即可选，并在雪原日出中默认或一键可配 `local-media:latin-solo` 拉丁实拍序列直接体验。
- **否决项说明**：
  - 否决 Codex 的「离线扩展包二次装配（基础 5 台 + 装配 8 台双版本）」：改用 Opus 的「直接内置 8 台 + 单 GLB 复用 + 14 MiB/台体积闸门 + `test-stage-registry.cjs` 守卫」，大幅降低维护与测试矩阵复杂度，且三台合计体积可控（≤ 36 MiB）。
  - 否决 Antigravity 的「雪原中心改用全黑玄武岩平台」与「草原仅用大面积几何草」：采纳 Opus 的贝加尔蓝冰镜+两翼玄武岩柱（质感与戏剧反差更绝），以及「近景 2,400 根纯几何零 Alpha-Test 草叶 + 远景零几何反射率草浪」方案（性能与观感双优）。
- **Phase C 交叉评判说明**：本次三方候选已覆盖三大家族（Gemini/Antigravity、OpenAI Codex `gpt-6.3-astra`、Anthropic `claude-opus-5-5`），由协调者按 5 项量化准则逐篇通读通评并综合跨家族优势形成本决议稿，跳过额外重复的纯评审子代理轮次以直接进入落地。

---

## 2. 锁定落地规格总表

### 2.1 三座新舞台一等注册信息（严禁改动既有 5 台 `show.json` / `manifest.json`）

| Stage ID | 中文名 | Subtitle | 内置剧目名 | 入场模式 | 机构动画（`MOTORS`） | 经典/首映 GLB 策略 |
|---|---|---|---|---|---|---|
| `snowfield-sunrise` | 雪原日出 | Snowfield Sunrise | 冰原烈焰 | `first-light` | `IceChimes / ChimePrisms`（36s） | 共用 `premiere/stage.glb` & `premiere/house.hdr` |
| `steppe-horizon` | 辽阔草原 | Steppe Horizon | 长风 | `first-light` | `PrayerWheel / WindHorse`（-24s） | 共用 `premiere/stage.glb` & `premiere/house.hdr` |
| `dunhuang-grotto` | 盛唐敦煌 | Dunhuang Grotto | 反弹琵琶 | `first-light` | `ThreeHares / CaissonLotus`（90s） | 共用 `premiere/stage.glb` & `premiere/house.hdr` |

### 2.2 共享核心渲染模块（全部 GLSL ES 3.00 合规、无反序 `smoothstep`）
1. `ar/xr/objects/stage/natural-light.js`：预计算物理天空 LUT（Rayleigh + Mie g=0.76 + 臭氧 Chappuis 带 + 地球遮挡阴影带/金星带，6 层太阳高度 128×384 RGBA16F）、同源 JS/GLSL 山脊垭口/云隙/明窗可见性函数。
2. `ar/xr/objects/stage/sun-shadow.js` + `optics-v2.js` (`ActorOptics.beginShadow`)：复用 8192 点（PICO 6144 点）倒影子集，沿太阳/窗光方向正交渲染 256² 透射率图，无序乘性混合 `blendFunc(ZERO, ONE_MINUS_SRC_ALPHA)`，每帧 1 次双眼共享，地面（及敦煌后壁）4-tap 泊松柔影，受 `AdaptiveQuality.level < 3` 门控，关闭时退回解析椭圆影。
3. `ar/xr/objects/stage/air-split.js`：以过舞者锚点、垂直视线的平面切分半透明实例（吹雪、钻石尘、光束内散射、草原飞絮、敦煌尘埃），后半进 Pass A、前半进 Pass C，彻底消除 Direct 无演员深度导致的穿插错层。
4. `ar/xr/objects/stage/wind-field.js`：统一 GLSL/JS 风场（`gust(t)` + `wave(p, t)`），同步驱动草浪、近景草叶、经幡、哈达、吹雪、飘带与风声增益。
5. `ar/xr/objects/stage/display.js`：统一 SDR ACES 拟合与 IGN 抖动输出，保证桌面 HDR 与 PICO 档亮度层级、色彩与演员边缘一致。

### 2.3 开源 CC0 资产与离线构建管线（主仓 `D:\Projects\i3DV\4D-Editing-Results\dist\stage-tools\`）
- **下载校验脚本**：`tools/stages/fetch_cc0.py` + `tools/stages/sources/<id>/assets.lock.json`（缓存至忽略目录 `dist/stage-cache/polyhaven/`，记录作者、CC0-1.0、实测 SHA-256，生成各台 `LICENSE.txt`）。
- **锁定 Poly Haven CC0 素材**：
  - `snowfield-sunrise`：`stierberg_sunrise`（2K HDRI，旋转对齐 `az = -10°`，下半球用本场 Cycles 雪原全景替换合成）、`snow_02`（含 `translucent`）、`snow_field_aerial`、`rock_face_03`、`rock_face_01`（减面至 ~3k 面）。
  - `steppe-horizon`：`mpumalanga_veld`（2K HDRI，下半球替换为本场 Cycles 草原全景）、`brown_mud_dry`、`sparse_grass`、`aerial_grass_rock`、`rock_moss_set_02`（减面去苔作敖包石）。
  - `dunhuang-grotto`：Cycles 室内烘焙 2K `house.hdr` + `clay_plaster`、`sandstone_cracks`、`old_sandstone_02`、`sandstone_blocks_08`、`worn_rock_natural_01` + 原创壁画线描与四病害（起甲/铅白变黑/烟熏/酥碱）程序化套色图集。
- **Blender 4.5.3 构建与 KTX2/Meshopt 压缩**：
  - `tools/stages/build_snowfield_sunrise.py`、`build_steppe_horizon.py`、`build_dunhuang_grotto.py`（利用 Cycles 烘焙 AO + 天空可见度 + 沿太阳方位的**地平线仰角图 horizon map** 以实现随日出缩短的真实岩石投影！）；
  - 经 `@gltf-transform/cli` + `@gpu-tex-enc/basis`（UASTC 用于法线/数据图/烘焙图集，ETC1S 用于反照率）+ Meshopt 压缩，单台 GLB ≤ 6.5 MiB、单台提交总计 ≤ 14 MiB、零 `.blend` 入库。
- **原创音轨与混响**：每台 28 s / 120 BPM 连续无缝循环原创合成母带（雪原拉丁 D 小调恰恰+冰鸣+干短混响 0.45 s；草原马头琴长音+6/8马蹄+旷野回声；敦煌五声琵琶古筝磬钵+1.8 s 石窟混响），用 `ffmpeg` 生成 `.m4a` + `.ogg` + 8 个 `phrase` + `space.wav`。

### 2.4 PICO 72 Hz 硬预算红线（零静默降画质）
- 实体顶点到原点 ≤ 22 m（远景全部在 Sky Pass 虚拟环带合成，绕过 30 m 远裁剪）；
- 每眼 Three draw calls ≤ 28（目标 13–18）；每眼可见三角面 ≤ 55,000（目标 35k–42k）；
- 单台 KTX2 转码显存 ≤ 24 MiB（目标 15–18 MiB）；HDR PMREM = 24 MiB；
- 保留 Direct、`renderScale: 0.85`（清晰档 1.0）、原有 `AdaptiveQuality` 效果关停阶梯（只关附加特效，绝不降分辨率或强切 `lite`）。

### 2.5 必须通过的自动化与视觉验收闸门
1. **新增守卫测试**：
   - `tools/tests/test-stage-registry.cjs`（全部 8+ 处舞台注册表一致性强校验）；
   - `tools/tests/test-natural-light.cjs`（天空 LUT 单调性、JS 与 GLSL 山脊/云隙可见性等价）；
   - `tools/tests/test-stage-glsl-lint.cjs`（静态扫描拒绝反序 `smoothstep`）；
   - `tools/tests/test-triptych-visual.cjs`（Playwright 渲染三座舞台多时刻多角度截图至 `test-results/triptych/`，校验 GL 错误 = 0、draw calls/三角面/显存均落预算内、360° 环视无穿帮、前黎明/亮场/持续循环/响指往复/MR 切换/超观影区正常、用 `LatinSolo_Cropped_v2.gsseq` 实播 `snowfield-sunrise` 脚底贴地与阴影正确）。
2. **既有回归全部通过**：
   - `python tools/tests/test-package-ar.py`（含新增新三台单台 ≤ 14 MiB / 单文件 ≤ 6.5 MiB 体积闸门）
   - `python tools/stages/v2/test-entries.py`（更新为 44 基础 + 3×7 = 65 条拒绝用例）
   - `python tools/tests/test-show-store.py`
   - `node tools/tests/test-stage-preset.cjs`、`test-show-venues.cjs`、`test-premiere-console.cjs`、`test-theatre-browser.cjs`、`test-theatre-xr.cjs`、`test-show-arena.cjs`、`test-xr-classic-render.cjs`
