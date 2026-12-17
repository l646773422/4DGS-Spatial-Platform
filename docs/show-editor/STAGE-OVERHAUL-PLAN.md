# 星穹剧场主舞台与剧场体验重构方案（Stage Overhaul Plan）

> **背景与定位**：当前 24s Antigravity 太空穿梭→阳光洞窟开场已达到 7/10 基准，**本轮保持 24s 穿梭/洞窟/书/片名序章主体不动**，集中火力全面重构**开场牌、主舞台建筑与材质、舞台剧式逐盏亮灯入场、持续循环演出、交互清理、固定观影位与观影区边界提示**，彻底消除“5 毛建模 / 网页弹窗 / 塑料特效”感。

---

## 一、问题根因定位（已核对源码）

| 序号 | 用户反馈问题 | 源码根因精确定位 |
|---|---|---|
| 1 | 开场牌塑料感太重 | [ar/xr/objects/stage/intro-plaque.js](../../ar/xr/objects/stage/intro-plaque.js)：绘制了扁平圆角矩形深蓝弹窗、双层金色边框和巨大胶囊按钮，像普通网页弹窗。 |
| 2 | 场景 5 毛建模、塑料感强 | [tools/stages/build_celestial_pavilion.py](../../tools/stages/build_celestial_pavilion.py) + `ar/content/stages/celestial-pavilion/premiere/stage.glb` + [celestial-pavilion.js](../../ar/xr/objects/stage/celestial-pavilion.js) / [pavilion-water.js](../../ar/xr/objects/stage/pavilion-water.js) / [pavilion-sky.js](../../ar/xr/objects/stage/pavilion-sky.js)：6 根孤立单柱配小方帽、外围鹅卵石圆饼、扁平绿色圆盘贴图、高饱和剪纸远山与百叶窗式月亮反光条。 |
| 3 | 场景和人物出现塑料感强 | [reconstruction.js](../../ar/xr/objects/stage/reconstruction.js) 的 `applyWaves` 逐件扫描生长（柱子先出、亭顶后蹦），且 [transport.js](../../ar/xr/premiere/transport.js) 默认 `entryMode: "statue-awaken"` 让舞者以淡青半透明玉雕渐变显现。 |
| 4 | 演出播完会消散结束 | `ShowTransport` 到达 `dissolveAtSec` 触发 `actorFx = 'dissolve'` 并在 `duration` 结束停播。 |
| 5 | 画面中漂着“芒果一样的东西” | [spectacle.js](../../ar/xr/premiere/spectacle.js) L88–98/L328–336 的 `flower`（`floating-emblem`，`silk()` 弧面 + `leaf` 橙黄着色器），在 [scene.js](../../ar/xr/premiere/scene.js) L408–409 被放在距镜头仅 `0.86m` 处，视觉上像一片巨大的半透明芒果瓣贴在灯笼旁。 |
| 6 | PC 鼠标点击灯笼底部出现奇怪光环 | [app.js](../../ar/xr/premiere/app.js) L277–293 点击画布即派发 `snap/petal` → `clock.trigger()` → 驱动 [celestial-pavilion.js](../../ar/xr/objects/stage/celestial-pavilion.js) L54/59 `pulseWave`、[pavilion-water.js](../../ar/xr/objects/stage/pavilion-water.js) L183–186 灯下扩散金圈、`pavilion-lamps.js` 灯笼闪跳以及 [spectacle.js](../../ar/xr/premiere/spectacle.js) L337–345 `path` 光晕。 |
| 7 | 自动运镜干扰观演 & 缺少观影区提示 | [camera.js](../../ar/xr/premiere/camera.js) `TheatreCamera` 自动随时间推拉/摇移，顶部还有 `月下长镜/镜水远景/流光近景` 切换；无论 VR 6DoF 还是 PC 拖拽都没有观影区边界提示。 |

---

## 二、七大模块详细设计方案

### 1. 开场牌重设计（无盒框电影空间片头）
- **目标文件**：`ar/xr/objects/stage/intro-plaque.js`
- **设计要点**：
  - **彻底取消**圆角矩形卡片底板、矩形描边、椭圆胶囊按钮边框。
  - 改为**通透无边框的空间舞台片头浮雕**：
    - 背景只留极克制的中心柔光晕（无可见边界），与深空微星自然融为一体；
    - 顶部极细暗金眉标（`LUMINA · 星穹剧场`），主标题（`水月引`）采用高精度光学珍珠白衬线体 + 极柔和横扫微光与暗部景深投影；
    - 极细两端渐隐发丝金线承接副标题（`CELESTIAL PAVILION`）；
    - 底部启幕提示（`轻触 · 响指 · 启幕`）改为**无边框呼吸星点 + 细光丝 + 清晰微发光文字**，去尽网页弹窗味；
    - 触发启幕后与 `openings/antigravity/title.js` 同源：**柔和光学失焦 + 向上雾化消散**入纯黑，零生硬缩放。

### 2. 主舞台 `celestial-pavilion` 高质感重做（Blender 4.5.3 + Cycles 烘焙 + CC0 开源 PBR 材质/构型）
- **核心策略**：复用本地已安装的 `dist/stage-tools/blender-4.5.3-windows-x64/blender.exe` 与 `tools/stages/publish-v2.py`（KTX2 UASTC + Meshopt + `catalog.json` SHA-256 校验，**严禁改动 `show.json`**），同时可下载/引入 **CC0 开源写实 PBR 贴图（如 Poly Haven / AmbientCG 的青玄岩、汉白玉、深色古建木漆、青灰筒瓦、做旧黄铜）或经筛选优化的 CC0 建筑构件**（须在 `ar/content/stages/celestial-pavilion/LICENSE.txt` 如实登记来源与 CC0 许可，运行态零外网依赖）。
- **建筑与视觉全面升级（告别孤立 6 柱 + 鹅卵石圆饼）**：
  1. **主舞台（雕栏玉砌亲水月台）**：
     - 彻底移除外圈一排低模鹅卵石圆饼；
     - 升级为**三级沉稳深青玄武岩 + 汉白玉包边圆台**，带真实石材拼缝、倒角、微糙反射和台缘隐蔽暖金洗墙槽；
     - 后半圈及左右两侧增设精致的**低矮雕花石栏杆与望柱**（正面观演方向完全通透无遮挡），增强建筑真实感与空间尺度。
  2. **主体建筑（重檐飞檐亲水回廊与双亭框景）**：
     - 取代原先单薄的“6 根柱子顶个小方帽”，重做为具有真实中国古典建筑结构逻辑的**左右对称曲水回廊 + 重檐歇山/攒尖水榭亭阁**（真实须弥座石基、粗细比例考究的深朱暗漆廊柱、斗拱梁枋与檐椽细节、连廊美人靠栏杆、弧度优雅的瓦垄飞檐翘角）；
     - 正后方留出大气的**水月镜面框景**，左右廊亭形成强烈戏剧纵深与层次。
  3. **真实 PBR 质感与光照氛围**：
     - 降低所有塑料高饱和色彩，采用深墨青石、哑光青灰琉璃瓦、温润做旧铜件、沉稳暗红漆木；
     - 配套升级 [celestial-pavilion.js](../../ar/xr/objects/stage/celestial-pavilion.js)（地面真实石面微光与倒影，不再是矢量黄线平面）、[pavilion-water.js](../../ar/xr/objects/stage/pavilion-water.js)（柔和深墨暗镜水波 + 细腻倒影 + 沿岸雾化，去掉百叶窗式亮条）、[pavilion-sky.js](../../ar/xr/objects/stage/pavilion-sky.js)（空气透视淡墨层峦 + 柔和清冷圆月 + 真实微星夜空，去掉大黄饼与剪纸山）、[pavilion-lamps.js](../../ar/xr/objects/stage/pavilion-lamps.js)（宫灯真正悬挂于回廊檐下与石阶两侧，暖烛透纱感自然，不再凭空乱飘）。
  4. **性能与仓库体量红线**：
     - PICO 预算内：总三角面控制在 `≤ 65,000`、`premiere/stage.glb` 压缩后 `≤ 8 MiB`、KTX2 显存与 draw calls 保持 72/90Hz 流畅；
     - `tools/stages/publish-v2.py` 自动更新 `catalog.json` 校验和，确保 `test-entries.py`、`test-package-ar.py` 等全线通过。

### 3. 舞台剧式逐盏点灯亮场（`entryMode: "theatre-lights"`）
- **架构接入**：
  - 在 `ar/xr/show-blueprint.schema.json` 的 `entryMode` 枚举新增 `"theatre-lights"`，运行 `node tools/shows/sync-blueprint.cjs` 同步至 `show-blueprint-data.js`（同时 `show_blueprint.py` 自动生效）；在 `ar/xr/editor/programme.js` 下拉项补充「舞台剧亮灯」。
- **零塑料生长 / 零雕像渐变**：
  - 24s 序章收黑 + 22.75s 空间风铃后，进入主舞台首帧（`t = awakenAtSec`）：
    - 舞台所有建筑与水面已**100% 完整在位**（`built = 1`，跳过 `reconstruction` 扫描生长）；
    - 4DGS 舞者已**100% 实体站在舞台正中**（`opacity = 1`, `actorFx = null`，零半透明、零青色玉雕、零粒子拼接），仅因暗场而隐于深黑之中。
  - **四盏/四组舞台灯光依次点亮（总时长约 3.8 秒）**：
    1. **Cue 1（`0.0s → 1.1s`）顶光追光亮起**：舞台正上方一束克制柔和的戏剧冷白追光柱落下，照亮舞台中央舞者（舞者 `grade.exposure` 从 `0 → 0.92`，边缘轮廓光凸显）与脚下圆台微光圈；
    2. **Cue 2（`0.9s → 2.1s`）廊下宫灯与台缘地灯点亮**：左右回廊檐下暖金宫灯由近及远依次亮起，水面泛起温柔的暖金倒影；
    3. **Cue 3（`1.8s → 3.0s`）建筑侧逆光与主舞台环境洗光**：回廊飞檐与玉石栏杆在冷暖侧逆光下浮现立体层次；
    4. **Cue 4（`2.6s → 3.8s`）远景月华与水雾升起**：墨色远山、清冷月影与薄雾自然融出，全剧场进入完整戏剧明暗状态。
  - **实现机制**：在 `stageState` / 舞台着色器与 `lights` 中提供分组灯光权重 `theatreCues: [spot, lamps, architecture, moon]`，同时在 `score.js` / `entrance.js` / `celestial-pavilion.js` / `pavilion-lamps.js` / `pavilion-sky.js` / `pavilion-water.js` 中精确驱动四组灯光和舞者 `grade.exposure`，确保**黑场真黑、逐盏亮起层次分明**。

### 4. 亮场后永久循环起舞 + 保留克制轻互动
- **架构接入**：
  - 在 `ar/xr/show-blueprint.schema.json` 的 `timeline` 新增可选字段 `"continuous": {"type": "boolean"}`（默认 `false`，兼容全部既有回归测试），同步 `show-blueprint-data.js`。
- **循环播放行为（当 `timeline.continuous === true`）**：
  - 序章（24s）只播一次 → 舞台剧逐盏点灯（3.8s）只播一次 → 进入**持续循环主舞态**；
  - `ShowTransport` 到达主场循环点后**不触发 `dissolve`、不置 `ended = true`、不弹出“再演一场”结束层**，而是令 4DGS 舞者按自身原始动作周期 `actorClipTime = (elapsed % clipLength)` 无缝一直循环跳下去；
  - 背景主曲同步循环（`audio.fit = 'loop'`，无缝衔接）；
  - 底部控制条仍可暂停、静音、跳过序章、重播、切 MR/VR。
- **保留克制轻互动**：
  - 保留**轻微、自然、不破坏剧场沉浸感**的互动：
    - 「更多」中保留可交互的**流金莲灯（沙盒道具）**与可抓道具交互（若有摆放）；
    - VR 端轻挥手 / 响指仅唤起**一阵细腻轻柔的金粉/花瓣随风拂过**与轻柔风铃呼应（不再出现贴脸异物或灯下奇怪光环）；
    - 彻底关闭 `floating-emblem` 与 PC 端鼠标点击刷灯下光环。

### 5. 删除“芒果一样的东西”
- 彻底移除/禁用 `spectacle.js` 中贴在镜头前 `0.86m` 的 `flower`（`floating-emblem` / `silk()` 橙黄大花瓣 + `glint`）以及 `scene.js` 中 `this.petal` 的自动激活显示；
- 在默认蓝图模板 `ar/xr/show-defaults.json` 与 `local-shows/items/opening-antigravity.json` 中关闭 `floating-emblem`（保留 schema 字段合法性以不破坏旧蓝图校验，但运行时默认不再生成该贴脸芒果状异物）。

### 6. 移除 PC 鼠标点击导致灯笼底部出现光环
- `ar/xr/premiere/app.js`：移除 `$('output').addEventListener('click', ...)` 中向场景派发 `snap`/`petal` 触发灯下响应圈的逻辑（保留候场态点击开场牌启幕、书页翻页及呼出控制条）；
- `ar/xr/objects/stage/celestial-pavilion.js` L54/59 & `ar/xr/objects/stage/pavilion-water.js` L183–186 & `ar/xr/premiere/spectacle.js` L337–345：移除由点击触发的灯笼正下方扩散圆环（`pulseWave`、`responseAge` 水面扩散环与 `path` 闪斑），灯笼只保持温柔自然的摇曳呼吸。

### 7. 移除自动运镜 + 固定最佳观影席位 + 超出观影区提示（VR & PC 双端）
- **去掉自动运镜**：
  - `ar/xr/premiere/camera.js`：桌面端**彻底取消**自动推拉摇移轨道（保留 24s 开场序章里极轻微的 4° 速度呼吸感即可，进入主舞台后完全静止锁定）；
  - 固定最佳观影席位：`StageRoot` 局部坐标 `(0, 1.55, 4.2)` 看向 `(0, 1.25, 0)`（与 VR 席位完全对齐）；
  - `ar/xr/premiere.html` & `app.js`：隐藏/移除顶部多机位自动运镜切换下拉框（`月下长镜 / 镜水远景 / 流光近景`），改为桌面端固定席位观看（仍允许轻微左键环顾看细节、双击或点按钮立即归位）。
- **超出观影区提示（VR 6DoF + 桌面双端）**：
  - 定义观影安全区（`StageRoot` 局部空间）：
    - 最佳席位中心：`seat = (0, 1.55, 4.2)`；
    - 允许舒适范围：水平偏离 `seat` 半径 `<= 1.35 m`（且 `z >= 2.25 m`，防止走上舞台穿过舞者），高度 `0.85 m ~ 2.20 m`；
  - **超出提示体验**：
    - **桌面端**：若用户拖拽/滚轮偏离舒适观影区，顶部柔和浮现暗金半透明提示条：「已超出最佳观影区 · 双击画面或点此回到观影位」（附「回到观影位」按钮，点击平滑归位），同时施加软边界阻尼避免穿模/落水；
    - **VR（WebXR 6DoF）端**：在 `scene.js` 实时计算头显在 `StageRoot` 下的偏移距离，超出观影区时在 3D 空间柔和显示暗金地面弧形边界指引 + 面前克制的半透明空间提示牌（「请回到最佳观影区」+ 归位方向箭头），不刺眼、不打断演出，回到范围内自动淡出。

---

## 三、验收与测试要求

1. **草稿落地**：同步更新 `local-shows/items/opening-antigravity.json`（保留 24s Antigravity 序章，切换 `entryMode: "theatre-lights"`、`timeline.continuous: true`、关闭 `floating-emblem`），让用户打开 `/ar/xr/premiere.html?profile=v2&show=opening-antigravity` 即可一站式体验全部新效果。
2. **Playwright 视觉多点截图自检**（必须实际打开截图目检质量，绝不交半成品）：
   - 候场态开场牌（无塑料弹窗边框）；
   - 24s 开场关键帧（确认 7/10 入场零回退）；
   - 舞台剧亮灯 4 个阶段（`24.1s` 全黑暗场、`24.8s` 顶光追光亮起舞者出现、`25.8s` 廊下宫灯点亮、`27.8s` 满台高质感建筑与月夜全景）；
   - 持续循环态（如 `55s`、`75s` 确认舞者持续实体起舞、未消散、无结束弹窗）；
   - PC 鼠标点击画面后截图（确认无灯笼底部光环、无芒果状贴脸异物）；
   - 固定机位验证（对比 `28s` 与 `40s` 相机矩阵完全静止无自动运镜）+ 偏离观影区截图（确认触发「超出观影区」提示并可一键归位）。
3. **自动化回归与完整性**：
   - 语法检查 + `test-show-blueprint.mjs`、`test-show-opening.mjs`、`test-show-venues.mjs`、`test-show-store.py`、`test-entries.py`、`test-package-ar.py` 及相关 `premiere` 测试全部通过；
   - 零 console error、零 WebGL error (`gl.getError() === 0`)、资源释放无泄漏。
