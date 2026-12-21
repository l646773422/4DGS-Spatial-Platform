# Phase B 舞台技术交叉审阅（Codex GPT-6.3-Astra）

> 说明：原计划由 Antigravity Opus 5.5 执行交叉审阅，因额度暂用尽，按用户指令转由 Codex GPT-6.3-Astra（`high`）完成全量只读源码与 GLB 核验审阅。

审阅基线 `323eef0`，2026-12-21。范围为 `docs/vr-visual-perf/PHASE-B-STAGE-PLAN.md` 第 24–140 行。下文文件名按目录简写，舞台 JS 位于 `ar/xr/objects/stage/`，首映 JS 位于 `ar/xr/premiere/`，建模脚本位于 `tools/stages/`，测试位于 `tools/tests/`。行号按工作区源码。只读解码了三份已发布 GLB，未改资产、运行烘焙或执行会落盘的浏览器测试。所有 GPU 收益、双眼观感、压缩候选体积均**待真机或重烘验收**。

## 总体结论

**退回 v1 修订，按 B0 → B1 独立交付 → B2 分台交付。** 优先试雪原固定方位一维山脊表、草原跳过被遮住的云层、敦煌地面阴影复用与灯光局部筛选。启幕独立开关，最后合入 B1。暂缓天宫全屏合并、芦苇拆批、全局噪声替换和敦煌最近灯对烘焙。维持现有生产默认值。

### P0 阻断与伪前提

| 方案位置 | 核验结果及处置 |
|---|---|
| 计划第 5–8、26、33 行 | 40.3 Hz、P95 27.78 ms、双眼像素数无法反推舞台片元 10 ms、70% 覆盖、150 倍提速、RTT 0.02 ms 或稳锁 72 Hz。计时包住整次 `super.render`，含倒影、A、演员与 C，回调间隔另算。见 `ar/xr/objects/renderer.js:251-265,419-430,440-472`、`measurement.js:219-228,244-248`。先隔离成本再定目标，不能把单次百分比归因于某条指令。 |
| B1-1 | 全材质插值可见度会抹平长柱阴影。实测静态三角形重心最大绝对误差约 0.636。改用静态一维高度表，保留高度、纵深和三层软影乘积，见问题 2。 |
| B1-3、B2-1 | 敦煌 17 个网格有 10 个 AABB 保留全部 12 灯，包括 Fresco、Deck、Pavement、Roof。烟熏无 3.2 m 硬截止。B 通道已有暖照度，最近灯对不能重建多灯叠加或单独亮第一盏，见问题 3。 |
| B1-4、B2-2 | 芦苇实物输出恒为 1，现有草叶亦然。拆批会直接撞上水岸绘制次数断言。XR antialias 布尔量不能证明 4× MSAA，自写 ShaderMaterial 没有自动裁剪回退。见问题 4。 |
| B1-2、B1-4 | 直接包围 `dome`、`hills`、`line` 的像素分支使导数失效。蒙古包有乘性阴影，天宫圆柱有有限深度，普通 alpha 累积会改画面。见问题 5。 |
| B1-5 | 新曲线若改用 `theatreCues` 会改变首拍断言和多处共享效果。当前敦煌首拍后才成对亮灯，草原首拍前光束受到门控。需独立调制入口且按默认剧目来源隔离，见问题 6。 |

## 问题 1 · 周期噪声的适用范围（B1-1、B1-2、B1-3）

**P1，按用途做小范围 A/B。** `display.js:39-70` 的值噪声使用四角散列和三次平滑权重，ridge 是四次旋转、缩放、取绝对值后叠加。线性插值不同于三次插值，先过滤再取绝对值还会压低远处山纹。RGBA 四通道共享一个 UV 和 LOD，不能把任意频率、交换轴、偏移和风动的八个坐标直接并为两三次读取。尤其 `snow-sky.js:36-54,86-107,125-138` 的卷云五次噪声有串行扰动，针云只在有云时再算四次，山面先判覆盖。天空三角形已在远深度测试（`natural-venue.js:109-131`），不能用整屏乘最坏次数。

- **先换**低对比颜色细节，如雪地 streak、crust、山面 chips/fine，草原 dry、patches、patchHeight，敦煌 ochre、niche 细色和屋顶 dusty。见 `snow-ice.js:135-142`、`snow-sky.js:98-109`、`steppe-grass.js:49,68-85`、`grotto-surfaces.js:11,64,146`。卷云先试预合成局部细节，保留主轮廓与动画，检查云量和亮度分布。
- **保留解析基线**的项目包括雪岸 carve/feather、冰裂折射和接岸遮挡、亮斑种子与衰减、冰塔断裂阈值、草地覆盖和采样坐标、草茎单元散列及宽度、金箔闪点。见 `snow-ice.js:35-60,74-82,95-119,172-186`、`steppe-grass.js:41-60,74-81`、`grotto-light.js:51-66`。pebble 和 offset 同时改变覆盖与法线混合，stalk 参与 `fwidth`，改动需单独验证；`terrainSun` 已按档位分 2/4 tap（`steppe-grass.js:5-13`）。
- **采样约束**。256² RGBA8 基层 256 KiB，完整 mip 为 349,524 B，独立数据纹理用 NoColorSpace、Repeat、线性放大、显式生成 mip 加可用 mip 的缩小过滤。每格若用 4 texel，周期仅 64 格，在 126 格/m 上约 0.51 m 就重复。可选无缝周期格点加半 texel 中心和三次坐标重映射，或预滤波整张连续场。两者分别测，检查 ±π 接缝、掠射远景、循环相位和双眼移动。8 bit 每级约 0.00392，陡阈值和闪点会放大误差。用 highp 坐标，长场时间由 CPU 按纹理周期约化，禁止先 fract 再求导。
- 分支前算连续坐标梯度，支内用 `textureGrad` 或有依据的显式 LOD。坐标经上一级噪声扭曲时需传播真实梯度或验证保守 footprint。不能在 `lake`、`heavens`、scratch 的条件调用里直接塞隐式 mip 读取。只共享生成算法和只读字节，每个 set 持有自己的纹理与释放责任。核查活动 sampler 上限、启动时间、GPU 片元与带宽，Adreno 缓存命中率无法由源码推出。

## 问题 2 · 雪原选 β 的静态一维表（B1-1）

`build_snowfield_sunrise.py:16-44` 以 176 方位、23 圈铺平 Deck，中心扇半径仅 0.14 m。Drifts 共享 2.30 m 边圈并延伸至 21.82 m。玄武岩有 0、0.56、0.96、1 四层剖面及导入岩石，风铃和冰锥有长轴段（同文件第 47–92、146–160 行）。`snow-ice.js:9-13,108-128,145-152,168-188,192-214` 说明 Glacier 未调用 shine，Chime/Crystal 仍调用。山脊平滑半宽 0.00466 rad，距 46 m 时完整垂直过渡约 0.43 m，山口横向还受轮廓斜率影响（`natural-light.js:123-139`、`snow_maps.py:109-132`）。

**只读数值复核**。用仓库 `meshopt_decoder.module.js` 解压 POSITION 与索引，按 signed normalized 和节点 TRS 还原 StageRoot 米制坐标。使用发布 GLB 的 FP16 rings，在 `solarAge = -2,-1,-0.5,-0.25,0,0.25,0.5,1,1.5,2,2.5,3,4` 逐三角形比较重心原函数和三顶点平均，取最大绝对差。β 列用同批重心比较 2048 点线性采样，表值经 Three DataUtils 半精度往返，角度仍按原公式。均为 JS 数值诊断，四舍五入到 0.001，未乘局部遮挡、未作像素加权，活动件取初始姿态。

| 发布网格 | 顶点 / 三角形 | 最长边 m | α 误差 | β 误差 |
|---|---:|---:|---:|---:|
| Deck | 4049 / 7920 | 0.140 | 0.004 | 0.001 |
| Drifts | 8976 / 17600 | 0.932 | 0.261 | 0.009 |
| Jointed basalt | 4704 / 2240 | 2.172 | 0.636 | 0.007 |
| Sentinel | 12525 / 4679 | 2.032 | 0.622 | 0.007 |
| IceChimes | 1598 / 892 | 0.575 | 0.019 | 0.002 |
| ChimePrisms | 672 / 336 | 1.260 | 0.430 | 0.003 |

**做法**。太阳方位固定 −10°，仅高度随时间变化（`snowfield-sunrise.js:16-23`、`natural-light.js:16-20,88-108`）。令水平单位向量为 d，垂线 n，s = dot(p.xz,n)，b = dot(p.xz,d)。每环 R 的交点为 n·s + d·k，其中 k = sqrt(R²−s²)，距离为 k−b。加载时在 [−22,22] 等距取 2048 点，用原 `sampleProfile` 预存三个交点高度到一张 2048×1 RGBA16F（16 KiB，夹边、线性、无 mip）。按半 texel 对齐一次采样，在片元用当前 y、b 和三段距离复原坡角，再乘原三项 smoothstep。先省方位 atan 和两次读取，太阳仰角做 uniform。另设实验比较以 tan 差角公式近似窄过渡或第二行存距离，分别量化误差。128² XZ 纹素跨度 0.344 m 且不能区分同 XZ 高低表面，无需逐帧 RTT。方位可变、越界或表失配时走原函数。

保留 `bankSun` 接缝、`atlas.b` 局部坡度与 fwidth、演员阴影和 CPU incident。天空仍需原 skyline。将表挂到 `natural-venue.js:154-176` 读出 profile 后、材质复制 uniforms 前，随 set 进入 `stage-set.js:20-62,129-146,202-207`。禁止在逐眼借用 FBO 内烘焙（`three-stage-host.js:150-176,214-236`）。扩展 `test-natural-light.cjs:64-120` 的合成样本至真实轮廓、移动风铃、两侧接缝和连续日出，另测 GPU 插值精度与旋转时的最大误差。

## 问题 3 · 敦煌的筛灯、藻井和烘焙（B1-3、B2-1）

### 筛灯实际能省多少

`build_dunhuang_grotto.py:20-52` 只建一次墙面 batch，两侧各三段、后墙两肩、前门两侧共十面板都写进同一个 Fresco，Niche 单独一个盒。Roof 单建，Pavement 一四边形、Deck 144 扇面（第 84–85、202–209 行）。12 灯来自第 235–250 行的六组左右坐标。以下按 GLB scene.extras.lamps 对**每个节点**计算点到 StageRoot AABB 最短距离平方 ≤ 10.32，再用 Three Triangle.closestPointToPoint 逐面交叉验证。数字为保留灯数，括号内为灯索引，从 0 起。

| 节点 | AABB | 精确球与三角形相交，初始姿态 |
|---|---:|---:|
| Fresco、Pavement、Lacquered beams、Blown quartz、Twelve offerings、Flying silk | 12 | 12 |
| Deck、Lotus pedestal | 12 | 10（0–9） |
| Painted vault / Roof、Worn gold leaf | 12 | 10（2–11） |
| Sanctuary / Niche、Flame relief | 4 | 4（8–11） |
| Passage、Wind cut bluffs 两个 Cliff | 2 | 2（2、3） |
| Interlocking squares、CaissonLotus、ThreeHares | 0 | 0 |

AABB 只消掉 72/204 个“网格 × 灯”组合，不能按此比例估帧时。Roof 檐口低到 3.68 m，高处 Coffers 与横跨整窟的 Lacquered beams 同材质。必须用节点局部到舞台的完整变换，按节点传候选，不能按 finish 合并。运动件保守包络，Silk 有顶点位移（`grotto-surfaces.js:253-278`），旋转节点见 `publish-v2.py:16-18,100-119`。保留全局 wick 顺序，另传索引，避免破坏火焰、接触阴影和灯对节拍。测试少量固定循环上限与动态索引，检查新增编译、寄存器和分支成本。

**P2，优先改热点。**

1. `grotto-surfaces.js:186-225` 显式复用一次 sunPool。按 `grotto-light.js:27-32` 和 `sun-shadow.js:52-69` 在 beam 为零时可直接返回零，原代码只在投影有效时才读四次，编译器也可能已合并。另有六对灯座距离循环，须单独计，不能把接触影并入全体 AO 后再乘一次。
2. Fresco 重心平均仅 2.22 盏在半径内，样本最多 4 盏，不能拿该样本上限硬截断。试按局部 X 符号和 Z 分区的保守候选列表，分区与灯球相交即保留，跨轴区注意 ±2.446 m 的灯可照过中心。用同一原公式逐灯检验，避免另拆 draw。也可先按高度剔除所有 `p.y > 1.01 + sqrt(10.32)` 的像素。
3. 烟熏是 `q.y` 窗口加横向高斯尾部，无 r 截止、无 wick.w（`grotto-surfaces.js:13-28`）。B1 可在加载时算 2280 个 Fresco 顶点的烟熏属性，或单独的连续贴图。按原公式在 3976 个三角形重心比较，顶点插值绝对误差 P95 约 0.0157、最大 0.0396，需验近景。B2 可复用墙面未读的顶点色通道，核查 BYTE_COLOR 量化（`scenery.py:41-46,120-121`）。原矿物 UV 重复裁剪，不能将位置相关烟熏直接乘进共用贴图。

### 512² paintedSilk

**P1，可做，需单列显存。** `grotto-surfaces.js:99-149` 的奇偶格决定图案周期为 2×2。只烘无扰动线性颜色，采样用 `(q*scale + texel.xy*.021)/2`，保留斜面选轴、边带、风化、dusty、gilding 与灯光。ridgeNoise 在函数外。最细 0.004 半宽在每格 256 texel 下约 1 texel，建议超采样、无缝边缘和线性 mip，比较斜视、仰视与原 `softLine` 屏幕滤波。Canvas 色域与预乘、RT 色调映射都需显式控制。

新增 RGBA8 含 mip 约 1.33 MiB，和噪声共约 1.67 MiB。普通 DataTexture 进入 textureBytes 和分配数，不进 ktx2Bytes，`test-triptych-xr.cjs:101-130,157-170` 没有固定纹理张数，仍卡 KTX2 24 MiB、环境 6、PMREM 峰值 16、GPU 峰值 175、加载估计 215 MiB、释放及 GL 错误。桌面另见 `test-triptych-visual.cjs:95-106`。RT 纹理会被 `stage-set.js:29-30` 排除，必须单独计目标和临时内存、清理 abort/异常/卸载，恢复 framebuffer、viewport、scissor 和颜色状态。首选离线算法在运行时生成普通数据纹理，分片可取消，材质创建前挂入，禁止复用外部目标。

### B2-1 放弃最近灯对编码

- `build_dunhuang_grotto.py:275-301` 已把 12 个 POINT 放入 Cycles。`scenery.py:231-266,289-315` 使用白材质 DIFFUSE 的 DIRECT + INDIRECT，并在 UV1 采位置。位置是 Blender 坐标，按 `scenery.py:16-17` 逆转至 (x,z,−y)。`natural_bake.py:108-117,228-237` 的 RGB 已是 AO、蓝端和红端辐照度平方根，A 固定 1，最终 atlas 关闭 Alpha。`grotto-light.js:7-25` 平方还原后另加随扰动法线、距离和每灯权重变化的解析项。直接覆盖 B 会破坏环境暖色，二次烘入又可能重复计光。先用有灯/无灯差分分清贡献。
- 即便 A 成功写出，双线性、mip、UV 岛扩边和压缩都会混合离散编号。第 0、1 号同对却不同亮度，各灯有独立相位、手势和拍点（`dunhuang-grotto.js:10-20`）。“总能量 × 最近对”无法同时重建两灯交界、单侧首灯及摇曳。**保真首选保留 RGB 和局部逐灯计算**。若接受近似，先烘静态烟熏和非方向细节，试验连续的远场贡献或分组权重，近场、点灯过渡和移动件保持解析。独立无灯基底加静态全亮图只适于明确接受减弱闪烁的版本。不能承诺等价 O(1)。
- `grotto_maps.py:43-55,68-94` 中 decay 的 A 已供盐蚀使用（`grotto-surfaces.js:7-21`），pavement-mr 的 B 虽为 0，却是重复 UV0，无法直接承载世界照度。若做 RGBA 原型，仅给敦煌分支开启 Alpha，输出真正的非预乘数据，验证 A=0 处 RGB、PNG、Basis、转码和 GPU 回读。公共入口 `natural-venue.js:102-106` 只读 .rgb，需显式传 A，避免额外采样和破坏其他舞台。
- `publish-v2.py:177-192,198-233` 的 bake 走 UASTC、RDO λ=3、Zstd 15、线性 mip，base 走另一套编码。已发布 bake 的 KTX2 bufferView 为 2,071,790 B，2048²、12 级。固定块长度无法保证 Zstd 后大小不变。若其他字节不动，替换后上限约 2,215,126 B，还要留对齐和几何变化。先在隔离输出压缩多组，仅对目标图调参，优先评估次要外景法线等，检查暗部色阶与岛间渗色。实包达标前不能判可行。

## 问题 4 · MSAA、芦苇与草卡（B1-4、B2-2）

**P0，显式双路径。** `ar/spatial/webxr-host.js:9-14,160-174` 仅对 Direct 请求抗锯齿，context 本身关闭 AA。[WebXR 的 antialias 定义](https://www.w3.org/TR/webxr/#dom-xrwebgllayer-antialias) 允许实现自行选技术。[OpenGL ES 3.0 §4.1.3](https://registry.khronos.org/OpenGL/specs/es/3.0/es_spec_3.0.pdf#page=187) 规定 SAMPLE_BUFFERS 不为 1 时覆盖转换不生效。Three r170 本地 `ar/vendor/three/build/three.module.min.js:6` 的 setMaterial 切换 SAMPLE_ALPHA_TO_COVERAGE，裁剪逻辑在 alphatest_fragment，手写 GLSL 不会自动执行。单样本下关混合、开深度写且不 discard 会把透明区也写进颜色和深度，ANGLE 也不能依赖自动补救。

- `desktop-target.js:325-341,362-378` 的 RGBA16F 和 RGBA8 均单样本。对绑定后的实际 A 目标，在合法 XR 帧内冷路径查询 SAMPLE_BUFFERS 与 SAMPLES，按目标类型和会话更新，勿逐眼同步读或长期持有 XR FBO。`three-stage-host.js:150-177,200-218` 以 pass 和颜色空间预热，新增变体须同步缓存和提前编译。`ar/gaussian-renderer.js:620-629` 是深度 blit 探测，不能当 Direct 已探测。检查 `ar/spatial/gl-state.js:52` 和原生绘制恢复。
- 仅真实多样本且允许时输出连续覆盖 alpha，保留未预乘颜色，核对 resolve 后背景 alpha、演员边缘、双眼与 MR。无 MSAA、`xrMsaa=0`、桌面、浮点路径、探测失败时显式阈值 discard，存活片元输出 alpha=1；需先求所有导数，mip 保持覆盖率。覆盖掩码不保证输出 alpha=1，`test-triptych-xr.cjs:101-104` 要求两眼至少 99.9% opaque。出现透底即回退。
- **天宫先不拆。** `pavilion-life.js:10-36,58-77,96-101,167-194` 以正负高度交织 288 根实物和 80 根逐眼投影，实物轮廓已由几何表达且 alpha=1，透明材质未关闭默认深度写。拆为两批会让满档水岸从 3 到 4 draw，低特效从 2 到 3，违反 `test-pavilion-water.cjs:253-257`。若证实倒影挡物，另试合并其他批次或有条件调整结构，保留原 lite 前 192 实例的岸线分布和倒影顺序，不能靠放宽测试过关。
- **草原先小样。** `build_steppe_horizon.py:44-73` 是 480 簇 × 5 叶 × 3 四边形 × 2 = 14,400 **三角形**，实际 2400 叶，8–19 mm 是横向偏移参数。两片平交叉卡每簇 4 三角形，400–600 簇为 1600–2400，另加弯曲分段会翻倍。卡片扩大矩形覆盖，丢弃和 A2C 都不能消除已执行的片元成本。优先近景保留弯叶、远处少量贴形卡，比较过绘、视线遮鞋、背光、风动和俯视穿帮。
- `steppe-grass.js:94-116` 依赖双面法线、tile.y² 根部固定、风和手势，公共输出 `natural-venue.js:102-106,142-151` 写死 alpha=1。需要专用覆盖输出，保留 `reconstruction.js:32-40` 所依赖的着色器注入点并验证扫描线。Grass.map 正供地面和远山 aerial，不能覆盖（`steppe-horizon.js:14-19`、`build_steppe_horizon.py:193-200`、`steppe_maps.py:14-32,91`）。可仅改 Grass 的 mr 引用，用小型线性 RGBA 图装法线 XY、色偏和覆盖，保留其他材质原映射。另查白材质 Cycles AO 是否烘出整块矩形黑影，必要时剔除卡片投影或用匹配的遮罩代理。

## 问题 5 · 天空合成与经典台（B1-2、B1-4）

### 草原可先做保序延迟着色

`steppe-sky.js:145-166` 的地面在 44–67 m 渐隐，必须保留 `d.y<−0.001 && r<67` 和连续权重。反向顺序为地面 → 46 m → ger(−.516)、ger(−.409)、ger(−.637) → 76 m plateau → 150 m → 400 m peak → dome，**两只 kite 最后按原顺序覆盖**。各层雾保持在原颜色内部。蒙古包先加烟、再乘投影、再混帐体（`steppe-sky.js:77-129`）。用仿射层 `Cout = B + T·Cin`，普通层 B=αC、T=1−α，纯阴影 B=0、T=阴影乘数。由近向远累加 B 并连乘 T，不能漏乘烟本身或把影子变成不透明黑。保留切平面视差、边界判断和门帐覆盖。

`steppe-sky.js:5-16,38-56,62-75,156-160` 的边界、UV、spot 梯度以及峰顶横向接缝修正须全 quad 计算。`steppe-weather.js:39-52` 的 dome 内仍有 dFdx/dFdy(q) 和隐式 skyLUT 采样，先外提 q 和尺度，固定单层 LUT 用 textureLod 0。不要在这些导数前 return。优先只推迟昂贵的云层求值，或保留原顺序，先算全部遮罩后仅在有透射时算 dome，再逐层验证收益。天空原已受远深度测试，俯视被地表遮挡时收益可能很小。

### 天宫保留独立水面，暂缓全屏合并

`pavilion-sky.js:177-204,207-235,238-282,294-315` 只有月夜盒使用远深度，38/24/14 m 山环已按每扇区山峰上界裁几何，10 m 云海有上下界。均透明、单次、测试深度且不写深度。合并可少 4 个提交，却可能让全屏新增四次求交。单个远深度片元也无法同时表达近云在某不透明物前、远山在其后。保持独立几何更稳，先试山面低覆盖时跳过 facet、rock、gully，保持轮廓 fwidth 在外。

若试合并，按每眼 StageRoot 位置求各环交点、原高度偏移 −0.38 m 和对应方位，检查眼在环外、沿接缝、反向与深度遮挡。原 `pavDisplay` 逐层变换颜色、加抖动并乘 pavilionFade（`pavilion-sky.js:166-176`），统一线性合成后再映射会改变 SDR 与半揭幕。保留 `pavilionReflectionGLSL`、同一 atlas、wind、stageDetail 和水面逐眼反射方向，不能换屏幕采样（`pavilion-sky.js:49-75`、`pavilion-water.js:149-156,180-185,240-269`）。`test-pavilion-sky.cjs:22-29,93-106,128-148` 只要求非镜面 ≤5 draw、≤5000 面，允许合并，但只传简化 uniforms，要求一张纹理、释放归零、视差、运动、静止、渐隐、月亮位置及倒影宽度、降档恢复。另加真实遮挡物测试，原测试没有覆盖所有深度关系。

### 其余经典台逐项裁决

- **赛博星轨**。`cyber-observatory.js:68-102` 的 base 在 r≥1.878 已被珐琅覆盖，可试跳过轨道颜色与尾光。数码管和轨道都调用 `venue.js:25-31` 的 fwidth，直接套半径 if 有未定义导数。先算连续场及宽度，再分支求亮度，或用独立带状几何实验。数字范围须包含近裁、掠角和 AA 外扩。若 SDF 仍需全算才能取导，收益可能很小。
- **心动竞技场**。`arena-surfaces.js:83-108,121-131` 的木纹梯度、花键、径向、band 和 polish 已服务多个分支。保留导数在外，试延后仅外圈用的 brush 纹理采样并传显式梯度，检查 atan 接缝。禁止按“七项”删导数。先剖析寄存器与采样成本。
- **深渊与棱镜**。`abyss-light.js:168-196,282-308` 的 25 m 雾已 BackSide 且低档关闭，两层在不同深度产生视差；`mist` 在第 61 行用隐式纹理，先试整 draw 的可见性判定。四帘实际共一个单 pass mesh，低档只画前两段（`abyss-sky.js:7-35,260-278`）。天文台与棱镜已有 XR 上限，通常 16 px，点数随档位为 6300/2400、3600/1650，深渊 5450/2170 且上限 19（`lens.js:22-28`、`stage-set.js:76`、`observatory-sky.js:178,296`、`nova-atmosphere.js:147,250-252`、`abyss-sky.js:230,277`）。先统计实际触顶比例和亮度，勿把缩星降质记作等画质优化。
- **剔除审计**。只渲染背面会暴露原本被自身正面遮挡的内壁。用真实双眼、原深度与材质基线对比单对象切面前后差图，覆盖转身、低头、近穿、移动、降档、MR、半重建。Three 会按材质设状态，不能只在 draw 外设 FRONT。重点区分双面薄片和封闭体，核对 `grotto-surfaces.js:228-257`、`steppe-life.js:77-87`、`neon-arena.js:42-55,69-72`、`arena-lights.js:93-113`、`observatory-lift.js:381-382`。已有 forceSinglePass 的对象没有第二次整批绘制。`reconstruction.js:18-25,42-51` 克隆 stable，改 side 会牵连变体，显式保存原 side，仅原为 DoubleSide 的重建体继续双面。

## 问题 6 · 八台专属启幕的边界（B1-5）

**P0，不能仅按 stageId 或 clock.time 判定。** 内置三台 first-light、交互候场、连续播放、默认关闭全部蓝图特效，经典台由缺省值派生 statue-awaken（`ar/xr/show-blueprint.js:21-41,220-234`、`ar/xr/show-defaults.json:12-13`、`test-stage-registry.cjs:36-44`）。长序实码为普通 20 s、变体 24 s，整体偏移锚点（`ar/xr/show-timing.js:1-19`），13.5 s 也可能仍在序章。候场、点签后 0.82 s 和返回候场都有 opening 状态，returnAge 会过渡，不能用 opening 是否存在代替是否在演（`entrance.js:24-55,114-139`、`scene.js:113-135`）。

1. 在载入时明确传入未覆盖内置剧目的来源资格，结合 `builtin && !overridden`、实际 show/舞台一致、标准短场和默认模式。检查静态/动态库差异（`ar/xr/show-library.js:20-44`）。排除编辑器、导入/副本/同 ID 覆盖、长演、非默认 entryMode、长序、候场和减少动态。保留本地换演员的内置剧目测试。热更新时重新判定，不靠 revision=0 猜测来源。
2. 在 `scene.js:67-89,508-535` 已有单次 tick 和最终求值基础上生成独立只读状态，勿改 `entryLighting` 原返回语义、冻结对象和 `directStage` 的 zones、lightIntensity（`score.js:41-59,67-86`）。`stage-set.js:70-85,159-188` 创建一次 Vector4，每帧在 spectacle 和 set.update 前写值或全零复位，避免跨台残留。用绝对演出时钟求 0–9 s 包络，不依赖 playing、墙钟或循环片段时间，9 s 前平滑归零，w 也必须中性。不要覆盖 `uniforms.clock`，它在 `venue.js:115-124` 还会按 reduced/tide/主场重写。以原材质局部调制实现，独立 uniforms 集合须显式传递，禁止在首拍临时编译。
3. 保留 `spectacle.js:258-282,324-338` 的 evaluated.effects、动态预算和交互，勿为经典台伪造 theatreCues，数组即使全零也会让 `!!cues` 为真。禁止开启已禁用的 star-core、粒子或追光。零新增 draw 需按时刻核对，提前使隐藏对象 visible 也会增加该帧提交。

| 台 | 可行改法与冲突 |
|---|---|
| 雪原 | `snow-ice.js:71-82` 的 heating 乘日照，2–4.8 s 夜间金纹需小幅独立自发光，不能只放大原值。`snow-sky.js:74-82` 闪光中心是 5.75 s、时间尺度 0.035 s，保留太阳边和舒适模式。`snow-air.js:40-45` 的光束有独立门控。 |
| 草原 | `steppe-horizon.js:21-31` 原 opening 只在 4.84–6 s 变化。passage 同时控制天空、地面和演员，`steppe-weather.js:25-31,47-53` 的 beam 乘首拍 spot，`steppe-life.js:193-195` 也受限。1.5–5.2 s 应共用独立扫光权重并同步 CPU incident，不能只改 passage.x。 |
| 敦煌 | `entrance.js:129-137` 的 y 到 6.6–8.1 s 才上升，`dunhuang-grotto.js:10-20,38-41` 还在 8.6–9.8 s 才启 gilding。新 burn 保留第 0 盏单亮，2 s 后按显式对序驱动剩余 11 盏，保持满亮到旧曲线接管再淡出，避免熄灭后二次点亮。原顺序按灯台索引，非观众距离顺序。共用 wick 同步 `grotto-air.js:10-41,69-75` 的火苗和池光，藻井增益不能重置后续原 gilding。 |
| 天宫 | 18 灯按两岸近远成对排列。用同一 lampField 驱动灯体和水中反光，另算环形相位，保留无仪式时原序（`pavilion-lamps.js:6-42`、`pavilion-water.js:240-269`、`test-pavilion-lamps.cjs:88-97`）。 |
| 棱镜 | 在 Ribbon 角坐标和已有光锥相位叠加，保留真实折射可见条件、hold、低档 2 束及关闭特效路径（`prism-nova.js:178-215,313-336`、`nova-atmosphere.js:250-252`）。 |
| 深渊 | 以现有四段几何赋相位，不新增四次 draw。低档只保留两帘，避免修改潮汐 freeze 时钟及雾开关（`abyss-sky.js:33-48,260-278`、`abyss-light.js:296-309`）。 |
| 天文台 | 盘面三条椭圆、实体子午环和升降机构分别求值。短时相位偏移须回到原时间，保留原 alignment、舒适锁和升降位置（`cyber-observatory.js:68-79`、`observatory-rings.js:79-88`、`observatory-lift.js:388-401`）。 |
| 竞技场 | 以 gl_InstanceID 给灯头、光束和光斑共用相位，避免只改灯壳或重开已禁光束。保留拱门重建与分区可见性（`arena-lights.js:14-44,90-114`、`neon-arena.js:69-95`）。 |

**验收缺口。** `test-natural-light.cjs:18-33`、`test-triptych-visual.cjs:193-197,239-274` 要求候场稳定后 t=0、solarAge=−6，0.82 s daylight<0.35，6 s cues 前三项 [1,0,0] 且第四项>0.9，10.4 s 全 1，另测日轮位置、冰面均值和亮斑。`test-triptych-xr.cjs:105-123,139-143` 在 1.3 s 检查两眼水平 2.6%–31% 区间 R>210 且 G>115 的像素各超过 2 个，无法证明其余 11 灯熄灭。增加 wick 数组、灯池分区和双眼暗部断言。补测 0、点签、2、4.8、5.75、6、6.5、8.6、9±ε、10.4、13.5、60 s，seek 往返、暂停、重播、换台、MR 和长序。13.5 s 以同一优化版本只切仪式开关，比较双眼像素与状态，再与整个旧版比较质量，不能混为一组。实际稳态统计按 openingDuration 等窗口（`measurement.js:60-61,244-248`），没有固定在 13.5 s。

`test-blueprint-runtime.mjs:163-194,205-210` 覆盖 13 s 热改、7 s 新首拍及停用交互，`test-stage-director.cjs:14-43,51-76` 测预热、暂停、seek 与自适应。另跑 `test-intro-timeline.cjs:30-49`、`test-intro-presets.cjs:109-135`、`test-intro-xr.cjs:48`、`test-intro-recovery.cjs:65`、`test-intro-vault.cjs:173-186`、`test-intro-book.cjs:87-101` 及 title 测试。这些回归不能替代八台 0–9 s 和中性帧新断言。

## 问题 7 · 交给 Codex GPT-6.3-Astra（非 fast）的执行清单

### B0 与 B1，先独立合并

1. **B0 建基线**。冻结版本、设备、演员、轨迹、分辨率、实际采样数、foveation、反射及 AdaptiveQuality。每项独立开关，原值默认。固定视角与转头分别做全场、启幕和稳态。若扩展 GPU timer，避免同目标嵌套查询，异步读取并排除 disjoint，缺计时器时用同工作量配对对照，不能宣称切出纯舞台毫秒数。
2. **B1a 小改**。敦煌 sunPool 复用和零 beam 早退，按节点验证灯列表，单测首灯、全亮、手势、接触影。独立试烟熏顶点属性与局部筛灯。对照原始 shader，未收敛项不推广。
3. **B1b 自然台**。先雪原一维表，再草原延迟 dome，再按材质逐项试噪声和藻井纹理。每项跑 natural-light、stage-display、triptych-visual、triptych-xr 及 20 轮加载、取消、切台和释放。XR 测试需准备 `LATIN_GSSEQ` 或本地序列（`test-triptych-xr.cjs:35-37`），模拟双眼仅验证正确性。
4. **B1c 经典台**。依次做天文台、竞技场导数安全的局部实验，背面和点径统计，天宫山面早退，深渊雾和帘幕覆盖分析。分别跑 pavilion-sky/water/lamps、observatory、abyss、nova、arena 对应回归。天宫单 pass、芦苇拆分和草卡均不作 B1 必交项。
5. **B1d 独立启幕**。按问题 6 的来源门控和时钟先实现纯函数，再逐台接入，比较开关两侧的 draw、亮度、轨迹、编排与中性帧。保持 schema、show.json 和演员时序。运行蓝图、剧场、编辑器、intro 与静态包回归。
6. **B1 验收**。按 `AGENTS.md:303-309`，同一 PICO 同素材同画质逐项开关交错至少五对，预先选主指标，记录实际开关、工作量、丢帧、P95/P99、温控降档、显存和 GL 错误。星穹剧场 Direct 0.85 与 clear 1.0 分开，轻量重试不得混入，保留 full、steady、continuousSteady 及分段。72/90 Hz 稳态 P95 ≤13.89/11.11 ms，转头与双眼由佩戴者核对。未通过或缺测保留原默认，不能将 B2 改模收益计入 B1。

### B2，按台分支验证资产与运行时

| 已发布资产 | 三角形 / GLB 字节 | 距 55,000 面 / 6.5 MiB 余量 |
|---|---:|---:|
| 雪原 | 40,868 / 6,406,120 | 14,132 / 409,624 B |
| 草原 | 43,162 / 6,563,320 | 11,838 / 252,424 B |
| 敦煌 | 41,462 / 6,672,408 | 13,538 / 143,336 B |

证据见 `ar/content/stages/catalog.json:221-227,258-264,295-301,1056-1058,1194-1196,1332-1334`。按 `tools/build/package-ar.py:27-36,309-315` 汇总 catalog、封面和锁文件，当前三台 36,088,276 B，距 36 MiB 余 1,660,460 B，另卡单台 14 MiB、封面 200,000 B。`natural_bake.py:201-223` 限三维半径 22 m 和三角形总数，`test-triptych-xr.cjs:24-31,127-130` 按每眼累计舞台调用 ≤28、三角形 ≤55,000，含附加效果，不能把 GLB 余量全部用完。

7. **B2 基线重建**。核对 `fetch_cc0.py:14,102-112` 缓存与锁定摘要，缺失才按锁获取，不重锁。先复现未改原版的模型、色彩和预算，再单台用 `triptych.py:47-77` 的 `--offline --device OPTIX --steps bake pack register`，跳过默认 music。pack 会直接复制发布资产，先在隔离工作区操作。核对 `publish-v2.py:195-239`、`triptych.py:29-44`、`tools/build/package-ar.py:223-257,279-315` 的 Meshopt、KTX2、UV1、切线、动画、HDR、字节数、摘要与双入口，跑 `python tools/tests/test-package-ar.py` 及仓库回归。
8. **B2-1 敦煌**。先比较 B1 剩余热点和单图压缩实验。优先静态烟熏、细节，拒绝最近灯对方案。若片元收益不足以抵消精度和资源成本，保留 B1。
9. **B2-2 草原**。先独立验证草卡与回退，再决定是否投入释放面数。63 块自建石之外已有 1830 面目标导入石，按投影大小给近石倒角和加段，远石保留。经幡绳已有 0.38 m 下垂和旗面分段，转经筒 28 边，风马厚 14 mm（`build_steppe_horizon.py:76-105,119-150,154-185`）。细化风马浮雕、边缘、系点和近旗，保留轮轴、根部 UV 和视线。草生成共享随机流，换算法会牵动后续敖包，固定分流并对照摆位，更新面数和 blades 统计。
10. **B2-3 雪原**。先风铃、近景柱顶，最后冰塔。风铃环已有 32 段和 bevel，玄武岩已有收顶，冰塔已有四层且约 16–20 m 远（`build_snowfield_sunrise.py:47-63,112-159`）。按实际观众眼位测角尺寸，模型 pivot 到舞台原点的距离不能代替观众距离。保留 IceChimes/ChimePrisms 与 PrayerWheel/WindHorse 等命名、父子轴心和旋转净空。逐台重烘 AO、地平线、法线与反射环境，复测预算、视差、轮廓及 B1 山脊误差。每次只合入一台经验证的资产与匹配运行时，保留可回退版本。
