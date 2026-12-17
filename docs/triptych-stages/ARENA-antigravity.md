# 空间演出三部曲设计稿 — Antigravity Candidate

> 舞台三部曲：**雪原日出（`snow-sunrise` · 拉丁舞）** / **长风牧野（`golden-steppe` · 蒙古舞）** / **大漠梵音（`dunhuang-grotto` · 敦煌舞）**  
> 设计理念：**电影级实拍 PBR 肌理 + 低角度物理天光 + 克制自然灵动 + 4DGS 实拍人物融景**，彻底终结“五毛建模 / 塑料感”，同时严守 PICO Adreno 840 72 Hz 帧率与零静默降画质红线。

---

## 1. 整体架构决策与防膨胀策略

### 1.1 舞台接入方式：一等内置舞台 ID + 零改动既有五台
- **新增 3 个一等舞台 ID**（不动既有五台 `celestial-pavilion / prism-nova / abyssal-aurora / cyber-observatory / neon-arena` 的任何 `show.json` 或 `manifest.json`）：
  1. `snow-sunrise` — 「雪原日出」（拉丁舞主舞台，本轮优先标杆）
  2. `golden-steppe` — 「长风牧野」（蒙古舞主舞台）
  3. `dunhuang-grotto` — 「大漠梵音」（敦煌舞主舞台）
- **注册点对齐**（保证编排台、星穹剧场、蓝图校验与静态发布全链路一致）：
  - `ar/xr/show-defaults.json` + `ar/xr/show-blueprint.schema.json` + `show_blueprint.py`（增补 3 个 stage ID，运行 `node tools/shows/sync-blueprint.cjs` 同步生成 `ar/xr/show-blueprint-data.js`）；
  - `ar/content/stages/<id>/`：`stage.glb`、`house.hdr`、`premiere/stage.glb`、`premiere/house.hdr`（若与基础版一致可共用同一文件减少体积，由 `catalog.json` 引用）、`show.json`、`LICENSE.txt`、`audio/`（首轮合规复用或 `ffmpeg` 生成专属氛围音轨与卷积混响 `space.wav`，后续可随时替换实录配乐）；
  - `ar/content/stages/catalog.json`：登记全部文件字节数、SHA-256 与 CC0 许可文件路径，100% 通过 `tools/tests/test-package-ar.py`；
  - `ar/xr/objects/stage/stage-set.js`：路由至 `snow-sunrise.js` / `golden-steppe.js` / `dunhuang-grotto.js`；
  - `ar/xr/review/<id>.jpg`：每座舞台 1 张轻量（≤ 180 KB）大厅封面图，满足 `test-package-ar.py` 封面完整性校验；
  - `ar/xr/premiere/app.js`：`FEATURED` 列表升级为展示精选新三部曲 + 水月引（或由 `local-shows` 剧目草稿承载，测试阶段将 `snow-sunrise` 绑定 `latin-solo` 本地序列作为默认测试剧目，蒙古/敦煌先以现有序列占位并在大厅选角栏支持一键切换任意 `.gsseq`）。

### 1.2 开源 CC0 离线管线与仓库防膨胀（核心工程护城河）
- **为什么之前容易“塑料感”？** 纯顶点色 + 程序化简单几何体缺少真实微观法线（Normal）、粗糙度微变（Roughness）与物理环境反射（IBL），在 XR 近距离双眼立体视觉下暴露无遗。
- **为什么不能直接把 4K 原图塞进 Git？** 仓库防膨胀红线严禁提交大体积原始图片和臃肿模型。
- **解法：可复现离线构建管线 + KTX2/Meshopt 极限压缩**：
  1. 新建 `tools/stages/fetch_cc0_sources.py`：从 `https://api.polyhaven.com/files/<asset_id>` 拉取经核验的 **CC0** 1K/2K 原始贴图、`.hdr` 与岩石/草簇模型到**被 Git 忽略的 `.cache/cc0-sources/`**，并校验 SHA-256、自动生成各舞台 `LICENSE.txt`（标明具体 Poly Haven Asset ID、CC0 1.0 协议与来源链接）。
  2. 新建 Blender 4.5.3 构建脚本（`tools/stages/build_snow_sunrise.py`、`build_golden_steppe.py`、`build_dunhuang_grotto.py`）：
     - 在 Blender 内进行真实地形/岩层/石窟雕刻、CC0 资产装配与 UV 展开；
     - 用 Cycles 烘焙 **AO + Cavity + 局部方向光罩** 到单张合并图集（复用 `venue.js` 的 `aoMap` 通道：`R = AO`、`G/B = 暖冷光罩`），并合并 PBR 贴图至 `1024×1024`（关键地面 `1024`、次要岩壁/木构 `512`）；
     - 导出未压缩 GLB 后，调用 `dist/stage-tools` 的 **`@gltf-transform/cli` + `@gpu-tex-enc/basis`**：
       - Albedo / Emissive → **KTX2 ETC1S**（高压缩比，每张 1K 贴图仅 ~120–220 KB）；
       - Normal / ORM（AO+Roughness+Metallic）→ **KTX2 UASTC + Zstd**（无块状法线失真，Adreno 840 硬件直解 ASTC）；
       - 几何体 → **`EXT_meshopt_compression` + 量化**。
     - **体积红线**：每座舞台最终入库 `stage.glb` 严格控制在 **3.5–6.0 MiB**、`house.hdr`（512×256 或 1024×512 降采 RGBE）控制在 **0.6–1.8 MiB**——画质比纯顶点色提升一个量级，体积反而小于现有 `celestial-pavilion/premiere/stage.glb`（7.78 MiB）！

---

## 2. 三座舞台深度设计

### 2.1 标杆舞台：`snow-sunrise` — 「雪原日出」（冰天雪地 × 炽热拉丁）

#### A. 美术视觉圣经：「冰与焰」的极致色温反差
- **核心痛点规避**：如果把纯白雪地直接铺在拉丁舞者脚下，实拍 4DGS 人物在亮白背景前会显得发黑、边缘像贴纸，且接触影发灰。
- **破局构图（四层纵深）**：
  1. **近景主舞台（`r = 0..3.4m`，`y = 0` 精确对齐）**：**霜覆玄武岩与黑冰裂纹台面**。中心是自然平缓的深灰黑火山玄武岩平台（反照率 `0.06–0.13`，边缘嵌着一圈半结冰的透明黑冰缘与风蚀薄霜，外缘自然过渡为松软积雪坡）。深色岩冰台面让拉丁舞者（红/金/黑服）瞬间成为视觉焦点，同时让脚底接触影、朝阳金橘镜面反光和冰面微倒影无比清晰！
  2. **中景雪原地貌（`r = 3.4..32m`）**：风吹雪脊（Sastrugi）起伏地貌 + 三组不对称分布的**冰霜玄武岩孤峰/裂岩**（左右偏后呈天然「V」字垭口，正对 `azimuth = -16°`、`elevation = 6.2°` 的日出方位），让第一缕朝阳穿过岩隙斜射到舞者身上。
  3. **远景极寒山脉（`r = 32..160m`）**：三层递进的阿尔卑斯/安第斯式雪峰剪影（低面高剪影轮廓 + 高度雾/瑞利冷蓝阴影 + 米氏金橘地平散射），消除“悬浮孤岛感”。
  4. **360° 物理日出天空穹顶**：全沉浸自定义 GLSL 天穹（彻底杜绝回头见穿帮！），将太阳盘面、低空粉金朝霞带、天顶深普鲁士蓝、以及高空冷色卷云带与真实 CC0 HDRI IBL 光照方向精确对齐。
- **色板定义（Linear 空间）**：
  - 寒夜天顶与阴影面：`#0b1830` → `#1e3b68`（极寒钴蓝）
  - 破晓低空米氏散射：`#ff8a4c` → `#ffd49e`（炽热金橘）
  - 雪脊次表面暖透射：`#ffb07a`（背光薄雪边缘暖晕）
  - 舞者侧逆光主光：`#ffae66`（强金橘主轮廓光）+ `#6aa4ff`（冷蓝天空补光）

#### B. 关键材质与自定义 GLSL 着色器（消灭塑料感的 4 把手术刀）
1. **雪地微晶闪耀（Micro-Facet Snow Sparkle）**：
   - 在 `snow_02` 实拍法线与粗糙度基础上，叠加视图相关的世界坐标三维网格微面元高光：
     `sparkle = pow(max(dot(H, microN), 0.0), 96.0) * sunMask * fadeByDist`
   - 使用 `fwidth(worldPos)` 做抗锯齿门控，近处（1–14m）雪坡随头部转动泛出细碎清冷的钻石星光，远处平滑收敛不闪烁（护眼、不引起 PICO 立体视觉不适）。
2. **雪脊背光次表面暖散射（Wrap SSS）**：
   - 在 snow shader 注入简化透射项：`sss = pow(clamp(dot(-viewDir, sunDir + normal * 0.45), 0.0, 1.0), 3.0) * snowThickness * sunLift`，让迎着日出的雪丘边缘透出真实的暖桃金色，阴面保持清冷蓝影。
3. **霜覆玄武岩 & 黑冰舞池（Deck Shader）**：
   - 复用 `venue.js` 的 `groundDancer(c, x)`，在玄武岩裂隙叠加 Frost 积霜掩码（受凹槽 AO + 距中心半径控制：中心踏舞区微湿微光，外圈积霜增厚）；
   - 黑冰缘采用菲涅尔反射 + `dancerMap`（低频柔化倒影）+ 太阳方向拖尾高光带（Anisotropic glinting path），呈现真冰面的深邃感。
4. **低空朝阳体积光束 & 贴地吹雪（Pass C，深度测试不写深度）**：
   - 2–3 片面向相机的软羽化体积光幕（经距离与角度淡出，无硬边穿帮），从岩峰 V 垭口斜切过舞台后方；
   - 1 个 `InstancedMesh`（160–240 片低多边形风雪贴片/雪晶，单一 Draw Call）沿风场贴地滑行并在光束中闪耀金光；`reducedMotion` 档降至慢速柔飘。

#### C. 已核验 Poly Haven CC0 开源资产清单（`snow-sunrise`）
| 用途 | Poly Haven CC0 Asset ID | 协议 | 离线处理方式 |
|---|---|---|---|
| IBL 环境光 | `winter_lake_01`（主） / `spruit_sunrise`（日出太阳方向调色融合） | CC0 | Blender 降采并色温对齐为 `1024×512` `house.hdr`（~1.1 MiB） |
| 积雪地貌 PBR | `snow_02` + `snow_field_aerial` | CC0 | Albedo/Normal/Roughness 合并至 1K KTX2（ETC1S + UASTC） |
| 火山玄武岩台面与岩壁 PBR | `aerial_rocks_02` + `aerial_rocks_04` | CC0 | 调低反照率作黑玄武岩基底，烘焙霜雪遮罩 |
| 远/中景岩体基底模型 | `coastal_cliff_04` + `boulder_01` | CC0 | Blender 减面至 2k–4k 三角面，加顶面雪坡雕刻与 Meshopt 压缩 |

#### D. 导演节奏与克制轻互动
- **候场（`standby`）**：纯黑微星寒夜 + 磨砂黑曜石开场牌「雪原日出 · 打响指启幕」，零引导线、零塑料粒子。
- **亮场四幕（`theatre-lights` 日出式渐亮，拒绝生硬弹出）**：
  - `T+0.0s`（破晓前夜）：天顶深蓝天光点亮远山与舞者冷峻剪影；
  - `T+0.8s`（初阳刺破）：金橘朝阳从岩峰垭口升起，温暖侧逆光扫过舞者肩线与黑冰台面；
  - `T+1.8s`（雪原苏醒）：雪脊暖色 SSS 与微晶闪光铺开，朝阳体积光束斜落；
  - `T+3.0s`（永久起舞）：吹雪与金尘轻扬，舞者永久循环热舞；
- **克制轻互动**：双手/手掌拂过或轻挥时，触发一阵局部金光雪雾顺势掠过台面，黑冰缘泛起微弱暖光涟漪（不打断、不遮挡舞者）。
- **声场**：冷冽高远风声底噪 + 冰原开阔反射混响 `space.wav`，后续拉丁配乐直接叠加。

---

### 2.2 舞台二：`golden-steppe` — 「长风牧野」（苍穹草原 × 蒙古舞）

#### A. 美术视觉圣经
- **空间纵深**：
  1. **近景台面（`r = 0..3.4m`）**：高原风化黄土与青石拼接的祭天/聚舞圆坪（边缘碎石与稀疏短草自然嵌入，不生硬切圆），左侧偏后立一座**克制写实的石堆敖包 + 低矮风化木柱与轻扬素蓝/白/金丝绸哈达**；
  2. **中景无垠草海（`r = 3.2..42m`）**：真实起伏的丘陵地形 + **纯几何零 Alpha-Test 过绘草海**（1 个 `InstancedMesh`，约 4,500–6,000 簇低面锥形草束，每束 4–6 三角面，完全避免移动端最致命的 Alpha-Cutout Overdraw！顶点色从根部深橄榄绿渐变至草尖暖金麦色）；
  3. **远景与天穹（`r = 42..220m`）**：缓坡草丘、2 座远景蒙古包剪影与极淡炊烟、远方天山/阴山式淡淡雪线，配宏阔低垂的层积云动态天空穹顶。
- **核心着色器魔法**：
  - **风吹草浪（Traveling Wind Wave）**：GPU 顶点着色器用双频行波函数驱动草束弯折与高光翻转，观众肉眼能看到一阵阵明暗起伏的“绿色麦浪”滚过草原；
  - **流云阴影投影（Cloud Shadow Projection）**：在地形与草海着色器中共享同一组缓慢漂移的 2D 云影函数，阳光与云影交替掠过大地，极大消除“静态死板贴图感”！
  - **哈达/经幡布料风动**：顶点着色器相位波驱动丝带自然柔摆，单 Draw Call。
- **已核验 Poly Haven CC0 素材**：
  - HDRI：`meadow_2`（明朗草原主光）或 `lilienstein`（晨昏金辉）；
  - PBR：`leafy_grass`、`aerial_grass_rock`、`brown_mud_leaves_01`、`rocky_terrain_02`；
  - 模型参考：`grass_medium_01`、`grass_bermuda_01`（作为 Blender 草簇轮廓烘焙参考，导出时转纯几何草束以保 PICO 72Hz）、`boulder_01`（敖包石堆）。
- **导演节奏与轻互动**：晨雾微茫 → 云隙天光破开洒满草海 → 哈达起风、蒲公英/草籽轻飘 → 永久循环起舞；手势轻拂触发近处草浪与飞絮顺风倒伏涌动。

---

### 2.3 舞台三：`dunhuang-grotto` — 「大漠梵音」（盛唐石窟 × 敦煌舞）

#### A. 美术视觉圣经（拒绝艳俗“景区霓虹”，追求博物馆级古韵金碧）
- **空间纵深**：
  1. **近景莲花石坛（`r = 0..3.2m`）**：Blender 雕刻的八角覆莲砂岩舞坛（真实风化崩边 + `sandstone_blocks_08` / `sandstone_cracks` 法线细节），坛侧凹槽嵌 8 盏低矮黄铜供灯（暖烛微焰摇曳）；
  2. **中景莫高窟殿（`r = 3.2..11m`）**：高挑覆斗形石窟空间——顶部为精雕**盛唐团花莲纹藻井（Coffered Caisson Ceiling）**，四壁为退色矿彩壁画龛壁（石青 `#2a4d69`、石绿 `#366859`、氧化朱砂 `#8c3b2b`、土赭 `#9a744f` + 局部剥落泥灰与细裂纹，**整体低饱和度高层次**），壁龛点缀局部古金箔线描；
  3. **高窗大漠天光与佛光**：石窟上方高窗与侧后方狭长石门透出大漠晨曦，数道**温暖沙尘丁达尔光束**斜贯窟内，隐约可见窗外暖金鸣沙山天光。
- **核心着色器魔法**：
  - **古金箔各向异性微闪（Aged Gold Leaf Glint）**：在藻井与壁画金线处写入独立金属度/粗糙度遮罩（`metalness 0.85, roughness 0.28..0.48` 随风化噪点变化），观众在 PICO 中轻微转头时，穹顶藻井与壁画金线在暗窟光线下泛出极为克制、高贵的真金微光！
  - **风化壁画层（Weathered Fresco）**：Cycles 烘焙壁画底层图案 + 叠加 `sandstone_cracks` 剥落法线与微尘遮罩，近看有真实泥皮质感而非光滑贴纸。
  - **袅袅供香与飞尘**：1 个 Instanced 柔雾粒子/香烟丝带在斜射光束中缓慢盘旋升腾。
- **已核验 Poly Haven CC0 素材**：
  - HDRI：`klippad_sunrise_2` / `goegap_road`（大漠晨光 IBL，经石窟高窗方向衰减）；
  - PBR：`sandstone_cracks`、`sandstone_blocks_05`、`sandstone_blocks_08`、`white_sandstone_blocks_02`、`rock_pitted_mossy`；
  - 模型：`namaqualand_boulder_02`（窟门外岩壁自然衔接）。
- **导演节奏与轻互动**：静谧暗窟 → 莲台供灯依次微燃 → 高窗大漠晨光缓缓开启、藻井贴金浮现 → 香烟与金尘轻舞、永久循环；轻挥手掌拂动香烟涡流与两翼长绢幔轻摆。

---

## 3. 4DGS 实拍演员融景体系（消除“贴纸感”的关键）

现有实拍 4DGS（`LatinSolo_Cropped_v2.gsseq` 及即将到来的蒙古/敦煌序列）自带棚拍光照，直接放进强风格场景易显得“浮空、色温割裂”。本设计从四层同时融景：
1. **脚底双重接触锚定（补齐无标定 `.gsseq` 支持）**：
   - `grounding.js` 的 `groundDancer(c, x)` 已有身体软影 + 左右脚接触影，但目前对无 `footContacts` 的本地 `.gsseq` 仅依赖 `animation.contactPatches`；
   - 补齐 `PlySequenceController` 首帧/动态低位切片质心估计（在已有 Worker 排序阶段顺带输出脚部最低 3% 点的 XZ 质心，几乎零开销），确保拉丁/蒙古/敦煌任意实拍序列都有紧贴舞步的真实接触影！
2. **方向性边缘光与地面反光色温注入（`animation.stageLight`）**：
   - 雪原日出：右/后侧强金橘日出轮廓光 `[1.0, 0.56, 0.24]` + 左/上极寒天光冷补 `[0.42, 0.68, 1.0]`，随日出四幕从 `0 → 1.05` 动态渐入，让实拍舞者自然吃上雪原朝阳的冷暖边缘光；
   - 草原：上方天蓝补光 `[0.55, 0.78, 1.0]` + 地面草青暖金反光 `[0.92, 0.76, 0.44]`；
   - 敦煌：高窗暖金光 `[1.0, 0.68, 0.34]` + 窟内暖烛底光 `[0.95, 0.46, 0.16]`。
3. **黑冰/湿岩微倒影与光晕接续**：
   - 复用 `stage-set.js` 的 `setReflection(dancerMap)`，在雪原日出黑冰圈上投出柔和低频的舞者倒影，强化真实空间共在感。
4. **严格深度分层（零穿插/零半透遮挡错误）**：
   - Pass A（写深度，不透明）：地形、岩石、舞坛、石窟建筑、纯几何草束、不透明天空盒（`gl_Position.z = gl_Position.w`）；
   - 高斯渲染器（深度测试 + 按需混合）：4DGS 舞者；
   - Pass C（读深度不写深度，半透明）：吹雪、体积光束、香烟、雪尘、莲灯、实体 MR/VR 操作台与观影区提示。

---

## 4. PICO 72 Hz 性能与显存硬预算表（零静默降画质）

与 27.3 万点 `LatinSolo_Cropped_v2.gsseq`（~85 MiB 显存）并发时，每座舞台的硬上限如下：

| 指标 | `snow-sunrise`（雪原日出） | `golden-steppe`（长风牧野） | `dunhuang-grotto`（大漠梵音） | 红线说明 |
|---|---:|---:|---:|---|
| 静态不透明三角面 | ≤ 42,000 | ≤ 32,000 + 草海 22,000（Instanced） | ≤ 48,000 | 低于现有 `celestial-pavilion`（49,660） |
| 单眼 Draw Calls | ≤ 14（含天空、吹雪、光束） | ≤ 12（草海 1 次 Instanced 绘制） | ≤ 15（藻井/岩壁合批） | 远低于 Adreno 840 CPU 提交上限 |
| KTX2 纹理显存 | ≤ 14 MiB | ≤ 12 MiB | ≤ 16 MiB | ETC1S + UASTC 硬件压缩直解 |
| HDR PMREM 显存 | ≤ 6 MiB（512×256 或 1K HDR） | ≤ 6 MiB | ≤ 6 MiB | 复用现有 `assets.js` 校验链路 |
| GLB 磁盘入库体积 | ≤ 5.5 MiB | ≤ 4.5 MiB | ≤ 6.0 MiB | 严控 Git 仓库膨胀 |
| 过绘与透明通道 | 零 Alpha-Test 草叶；仅 2–3 软光束 + 1 吹雪层 | 零 Alpha-Test，纯几何草束 | 仅 2 软光束 + 1 烟尘层 | 保护移动端 Tile GPU 带宽 |

- **桌面端 HDR vs PICO 档一致感**：统一用 ACES Filmic / `linearToOutputTexel` + 相同的物理光源方向与色温比，桌面仅额外开启柔和 Bloom（高光阈值 ≥ 1.15，避免雪地泛白死曝），PICO 档通过着色器内建的柔和太阳晕与微晶高光保持同等高级电影感，**绝不降分辨率或强切 `lite`**。

---

## 5. 分阶段实施路线图与验收标准

- **Phase 1（资产管线 & 架构底座）**：落地 `fetch_cc0_sources.py` + `tools/stages/pack_stage_glb.mjs`（调用 `gltf-transform` KTX2 + Meshopt 压缩）+ 注册 3 个新 stage ID 至 `show-defaults.json / schema / show_blueprint.py / sync-blueprint.cjs / stage-set.js`。
- **Phase 2（标杆落地：`snow-sunrise` 雪原日出）**：Blender 4.5.3 雕刻/烘焙玄武岩黑冰台面 + 雪原岩峰 + CC0 贴图打包 + `snow-sunrise.js`（微晶闪光、雪脊 SSS、物理日出天穹、吹雪、光束、四幕日出亮场、手势风雪轻互动），用 `dist/LatinSolo_Cropped_v2.gsseq` 做全流程实播与多角度截图验收。
- **Phase 3（`golden-steppe` 草原 & `dunhuang-grotto` 敦煌）**：同步按同等工艺落地草原（纯几何风浪草海 + 云影 + 敖包哈达）与敦煌（莲花石坛 + 贴金藻井 + 风化矿彩壁画 + 高窗佛光），并生成对应大厅封面图与默认演出草稿。
- **Phase 4（全套回归 + 视觉审查）**：
  - `python tools/tests/test-package-ar.py`（核验所有新舞台 SHA-256、LICENSE、无外链、封面齐备）；
  - `python tools/tests/test-show-store.py` & `node tools/shows/validate-show.cjs`；
  - 既有全部舞台与剧场回归测试零退化；
  - Playwright 渲染 3 座舞台多时刻（候场、日出/亮场中、稳定全亮、侧视、背视 360° 无穿帮、桌面 + 模拟双眼 XR）截图逐张目检，GL 错误 = 0，三角面/Draw Calls/显存均落入预算红线内。

---

## 6. 备选方案与取舍说明（Rationale）

1. **否决「纯程序化 JS 几何体（类似 `neon-arena`）」**：虽然入库体积最小，但自然地貌（雪脊、火山岩、莫高窟藻井浮雕）靠代码拼接几何体必然重蹈“五毛塑料感”覆辙；本地已有 Blender 4.5.3 + KTX2 + Meshopt，用 CC0 实拍 PBR + 烘焙 AO 是兼顾极致质感与低体积的最优解。
2. **否决「Alpha-Cutout 交叉草片」做草原**：看似省顶点，但在 PICO 4406×2040 双眼 Tile-based GPU（Adreno 840）上叠加 6 层半透/discard 会瞬间打爆片元带宽掉帧；改用纯几何锥形低面草束（无 `discard`）配合顶点风浪与云影，性能与画面远胜交叉片。
3. **否决「直接把三座新舞台做成外置 `optional-assets`」**：若放外置包，静态站点与编排台/回归测试默认不可见，且用户要长期把这三座舞台作为平台主打剧目；通过 KTX2 + Meshopt 将单台控制在 4.5–6 MiB 直接注册为标准舞台，既防仓库膨胀又确保开箱即用。
4. **否决「雪原日出用纯白雪地作舞池中心」**：纯白高反照率地面在 4DGS 实拍演员脚下会导致严重对比度反转和接触影发灰；改为深色霜覆玄武岩 + 裂纹黑冰台面、四周环抱暖金日出雪原，既符合冰原地质真实感，又最大程度衬托炽热拉丁舞者。
