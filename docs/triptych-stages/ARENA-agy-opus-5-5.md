# 空间演出三部曲 · Arena 设计稿（agy-opus-5-5）

> 雪原日出·拉丁 / 辽阔草原·蒙古 / 盛唐敦煌·古风
> 面向实现者：Codex `gpt-6.3-astra`。本稿只写设计，不含实现代码。文中代码块是规格级 GLSL/JSON 草图，实现时以仓库现有风格重写。

---

## 0. 一页结论

**主张：自然光就是灯光。** 三座舞台都不挂"舞台灯"，而让环境本身产生一束天然追光，并用一个随时间变化的物理量驱动整场亮场：

| 舞台 | 天然追光 | 驱动量 | 亮场顺序（复用 theatreCues 四通道） |
|---|---|---|---|
| 雪原日出 `snowfield-sunrise` | 朝阳穿过远山 V 形垭口，形成一条光带，恰好压在舞者身上并一路铺向观众 | 太阳高度角 `sunAlt(t)` | 雪峰染金 → 垭口光柱落在舞者 → 光带变宽 → 太阳越过山脊、全场受光 |
| 辽阔草原 `steppe-horizon` | 低垂积云中的一块云隙光（天窗）落在舞者身上，随后云影整体滑走 | 云层平移量 `cloudOffset(t)` | 云影压境 → 天窗光落在舞者 → 云影边界扫过草海 → 碧空 |
| 盛唐敦煌 `dunhuang-grotto` | 观众身后窟门上方的明窗射入一道含尘光束，越过观众头顶落在舞者和佛龛上 | 日光入窗量 `windowSun(t)` | 一盏孤灯 → 明窗光束落在舞者 → 供灯依次亮起 → 壁画显影 → 藻井鎏金 |

五个关键决策：

1. **新增三个内置舞台 ID**，不做扩展包。每台只提交 1 个 GLB、1 个 2K HDR 和 1 套音轨，经典档 `model` 直接指向首映档 GLB，不再复制一份。每台提交体积 ≤ 12 MiB，由新增的体积闸门测试强制。
2. **新增一个 `first-light`（破晓）入场模式**。它是 `theatre-lights` 的推广：允许舞台在响指后先呈现一个暗而可辨的"前黎明"状态（深蓝寒夜、一盏孤灯、云影压境），再按四通道依次亮起。`theatre-lights` 在响指后全黑，做不出"寒夜"这一幕。
3. **4DGS 太阳阴影通道**。复用现有倒影通道的 8192 点代表子集，从太阳方向正交渲染一张 256² 透射率图。用乘性混合（与顺序无关，不需要排序），每帧只算一次，双眼共享。舞台地面、冰面和敦煌佛龛墙按光空间 UV 采样这张图，舞者从此有一道真实的、随舞姿变化的投影。敦煌墙上的影子还自带皮影意趣。
4. **演员平面 A/C 分层**。贴地吹雪、钻石尘、光束内散射、敦煌尘埃这类半透明物，用同一份实例缓冲画两次：在过舞者锚点、垂直于视线的平面后方的部分画进 Pass A（被舞者遮挡），前方的部分画进 Pass C（盖在舞者前面）。每眼多 1 次 draw，从结构上消除"雪粒穿到腿后却画在腿前"的错误。
5. **一份数据，多处使用**。山脊剖面图集同时画山的轮廓、算光带的可见性、供 CPU 计算舞者受光；风场函数同时驱动草浪、经幡、飘带、云影和风声增益；地平线角烘焙图同时给静态岩石投出随太阳升高而缩短的影子。画面和光照因此不会对不上。

---

## 1. 整体定位与架构决策

### 1.1 舞台 ID 与命名

| ID | 中文名（`show-defaults.json` `stages`） | subtitle | 内置剧目 | 默认演员 |
|---|---|---|---|---|
| `snowfield-sunrise` | 雪原日出 | Snowfield Sunrise | 《冰原烈焰 · Fuego en el Hielo》 | 现阶段用 `local-media:latin-solo`，回退 `catalog:id01` |
| `steppe-horizon` | 辽阔草原 | Steppe Horizon | 《长风》 | 占位 `id01` 或拉丁，留好蒙古舞槽位 |
| `dunhuang-grotto` | 盛唐敦煌 | Dunhuang Grotto | 《反弹琵琶》 | 占位 `id01` 或拉丁，留好敦煌舞槽位 |

不用 `snow-sunrise`：它已经是 `ar/content/environments/catalog.json` 里 16K 雪景立方体贴图的 ID（经典 `/ar/xr/` 场景在用）。两者重名会让日志、localStorage 和测试混淆。

三个 ID 都满足 `^[a-z0-9][a-z0-9_-]{0,63}$`，也不在 AGENTS.md 的保留名单里。

### 1.2 接入点清单（照着改）

现有舞台 ID 散落在 10 处以上。新增舞台必须同步修改下表各处；第 1.3 节的守卫测试保证漏改一处就失败。

| 文件 | 改动 |
|---|---|
| [show-defaults.json](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/show-defaults.json) | `stages` 增加三项（name/subtitle/description）。JS 的 `STAGES` 与 Python 的 `show_blueprint.STAGES` 都从这里读 |
| [show-blueprint.schema.json](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/show-blueprint.schema.json) | `$defs.stageId.enum` 加三个 ID；`entryMode.enum` 加 `first-light`。之后运行 `node tools/shows/sync-blueprint.cjs` 重新生成 `show-blueprint-data.js` |
| [show-blueprint.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/show-blueprint.js#L21-L29) `deriveBlueprint` 与 [show_blueprint.py](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/show_blueprint.py#L23-L48) `derive` | `entryMode` 从写死的 `'statue-awaken'` 改为 `programme.entryMode ?? 'statue-awaken'`。两端同时改，现有 5 台的 `show.json` 没有这个字段，派生结果不变 |
| [scene-preset.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/scene-preset.js#L16) `STAGE_IDS` | 追加三个 ID（追加在末尾，已保存的预设不受影响） |
| [stage-set.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/stage-set.js#L79-L83) | 把嵌套三元表达式改成一张 `BUILDERS` 映射表（`id → () => import('./x.js')`），新增三项。这是本次唯一的结构性重构 |
| [optics-v2.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/optics-v2.js#L7) `mirrorHeights` | 加 `'snowfield-sunrise':0`（冰镜）。草原和敦煌不加 |
| [package-ar.py](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/tools/build/package-ar.py#L21) `STAGE_IDS` | 追加三个 ID，`validate_premiere` 原样复用（要求 2K HDR、KTX2 PBR 表面、glTF 动画机构、show.json 28 s / 120 BPM） |
| [publish-v2.py](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/tools/stages/publish-v2.py#L15-L20) `MOTORS` | `'snowfield-sunrise':('IceChimes','ChimePrisms',36)`、`'steppe-horizon':('PrayerWheel','WindHorse',-24)`、`'dunhuang-grotto':('ThreeHares','CaissonLotus',90)`，含义见各舞台"机构"小节 |
| `ar/xr/studio/camera.js`、`ar/xr/review/app.js`、`tools/stages/covers.cjs` | 各加三项机位与文案。`ar/xr/review/<id>.jpg` 封面图每张 ≤ 200 KB（`package-ar.py` 要求存在） |
| [entrance.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/premiere/entrance.js)、`transport.js`、`camera.js`、`reality-console.js`、`editor/programme.js`、`editor/timeline.js`、`show-blueprint.js:220` | 凡是判断 `'theatre-lights'` 的地方都要兼顾 `first-light`，见 1.5 节 |
| `ar/content/stages/catalog.json` | 由 `publish_assets.register()` 写入，不要手改 |
| `ar/content/stages/<id>/` | `premiere/stage.glb`、`premiere/house.hdr`、`show.json`、`audio/*`、`LICENSE.txt` |

**既有 5 台不受影响**：不改它们的 `show.json`、`manifest.json`、GLB 和 HDR。断言"恰好 5 台"的测试（`test-stage-preset.cjs` 的 `deepEqual`、`tools/stages/artifacts.py:81` 的集合断言）与 ID 变更放在同一个提交里更新。按 `STAGES` 遍历的测试（如 `test-show-venues.*`）会自动覆盖新舞台。

### 1.3 守卫：舞台注册一致性测试

新增 `tools/tests/test-stage-registry.cjs`（纯 Node，不需要浏览器）。它断言以下集合两两相等，任一不等就以非零退出，并在报错里写明缺失 ID 和对应文件：

- `Object.keys(show-defaults.stages)`
- `schema.$defs.stageId.enum`
- `STAGE_IDS` 去掉 `off`、`studio`（从 `scene-preset.js` 导入）
- `package-ar.py` 中的 `STAGE_IDS`（正则提取）
- `catalog.json` 的 `items[].id`
- `stage-set.js` 的 `BUILDERS` 键（导入模块读取）
- `review/app.js` 文案表的键、`covers.cjs` 机位表的键
- `MOTORS` 的键加上 `neon-arena`（程序化舞台无机构）

这把"新增舞台要改十个地方"这条经验写成了结构。比起把三种语言的列表强行统一成一个源头，它的改动面最小，失败信息又能直接指向漏改的文件。

### 1.4 仓库防膨胀

**每台提交物（目标 ≤ 12 MiB，硬上限 14 MiB）：**

| 文件 | 预算 | 说明 |
|---|---|---|
| `premiere/stage.glb` | ≤ 6.0 MiB | Meshopt 几何 + KTX2（UASTC 用于法线和数据，ETC1S 用于反照率），zstd 15 |
| `premiere/house.hdr` | ≈ 4.5–5.5 MiB | 校验器要求 2048×1024 Radiance（`-Y 1024 +X 2048`）。Poly Haven 2K 原文件 5.2–6.3 MiB，合成重编码后 RLE 会略小 |
| `audio/*` | ≤ 1.8 MiB | main 与 8 个 phrase，各出 `.ogg` 和 `.m4a`，外加 `space.wav` |
| `show.json`、`LICENSE.txt` | < 8 KB | |

**省掉经典档 GLB。** `catalog.json` 中经典档的 `model` 和 `environment` 直接写成 `<id>/premiere/stage.glb` 和 `<id>/premiere/house.hdr`。`resources` 列表只列一次。我核对过：`assets.js` 的 `selection()` 和 `package-ar.py` 的 `validate_stages()` 对此都不报错（只要求路径以 `<id>/` 开头、以 `.glb`/`.hdr` 结尾，资源列表不重复）。这样每台省 3–5 MiB。

**不提交 `.blend`。** 现有 4 台都提交了 2.7–8 MiB 的 `.blend`。新舞台完全由 `tools/stages/build_<id>.py` 加锁文件重建，`.blend` 只存在于被忽略的 `dist/stage-v2/<id>/` 里。

**CC0 素材只在构建期下载。** 每台提交一个 `tools/stages/sources/<id>/assets.lock.json`，记录素材 ID、类型、分辨率、文件键、Poly Haven API 给出的 md5、首次下载后钉住的 sha256、作者、许可证（`CC0-1.0`）和 URL。新脚本 `tools/stages/fetch_cc0.py` 读取锁文件，下载到被忽略的 `dist/stage-cache/polyhaven/`，校验 md5 与 sha256，有任何不符就中止。

**体积闸门。** 在 `tools/tests/test-package-ar.py` 增加两条断言：单个舞台提交总量 ≤ 14 MiB，单文件 ≤ 6.5 MiB（对新三台生效，现有 5 台的历史 GLB 豁免）。AGENTS.md 那条"2 MiB 先确认"的软线，现有首映 GLB 早已超过；与其继续靠自觉，不如写成数字。

**LICENSE.txt** 写明：几何、烘焙、HDR 合成、乐曲为本项目原创；逐条列出 CC0 第三方素材（Poly Haven ID、作者、URL、CC0-1.0）。CC0 不要求署名，但溯源记录便于审计。

**三台合计新增 ≤ 36 MiB**，约为现有 5 台舞台资源（按 `catalog.json` 统计约 64 MB）的一半多。

### 1.5 新入场模式 `first-light`（破晓）

现有 `theatre-lights` 在 `awaken` 之前 `built=0`、`light=0`，整个舞台不画。而三座新舞台的叙事都需要一个"暗而可辨"的前奏：深蓝寒夜里地平线已经泛出橘线，石窟里只有一盏孤灯。

**规格：**

```text
age = t - awakenAtSec
standby（响指前）   : 舞台可见，light = predawn（舞台声明，0.04–0.07），theatreCues = [0,0,0,0]
age < 0（响指后）   : built = 1，theatreCues.w（天空）可提前爬升：smooth(-awakenAtSec, 0.6, age)
theatreCues.x 追光  : smooth(-0.35, 0.90, age)   // 比 theatre-lights 提前 0.45 s，落拍时已满
theatreCues.y 实景  : smooth( 0.60, 2.10, age)
theatreCues.z 全场  : smooth( 1.60, 3.00, age)
演员不透明度        : 响指后即为 1；曝光 grade.exposure 从 0.10（剪影）随 x 通道升到 1
```

- 舞台模块导出 `predawn` 常量；`entryLighting` 读取它作为 `light` 的下限。现有 5 台不声明，所以即使编排者给旧舞台选 `first-light`，表现也等同于提前 0.45 s 的 `theatre-lights`。
- `arrivalOpacity`、`transport.js` 的 `reveal` 列表、`camera.js` 的 `settle`、`reality-console.js` 的 `darkStage`、`show-blueprint.js:220` 关闭 `twilight-sky` 的条件、编排台下拉选项（`['first-light','破晓 · 天光']`），都按 `theatre-lights` 的同类分支处理。
- 三座新舞台的 `show.json` 都写 `programme.entryMode: "first-light"`，经 1.2 节的派生改动进入内置剧目。
- 往复回开幕：再次响指回到 standby 时，舞台按同一组曲线反向回到前黎明，不出现跳变。

另一种做法是给 `theatre-lights` 加舞台级例外，但那会让同一个模式在不同舞台上表现不同，编排台用户无从预期。所以这里选择新增一个模式名，语义写清楚。

### 1.6 新增共享模块

| 模块 | 职责 | 被谁使用 |
|---|---|---|
| `ar/xr/objects/stage/natural-light.js` | 太阳方向与颜色、天空视图 LUT（JS 在加载时计算）、山脊/云层/明窗可见性函数。同一套数学有 GLSL 版和 JS 版，JS 版给 CPU 计算演员受光用 | 三台 |
| `ar/xr/objects/stage/air-split.js` | 演员平面 A/C 分层：一个 `InstancedBufferGeometry` 生成 A、C 两个 `Mesh`，共用材质代码，`#define AIR_FRONT` 区分；每眼更新平面 uniform | 吹雪、钻石尘、光束内散射、敦煌尘埃、草原飞絮 |
| `ar/xr/objects/stage/wind-field.js` | 风场：`gust(t)` 标量加 `wave(p,t)` 行波，GLSL 与 JS 同源（参照现有 `pavilionBreeze`） | 草浪、经幡、飘带、吹雪、风声增益 |
| `ar/xr/objects/stage/sun-shadow.js` + `ActorOptics.beginShadow()` | 4DGS 太阳阴影通道（见第 5.2 节） | 三台 |
| `ar/xr/objects/stage/display.js` | 抽出 [pavilion-sky.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/pavilion-sky.js#L164-L174) 中的 `pavDisplay` 输出变换（SDR 下的 ACES 拟合 + IGN 抖动），新材质统一使用，避免各写一套色调映射造成舞台与演员边缘的色阶断层 | 三台 |

每个舞台的入口文件仿照 [celestial-pavilion.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/celestial-pavilion.js) 的写法，通过 `assembleVenue()` 组装：`deck` 片元写地面，`coat` 写 GLB 网格的着色补丁，`dress()` 挂天空和生命层。每个文件不超过约 300 行，大块 GLSL 拆进同前缀的子模块（如 `snow-sky.js`、`snow-ice.js`、`snow-air.js`）。

### 1.7 渲染通道总览

```mermaid
flowchart LR
  S["Sun shadow pass<br/>每帧 1 次，256² R8<br/>8192 点乘性混合"] --> A
  R["Reflection pass<br/>仅雪原冰镜<br/>GPU 有余量时"] --> A
  A["Pass A 不透明 + 背景<br/>天空 / 山脊 / 地形 / 冰 / 岩石<br/>air-split 后半"] --> G["4DGS 演员<br/>深度测试，不写深度"]
  G --> C["Pass C 前景半透明<br/>air-split 前半<br/>光晕 / 日冕"]
```

不透明表面全部写深度，并且只在 Pass A 画。半透明物不写深度，只用 A/C 分层决定画在哪边。天空盒用 `.xyww` 放到远平面，renderOrder 最小（沿用现有做法）。

---

## 2. 雪原日出 · 拉丁（标杆）

### 2.1 一句话与叙事

> 极地无风的清晨，天地冻成一块深蓝的玻璃。第一缕太阳穿过冰川山口，像一束追光落在冰镜中央的舞者身上；她点燃了这片冰原，光沿着冰面一路烧到观众脚下。

拉丁舞的热与雪原的冷构成反差。画面上的"热"只来自三个地方：太阳、太阳在冰上的反光带、舞者本人。其余全是冷色。这种克制，让烈焰感更强。

### 2.2 空间构图（StageRoot 米制，+Z 朝观众，观众眼位 `(0, 1.55, 4.2)`）

```text
                    -Z（太阳方向，方位 az = -10°，偏左）
     R≈180 m  高峰环：尖峭雪峰，晨前率先染金（alpenglow）
     R≈90 m   主山脊环：中央偏左有 V 形垭口，垭口底宽 2.2 m，底部仰角 0.55°，两翼 3.6°
     R≈46 m   冰碛与冰川舌环：蓝色冰塔林（seracs）剪影，高 8–14 m
  z -45..-30  冰川前缘与冰塔：真实几何，半透明蓝冰质感
  z -35..-3   冻湖冰带：楔形，舞台处宽 4.6 m，远端宽 18 m，指向垭口
  x -6.5..-3.6, z -3..-0.5   左翼：玄武岩六棱柱群（0.8–3.4 m 高），迎风面挂雾凇
  x  3.8..6.0,  z -4.5..-1.5  右翼：单根断裂玄武岩"哨兵"柱 + 卵石，悬挂冰晶风铃
  r ≤ 2.30    冰镜舞台：贝加尔式蓝冰圆盘，y = 0
  r 2.30–2.55 风雕雪檐：高 4–9 cm，朝观众一侧更低
  r 2.55–7    雪坪：两侧和后方缓升至 +0.25 m，前方保持平坦
  r 7–60      风蚀雪脊（sastrugi）地形，沿主风向 -X→+X 排列
                    +Z（观众身后）：地球阴影带 + 金星带 + 正在西沉的满月
```

**构图要点：**

- **光路。** 太阳在垭口里，冰带指向垭口，舞者站在冰带起点。太阳、冰面反光带、舞者、观众几乎落在同一条线上。光从山口进来，经过舞者，落到观众脚边。
- **不对称平衡。** 左翼一组低矮密集的柱群，右翼一根孤高的哨兵柱，借鉴日式枯山水的"真行草"配置，避免左右镜像的呆板感。
- **转身有回报。** 观众回头会看到 +Z 方向的地平线：地球阴影形成的深蓝带、其上粉色的金星带，以及一轮正在落下的满月（日出时满月恰好在对面西沉）。成本只是天空着色器里的几行代码。
- **视线校核。** 雪檐在 z≈+2.4 处，最高 9 cm。观众眼睛到舞者脚底的视线在 z=2.4 处高约 0.89 m，雪檐完全挡不到脚。

### 2.3 光的物理逻辑与导演节奏

**太阳方向**（StageRoot 局部坐标，方位角从 -Z 量起，正值偏向 +X）：

```text
sunDir(alt) = ( sin(az)·cos(alt), sin(alt), -cos(az)·cos(alt) ),  az = -10°
```

**垭口光带。** 太阳在无穷远，所以地面上 p 点能否看见太阳，取决于从 p 指向太阳的射线穿过 R=90 m 山脊环时，该处的山脊仰角是否低于太阳高度角。垭口与舞台中心同在一条与 `sunDir` 平行的直线上，因此光带天然穿过舞者和观众。光带初始宽度约等于垭口底宽 2.2 m；半影宽度 = 太阳角半径 0.267° × 90 m ≈ 0.42 m。太阳升高后，V 形垭口放进更宽的光，光带随之变宽。

**冰面反光带（glitter road）。** 低角度太阳在略带粗糙度的冰面上形成一条从太阳指向观众的亮带，宽度由微面元粗糙度决定（GGX α≈0.08）。它与垭口光带同向，叠加在一起，就是"光烧到脚下"。

**高峰染金。** 太阳还在地平线下时，R=180 m 的高峰已被照亮。用 `smooth(-2.5°, 0.5°, alt)` 控制峰顶的暖色带，峰脚仍是冷蓝色。

**地平线角烘焙（horizon map）。** 近景岩石对雪坪的遮挡随太阳升高而缩短。太阳方位固定，只有高度变化，所以对近景 UV 烘焙一张"沿太阳方位的地平线仰角"图（1 个通道）。运行时 `smoothstep(-r, r, alt - horizon)` 就是柔和的岩石阴影。玄武岩的长影子会随日出慢慢缩短，只需 1 次纹理读取，零实时阴影贴图。

**时间曲线**（短场 `awakenAtSec = 6`；开启 14 s 序章时以新的 `awaken` 为准）：

| 时刻 | 太阳高度 | 天空 / 环境 | 光带与舞者 | 声音 |
|---|---|---|---|---|
| standby | -5.5° | 深蓝天顶（臭氧吸收造成的蓝）+ 稀疏星点；垭口处一线暗橘；回头可见满月 | 舞者为剪影，曝光 0.10，几乎全黑 | 极低的风底噪，冰面偶发"嗡"一声 |
| 响指 → w-1.2 s | -5.5° → -0.9° | 地平线暖带扩张，星点按亮度依次隐去；高峰开始染金（w 通道） | 剪影边缘出现天光蓝色的轮廓光 | 风底噪渐强，冰面低频"歌唱" |
| w-0.25 s | 0.55° | 日轮上缘切过垭口底部：一次 70 ms 的绿闪（真实的大气色散现象），桌面和 PICO 都做，强度很低 | — | 一记冰晶风铃 |
| **w（重拍）** | 1.0° | — | 垭口光带满亮，正好落在舞者身上（x 通道）；轮廓光增益 rimBoost 升到 1.9 | 主曲第一拍：克拉维 3-2 |
| w → w+2.1 s | 1.0° → 2.4° | 冰面反光带由窄变宽 | 光带变宽，铺向观众（y 通道） | 康加鼓进入 |
| w+1.6 → w+3.0 s | 2.4° → 3.8° | 太阳越过山脊两翼，全场雪坪受光，岩石长影开始缩短（z 通道） | 舞者整体曝光到 1.0 | 钢琴 montuno 进入 |
| w+2.6 → w+3.8 s | → 4.1° | 天空完全亮起；22° 日晕和左右幻日浮现（w 通道） | — | 全编制 |
| 舞蹈段（连续模式永久循环） | 保持 4.1° | 卷云极慢漂移；反光带闪烁；每 11–23 s 一阵贴地吹雪；日冕亮度以 ±2% 呼吸，周期 20 s | 轮廓光随身体转动自然变化 | 主曲循环 + 风 |
| freeze（定格） | 4.1° | 遵循现有 `hold`：曝光 ×0.22，轮廓光 ×1.85。冰面反光带收成一线 | 冰雕感剪影 | 音乐停，冰面长鸣 |
| release（释放） | 4.1° | 太阳光晕 + 反光带 0.6 s 冲到 ×1.6 后回落 | — | 全奏回归 |
| dissolve（仅非连续模式） | 4.1° → 3.4° | 一层高积云遮住太阳，全场缓缓转入冷调 | 舞者退场 | 风声收尾 |

连续模式（`line.continuous`）下不存在 dissolve，太阳只升一次，然后永远停在"金色保持"，不会在循环点跳回黎明。

**亮度层级**（SDR 显示，以舞者中间调 = 1.0 为基准）：

| 元素 | 相对亮度 | 说明 |
|---|---|---|
| 日轮 | 截断 | 允许过曝，但外围的日冕平滑衰减，不出现硬边 |
| 太阳附近天空 | 5–6 | |
| 冰面反光带核心 | 4 | 桌面 HDR 档进入 bloom；PICO 无 bloom，靠核心与光晕的形状表现 |
| 受光的雪脊 | 2.2–2.6 | |
| 舞者中间调 | 1.0 | |
| 天顶 | 0.45 | |
| 阴影中的雪 | 0.32–0.38 | 偏蓝（只受天光照射） |
| 玄武岩背光面 | 0.06–0.09 | 全场最暗处，衬托剪影 |

### 2.4 色板（线性 RGB）

| 名称 | 前黎明 | 金色保持 |
|---|---|---|
| 天顶 | (0.004, 0.010, 0.032) | (0.045, 0.110, 0.300) |
| 地平线（太阳侧） | (0.20, 0.07, 0.02)，只在垭口附近 | (0.90, 0.42, 0.14) × 0.30 |
| 地球阴影带（+Z） | (0.012, 0.016, 0.035) | 淡去 |
| 金星带（+Z） | (0.060, 0.035, 0.045) | 淡去 |
| 太阳光色 | — | (1.00, 0.52, 0.18)，来自 LUT 中 12 倍大气质量的透射率 |
| 受光雪 | — | 反照率 0.86 × (太阳 + 天光) ≈ (0.95, 0.70, 0.52) × E |
| 阴影雪 | (0.03, 0.05, 0.10) | (0.20, 0.30, 0.52) × E |
| 冰体吸收 | σ = (0.45, 0.09, 0.05) /m | 同左（Beer–Lambert，厚冰呈蓝绿） |
| 玄武岩 | (0.012, 0.012, 0.014) | (0.025, 0.024, 0.027)，迎光面带暖色 |
| 冰川蓝 | (0.02, 0.06, 0.11) | (0.10, 0.32, 0.48)，用于薄边透光 |

### 2.5 材质与着色器

所有表面都通过 `assembleVenue` 接入：`Deck` 族（冰镜）用 `painted()` 着色器，其他族在 `porcelain()` 的 `coat` 补丁里写。GLB 的 `userData.finish` 取值为 `Deck / Snow / Basalt / Glacier / Chime`，`zone` 取 0–5，VR↔MR 切换时按 edge → wings → far 的顺序拆除。

#### 2.5.1 天空：预计算单次散射 LUT

- 加载时在 JS 里计算一张天空视图 LUT（方位 128 × 仰角 64，RGBA16F），为 6 个太阳高度（-6°、-3°、-1°、0.5°、2°、4.5°）各算一层，拼成 128×384（384 KiB）。运行时按当前 `sunAlt` 在相邻两层之间线性插值，每像素 2 次纹理读取。
- 积分器：Rayleigh + Mie（g=0.76）+ 臭氧吸收（Chappuis 带），16 步，带地球球体对太阳光线的遮挡测试。前黎明天顶那种深邃的蓝主要来自臭氧，Rayleigh 散射给不出来；地球阴影带和金星带则由地球遮挡自然产生，不需要美术另画。
- 这是纯函数 `skyViewLUT(alts) → Float32Array`，可以在 Node 里单测：天顶亮度随太阳高度单调增，绿闪时刻上缘颜色偏绿，等等。PICO CPU 上的计算量约 470 万次步进，分块在空闲帧里完成，并计入 `trace.step('sky-lut')`。
- 在 LUT 之上叠加：日轮与日冕（日轮角半径 0.267°，日冕为 exp2 衰减）、22° 日晕（半径 22°，宽 0.9°，内缘偏红）、左右幻日（与太阳同高、方位 ±22.4°，低太阳时成立）、满月（+Z 方向、仰角 1.5°，与 `pavilion-sky.js` 的月面画法相同）、星点（方向空间散列，与 pavilion 相同）、卷云（4096×32 噪声图集，参考 pavilion 的 `pigment()`）。

#### 2.5.2 山脊环与垭口

沿用 [pavilion-sky.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/pavilion-sky.js#L205-L282) 的"圆柱面 + 剖面图集"技术：三环半径改为 46 / 90 / 180 m，剖面用 Blender 的侵蚀高度场（Geometry Nodes 的 Erosion 加手工雕刻的垭口）沿方位采样 2048 点，导出为 `ridge-profile.bin`（3 × 2048 个 uint16，12 KB），嵌入 GLB 的 `extras` 或作为 GLB 内的数据缓冲视图，而不作为独立文件。

岩面着色不再用水墨风，改为写实：

- 雪覆盖由坡度决定：剖面斜率小于 0.75 的区域为雪，大于的为裸岩；岩缝里残留积雪，用噪声控制。
- 受光判断：`dot(facetNormal, sunDir)` 加剖面自遮挡（沿方位向太阳侧回溯 16 个采样）。峰顶迎光的一侧暖金，背光一侧冷蓝。
- 大气透视：按环的距离混入 LUT 中的地平线色。远环的饱和度低于近环，层次由此拉开。

**可见性函数（GLSL 与 JS 同源）：**

```glsl
// natural-light.js 导出。p 为 StageRoot 局部坐标（米）。
uniform sampler2D ridgeAtlas;   // R 通道：山脊高度（米 / 40），每环一行
uniform vec3 sunDir;            // 指向太阳，已归一化
const float SUN_R=.00466;       // 太阳角半径（弧度）
float ridgeHeight(float az,float ring){
  return textureLod(ridgeAtlas,vec2(az*.1591549431+.5,(ring+.5)/4.),0.).r*40.;
}
float sunThroughRing(vec3 p,float ring,float radius){
  vec2 d=normalize(sunDir.xz);
  float b=dot(p.xz,d),c=dot(p.xz,p.xz)-radius*radius;
  float t=-b+sqrt(max(b*b-c,0.));          // 射线出环的距离
  vec2 q=p.xz+d*t;
  float az=atan(q.x,-q.y);
  float ridge=atan(ridgeHeight(az,ring)-p.y,t);  // 从 p 看去的山脊仰角
  float alt=asin(clamp(sunDir.y,-1.,1.));
  return smoothstep(-SUN_R,SUN_R,alt-ridge);     // edge0 < edge1，不存在未定义行为
}
float sunVisible(vec3 p){
  return sunThroughRing(p,1.,90.)*sunThroughRing(p,0.,46.);
}
```

JS 端用同一份 `Uint16Array` 剖面数据实现 `sunVisibleAt(x,y,z)`，每帧对舞者锚点抬高 1.0 m 处求值一次，用来驱动演员的轮廓光强度和光带音效。

#### 2.5.3 冰镜舞台（`Deck`）

贝加尔湖式的蓝冰：透明、深邃，冰里冻着白色气泡和发亮的裂纹面。

- **基础层：Beer–Lambert 体积。** 视线折射进冰（n=1.31）后，按冰厚 0.35 m 计算光程，`exp(-σ·L)` 给出深度方向的蓝绿渐变。冰底用一层低频噪声伪装成湖底暗影。
- **气泡层：3 层视差。** 在折射方向上于 3 个深度（4 cm、11 cm、23 cm）采样同一张气泡掩模（Blender 烘焙的 512² 单通道，存于冰的数据图 G 通道），按深度缩小并衰减亮度。只需 3 次读取，就有真实的体积感，双眼视差正确，因为采样点由各眼的视线算出。
- **裂纹面。** 裂纹网络烘焙为 1024² 法线加掩模图（UASTC）。裂纹面法线近乎竖直，按 `pow(dot(reflect(-V, crackN), sunDir), 120)` 捕捉阳光，在冰下闪出一道道金线；它们只在 `sunVisible > 0` 时才亮。
- **反射。** 天空部分用 `snowSkyRadiance(reflect)`，与 2.5.1 同一个 LUT 函数，所以冰里倒映的就是头顶这片天，不会映出 HDRI 里那些不存在的树。舞者部分用现有的 `dancerMap`（倒影通道：桌面 512²，PICO 只在 `AdaptiveQuality.updateOptics()` 判定有余量时给 256²）。按菲涅尔加权，3 次抽头模糊模拟冰面粗糙度，再乘冰体的蓝色吸收。舞者暖色的倒影落在冷蓝冰上，这是全场色彩最浓的地方。
- **反光带。** GGX（α=0.08）加微闪：用 6 mm 的散列单元扰动法线，让反光带呈现颗粒状的闪烁，而不是一条塑料高光。
- **薄雪粉。** 冰面上覆着风吹来的薄雪粉，用 snow_02 的高度图（1.6 m 平铺）乘以一个径向掩模：圆盘中心干净，越靠边缘雪粉越多。这让冰镜和雪檐之间有自然过渡。
- **接地。** 最后调用 `groundDancer(c, x)`，再乘太阳阴影（第 5.2 节）。冰面上的阴影不是黑色，而是"少了阳光、只剩天光"的蓝。

#### 2.5.4 雪（`Snow`，雪檐、雪坪、远景地形）

在 `porcelain` 上打 `coat` 补丁。基础 PBR 用 snow_02 的法线和打包数据图：

| 层 | 规格 |
|---|---|
| 反照率 | 常数 0.86，不用照片色贴图。雪的反照率极高且均匀，照片里的色偏只会让雪看起来脏 |
| 双尺度法线 | 微观用 snow_02（1.6 m 平铺），宏观用 snow_field_aerial（12 m 平铺）的风蚀纹理，以 UDN 方式混合 |
| 阳光 | 太阳光色 ×（`sunVisible(p)` × 地平线角阴影 × 太阳阴影）× N·L。太阳高度只有 4° 时，水平雪面几乎吃不到光，而雪脊迎光的那一面很亮，于是风蚀纹理自然显形 |
| 天光 | IBL 漫反射 × 从冷到暖的时间色调。阴影处的雪就是天光的颜色 |
| 微晶闪光 | 见下方 GLSL。只在阳光可见处出现 |
| 前向散射暖光 | `pow(max(dot(-V, L), 0.), 6.) × (1 - N·V) × translucency`，颜色 (1.0, 0.62, 0.32)。逆光看雪檐边缘，会透出一层暖橘的光；translucency 取自 snow_02 的 `translucent` 贴图 |
| 贴地流雪 | 沿风向平流的噪声，在近景雪面上画出一条条"雪蛇"：提亮 6%，略微去饱和，高度 0。它是表面效果，所以天然位于舞者脚下 |
| 雾凇（只用于玄武岩的迎风面） | 按世界法线朝 -X 的程度加一层羽状白色噪声。雾凇逆风生长，迎风面才有，这是写实的细节 |

**微晶闪光（规格草图）：**

```glsl
// 世界空间的面元，两眼看到的闪点位置不同，这正是真雪在立体视觉里的样子（双眼光泽）。
// 用 fwidth 判断单元是否已小于像素，小于就淡出，防止闪烁。
float snowGlints(vec3 p,vec3 n,vec3 v,vec3 l,float lit){
  vec3 h=normalize(v+l);
  float g=0.;
  for(int i=0;i<2;i++){
    float cell=i==0?.006:.019;                        // 6 mm 与 19 mm 两级
    vec3 q=p/cell,id=floor(q);
    vec3 r=hash33(id);                                // [0,1)^3
    vec3 f=normalize(n+(r-.5)*.62);                   // 面元法线抖动约 18°
    float spot=1.-smoothstep(.18,.38,length(fract(q)-.2-.6*r));
    float lobe=exp2(900.*log2(max(dot(f,h),1e-4)));   // 近镜面
    float px=length(fwidth(q));                       // 每像素跨过的单元数
    float fade=1.-smoothstep(.45,1.2,px);
    g+=lobe*spot*fade*step(.86,r.x);                  // 约 14% 的单元有面元
  }
  return g*lit;
}
```

闪光的总亮度上限为受光雪亮度的 1.8 倍，密度约为每平方分米 6 个。立体视觉中闪点太多太亮会让人眼疲劳，所以宁少勿多，具体值在 PICO 真机上调定。

#### 2.5.5 玄武岩（`Basalt`）

- 六棱柱在 Blender 里程序化生成：每根 6 面 + 顶面倒角，约 40 个三角面；柱顶高低错落，部分断裂倾倒。右翼哨兵柱和卵石来自 Poly Haven 的 `rock_face_01`（20,174 面），减面到约 3,000 面，并把高模细节烘焙进法线贴图。
- 材质：rock_face_03 的反照率（ETC1S）、法线（UASTC）、ARM（ETC1S）三平面投影，消除柱体的 UV 拉伸。
- 柱顶积雪：世界法线 y > 0.62 加噪声的阈值；积雪边缘用 snow_02 的高度图做出厚度过渡。
- 迎风面雾凇见上表。冰晶风铃（`Chime`）挂在哨兵柱的悬挑下：6 根细长的冰棱柱，用同一份冰体着色器的简化版（只有吸收和裂纹闪光），绕 Y 轴缓慢旋转，这就是 glTF 的机构动画。

#### 2.5.6 冰川与冰塔（`Glacier`）

- Blender 中用 Voronoi 碎裂加手工雕刻做出冰塔林，约 6,000 面。顶点色存烘焙的"厚度"，供薄边透光使用。
- 着色：表面是粗糙的白（风化冰面），越往深处越蓝（裂隙）。迎着太阳的薄边按 `(1 - thickness) × back-scatter` 透出冰川蓝 (0.10, 0.32, 0.48)。
- 冰川位于山脊脚下，按 2.3 节的逻辑最后受光。在 x、y 通道亮起的阶段，它仍是一堵阴影里的蓝墙，正好衬托前景光带的暖色。

### 2.6 空气与生命层

| 层 | 实现 | 数量 | 通道 |
|---|---|---|---|
| 贴地流雪 | 雪面着色器内的平流噪声 | 0 实例 | A（不透明表面） |
| 阵风雪幕 | 软粒子实例四边形，高 0–0.6 m，自左向右掠过冰镜，绕开舞者躯干（以 `uContactBody` 和躯干中心做径向排斥） | 240 | `air-split` A/C |
| 钻石尘 | 0.3–2.5 m 高的冰晶，2–5 mm，最小 1.5 px；只在垭口光带内可见（乘 `sunVisible`）；按晶体朝向闪烁 | 320 | `air-split` A/C，叠加混合 |
| 光柱内散射 | 包围光带的一个长盒，片元按射线与盒的相交长度 × HG 相位（g=0.7）求内散射，最大不透明度 0.06。光束在演员平面处切成两段：后段进 A，前段进 C | 1 个盒 × 2 | A/C |
| 足下雪粉 | 由 `contactPatches` 的出现或 `uFootWake` 触发，每次 8 个粒子，0.5 s 消散 | ≤ 24 | C |
| 冰晶风铃 | glTF 动画，绕 Y 轴旋转，周期 36 s | 6 根 | A |

钻石尘、日晕和幻日在物理上是一回事：低温晴空中悬浮的冰晶，就是 22° 日晕的成因。三者同时出现，画面才在物理上自洽。我没有选落雪：雪花从晴朗的低日天空中落下是自相矛盾的。

### 2.7 克制的轻互动

复用 `actionCues` 的动作类型和 `replySide`，不新增交互类型：

| 舞者动作 | 环境回应 | 声音 |
|---|---|---|
| `lift`（举手） | 一阵钻石尘从舞者手部上方升起，在光带里闪烁 1.2 s；同侧的冰晶风铃转速短暂加快 | 冰晶风铃 phrase |
| `open`（展开） | 冰面裂纹的金线从舞者脚下向外扩散一圈，半径 0→2.3 m，0.9 s | 冰面"pew"声（真实冻湖的冰鸣） |
| `sleeve`（甩袖） | 同侧掀起一阵雪幕，沿手臂方向掠出 | 风声扫过 |
| `low`（低位） | 舞者脚下的冰面反光带短暂增亮（`floorLight` 通道） | 低频冰鸣 |
| 观众触碰（`touch`） | 沿用现有的暖色点亮 | — |

所有回应强度在 `reducedMotion` 下乘 0.18（与现有 `response` 一致），持续时间都不超过 1.8 s。

### 2.8 音乐与声场

- **主曲**（`tools/stages/v2/score.py` 原创合成，28 s，120 BPM，D 小调恰恰）：克拉维 3-2 son 节奏型、康加 tumbao、牛铃、钢琴 montuno、贝斯 tumbao，外加一层持续的风声底噪和冰鸣。恰恰的常见速度在 120–128 BPM 之间，正好满足校验器写死的 120。
- **8 段 phrase**：冰晶风铃 ×3、冰鸣 ×2（"pew"的下滑音，用频率从 2 kHz 扫到 300 Hz 的色散啁啾合成）、风声扫过 ×2、一声低沉的冰裂。
- **`space.wav` 声场**：雪地吸收高频，旷野几乎没有混响。脉冲响应设计为：两翼玄武岩带来约 35 ms 和 52 ms 的早期反射，衰减时间 0.45 s，8 kHz 以上滚降 -12 dB。音乐因此干而近，像在耳边，风声在四周。这种"冷而贴耳"的声场本身就是反差的一部分。

### 2.9 CC0 素材清单（已通过 Poly Haven API 核验 ID 与文件大小，2026-12-17）

| 用途 | 资产 ID | 类型 | 取用分辨率 | API 原始大小 | 二次处理 |
|---|---|---|---|---|---|
| IBL 天空 | `stierberg_sunrise` | HDRI（最高 30000×15000） | 2K HDR | 5,440,386 B | 旋转使其太阳方位对齐 az=-10°；仰角 +2° 以下替换为 Cycles 渲染的本场雪地全景（见 2.10）；整体曝光对齐到"金色保持"态；重编码为 2048×1024 RLE |
| 雪微观 | `snow_02` | 纹理（含 `translucent` 图） | 1K | 2K 套装约 8.5 MB | 取 nor_gl、Displacement、Rough、AO、translucent，打包为法线（UASTC）+ RGBA 数据图（R 高度、G 粗糙度、B AO、A 透光，UASTC） |
| 雪宏观 | `snow_field_aerial` | 纹理 | 1K | 2K 套装约 8.4 MB | 法线 + 高度打包，12 m 平铺 |
| 玄武岩 | `rock_face_03` | 纹理 | 1K | 2K 套装约 14.3 MB | 反照率 ETC1S、法线 UASTC、ARM ETC1S |
| 哨兵柱与卵石 | `rock_face_01` | 模型，20,174 面 | 1K 贴图 | glTF 1K 约 3.0 MB | 减面至约 3k 面，烘焙法线进 rock_face_03 的图集 |
| 备选岩石 | `rock_moss_set_02` | 模型，57,647 面 | — | glTF 1K 约 1.9 MB | 只取轮廓，去苔藓，用于远处卵石 |

不使用的候选：`boulder_01`（123,976 面，减面代价大）、`mountainside`（287,755 面）、`snowy_field` / `snowy_hillside`（HDRI 中有树林，与本场"无树的极地"美术方向冲突）。

### 2.10 Blender 4.5.3 构建管线

脚本 `tools/stages/build_snowfield_sunrise.py`，沿用 [scenery.py](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/tools/stages/scenery.py) 的 `Build` 类：

1. `fetch_cc0.py snowfield-sunrise`：按锁文件下载并校验。
2. 建模：冰镜圆盘（中心加密的径向网格，约 9k 面，供阴影和接触细节使用）；雪檐；雪坪；sastrugi 地形（Geometry Nodes 侵蚀，约 8k 面）；玄武岩柱群；冰川（Voronoi 碎裂加雕刻）；山脊剖面（侵蚀高度场沿方位采样）。
3. 烘焙（Cycles，GPU）：
   - 近景 2048² 图集：R = AO，G = 天空可见度，B = 沿太阳方位 az=-10° 的地平线仰角（用 `mathutils.bvhtree.BVHTree` 加 numpy 逐纹素向太阳方位步进 64 次求最大仰角，归一化到 0–20°），A = 冰川厚度或预留。
   - 远景 1024² 图集：AO 加天空可见度。
   - 冰的数据图：裂纹法线、气泡掩模、雪粉掩模。
4. HDR 合成：在舞台中心 1.55 m 高处，用 Cycles 渲染本场"金色保持"状态的等距柱状全景（只渲染地面和山脊，天空透明），与旋转后的 `stierberg_sunrise` 按仰角 +2° 羽化拼接，输出 `house.hdr`。这样冰和岩石上的漫反射与镜面反射都来自本场的雪，而天空的辐射仍是真实测得的 HDRI 数据。
5. 导出 glTF，接着运行 `publish-v2.py`：嵌入 KTX2（法线和数据用 UASTC level 2，反照率用 ETC1S），Meshopt 压缩，挂 `MOTORS` 机构，`register()` 写入 `catalog.json`。
6. `verify-set.py`：检查三角面数、纹理数、包围盒，确认地面 y=0 处没有缝隙。

### 2.11 内置剧目 `show.json`（要点）

```json
{
  "schemaVersion": 2,
  "stage": "snowfield-sunrise",
  "programme": {
    "title": "冰原烈焰 · Fuego en el Hielo",
    "key": "D minor", "instrument": "Clave · Conga · Piano montuno",
    "acts": ["寒夜伫立", "第一缕光", "烈焰与冰"],
    "tint": [1.035, 0.985, 0.95], "gold": [1.0, 0.56, 0.22],
    "entryMode": "first-light"
  },
  "shortForm": {"duration": 28, "bpm": 120, "clipPeriod": 10, "awakenAtSec": 6, "firstDownbeatSec": 6,
                "freezeAtSec": 16, "releaseAtSec": 18, "dissolveAtSec": 26.2, "petalAtSec": 12, "openingDuration": 10.5},
  "audio": {"main": "main", "duration": 28, "stingers": ["phrase-01","…","phrase-08"], "ir": "space.wav", "rate": 48000, "gain": 0.9}
}
```

`clipPeriod: 10` 正好等于 `LatinSolo_Cropped_v2.gsseq` 的片长（250 帧 / 25 fps）。

---

## 3. 辽阔草原 · 蒙古

### 3.1 一句话与叙事

> 天低到伸手可及。一片积云的阴影压着整片草海，只有云隙里漏下的一束光落在舞者身上；她一扬臂，云影便被风推走，金光从她脚下奔向天边。

### 3.2 空间构图

```text
  R≈400 m  阿尔泰雪峰环：远而淡，只在云隙光扫过时才显出雪线
  R≈150 m  丘陵环：圆润起伏的草丘剪影，丘顶草叶细剪影
  z -60..-35, x 18..30   敖包：石堆、蓝色哈达、经幡索（真实几何，约 3k 面）
  z -90..-70, x -40..-25 两三座毡房（远景低模，约 400 面/座），顶上一缕炊烟
  r ≤ 2.4  舞台：踩实的泥土与短草地坪（舞者脚下必须平整，便于接地）
  r 2.4–8  近景草丛：几何草叶，向外渐稀
  r 8–150  起伏草原：地形 + "反射率草浪"着色，不再用几何草
  天空：低垂的积云层（2.5D 云图集），云影投到地面
  +Z（观众身后）：开阔的草原地平线，一群绵羊在远处慢慢吃草
```

主光为下午 4 点的太阳：高度 28°，位于左后方（方位 -35°）。影子投向右前方，长约 3 m，足够贴地，又不至于像雪原那样拉到极长。

### 3.3 光与节奏（`first-light`）

| 时刻 | 云层 | 舞者 | 声音 |
|---|---|---|---|
| standby | 整片厚积云的阴影覆盖草原；天空为低垂的灰蓝；远处雪峰隐约 | 剪影 | 风底噪，偶有远处马嘶 |
| 响指 → w | 云层缓慢平移，一个云隙对准舞者 | 云隙光边缘贴近舞者 | 马头琴般的长持续音（原创合成） |
| **w** | 云隙光满亮落在舞者身上（x 通道） | 曝光 1.0，轮廓光暖金 | 主曲重拍，鼓点进入 |
| w → w+2.1 s | 风把云影整体推走，阴影边界以约 6 m/s 扫过草海、扫向观众（y、z 通道） | — | 风声掠过 |
| w+2.6 s 起 | 天空转为碧蓝，积云带银边（w 通道） | — | 全编制，呼麦式泛音 |
| 舞蹈段 | 云影按风速缓慢流过草原；草浪以 4–7 s 的周期起伏 | — | 主曲循环 |

云影和云隙光来自同一张云密度图集：地面在 p 点的云影 = `cloud(p.xz + sunDir.xz / sunDir.y × 云高 600 m + offset(t))`。天空里看到的云，和地上投下的影，是同一片云。

### 3.4 材质与着色器

- **草浪（零额外几何）。** 远处草原的"草浪"在视觉上其实是草叶倾斜导致反射率变化形成的亮暗波，不需要真的让草动。地形着色器用风场行波 `wave(p,t)` 倾斜着色法线（各向异性的"天鹅绒草"BRDF：顺光倒伏时亮，逆光时暗），亮暗带随风从左向右推进。
- **近景草叶。** 每根草叶为 3 段、6 个三角面的锥形条带，不使用 alpha 测试（`ThreeStageHost` 关闭了 MSAA，alpha 测试的边缘会锯齿）。2,400 根，环形分布在 r 2.4–8 m，越往外越稀，颜色在 8 m 处与地形着色严格对齐，过渡不可见。顶点着色器读风场，与远处草浪同相位。草叶写深度，在 Pass A 绘制。参考 [pavilion-life.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/pavilion-life.js#L43-L77) 中芦苇的实例化写法。
- **丘顶草叶剪影。** 丘陵环剖面的顶缘加一圈锯齿状草叶剪影（图集里的高频噪声），让远处地平线是毛茸茸的，而不是一条光滑曲线。
- **舞台地坪。** `brown_mud_dry` 加 `sparse_grass` 混合：中心踩实（泥土多、草少），向外草渐多。法线细节用 UASTC。舞者脚下平整，接地阴影清晰。
- **云。** 2.5D 云层：一张 1024² 的 RGBA 图集（R 密度、G 厚度、B 法线 x、A 法线 y，离线由 Blender 体积云烘焙），贴在半径 2 km 的弯曲穹顶上。光照为太阳方向点乘烘焙法线，加银边（`pow(1 - 厚度, 3) × 前向散射`）。不做光线步进，PICO 的填充率承受不了。
- **经幡与哈达。** 布条在顶点着色器里用风场驱动摆动；颜色为蓝、白、红、绿、黄五色，饱和度压低到旧布的感觉。
- **毡房。** 白色毛毡（`clay_plaster` 的法线乘暖白色）配木门，远景低模；屋顶天窗冒一缕炊烟，用 `air-split` 软粒子，只在 A 通道（距离远，不会在舞者前方）。

### 3.5 生命与互动

| 层 | 规格 |
|---|---|
| 绵羊 | 远处 +Z 方向的 24 只实例化低模（约 60 面/只），每只约 40 s 走一小段，偶尔低头吃草 |
| 鹰 | 2 只，在 -Z 方向高空约 80 m 处盘旋，周期 30 s |
| 飞絮 | 蒲公英种子般的白色绒絮（参考 Poly Haven `dandelion_01` 的造型，用程序化十字面片表现），60 个，随风飘过，`air-split` A/C |
| `lift` | 从舞者处发出一圈径向草浪（叠加到风场，带衰减），经幡猛然一扬 |
| `open` | 鹰在高空倾斜转向，一声鹰鸣 |
| `sleeve` | 同侧的飞絮被扫起 |
| `low` | 舞者脚下扬起一小团尘土 |
| 机构 | 敖包旁的转经筒（`PrayerWheel`）和风马旗冠（`WindHorse`）绕 Y 轴旋转，周期 24 s |

### 3.6 声音

主曲为原创合成的蒙古风：马蹄节奏型（6/8 感的 120 BPM）、马头琴式的拉弦长音、呼麦式的泛音长音。混响为开阔旷野：几乎无混响，加一个来自远处丘陵、约 400 ms 后的低电平回声（slapback，-22 dB）。风声增益与风场 `gust(t)` 同源：观众先看到草浪滚来，接着看到经幡扬起，最后听到风声涌过，三者的先后由同一个函数决定。

### 3.7 CC0 素材（已核验）

| 用途 | 资产 ID | 取用 | API 原始大小 | 处理 |
|---|---|---|---|---|
| IBL | `mpumalanga_veld`（草原、风、日出日落，晴） | 2K HDR | 6,567,668 B | 旋转对齐太阳方位 -35°，曝光对齐，下半球替换为本场草原的 Cycles 全景 |
| IBL 备选 | `rolling_hills`（干草、丘顶、晴） | 2K HDR | 5,837,209 B | 同上 |
| 舞台泥土 | `brown_mud_dry` | 1K | 2K 套装约 12.9 MB | 反照率 ETC1S、法线 UASTC、ARM ETC1S |
| 稀草地 | `sparse_grass` | 1K | 2K 套装约 17.6 MB | 与泥土按掩模混合 |
| 远景地面 | `aerial_grass_rock` | 1K | 2K 套装约 10.6 MB | 只取反照率与法线，24 m 平铺 |
| 敖包石 | `rock_moss_set_02`（57,647 面） | — | glTF 1K 约 1.9 MB | 减面至约 2k 面，去苔藓，堆成石堆 |
| 草叶造型参考 | `grass_medium_02`（1,043,926 面） | — | — | 只作造型与配色参考，不入包 |

### 3.8 草原 `show.json` 要点

`title: "长风"`，`acts: ["云影低垂","天光破云","万马奔腾"]`，`tint: [1.02, 1.0, 0.96]`，`gold: [1.0, 0.72, 0.36]`，`entryMode: "first-light"`。`clipPeriod` 先按占位演员设定，换成蒙古舞序列时随片长修改。

---

## 4. 盛唐敦煌 · 古风

### 4.1 一句话与叙事

> 窟里只有一盏供灯。日头移到明窗，一道含尘的光越过观众头顶，落在舞者身上，把她的影子投在佛龛前，像一出皮影；供灯一盏盏亮起，四壁飞天从千年的暗里浮现，藻井的三兔莲花缓缓旋转起来。

### 4.2 空间构图（覆斗顶中心窟）

```text
  窟体：进深 9 m（z -6.5..+2.5），宽 8 m（x -4..4），四壁高 3.6 m，覆斗顶最高 6.2 m
  藻井：顶心 2.0 m 见方，三层方井逐层旋转 45°，中央为三兔共耳莲花（机构动画，绕 Y 轴，周期 90 s）
  后壁（-Z）：佛龛，内置背光与火焰纹头光（不塑佛像，只留光环、背光与火焰纹）
  左右壁：上部为飞天带，中部为经变画（中央是反弹琵琶的伎乐天）
  舞台：r ≤ 2.2 的覆莲低台，高 8 cm，砂岩
  地面：磨旧的砂岩方砖，墙角积着从窟门吹进来的细沙
  +Z（观众身后）：窟门，门上方明窗位于 (0, 4.2, +7.5)
  空中：两三条丝质飘带在 2.6–3.4 m 高处缓缓飘动
```

**观众视角**：观众站在 z=4.2，已经在窟门附近，所以窟体的 +Z 端开口在观众身后，观众回头能看到门洞外沙漠的天光（一张简化的沙漠天空，带热浪扰动）。

不塑佛像，有三个原因：一是对宗教造像保持尊重；二是降低建模风险；三是空着的背光与头光让视线落回舞者身上，舞者就是龛前的那一身伎乐。

### 4.3 光与节奏（`first-light`）

| 时刻 | 光 | 舞者 | 声音 |
|---|---|---|---|
| standby | 只有舞台左前方的一盏供灯（`predawn` 底光 0.05）；窟内一片暖黑 | 被灯火照出一侧的暖色轮廓 | 极轻的风声和灯芯的噼啪 |
| 响指 → w | 明窗方向天光渐亮，空气中的尘埃开始可见 | — | 一声磬 |
| **w** | 明窗光束满亮，越过观众头顶落在舞者身上（x 通道）；舞者的影子投在佛龛前的地面和后壁上 | 曝光 1.0，顶前方主光 | 主曲重拍：琵琶 |
| w → w+2.1 s | 沿两壁的 12 盏供灯从近到远依次亮起（y 通道） | 两侧添上暖色轮廓 | 古筝进入 |
| w+1.6 → w+3.0 s | 壁画显影：金箔微闪，矿物颜料的颜色逐渐浮现（z 通道） | — | — |
| w+2.6 → w+3.8 s | 藻井鎏金，三兔莲花开始旋转（w 通道） | — | 全编制 |
| 舞蹈段 | 灯火以 3–7 Hz 不规则摇曳，各盏不同步；尘埃在光束里缓缓翻腾；飘带摆动 | — | 主曲循环 |

**光束方向**：从明窗射向 -Z，向下倾斜约 32°，略偏左。这道光恰好与 4DGS 拍摄时常见的顶前方影棚主光方向相近，所以舞者原本带的光照在敦煌的叙事里是合理的，重打光的工作量最小。

**色温对比**：明窗日光是被沙漠尘土暖化的日光 (1.0, 0.92, 0.80)，供灯约 1900 K 的琥珀 (1.0, 0.52, 0.18)。同一块石青颜料在两种光下呈现不同的颜色，壁画因此有层次。

### 4.4 材质与着色器

- **壁面。** 底层为 `clay_plaster` 的法线和 `sandstone_cracks` 的龟裂法线（UASTC），乘以原创壁画的反照率图集。在 `coat` 里叠加四种病害掩模（1024² UASTC：R 起甲剥落，G 铅白变黑，B 烟熏，A 酥碱）：
  - **起甲剥落**：露出底下的泥层（暖灰），边缘有微小的阴影。
  - **铅白变黑**：敦煌壁画中的人物肤色，原本用铅白或铅丹，经过千年氧化变成了棕黑色的二氧化铅。这是莫高窟真实而独特的现象，也是"克制古韵"最直接的来源。人物皮肤区域按掩模压暗到 (0.23, 0.17, 0.14)。
  - **烟熏**：佛龛和供灯附近的壁面被熏暗。
  - **酥碱**：近地面 0–0.6 m 处的盐析泛白、颜料粉化。
- **矿物颜料色板**（线性，已含岁月褪色）：

  | 颜料 | 原色倾向 | 褪色后 |
  |---|---|---|
  | 石青（蓝铜矿） | (0.04, 0.12, 0.27) | (0.08, 0.20, 0.26) |
  | 石绿（孔雀石） | (0.05, 0.27, 0.19) | (0.15, 0.32, 0.24) |
  | 朱砂 | (0.43, 0.05, 0.03) | (0.26, 0.05, 0.03) |
  | 土红（赭石） | (0.33, 0.07, 0.03) | (0.28, 0.09, 0.05) |
  | 铅白变黑 | — | (0.23, 0.17, 0.14) |
  | 金箔 | (0.58, 0.35, 0.08) | 局部磨损露出朱红底 |

- **金箔。** 用于头光、背光边缘、藻井线脚：各向异性 GGX（切线沿描金笔画方向，αx=0.12、αy=0.35），加金箔片状的微闪（与雪的闪光同一函数，单元 3 mm，密度更高、亮度更低）。磨损掩模处露出朱红色的底。光束扫过时，一条金线沿着笔画闪过。
- **地面。** `old_sandstone_02` 方砖（反照率 ETC1S、法线 UASTC、ARM ETC1S）；墙角积沙用高度混合 `sandstone_blocks_08` 的细沙区域；舞台覆莲低台与地面同材质，莲瓣的雕刻烘焙进法线贴图。
- **光束。** 体积光束用 `air-split` 的盒体内散射（与雪原同一着色器，参数不同：g=0.55，尘埃密度更高）。束内尘埃 400 粒，A/C 分层，按布朗运动加风场缓慢翻腾。
- **供灯。** 12 盏实例化灯盏（约 250 面/盏），灯焰为面向相机的十字面片（`air-split` 只用 C 通道，因为灯都在两壁，远离舞者的遮挡关系）。光照不用动态光：在壁面和地面着色器里用 12 个解析点光池（距离平方衰减，与 [celestial-pavilion.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/celestial-pavilion.js#L66-L72) 灯池的写法一致），每盏灯的闪烁相位不同。
- **飘带。** 2–3 条不透明的双面丝带，在顶点着色器中按风场和贝塞尔路径缓动，写深度，在 Pass A 绘制。它们位于 2.6 m 以上，不会与舞者交叠。

### 4.5 壁画来源与版权

莫高窟壁画的高清数字影像由敦煌研究院等机构持有，版权与使用条件不明确，不能直接使用。本方案的壁画全部为原创：

- 构图：上部为飞天带，中部为经变画式的伎乐场景，中央一身反弹琵琶伎乐天，与台上的舞者形成呼应。
- 线描：由美术人员原创绘制，或用项目自有的生成工具产出后人工修订。禁止描摹照片。
- 着色：线描图转为灰度和区域 ID，颜料色板和病害掩模在构建期程序化套用，保证整体古旧而克制。
- 三兔共耳藻井是隋代第 407 窟的著名纹样，属于传统公共纹样，按几何重绘。

任何外部图像资源都必须通过许可证闸门（写入锁文件、注明 CC0 或公有领域依据），默认方案不依赖它们。

### 4.6 生命与互动

| 层 | 规格 |
|---|---|
| 尘埃 | 光束内 400 粒，`air-split` |
| 灯火 | 12 盏，各自摇曳 |
| 飘带 | 2–3 条，随气流摆动 |
| 藻井三兔 | glTF 机构，绕 Y 轴旋转，周期 90 s |
| `lift` | 光束中的尘埃向上翻涌；壁画上反弹琵琶伎乐天的头光金箔闪过一道光 |
| `open` | 一圈供灯同时跳亮一下 |
| `sleeve` | 飘带被带起，向舞者一侧扬起 |
| `low` | 覆莲台的莲瓣浮雕被光掠过 |

### 4.7 声音

主曲为原创合成：五声音阶的琵琶（模拟反弹琵琶的扫弦）、古筝、编磬与铜钵。石窟声场：RT60 约 1.8 s，平行墙之间有轻微颤动回声，低频略有增强。phrase 包括磬、铜钵和风铃。

### 4.8 CC0 素材（已核验）

| 用途 | 资产 ID | 取用 | API 原始大小 | 处理 |
|---|---|---|---|---|
| 壁面泥层 | `clay_plaster` | 1K | 2K 套装约 8.7 MB | 只取法线和粗糙度，反照率由壁画图集提供 |
| 龟裂 | `sandstone_cracks` | 1K | 2K 套装约 11.7 MB | 法线，混合进壁面 |
| 地面方砖 | `old_sandstone_02` | 1K | 2K 套装约 12.4 MB | 反照率 ETC1S、法线 UASTC、ARM ETC1S |
| 墙角积沙 | `sandstone_blocks_08` | 1K | 2K 套装约 4.0 MB | 取细沙区域 |
| 岩壁（窟门外） | `worn_rock_natural_01` | 1K | 2K 套装约 11.0 MB | 窟门外崖面 |
| 灯盏造型参考 | `brass_diya_lantern`（12,742 面） | — | glTF 1K 约 2.0 MB | 只作造型参考，需美术确认是否符合唐代灯盏样式，不直接入包 |

IBL 不用外部 HDRI。窟内光照独特，沿用现有舞台的做法，由 Cycles 在舞台中心渲染本窟的"全亮"状态，输出 2K `house.hdr`。

### 4.9 敦煌 `show.json` 要点

`title: "反弹琵琶"`，`acts: ["窟中一灯","天光入窟","飞天流金"]`，`tint: [1.03, 0.99, 0.94]`，`gold: [1.0, 0.68, 0.30]`，`entryMode: "first-light"`。

---

## 5. 4DGS 演员融景与打光一致性

实拍 4DGS 自带摄影棚的光照，放进新环境后常见的问题是不贴地、不融景、像贴纸。下面分五个方面解决，参数见 5.6 节。

### 5.1 接地：三层叠加

1. **接触阴影。** 沿用 [grounding.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/grounding.js) 的身体椭圆阴影和双脚斑块。SOG 序列由 `sog-floor.js` 的 `contactPatches` 实时提供双脚位置；拉丁序列（无 `actorCalibration`）正好走这条路径。
2. **太阳投影**（新增，见 5.2）。
3. **地面染色。** `groundDancer` 中的 `uPoolL`/`uPoolR` 改用每台的环境色：雪原为天光蓝和太阳橘，草原为天蓝和草绿，敦煌为灯火琥珀和日光暖白。

### 5.2 4DGS 太阳阴影通道

| 项 | 规格 |
|---|---|
| 输入 | 现有倒影通道的代表子集（`selectSubset`，最多 8192 点，PICO 为 6144 点），按 `subset.stride` 放大点径以填满轮廓 |
| 投影 | 沿 `sunDir`（敦煌为窗光方向）的正交投影，视域为舞者包围盒（约 1.2 × 2.0 × 1.2 m）外扩 10% |
| 目标 | 256² R8（或 RGBA8 取 R），清屏为 1.0 |
| 混合 | `blendFunc(ZERO, ONE_MINUS_SRC_ALPHA)`：结果 = Π(1-αᵢ) 即透射率。乘法满足交换律，**与绘制顺序无关，不需要排序** |
| 频率 | 每帧 1 次，双眼共享（太阳相对舞台不动），在第一只眼的 Pass A 之前执行 |
| 接收 | 地面（以及敦煌的后壁）片元计算 `uv = (dot(p-anchor, sunRight), dot(p-anchor, sunUp))`；只有沿光线位于舞者下游的点接收阴影（`dot(p - anchor, sunDir) < 0`） |
| 半影 | 模糊半径 = 0.0046 × 沿光线到接触点的距离 + 0.01 m，用 4 次泊松采样；脚下锐利，越远越柔，相当于简化版 PCSS |
| 衰减 | 雪原太阳高度 4°，影子理论长达 23 m；在 5–7.5 m 之间淡出，避免一根细长的影子横穿观众脚下 |
| 阴影颜色 | 不是黑色，而是"去掉阳光，只留天光"：雪原偏蓝，草原偏青灰，敦煌为灯火的暖色 |
| 开关 | 新增 `opticsV2.sunShadow`，条件为 `AdaptiveQuality.level < 3`；关闭时退回为沿太阳方向拉长的解析椭圆阴影（由身体质心和躯干中心生成） |

实现位置：在 `ActorOptics` 中新增 `beginShadow()`，与 `beginReflection()` 并列，复用其子集、VAO 和渲染目标池。片元着色器只输出高斯核的 α，不输出颜色。

### 5.3 色温与白平衡

新增离线工具 `tools/stages/actor_look.py`：

1. 读取 `.gsseq` 的前 8 帧，对 SH DC 颜色按身高分 5 段（脚、腿、躯干、臂、头）统计亮度与色度。
2. 读取舞台 `house.hdr`，投影为 SH9，求舞者位置在"金色保持"状态下的漫反射辐照度颜色。
3. 输出推荐值：`tint = normalize(E_env / E_studio)`，保持亮度不变，每通道限制在 ±12%。

结果写进 `show.json` 的 `programme.tint`（剧目级），运行时走现有的 `uStageTint`。[gaussian-effects.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/gaussian-effects.js#L164-L172) 在局部高度 0.54–0.70 以上不施加色调，已经保护了面部，保留这一行为。

### 5.4 边缘光与边缘衔接

- `stageLight.directionWorld` 设为每台的主光方向（雪原为太阳，草原为太阳，敦煌为窗光）；`rimLeft`/`rimRight` 设为环境的冷暖两色。
- 雪原的主光来自背后：`applyStageLighting` 中 `light = max(0, dot(pseudoNormal, key))` 对正面贡献为 0，只有轮廓处的 grazing 项点亮边缘。这正是逆光剪影应有的效果，而舞者正面的影棚光被解释为雪地反射光和天光的补光（物理上，背光的雪地本身就是巨大的反光板）。
- `rimBoost` 每帧乘以 CPU 端 `sunVisibleAt(舞者)`：光带没照到舞者时没有暖色轮廓光，照到时才亮。舞者的受光与地上的光带因此始终一致。
- 底部反光（`uStageKey.w`）：雪原 0.9（雪的反照率高），草原 0.35，敦煌 0.25。

### 5.5 深度、透明与边缘杂色

- **深度。** 所有不透明表面都写深度，并在 Pass A 绘制。脚底的高斯点若略低于 y=0，会被地面深度裁掉，形成干净的切口，这是期望的效果。冰镜的倒影通道本身就按平面裁剪，只反射地面以上的点。
- **半透明。** 全部由 `air-split` 分到 A 或 C。
- **白边。** 高斯轮廓边缘的低 α 点常带有影棚背景的灰白色，在深色的前黎明天空前会形成白色光晕。新增可选 uniform `uEdgeMatte`：对 α < 0.35 且亮度高于局部均值的点，把亮度压向当前曝光，力度 0–1。默认关闭，必须在 PICO 真机上做开与关的 A/B 视觉对比后再决定默认值。
- **色调一致。** 舞台材质统一使用 `display.js` 的输出变换（1.6 节），保证与演员在同一色调曲线下合成。

### 5.6 每台参数表

| 参数 | 雪原日出 | 辽阔草原 | 盛唐敦煌 |
|---|---|---|---|
| 主光方向（StageRoot） | 太阳 az -10°，alt 4.1° | 太阳 az -35°，alt 28° | 窗光自 +Z 向下 32°，偏左 8° |
| `grade.exposure` 前奏 → 亮场 | 0.10 → 1.0 | 0.25 → 1.0 | 0.12（灯火）→ 1.0 |
| `grade.tint`（亮场） | (1.035, 0.985, 0.95) | (1.02, 1.0, 0.96) | (1.03, 0.99, 0.94) |
| `rimLeft` / `rimRight` | 天光 (0.36, 0.56, 1.0) / 太阳 (1.0, 0.56, 0.22) | 天光 (0.50, 0.70, 1.0) / 太阳 (1.0, 0.78, 0.45) | 灯火 (1.0, 0.52, 0.18) / 日光 (1.0, 0.92, 0.80) |
| `rimBoost` 范围 | 1.0–1.9（随光带） | 1.0–1.5（随云隙） | 1.0–1.4 |
| `frontFill` | 0.18 | 0.10 | 0.14 |
| 底部反光 | 0.9 | 0.35 | 0.25 |
| 太阳阴影长度上限 | 7.5 m | 3.5 m | 地面 3 m + 后壁 |
| 倒影 | 冰镜 `dancerMap` | 无 | 无 |

---

## 6. PICO 72 Hz 性能与显存预算

### 6.1 前提与口径

- 预算以 [stage-upgrade/DESIGN.md](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/docs/stage-upgrade/DESIGN.md#L287-L293) 已锁定的 PICO 基础档为准：舞台可见三角面 35k–55k/眼（上限 90k），Three draw calls 18–28/眼（上限 45），舞台纹理 16–24 MiB（上限 35 MiB，含 1.33 倍 mipmap），不透明 overdraw ≤ 2.5×，混合层 ≤ 1.5×，禁用实时阴影贴图、transmission、clearcoat。
- 任务书写的是 Adreno 840，仓库文档写的是 PICO 4 Ultra 的 Adreno 740。本稿按更保守的 740 档预算设计，在更强的 GPU 上只会留出更多余量。
- 下表的数字都是**设计目标**，不是实测值。验收必须用真机数据（见第 7 节）。

### 6.2 几何与提交（每眼）

| 项 | 雪原日出 | 辽阔草原 | 盛唐敦煌 |
|---|---|---|---|
| 天空 | 1 draw / 12 tris | 1 / 12（含云穹顶） | — |
| 山脊环 / 远景 | 3 / 1.5k | 2 / 1.2k | 窟门外 1 / 0.4k |
| 远景地形 / 窟体 | 1 / 8k | 1 / 8k | 2 / 22k |
| 近景地面 / 舞台 | 2 / 9.4k | 1 / 10k | 1 / 6k |
| 岩石 / 建筑 / 装置 | 2 / 8k | 3 / 6.4k（敖包、毡房、经幡） | 2 / 3k（灯盏、飘带）|
| 冰川 / 草叶 / 壁画装饰 | 1 / 6k | 1 / 14.4k（草叶 2,400 × 6） | 1 / 1.5k（藻井） |
| 机构 | 1 / 0.5k | 1 / 0.6k | 1 / 0.8k |
| 生命（羊、鹰等） | — | 2 / 1.6k | — |
| air-split（A+C） | 6 / 1.8k（雪幕、钻石尘、光束 ×2） | 4 / 0.3k | 4 / 0.9k（尘埃、光束 ×2） |
| 前景（灯焰、光晕） | 1 / 0.1k | — | 1 / 0.1k |
| **合计** | **≈ 18 draws / ≈ 35k tris** | **≈ 16 / ≈ 42k** | **≈ 13 / ≈ 35k** |

三台都在 18–28 draws 的起测区间内或略低，三角面都在 35–55k 区间内，为 widgets 等编排内容留出空间（每台每眼 widgets ≤ 8 draws、≤ 15,000 tris）。

### 6.3 纹理显存（KTX2 转码后，PICO 目标格式）

格式换算：UASTC 转 ASTC 4×4（8 bpp，1 B/像素），ETC1S 转 ETC2 RGB（4 bpp，0.5 B/像素）；mipmap × 1.33。

| 雪原日出 | 分辨率 | 编码 | 显存 |
|---|---|---|---|
| 雪微观法线 + 数据图 | 2 × 1024² | UASTC | 2.67 MiB |
| 雪宏观 | 1024² | UASTC | 1.33 |
| 玄武岩反照率 / 法线 / ARM | 3 × 1024² | ETC1S / UASTC / ETC1S | 2.67 |
| 冰数据图 | 1024² | UASTC | 1.33 |
| 近景烘焙图集 | 2048² | UASTC | 5.33 |
| 远景烘焙图集 | 1024² | UASTC | 1.33 |
| 运行时：天空 LUT（RGBA16F 128×384） + 山脊（2048×4 R16） + 卷云与闪光噪声 | — | 未压缩 | 0.9 |
| **合计** | | | **≈ 15.6 MiB** |

| 辽阔草原 | 显存 | 盛唐敦煌 | 显存 |
|---|---|---|---|
| 泥土与稀草（6 张 1K） | 5.3 | 壁画图集 2048² ETC1S | 2.67 |
| 远景地面 2 张 1K | 2.0 | 病害掩模 1024² UASTC | 1.33 |
| 敖包石 3 张 1K | 2.7 | 壁面与龟裂法线 2 张 1K | 2.67 |
| 云图集 1024² UASTC | 1.33 | 地面 3 张 1K | 2.67 |
| 近景烘焙 2048² | 5.33 | 近景烘焙 2048² | 5.33 |
| 运行时 | 0.6 | 金箔各向异性与运行时 | 0.8 |
| **合计** | **≈ 17.3 MiB** | **合计** | **≈ 15.5 MiB** |

**环境光照**（单独记入 `ledger.environmentBytes`）：2K 等距柱状 HDR 经 r170 `PMREMGenerator` 生成 cubeUV 目标，`cubeSize = 2048/4 = 512`，尺寸 1536 × 2048 × RGBA16F = **24 MiB**；加载峰值约为 2 × 24 MiB + 16 MiB（半浮点源数据）= 64 MiB，瞬时。这与现有 4 座首映舞台完全相同，由 `assets.js` 的 `prefilter()` 计算并记账。

### 6.4 帧时间预算（双眼，72 Hz）

帧预算 13.89 ms。目标 GPU P95 ≤ 12.4 ms，为合成器留 1.5 ms。

```text
舞台可用 = 12.4 ms − B（4DGS 演员实测，27.3 万点，双眼） − 0.6 ms（手部与 UI）
```

| 子项 | 雪原目标 | 草原目标 | 敦煌目标 |
|---|---|---|---|
| Pass A 天空与远景 | 0.6 ms | 0.7 | 0.2 |
| Pass A 地形、舞台、岩石、建筑 | 1.6 | 1.9 | 1.9 |
| air-split（A+C） | 0.5 | 0.3 | 0.6 |
| 太阳阴影通道 | 0.15 | 0.15 | 0.15 |
| 冰镜倒影通道（仅在有余量时） | 0.35 | — | — |
| **舞台合计** | **≤ 3.2 ms** | **≤ 3.1** | **≤ 2.9** |

由此反推：B ≤ 8.6 ms 时，三台在原画质下都能稳住 72 Hz。B 必须在 P0 阶段用真机测出（`bench-xr.cjs --require-clear`）。

若 B 超出，降级顺序沿用 [quality.js](file:///C:/Users/123/orca/workspaces/4D-Editing-Results/snow-sunrise-triptych/ar/xr/objects/stage/quality.js#L150-L154) 的现有阶梯，只关效果、不降分辨率：

| `AdaptiveQuality.level` | 现有开关 | 本方案映射 |
|---|---|---|
| ≥ 1 | `bloom` 关（只影响桌面） | 桌面关 bloom |
| ≥ 2 | `beams` 关 | 关光柱内散射、冰镜倒影 |
| ≥ 3 | `particles` 关 | 关 air-split 粒子、太阳阴影退回解析椭圆 |
| 4 | `pool` 关 | 关地面染色，保留基础接触阴影 |

`renderScale` 和演员画质从不改变。

### 6.5 桌面 HDR 与 PICO 的一致性

两端使用同一份 GLB、同一份 KTX2 纹理、同一组几何和着色器。桌面额外得到：选择性 bloom（日轮、反光带、金箔）、512² 倒影、`detailPbr` 微观法线。PICO 的观感靠形状本身成立：日冕是一个平滑的衰减形状，不依赖 bloom 才显得"亮"。验收时在两端截取同一机位，对比整体亮度直方图和关键元素是否都在。

---

## 7. 分阶段路线图、文件清单与验收

### 7.1 阶段划分

| 阶段 | 工期（工程师日） | 内容 | 完成标准 |
|---|---|---|---|
| **P0 管线打通** | 2 | 注册守卫测试；`snowfield-sunrise` 全链路接入（ID 各处、`BUILDERS` 表、灰盒 GLB、占位 HDR、占位音轨、`show.json`）；`first-light` 入场模式；体积闸门；用 `LatinSolo_Cropped_v2.gsseq` 跑通；真机测出 B | 1.2 节全部测试通过；PICO 上看到舞者站在灰盒冰盘上；记录 B |
| **P1 天与光** | 4 | 天空 LUT、山脊环与垭口、`sunVisible`（GLSL 与 JS）、冰镜、雪着色、太阳阴影通道、演员打光参数 | 7.3 节视觉验收的第 1–6 条在桌面通过 |
| **P2 实景资产** | 4 | `fetch_cc0.py` 与锁文件；Blender 构建（玄武岩、冰川、地形、地平线角烘焙、HDR 合成）；KTX2 与 Meshopt；发布与注册 | 纹理 ≤ 24 MiB、tris ≤ 55k、draws ≤ 28；包体 ≤ 12 MiB |
| **P3 生命、声音与真机** | 3 | air-split 粒子、互动回应、主曲与 phrase、`space.wav`；PICO 72 Hz 验收；20 轮切换耐久测试 | 7.2 和 7.3 全部通过；首映稳态 P95 ≤ 13.89 ms |
| **P4 草原** | 6 | 复用 P0–P3 的共享模块；风场、云层、草叶 | 同 P1–P3 的标准 |
| **P5 敦煌** | 7 | 原创壁画（与美术并行）、窟体、光束、灯池、金箔 | 同上 |
| **P6 收尾** | 2 | 三台交叉回归、文档、编排台检查 | 全部回归测试通过 |

**合计约 28 个工程师日。** 雪原单独可在 P3 结束时（约 13 天）交付，草原和敦煌各自独立交付，互不阻塞。

### 7.2 P0：用拉丁序列在雪原跑通

1. 把 `D:\Projects\i3DV\4D-Editing-Results\dist\LatinSolo_Cropped_v2.gsseq`（1,113,316,768 B，`GSEQ` v2 `sog-quantized`，250 帧，25 fps，每帧 130,056–272,706 点，无 `actorCalibration`）复制为 `local-media/sequences/latin-solo/actor.gsseq`。主服务在后台建索引并生成 `manifest.json`。
2. 从编排台以 `snowfield-sunrise` 内置剧目为模板"复制剧目"，`cast[0].source` 设为 `{"kind":"local-media","mediaId":"latin-solo"}`，`entryMode` 为 `first-light`，`timeline` 保持连续模式。
3. 用 `node tools/shows/validate-show.cjs` 校验蓝图，检查输出的 `budget` 和 `picoVerdict`。
4. 由于没有 `actorCalibration`，播放器走自动标定：`fitSogFloor` 用前两帧修正脚底平面，`contactPatches` 每帧给出双脚位置。P0 要确认三件事：脚底 y=0 处没有悬空或穿地；接触斑块跟得上舞步；太阳阴影的锚点落在两脚之间。
5. 若自动标定在某些帧明显偏移，就运行 `tools/stages/actor_contract.py` 离线生成 `actorCalibration`（含 `footContacts`），重新打包 `.gsseq` 的头部。产物仍放在 `local-media`，不入库。
6. 在 PICO 上以清晰 100% 档进入星穹剧场，导出 `segments`，记录 B 和舞台各段的 GPU 时间。

### 7.3 验收标准

**自动化（每次提交都跑）：**

```powershell
node tools/tests/test-stage-registry.cjs       # 新增：ID 注册一致
python tools/tests/test-package-ar.py           # 含新增的体积闸门
python tools/stages/v2/test-entries.py
node tools/tests/test-stage-preset.cjs          # 更新后的 STAGE_IDS
node tools/tests/test-show-blueprint.mjs        # first-light 校验与派生
node tools/tests/test-premiere-baseline.mjs
node tools/tests/test-show-venues.cjs           # 新舞台自动纳入
node tools/tests/test-natural-light.cjs         # 新增：sunVisible 的 JS 与 GLSL 等价（用剖面数据逐点比较），天空 LUT 单调性
node tools/tests/test-stage-glsl-lint.cjs       # 新增：扫描新舞台模块的 GLSL，拒绝两个参数均为字面量且 edge0 >= edge1 的 smoothstep
```

GLSL lint 把任务书里"无未定义 smoothstep"这条要求变成了机器检查：`smoothstep(b, a, x)` 一律改写为 `1. - smoothstep(a, b, x)`。

**数值（读 `ThreeStageHost.diagnostics()` 和 `ledger`）：**

| 指标 | 阈值 |
|---|---|
| 每眼 Three draw calls | ≤ 28 |
| 每眼三角面 | ≤ 55,000 |
| `ledger.textureBytes` | ≤ 24 MiB |
| `ledger.environmentBytes` | = 24 MiB（2K PMREM） |
| 首映稳态 P95（72 Hz） | ≤ 13.89 ms，用 `bench-xr.cjs --require-clear` 验证 |
| 20 轮舞台切换 | 无 GL 错误，显存曲线回到基线 |

**视觉（截图只写入 `test-results/triptych/`，不入库）：**

1. **接地**：1:1 放大检查，脚底与冰面之间无 1 cm 以上的空隙；阴影起始于脚底。
2. **光带**：重拍时刻 ±0.1 s 内，光带中心落在舞者身上。
3. **无白边**：曝光 0.10 的剪影阶段，舞者轮廓在深蓝天空前没有白色光晕。
4. **闪光稳定**：头部静止时，雪面闪点逐帧不闪烁；转头时闪点随视角自然变化。
5. **分层正确**：雪幕粒子位于舞者身后时被腿遮挡，位于身前时盖住腿，交界处没有跳变。
6. **前黎明可辨**：standby 时地平线和山脊轮廓可见，但整体感觉是"夜"。
7. **桌面与 PICO 一致**：同机位截图中，日轮、光带、反光带、阴影、闪光都存在。
8. **往复回开幕**：再次响指后平滑回到前黎明，无跳变。
9. **超出观影区与操作台**：超出观影区提示正常；MR/VR 实体操作台切换时，舞台按 far → wings → edge 拆除；演出期间控制条隐藏。

### 7.4 文件改动清单（雪原阶段）

**新增：**

- `ar/xr/objects/stage/snowfield-sunrise.js`、`snow-sky.js`、`snow-ice.js`、`snow-air.js`
- `ar/xr/objects/stage/natural-light.js`、`air-split.js`、`wind-field.js`、`sun-shadow.js`、`display.js`
- `ar/content/stages/snowfield-sunrise/`：`premiere/stage.glb`、`premiere/house.hdr`、`show.json`、`audio/*`、`LICENSE.txt`
- `ar/xr/review/snowfield-sunrise.jpg`（≤ 200 KB）
- `tools/stages/build_snowfield_sunrise.py`、`tools/stages/fetch_cc0.py`、`tools/stages/actor_look.py`
- `tools/stages/sources/snowfield-sunrise/assets.lock.json`
- `tools/tests/test-stage-registry.cjs`、`test-natural-light.cjs`、`test-stage-glsl-lint.cjs`

**修改：**

- `ar/xr/show-defaults.json`、`show-blueprint.schema.json`、`show-blueprint-data.js`（生成）、`show-blueprint.js`、`show_blueprint.py`
- `ar/xr/objects/scene-preset.js`、`stage/stage-set.js`、`stage/optics-v2.js`（`mirrorHeights`；`ActorOptics.beginShadow`）、`stage/quality.js`（`opticsV2.sunShadow`）
- `ar/xr/premiere/entrance.js`、`transport.js`、`camera.js`、`reality-console.js`；`ar/xr/editor/programme.js`、`timeline.js`
- `ar/xr/objects/renderer.js`（在第一只眼的 Pass A 之前调用阴影通道）
- `ar/xr/studio/camera.js`、`ar/xr/review/app.js`、`tools/stages/covers.cjs`
- `tools/build/package-ar.py`、`tools/stages/publish-v2.py`、`tools/stages/artifacts.py`
- `tools/tests/test-stage-preset.cjs`、`test-package-ar.py`

**不改：** 现有 5 台的 `show.json`、`manifest.json`、GLB、HDR、音频。

---

## 8. 备选方案与取舍

| 备选 | 为什么否决 |
|---|---|
| 直接用仓库已有的 16K `snow-sunrise` 立方体贴图做可见天空 | 静态贴图无法表现日出过程；画面中有树林，与"无树的极地"方向冲突；16K 立方体贴图显存约 128 MiB（stage-upgrade 设计稿明确要求切入 Three 舞台前先释放它）。本方案只把 HDRI 用作 IBL，可见天空由 LUT 实时计算 |
| 新三台做成可选扩展包，不入库 | `catalog.json` 的 SHA-256 校验和编排台、首映页的 `STAGES` 枚举都要增加第二条发现路径；静态站点打包不含扩展包，默认首映会坏。用"内置 + 体积闸门"代替 |
| 继续用 `theatre-lights`，给新舞台加例外 | 同一个模式在不同舞台表现不同，编排者无从预期。新增 `first-light` 并写清楚语义 |
| Three.js 实时阴影贴图（`DirectionalLight.castShadow`） | PICO 预算明确禁用；而且它无法让 4DGS 高斯点投出阴影。本方案用地平线角烘焙处理静态物体，用 4DGS 阴影通道处理舞者 |
| 光线步进的体积雾、体积云 | PICO 填充率承受不了。用解析的盒体内散射和 2.5D 云层代替 |
| 照片扫描岩石原样入包（如 `boulder_01` 12.4 万面） | 超出三角面预算。减面到约 3k，细节烘焙进法线 |
| 整片草原都用几何草或 shell fur | 三角面和 overdraw 都会爆。远处草浪本质上是反射率的波动，用着色模拟；几何草只放在近景 |
| 静态 3DGS 拍摄的环境做舞台 | 会与 27 万点的舞者争抢排序预算，两套高斯还要合并排序；PICO 上不可行 |
| 雪原下落雪 | 晴朗低日的天空里飘雪，物理上自相矛盾。改用贴地吹雪和钻石尘，并由此自然引出日晕与幻日 |
| 沿用现有 5 台的纯程序化路线，不用 CC0 素材 | 用户明确要求真实材质。本方案混合使用：CC0 素材提供微观细节，程序化负责宏观造型和动态光照 |
| 敦煌壁画用莫高窟真实照片 | 数字影像的版权与使用条件不明确，也涉及宗教造像。改为原创壁画加程序化病害 |
| 舞者脚下雪面实时下陷（雪原） | 舞者站在冰镜上，冰不会下陷；在雪檐上做下陷还需要每帧更新顶点，收益与代价不成比例 |
| 天空 LUT 离线烘焙入库 | 多一个要签名的文件。改为 JS 加载时计算：确定性的纯函数，可单测，仓库零增量 |

---

## 9. 风险与待定项

| 风险 | 应对 |
|---|---|
| B（4DGS 双眼 GPU 时间）超过 8.6 ms | P0 第一天就测。超出时依次启用 6.4 节的降级阶梯，并把结果反馈给演员序列的点数预算（AGENTS.md 建议单帧 3–15 万点，拉丁峰值 27.3 万已经超出） |
| 立体视觉下闪光过多导致不适 | 密度和亮度从低值起步，佩戴者在真机上调定 |
| 自动标定在个别帧失准 | 7.2 节第 5 步，离线生成 `actorCalibration` |
| 壁画美术工期 | 与 P4 并行；P5 可先用简化线描和色块占位，不阻塞工程 |
| `stierberg_sunrise` 的太阳方位与本场 az=-10° 不符 | 构建脚本按 HDR 中最亮的像素自动求出太阳方位并旋转对齐 |
| `first-light` 改动涉及 7 处判断 | 用一个 `isNaturalReveal(entryMode)` 辅助函数集中判断，`theatre-lights` 与 `first-light` 都返回 true，减少遗漏 |

需要协调者决定的只有一件事：**是否接受新增 `first-light` 入场模式**（涉及蓝图 schema 和编排台）。如果不接受，雪原的前黎明一幕只能放弃，三台退回 `theatre-lights`，开场为全黑，响指后再按同样的四通道亮起。
