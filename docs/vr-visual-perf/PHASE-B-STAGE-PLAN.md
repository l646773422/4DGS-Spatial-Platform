# Phase B：全 8 座舞台 GPU 性能大手术、VR 1:1 质感精修与分场景专属启幕方案（v1 · 待 Opus 5.5 交叉审阅）

> **背景与真机依据（2026-12-21 PICO Space Pro `B3110` 13 组实测 + `323eef0`）**：
> - Phase A 已证明 **Direct 路径硬件 MSAA（`layerAntialias=True`）+ `fixedFoveation=0.5`** 在 PICO Space Pro 上**零报错、零显存暴涨、零帧率回退**，且显著消除冰锥/冰山轮廓锯齿，现已设为星穹剧场默认配置（`323eef0`）。
> - 但真机数据同时暴露了舞台端仍未解决的硬瓶颈：即便搭配 1.7 万点内置 `id01`，`snowfield-sunrise` 稳态也仅 **40.3 Hz（P95 27.78 ms）**，说明纯舞台片元在 900 万像素（`4406×2040`）下仍消耗约 **10 ms**；此外 Phase A 对敦煌仅 −1.06%（未收敛），对天文台（+4.88%）与心动竞技场（+8.00%）引入了轻微回退。
> - **Phase B 目标（聚焦舞台端，演员端由其他同学并行推进）**：
>   1. 将三座自然重台（雪原 / 草原 / 敦煌）纯舞台耗时再砍 **35–60%**（目标 PICO 真机 **≤ 5–6 ms**，使 `id01` 稳锁 **72 Hz**、高点数真拍演员跃升一档 VSync）；
>   2. 消除经典 5 台冗余叠绘与 Phase A 微小回退，充分利用默认开启的 4× MSAA（如 `alphaToCoverage` 芦苇/草簇）；
>   3. 利用已有 Blender 4.5.3 + RTX 5070 Ti OptiX 工具链，精修近景 VR 1:1 英雄建模并离线烘焙敦煌静态 12 灯与草原草簇；
>   4. 在不修改内置 `show.json` / schema 的前提下，为全部 8 座舞台打造辨识度鲜明的**分场景专属启幕仪式**，彻底告别「一束光打下→开跳」。

---

## 一、两波推进架构（B1 零重烘立效 + B2 离线烘焙与英雄建模）

为避免风险耦合，Phase B 拆分为严格先后衔接、各自独立可验的两波：
- **Wave B1（纯运行时着色器/管线大手术 + 全 8 台专属启幕）**：**零 Blender 重烘、零 GLB 体积增长、零外网素材依赖**，覆盖全部 8 座舞台，可直接交付真机实测验证帧率跃升。
- **Wave B2（Blender 4.5.3 OptiX 离线烘焙 + VR 1:1 英雄建模精修）**：基于 `dist/stage-tools/` 已有完整环境（Blender 4.5.3 + `basisu.exe` + `gltf-transform` + RTX 5070 Ti OptiX），拉取一次锁定 SHA-256 的 CC0 Poly Haven 原料后，对雪原、草原、敦煌做结构级烘焙与近景建模精修（严守单文件 `<= 6.5 MiB`、单台 `<= 55,000` 面、KTX2 `<= 24 MiB` 等全部硬门禁）。

---

## 二、Wave B1 详细设计（全 8 座舞台零重烘性能优化 + 专属启幕）

### B1-1：共享硬件双线性周期噪声纹理 + 雪原 `sunVisibleAt` 去逐像素射线求交
- **问题根因**：
  1. `snow-ice.js:9-13` 的 `shine()` 在 `Deck`、`Drifts`、`Basalt`、`Chime`、`Crystal` **全部像素（约 70% 屏幕面积）** 上调用 `sunVisibleAt(skyline, q, sun)`（`natural-light.js:137-139`），每像素做 **3 次 `textureLod(skyline)` + 3 次 `sqrt` + 6 次 `atan`**！实际上每帧太阳方向 `sun` 是常量，且舞台内顶点范围 ≤ 22 m 而山脊环远在 46/90/180 m，逐像素解析 3 层圆柱求交纯属巨大算力浪费。
  2. `snow-sky.js:36-52`（卷云 `cirrus` + `needles` 9× `rockNoise` = 36× `hash21`）、`snow-sky.js:96-122`（每层山脊 4× `rockNoise`）、`snow-ice.js`（每像素 3–5× `rockNoise`/`ridgeNoise`）、`steppe-grass.js`（草地每像素 8× `rockNoise` + 2× `hash21`）、`grotto-surfaces.js`（壁画/佛龛/拱顶多处 `ridgeNoise`）在 900 万像素上消耗大量片元 ALU。
- **改造方案**：
  1. **共享 256×256 周期性 RGBA8 硬件滤波噪声纹理（`noise-lut.js`，仅占 256 KiB VRAM、0 B GLB）**：启动时一次性生成周期无接缝的 4 通道噪声（R=单频值噪声、G=2×频、B=4×频、A=2-octave 预叠 FBM/ridge 近似），开启 `RepeatWrapping` + `LinearFilter`（可选 mipmap 防远景混叠！）。单次硬件双线性 `texture2D` 直接替代 4 次 `hash21` + 插值 ALU，且**自带硬件 mipmap 抗闪烁**！
  2. **雪原 `sunVisibleAt` 移至顶点着色器或 CPU/小尺寸查表**：
     - 方案对比（请 Opus 5.5 审阅裁决）：
       - **方案 α（顶点插值）**：在 `Deck`/`Drifts`/`Basalt`/`Chime`/`Crystal` 的顶点着色器算 `vSunVis = sunVisibleAt(skyline, stagePos, sun)`（仅 ~4 万顶点而非 600 万像素，省 >150×）；但需核查大三角形（如 `Deck` 中心圆盘或 `Basalt` 长柱）插值是否会糊掉日出越过山口那一刻地面的锐利山脊影边界！
       - **方案 β（64×64 或 128×128 轻量世界 XZ 阴影因子纹理 / 逐帧仅在 `sun` 变化超过阈值时更新，或沿 `sun` 方位角仅做 1D 高度阈值）**：因 3 层山脊都在舞台外围（46/90/180 m），从舞台内点 `(x,y,z)` 朝 `sun` 方向看是否被山脊遮挡，是否可用 `128×128` R8 RTT（或仅在 `sun` 仰角移动期间每帧/隔帧更新 1 次，0.02 ms）以 1 次 `texture2D` 替换全屏 3 次 `skyline` + 3 `sqrt` + 6 `atan`？
  3. **雪原天空 `cirrus` 与 `ridge` 降噪**：用共享周期噪声纹理替换 `cirrus`/`needles` 9× `rockNoise` 与山脊 4× `rockNoise`，把每像素 ALU 砍半以上。

### B1-2：辽阔草原天空由近到远早退 + 草地片元减负
- **问题根因**：
  1. `steppe-sky.js:145-167` 仍采用**由远到近**合成，无遮挡早退：即使近处 46 m 山丘和地面已完全遮住地平线下方，仍对全屏像素白跑 `dome()`（`skyLUT` + `cumulus` + `ridgeNoise` 4 oct）+ `peakBand` + `hills(150)` + `plateau` + `3× ger()`！
  2. `steppe-grass.js:36-91` 地面占据约 50% 屏幕，每像素跑 8× `rockNoise` + 2× `hash21` + 5 次 `lightMap` 采样（含 `terrainSun()` 4-tap）。
- **改造方案**：
  1. **`steppe-sky.js` 反转改为由近到远合成**（地面 `d.y < -0.001` → `hills(46, 0)` → `3× ger()` → `plateau` → `hills(150, 1)` → `peakBand` → 最后仅在 `acc.a < 1.` 时执行 `dome()`），严格遵循 Phase A 导数一致性纪律（`fwidth` 放分支外，分支内用 `textureGrad`）。
  2. **`steppe-grass.js` 噪声查表化**：将 `pebble`、`offset`、`dry`、`stalk`、`patches`、`patchHeight` 从 8× `rockNoise` 替换为 2–3 次共享周期噪声纹理采样（自带 mipmap，同步消除远景草地噪点爬行）。

### B1-3：盛唐敦煌零重烘片元大手术（直击 Phase A 未收敛根因）
- **问题根因**：Phase A 对敦煌仅 −1.06%，原因是 100% 像素仍无条件跑：
  1. `grotto-surfaces.js:209,211` 地面**重复调用两次 `sunPool(n)`**（8 次 `sunMap` 采样，Opus 之前猜测驱动会 CSE，实测需显式消除并验证）；
  2. `grotto-surfaces.js:99-127` 拱顶 `paintedSilk()` 每像素跑 **10× `softLine` (`fwidth`) + 2× `atan` + `ridgeNoise`**，而图案 100% 静态；
  3. `grotto-surfaces.js:13-19` 壁画 12 步静态 `smoke` 烟熏循环 + `L11` 无条件 `ridgeNoise(layers*20)`；`niche`（`L64`）无条件 `2× ridgeNoise`；
  4. `grotto-light.js:7-18` 全部 13 种材质/17 网格每像素跑 **12 盏油灯循环**！
- **改造方案（Wave B1 零 GLB 体积增长版）**：
  1. **显式缓存地面 `sunPool(n)`**（`vec3 sp = sunPool(n);`）；
  2. **启动时一次性程序烘焙 `paintedSilk` 纹理（512×512 RGBA8，0 字节 GLB！）**：将 `grotto-surfaces.js:99-127` 的静态丝绸藻井图案在加载敦煌舞台时用 Canvas/Offscreen RenderTarget 一次性生成带 mipmap 的纹理，运行时拱顶以 **1 次 `texture2D`** 替代 10× `softLine` + 2× `atan` + `ridgeNoise`！
  3. **按网格包围盒在 CPU 端预筛 `lampPools` 活跃灯子集（或按材质分左右墙/远近灯组）**：
     - 分析 12 盏灯分布与各网格世界空间包围盒（距离平方截止 `r <= 10.32`，即半径 `3.212 m`！）：对远离油灯的网格（如 `Roof` 拱顶高位、`Cliff` 洞外岩壁、`Coffers` 高处藻井）很多灯恒定 `r > 10.32`，预筛后每网格只需循环真正能照到它的 `K` 盏灯（例如 0–6 盏而非一律 12 盏），**零视觉误差**！（B2 再用离线烘焙彻底消灭静态灯循环！）
  4. **壁画烟熏 `smoke` 与静态 `ochre`/`niche` `ridgeNoise` 减负**：烟熏循环同样仅遍历该墙面实际在 `r <= 3.2 m` 内的油灯子集；`ochre` / `niche` 噪声改用共享周期噪声纹理。

### B1-4：经典 5 台合批、回收 Phase A 回退、MSAA `alphaToCoverage` 与背面剔除审计
1. **`celestial-pavilion` 天宫镜水**：
   - **`pavilion-sky.js:247-310` 合并 5 层透明叠绘**：将 `Wax moon` + 3 层 `Ink ridge` 圆柱（各 7 taps = 21+ taps）+ `Cloud sea` 合并为 **1 个由近到远的统一天空 Pass**（同 `snow-sky.js` 架构，累计不透明即跳过远山与夜空），砍掉 4 次全屏透明 draw 与海量重叠采样！
   - **`pavilion-life.js:179-180` 芦苇拆分 + `alphaToCoverage`**：将 288 根真实芦苇拆出为不透明 Pass（`transparent: false, depthWrite: true, alphaToCoverage: true` 在 MSAA 启用时生效，非 MSAA 自动走 `alphaTest`），80 根水面反射芦苇保留透明 Pass，彻底解决排序穿透并吃满硬件 MSAA 边缘平滑！
2. **`cyber-observatory` 赛博星轨（回收 Phase A +4.88% 回退并实现净提速）**：
   - `cyber-observatory.js:11-112`：`label24()` / `number()` 7 段数码管 SDF 仅在 `r ∈ [1.94, 2.22]` 内求值；3 轨道循环仅在 `r < 1.92` 内求值（之前对全地台白算后被珐琅环覆盖！）。
   - 收敛 `observatory-sky.js` 6,300 颗大星点在 VR 端的像素尺寸上限。
3. **`neon-arena` 心动竞技场（回收 Phase A +8.00% 回退）**：
   - 审视 `arena-surfaces.js:83-108` Phase A 外提的 7 个导数/滤波项，优化计算与寄存器占用；确保无多余 `DoubleSide` 过绘。
4. **`abyssal-aurora` 深渊极光 & `prism-nova` 星穹棱镜**：
   - `abyss-light.js:164-197` 优化 25 m `Sunken fog` 巨型圆柱双 `stratum()`（4 taps）与 4 层极光帘幕在 VR 的叠加过绘；收敛 `abyss-sky.js`（5,450 星点）与 `nova-atmosphere.js`（3,600 星点）大点精灵尺寸。
5. **全 8 台 `DoubleSide` 自动化背面可见审计 + 精准切 `FrontSide`/`BackSide`**：
   - 编写一次性 Playwright/WebGL 审计脚本：对 `grotto-surfaces.js:255-257`（`Cliff`/`Gilt`/`Bronze`/`Relief`/`Roof`）、`steppe-life.js:86`（`Grazing sheep`）、`neon-arena.js:44,51`（`Walnut dance floor`/`Bronze arcade`/`Solar frame`/`Arena enclosure`）、`arena-lights.js:95`（`Arena spotlights`）、`observatory-lift.js:381`（`Transfer stations and car`）在多视角下以 `CULL_FACE=FRONT` 渲染统计背面可见像素；
   - **仅对经像素证实零露背的稳定材质切回 `FrontSide`（天空盒切 `BackSide`）**，且凡挂载 `reconstruction()` 扫描线重建的网格，**`-rebuild` 变体严格保留 `DoubleSide`**！

### B1-5：全 8 座舞台分场景专属启幕仪式（零 `show.json` / Schema 破坏）
- **架构设计**：
  - 新增纯运行时编排模块 `ar/xr/objects/stage/opening-rituals.js`，在 `ar/xr/premiere/entrance.js:125`（`entryLighting`）与 `ar/xr/objects/stage/stage-set.js:73,170-188` 接入按 `stageId` 分发的多拍启幕曲线 **`vec4 uRitual`**（`x=前奏脉冲/蓄势, y=环境苏醒波, z=核心事件触发, w=满场定势`），**零额外 Draw Call、不修改任何内置 `show.json` 或 `show-blueprint.schema.json`**！
  - **严格守住全部既有契约**：
    - 保留 `awakenAtSec = 6.0 s`、`duration = 28 s`、`standby` 时 `solarAge === -6`（`test-triptych-visual.cjs:193`）；
    - 保留敦煌 `t = 1.3 s` 首盏油灯高亮断言（`test-triptych-xr.cjs:105-123`）；
    - 仅作用于默认首映启幕阶段（不破坏编排台自定义 `blackout-drop` / `spotlight-reveal` / `wormhole-arrive` / 24s `antigravity` 序章或用户自定义 `effects` 开关）。
- **8 座舞台专属启幕分镜（`t = 0 → 6 s` 蓄势推进 + `6 → 9 s` 首拍爆发）**：
  1. **冰原烈焰（`snowfield-sunrise`）**：寒夜冰蓝白毛风掠过 → `t=2.0–4.8s` 脚下冰湖裂纹沿径向泛起暖金火脉微光波 → `t=5.5–6.2s` 远处山口迸发金绿破晓闪光（复用 `snow-sky.js:77` `flash` 机制）→ `t=6.0s` 烈阳破峰、阳光柱横扫冰面、冰晶星尘与风铃轻摆入舞。
  2. **辽阔草原（`steppe-horizon`）**：阴云微暗、低风拂草 → `t=1.5–5.2s` 一道清晰的云隙日光由西向东如浪横扫草海推向舞者脚下（驱动 `passage.x` 扫描）→ `t=5.5–6.5s` 经幡迎风亮起金边、远山云开显出阿尔泰雪峰。
  3. **盛唐敦煌（`dunhuang-grotto`）**：`t=0–2.0s` 幽暗佛窟中仅第一盏供灯暖光照亮莲台边角（严格通过 `t=1.3s` 断言）→ `t=2.0–5.4s` 两侧 12 盏油灯由近及远逐对燃起，壁画飞天轮廓依次浮现 → `t=5.6–6.5s` 天窗光柱倾泻而下唤醒浮尘与背后背光圆盘 → `t=6.5–8.8s` 藻井与三兔金箔逐环点亮。
  4. **天宫镜水（`celestial-pavilion`）**：月下静水微澜 → 18 盏宫灯按环形波纹顺序依次点亮、水面灯影涟漪向中心汇聚 → 月光洒满玉台入舞。
  5. **星穹棱镜（`prism-nova`）**：暗场环廊微呼吸 → 弧形 LED 彩带由中心门环向两侧频谱扫亮 → 棱镜折射光锥依次落位燃场。
  6. **深渊极光（`abyssal-aurora`）**：深海沉雾幽光 → 4 层极光帘幕由外向内依次燃起垂落 → 天顶极光柱与珠母贝翼缘共鸣亮起。
  7. **赛博星轨（`cyber-observatory`）**：星盘微弱刻度呼吸 → 3 条轨道指针与子午环依次加速对齐锁定 → 天文台升降柱光脉冲贯通启幕。
  8. **心动竞技场（`neon-arena`）**：复古舞台暗场微光 → 16 盏顶灯沿弧形拱廊做追光跑马扫描 → 中心太阳门环蓄能爆亮入舞。

---

## 三、Wave B2 详细设计（Blender 4.5.3 OptiX 离线烘焙 + VR 1:1 英雄建模精修）

> **前置条件**：本机 `dist/stage-tools/` 已就绪 Blender 4.5.3 LTS + RTX 5070 Ti OptiX + `basisu.exe` + `gltf-transform`；仅需首次联网（走本机代理 `127.0.0.1:7890`）通过 `tools/stages/fetch_cc0.py` 拉取 SHA-256 锁定的 Poly Haven CC0 原料至 `dist/stage-cache/polyhaven/`。

### B2-1：盛唐敦煌离线烘焙（彻底消灭 12 灯循环 + 12 步烟雾循环）
- **位置**：`tools/stages/scenery.py:310`、`tools/stages/natural_bake.py:108-117,233-237`、`tools/stages/grotto_maps.py`、`tools/stages/build_dunhuang_grotto.py`、`ar/xr/objects/stage/grotto-light.js`、`grotto-surfaces.js`
- **方案**：
  - 将 `bake.png` 改为 RGBA（`alpha=True`），在离线烘焙阶段将 12 盏油灯的静态精确照度按通道打包（`R`=AO+灯座接触影，`G`=天光冷间接光，`B`=12 盏油灯静态暖照度池，`A`=最近灯对序号 `pairIdx/5.0` 用于运行时零循环驱动逐对点灯与摇曳闪烁！）；
  - 将壁画静态 12 盏灯烟熏 `smoke` 与静态 `ochre`/`niche` 噪点直接合入离线贴图；
  - 运行时 `grotto-light.js` 将 12 次循环替换为 **O(1) 查 `atlas.b` + 按 `atlas.a` 调制逐对点灯与摇曳**！
  - **体积红线**：敦煌当前 GLB 为 `6.36 / 6.50 MiB`（仅剩 `0.14 MiB`），改 RGBA UASTC 可能增体积，需精细调节 UASTC RDO lambda（`encode_map`）或略微收紧次要贴图尺寸，**严格守住 `<= 6.5 MiB`、KTX2 `<= 24 MiB` 与 `test-package-ar.py` 全部校验**！

### B2-2：辽阔草原草簇卡片（MSAA `alphaToCoverage`）+ 敖包/经幡/风马精修
- **位置**：`tools/stages/build_steppe_horizon.py:44-186`、`tools/stages/steppe_maps.py`、`ar/xr/objects/stage/steppe-grass.js`
- **方案**：
  - 用 ~400–600 组交叉/弧面**多叶草簇卡片**（~1,800–2,400 面 + 预烘多草叶 Alpha/法线/色偏卡片 KTX2，开启 `alphaToCoverage: true, transparent: false, depthWrite: true` 配合默认 4× MSAA）替换当前 14,400 片 8–19 mm 细丝草叶，消除亚像素 2×2 像素块过绘与草海闪烁，并同步更新 `build_steppe_horizon.py:72` 的面数断言；
  - 将释放出的 ~12k 面预算投入近景英雄建模精修：
    1. **敖包石堆（`L76-106`）**：63 块 6 棱平直块升级为有机细分平滑圆砾石（12–16 棱 + 法线扰动 + 倒角），彻底消除“低模六角螺母感”；
    2. **风马与转经筒（`L154-186`）**：将 14 mm 平板剪影风马升级为浮雕立体造型，增加经幡绳索与旗面柔和垂坠分段。

### B2-3：冰原烈焰近景英雄建模精修（利用 +14.1k 面余量）
- **位置**：`tools/stages/build_snowfield_sunrise.py:47-160`、`tools/stages/snow_maps.py`
- **方案**（严格守住总面数 `<= 55,000`、GLB `<= 6.5 MiB`）：
  1. **右侧冰锥风铃（`L146-160`，距观众仅 ~4.5 m 的头号前景）**：将 6 棱粗柱（`n=6`）升级为 `n=12` 带自然冰棱切面与柔和倒角的雕塑冰柱，挂环管材同步增段；
  2. **近景玄武岩柱与哨兵岩体（`L47-92`，距观众 3.5–5 m）**：给 6 棱平直柱顶增加倒角环与自然断裂台阶，消除生硬直棱切割感；
  3. **冰塔林（`Seracs`, `L112-144`）**：增加高度剖面层级与柔和雪檐过渡，配合默认硬件 MSAA 实现 VR 1:1 真实立体质感。

---

## 四、请 Antigravity Opus 5.5 交叉审阅的重点问题

请对照真实源码逐项挑战本方案，重点找出潜在 Bug、伪优化、GLSL / Three r170 / Blender 烘焙 / PICO 真机兼容性陷阱：
1. **共享周期噪声纹理 vs 程序 `rockNoise`/`ridgeNoise`（B1-1/B1-2）**：
   - 将 3–9 次 `rockNoise` 改为共享 256² RGBA8 周期纹理采样，在 Adreno 840 上是真正的纯正收益（ALU 换 L1/L2 cache 命中），还是会因为纹理缓存压力或 8-bit 量化出现肉眼可见的平铺/色带？`snow-ice.js` / `steppe-grass.js` 哪些噪声适合查表、哪些必须保留解析？
2. **雪原 `sunVisibleAt` 去逐像素求交（B1-1 方案 α vs 方案 β）**：
   - `Deck` / `Drifts` / `Basalt` / `Chime` / `Crystal` 的顶点密度是否足以支撑顶点插值 `vSunVis`（方案 α），还是会在 `Deck` 冰湖大三角形上出现日出山脊影锯齿？若是，改用轻量 1D/2D RTT（方案 β）或别的解析简化，哪种最干净且不破坏 `ThreeStageHost` 生命周期与零泄漏约束？
3. **敦煌运行时烘焙 `paintedSilk` + 按网格预筛 `lampPools`（B1-3）与离线烘焙（B2-1）**：
   - 运行时烘焙 `paintedSilk` 到 512² 纹理是否会影响 `test-triptych-xr.cjs` 的纹理数/显存预算？
   - 按网格包围盒预筛 `lampPools` 对敦煌各网格到底能砍掉多少灯（例如 `Fresco` 是一个整网格包住四面墙还是分墙网格？如果 `Fresco` 是单网格，CPU 按网格预筛对它是不是几乎零收益，必须靠 B2-1 离线烘焙 `bake.png` RGBA？）——**请直接查 `build_dunhuang_grotto.py` 网格划分给出铁证！**
   - B2-1 给 `bake.png` 加 Alpha 通道并在 UASTC 下严守 `<= 6.5 MiB`（敦煌目前仅剩 `0.14 MiB`！）是否可行？有无更聪明的通道复用（如不增加 Alpha 通道、直接在现有 RGB 或压缩其它冗余贴图腾出空间）？
4. **MSAA `alphaToCoverage` 在 PICO Space Pro WebGL2 Direct XR 上的真实风险（B1-4 / B2-2）**：
   - `pavilion-life.js` 芦苇与 `steppe-horizon` 草簇卡片改用 `alphaToCoverage: true` 时，如果用户显式加 `?xrMsaa=0` 或在桌面非 MSAA 路径（`DesktopTarget` RGBA16F 单样本 RT！）渲染时，Three r170 + ANGLE 会如何表现？是否必须做非 MSAA 回退（`alphaTest`）？
5. **`pavilion-sky.js` 5 层合并与 `steppe-sky.js` 反转早退（B1-2 / B1-4）**：
   - `pavilion-sky.js` 合并为单 Pass 是否会破坏 `pavilion-water.js` 的独立倒影采样、`test-pavilion-sky.cjs` 断言或云海深度/视差效果？
   - `steppe-sky.js` 反转由近到远时，3 座 `ger()`、近山 `hills(46)` 与地平线雾效的混合顺序和导数（`fwidth`/`textureGrad`）有无隐蔽坑？
6. **分场景专属启幕（B1-5）与既有测试/编排台契约**：
   - 在 `entrance.js` + `stage-set.js` 加 `uRitual` 会不会破坏现有 `test-triptych-visual.cjs`、`test-triptych-xr.cjs`、`test-intro-*.cjs`、`test-blueprint-runtime.mjs` 或桌面对比基准固定时刻 `t = 13.5 s` 的画面？
7. **B1 与 B2 的实施拆分建议**：
   - 建议先由 Codex GPT-6.3-Astra 独立交付并合并 **Wave B1**，还是 B1+B2 一次性做完？请给出最稳妥、每步可验证的执行顺序（`B0 → B?`）。
