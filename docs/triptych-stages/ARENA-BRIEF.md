# 空间演出三部曲（雪原日出·拉丁 / 辽阔草原·蒙古 / 盛唐敦煌·古风）— Arena 联合设计任务书

## 1. 创作愿景与用户核心诉求
平台正在筹备三支全新高质量 4DGS 舞蹈序列，需要为其量身打造**三座极具质感、美学冲击力与沉浸叙事的空间剧场舞台**，彻底摆脱“塑料感 / 五毛程序化几何体”，追求真实物理光影、微表面材质、纵深空气透视与灵动生命感：

| 演出序列（准备中） | 目标舞台方向 | 视觉美学核心 | 现阶段测试序列 |
|---|---|---|---|
| **拉丁舞**（最优先、标杆之作） | **雪原日出**（冰天雪地看拉丁） | 极寒冰原与炽热拉丁的极致反差：晨曦低角度金橘逆光划破深蓝寒夜，积雪微晶闪光、次表面暖散射、冰川/玄武岩冷峭剪影、贴地吹雪与朝阳体积光，舞者在冷冽天地间点燃烈焰般的节奏 | `dist/LatinSolo_Cropped_v2.gsseq`（已就绪，250 帧、13–27.3 万点） |
| **蒙古舞** | **辽阔草原** | 苍穹低垂、无垠起伏的草海与风吹草浪，远景雪峰/敖包/游牧毡房剪影与流云投影，脚下真实泥土草甸与风铃经幡/飞絮，苍茫豪迈而不空洞 | 现阶段用拉丁或 `id01` 占位测试，架构须为蒙古舞序列无缝就绪 |
| **敦煌舞** | **古风·敦煌** | 盛唐莫高石窟与大漠佛光：真实砂岩浮雕质感、藻井穹顶、金箔与朱砂石青矿彩壁画（经岁月风化的克制古韵，绝非高饱和塑料色）、飞天飘带与高窗沙尘丁达尔光束 | 现阶段用 `id01` 或拉丁占位测试，架构须为敦煌舞序列无缝就绪 |

### 用户明确要求
1. **追求极致质感与美观，不要嫌麻烦**；主动调研并引入**高质量开源素材**（如 Poly Haven CC0 HDRI / PBR 贴图 / 地形岩石草簇模型，或其他可核验 CC0/MIT/OFL 开源资产），经离线管线烘焙、打包、压缩后完全离线运行。
2. **与现有平台体验一致且克制优雅**：
   - 开场牌与打响指启幕 / 往复回开幕（无丑陋塑料粒子、无多余引导线）；
   - 亮场节奏有戏剧张力（例如从深暗寒夜/石窟静默随第一缕朝阳/灯光逐步点亮场景与人物，避免生硬弹出）；
   - 亮场后**永久循环起舞**，保留**克制轻互动**与**灵动自然物件**（如贴地吹雪与雪晶、随风起伏的草浪与经幡、微颤的供灯与沙尘光柱），固定观影位 + 超出观影区提示，实体 MR/VR 操作台切换正常，演出期隐藏控制条。
3. **不限于程序化建模**：鼓励结合 **Blender 4.5.3 雕刻/烘焙 + 真实 CC0 PBR 贴图 + KTX2/Meshopt 压缩 GLB + 真实 CC0 HDRI IBL + 定制 GLSL 环境/微表面/大气着色器**，实现桌面端影院级质感与 PICO 真机 72 Hz 流畅双赢。

## 2. 仓库架构与已核验本地工具链（Grounded Facts）
工作区：`C:\Users\123\orca\workspaces\4D-Editing-Results\snow-sunrise-triptych`（分支 `letumoon/snow-sunrise-triptych`，基线 `main` `c63ac2f`）。

### 现有核心代码参考
- 舞台加载与资产校验：`ar/xr/objects/stage/assets.js`（已内置 `GLTFLoader` + `MeshoptDecoder` + `KTX2Loader/basis` + `RGBELoader` + SHA-256 & LICENSE 校验）、`ar/xr/objects/stage/stage-set.js`、`ar/xr/objects/stage/venue.js`
- 标杆参考（最近重构的高质量舞台）：`ar/xr/objects/stage/celestial-pavilion.js`、`pavilion-sky.js`、`pavilion-water.js`、`pavilion-life.js`、`tools/stages/build_celestial_pavilion.py`、`tools/stages/scenery.py`
- 演出蓝图与编排：`ar/xr/show-blueprint.js`、`ar/xr/show-blueprint.schema.json`、`ar/xr/show-defaults.json`、`show_blueprint.py`、`tools/shows/sync-blueprint.cjs`、`ar/xr/premiere/app.js`、`ar/xr/premiere/scene.js`、`ar/xr/premiere/spectacle.js`
- 资源清册与打包边界：`ar/content/stages/catalog.json`、`tools/build/package-ar.py`、`tools/tests/test-package-ar.py`

### 已核验本地离线构建工具链（主仓库 `D:\Projects\i3DV\4D-Editing-Results\dist\stage-tools\`）
- **Blender 4.5.3 LTS**：`D:\Projects\i3DV\4D-Editing-Results\dist\stage-tools\blender-4.5.3-windows-x64\blender.exe`（内置 Python 3.11 + `bpy` + `numpy` + Cycles/EEVEE 烘焙 + glTF 2.0 导出）
- **glTF & GPU 纹理压缩**：`@gltf-transform/cli 4.5.1`、`@gpu-tex-enc/basis 1.16.4`（支持 KTX2 BasisU ETC1S/UASTC 纹理压缩与 Meshopt 几何压缩）
- **音频工具**：`ffmpeg 9.1`（可生成 `.m4a` / `.ogg` 与空间混响脉冲 `space.wav`）
- **已验证可访问的 CC0 开源素材库**：`https://api.polyhaven.com/assets`（100% CC0，含真实雪原/日出/草原/荒漠 HDRI、雪地/岩石/草地/砂岩 PBR 贴图与岩石/草簇模型；也可调研 AmbientCG / Sketchfab CC0 等可程序化拉取核验的 CC0 来源）。

## 3. 工程与仓库硬约束（必须严格满足）
1. **运行时零外部 CDN**：所有最终交付资产必须离线打包在本地（外部开源素材仅在构建期下载并记录许可证与 SHA-256）。
2. **禁止修改既有五座内置舞台（`celestial-pavilion` / `prism-nova` / `abyssal-aurora` / `cyber-observatory` / `neon-arena`）的 `show.json` 和 `manifest.json`**；同时要明确说明新三座舞台应采用**新增舞台 ID** 还是**独立剧目/扩展包机制**，以及如何做到**仓库防膨胀**（参考 `AGENTS.md`：大体积或可选素材的管理、KTX2 体积控制、不提交截图/散装大图、遵守 `test-package-ar.py`）。
3. **禁止静默降画质/降分辨率**：不可为迁就帧率而暗中砍掉 PICO 的 `renderScale` 或强制 `lite` 糊画面，必须通过**合理 LOD、GPU 压缩纹理（KTX2）、合批/InstancedMesh、烘焙光影+着色器微表面**在原画质下稳住 PICO Adreno 840 的 72 Hz 预算（同时考虑与 15–27 万点 4DGS 演员共处一帧的显存与带宽留量！）。
4. **WebGL2 + 3DGS/4DGS 混合渲染正确性**：
   - 舞台与高斯演员共享深度缓冲（不透明地面/建筑写深度，大气/雪粒/光束/透明草叶严格分通道 A/C，避免穿插、半透遮挡错误或边缘白边/黑线）；
   - 右手系 Y-up（米），`StageRoot` 原点在舞台中心地面，+Z 朝观众，地面脚底精确对齐 `y = 0`；
   - 遵循 GLSL ES 3.00 规范（无未定义 `smoothstep`、无高开销 per-pixel 多重动态光源炸裂）。
5. **浏览器 ES 模块规范**：全相对路径、禁用 JSON import attributes（兼容旧版 PICO Chromium）。

## 4. 设计稿必须包含的章节
请输出一份**可直接指导工程师（Codex `gpt-6.3-astra`）端到端落地**的完整架构与美术设计稿，至少涵盖：
1. **整体定位与架构决策**：三座舞台在 `STAGES` / `catalog.json` / `ShowBlueprint v2` / `premiere.html` / `editor` / `package-ar.py` 中的接入方式、ID 命名与仓库体积控制策略（如何兼容既有 5 台回归测试、如何管理可选/内置资产包）。
2. **三座舞台逐一深度设计**（**重点把「雪原日出·拉丁」写到像素级/参数级极致深度**，「辽阔草原·蒙古」与「盛唐敦煌·古风」同样给出完整落地规格）：
   - 美术视觉圣经：构图纵深（近景舞台 / 中景地貌或建筑 / 远景天际线 / 天空穹顶）、色板与明暗对比、日出/光影物理逻辑；
   - 材质与自定义 Shader 设计：真实 PBR 贴图 + GLSL 微表面细节（如雪晶闪耀微面元 sparkle + 次表面暖透射 + 朝阳低角度散射与雾效；风吹草浪顶点着色器 + 云影投影；敦煌风化砂岩 + 金箔各向异性微闪 + 矿彩壁画）；
   - 开源 CC0 素材选型清单（给出真实可核验资产名/来源、许可、分辨率、离线打包与二次处理步骤）与 Blender 4.5.3 建模/烘焙管线；
   - 灵动环境物件、克制轻互动、开场→亮场→永久循环起舞的导演光影节奏与音效/混响设计。
3. **4DGS 演员融合与打光一致性**：解决实拍 4DGS（拉丁/蒙古/敦煌，自带原始摄影棚光影）放进雪原日出/草原/敦煌后“不贴地、不融景、像贴纸”的核心痛点（脚底接触影、环境色温反光/地面染色、舞台边缘光衔接、深度遮挡与透明度处理）。
4. **PICO 72 Hz 性能与显存硬预算表**：三座舞台各自的 draw calls、三角面、KTX2/HDR 显存、渲染通道（A/C/Sky）分配、与 27 万点 4DGS 并发时的帧预算拆解，以及桌面 HDR vs PICO 档的视觉一致性策略。
5. **分阶段实施路线图、文件改动清单与自动化+视觉验收标准**（包括先用 `dist/LatinSolo_Cropped_v2.gsseq` 在雪原日出中跑通验证的完整方案）。
6. **备选方案与取舍说明（Rationale）**：列出你认真考虑过但最终否决的关键替代方案及原因。
