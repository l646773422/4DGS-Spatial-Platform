# PC 端可视化演出编排台与统一演出蓝图设计方案（v2 — 交叉审阅修订版）

> 本文保留初版架构的设计与取舍。当前五座舞台、可选长序和 ShowBlueprint v2 字段见 [AGENTS.md](../../AGENTS.md#35-showblueprint-v2-演出编排)，操作流程见[升级验收清单](SHOW-UPGRADE-ACCEPTANCE.md)。

> 状态：v2（已吸纳 [REVIEW-opus-5-5.md](./REVIEW-opus-5-5.md) 全部 6 项 P0、10 项 P1 与 P2 简化建议）
>
> 目标：建立「AI 导演/编剧生成框架 → 人类在 PC 端可视化微调特效/摆位/时间轴/音乐 → PICO 头显即刻佩戴体验」的可靠、零破坏、可验证工作流。

---

## 0. v1 → v2 核心修订摘要（关闭审阅阻塞项）

| 审阅编号 | v1 缺陷 | v2 修订落地 |
|---|---|---|
| **P0-1** | `StageRoot` 由主演员 `motions[0]` 推导，改 `cast.position` 会拖走整座舞台 | **StageRoot 升格为唯一权威**，`layoutId` 使用稳定键；新增纯函数 `actorWorldTransform()`，将 `id01` 硬编码偏移 `0.23m` 下沉至素材元数据 `performanceCenter` |
| **P0-2** | `ShowTransport.select()` 校验更严且每次 `seek(0)`；多处时刻硬编码在 `scene.js`/`spectacle.js`/`score.js` | 新增同构 `compileCueSheet()` + **`ShowTransport.retime(line)`**（保当前播放位置不归零）；Phase 0 彻底去除 3.45/6/6.1/12/16s 硬编码并做基线快照回归 |
| **P0-3** | 直接上传 32 MiB MP3 让 PICO 解码会 OOM；`loadVenue()` 强耦合 stinger/IR/46.5s | **PC 端 `OfflineAudioContext` 预处理为 48 kHz int16 `track.pcm`** + 元数据（上限 180s），PICO 复用 `WindowTrack` 流式分窗（~6 MiB 驻留）；拆解 `loadStingers` 与 `loadMain` |
| **P0-4** | `ar/content/local-media/` 触发 `package-ar.py` `.gsseq` 禁令且被 `copytree` 打包；`RangeSource` 只认 `cast-ext` v5 | **物理目录移出 `ar/`**：`<repo>/local-media/` 与 `<repo>/local-shows/`（均 gitignore），由 `show_store.py` 虚拟挂载；远程 `.gsseq` 明确采用 v5 扩展白名单 + v1–v4 `RangeFile` 适配器 |
| **P0-5** | `stage.id: 'off'` 会销毁 director，`'studio'` 在 `scoreFor()` 抛错 | **V1 收敛为 4 座 3D 剧场舞台**（纯 MR/天空盒留给「沉浸式交互示例」）；`NullStageDirector` 列入 V2 |
| **P0-6** | `serve.py` 缺 Host 白名单可被 DNS rebinding 绕过；`adb reverse` 让 PICO 表现为 `127.0.0.1`；`index`/`default` 撞路由 | **Host 白名单 + 每次启动随机 128-bit 编辑 Token**（主鉴权凭据，IP 仅作展示）；写接口仅在 `serve.py` 提供，**`premiere_lan.py` 保持纯只读**；保留字黑名单 + 默认路由改为 `PUT /api/show-default` |
| **P1-1~10** | 桌面/PICO 渲染差异、特效映射失实、CPU 排序与 splat 预算、物理地面/加载 API、单演员约束、catalog 合并漂移、并发覆盖、指针争抢 | 全部纳入各对应章节：PICO 预览档与 splat 预算 HUD、timed decal + instanced dust + `motif: default`、单一 `StageFloor` + 运动学抓取、V1 单演员、共享 `show_store.py` 合并 catalog、`revision + If-Match/412`、capture 阶段 Gizmo 拾取 |
| **P2** | 复制 4 套 JSON 易漂移、时间节点难联动、AI 易覆写人类微调 | 内置 4 套剧目由 `stages/*/show.json` **运行时派生**（单一事实源）；新增**相对节点锚点**（`"awaken+0.5"`）、`locked` / `by` / `notes`、JSON Schema + CLI 校验器、Phase 0 先行重构 |

---

## 1. 背景、定位与核心原则

### 1.1 页面分工与入口拓扑
| 页面 | 路径 | 职责 |
|---|---|---|
| **统一主页** | `/ar/home/` (`ar/home/index.html`) | 顶栏导航 + 卡片矩阵，新增「演出编排台」入口卡片 |
| **演出编排台（新增）** | `/ar/xr/editor/` (`ar/xr/editor/index.html`) | 纯 PC 桌面可视化编辑与实时预览：3D 视口 Gizmo 摆位、多轨时间轴、特效积木、光影调色、音频预处理上传、PICO 预算检视与默认首映推送；提供 `← 主页` 返回链接 |
| **星穹剧场（升级）** | `/ar/xr/premiere.html?profile=v2` | 动态读取 `/api/shows`（4 套派生内置剧目 + 用户/AI 剧目）与默认首映指针，专注桌面观演与 **PICO 真机沉浸体验**；支持 `?show=<id>` 直达；静态托管降级回退至 4 套内置舞台 |
| **沉浸式交互示例（不变）** | `/ar/xr/` (`ar/xr/index.html`) | 保持纯净，承担房间摆位、纯 MR/天空盒、本地 `.gsseq/.ply/.i3dv` 直读 |
| **旧版导演台（保留兼容）** | `/ar/xr/studio.html` | 保留用于既有回归脚本与性能验收，零破坏 |

### 1.2 核心设计原则
1. **逻辑同源、画质分级**：PC 编排台与 PICO 星穹剧场共用同一套 `PremiereScene` + `XRObjectRenderer` + `StageDirector` + `ShowBlueprint` 解释器，确保时间轴、摆位、特效逻辑完全一致；同时坦诚面对桌面（HDR/Bloom/512px 反射/`high`）与 PICO（`medium`/320px 反射/`renderScale 0.85`/无 Bloom）的渲染管线差异，在编排台提供一键 **「PICO 预览档」** 与实时 **PICO 预算 HUD**。
2. **单一事实源与外置用户数据**：
   - `ar/content/stages/*/show.json` 保持完全只读不变（确保 `package-ar.py` 与 `test-entries.py` 38 项负向契约 100% 稳定）。
   - 4 套默认示范剧目直接由 `stages/*/show.json` 派生，不在仓库里复制维护第二套副本。
   - 用户编辑与 AI 导演生成的剧目、本地音频、本地 `.gsseq` 全部放在 **`ar/` 外部**（`<repo>/local-shows/` 与 `<repo>/local-media/`，由 `.gitignore` 忽略），由 `show_store.py` 虚拟挂载，绝不污染静态发布包或触发 `.gsseq` 禁令。
3. **人机防冲突协作**：引入 `revision` + `ETag` / `If-Match (412)` 乐观锁、`locked` / `by: "ai" | "human"` 保护标记与 `notes` 导演备注，确保 AI 改框架不会误擦人类精调的摆位或特效，编辑器保存也不会静默覆盖 AI 刚落盘的改动。

### 1.3 系统数据流拓扑
```text
                        ┌─ 只读派生（4 套内置示范剧目）
ar/content/stages/*/show.json
                        │
[AI 导演/编剧] ──读写──▶ local-shows/items/<id>.json  ◀──GET/PUT (Bearer + If-Match)── [PC 演出编排台 /ar/xr/editor/]
                        local-shows/_index.json                                              │ (OfflineAudioContext 预处理 PCM)
                        local-media/{audio,sequences}/ ◀──POST /api/local-media/audio────────┘
                                        │
        ┌───────────────────────────────┴───────────────────────────────┐
        ▼                                                               ▼
[serve.py (HTTP 8765 / HTTPS 8443)]                [tools/stages/premiere_lan.py (Wi-Fi HTTPS 443)]
  读写（Host 白名单 + 启动 Token）                    严格只读（动态 GET + 合并 optional-assets）
  共享核心：show_store.py（动态读取 / 统一 Range / 预存 ETag / 统一 catalog 合并）
        └───────────────────────────────┬───────────────────────────────┘
                                        ▼
                      [PICO 头显 / 桌面 星穹剧场 /ar/xr/premiere.html]
```

---

## 2. 统一演出蓝图 Schema（`ShowBlueprint v1`）

### 2.1 存储与命名规范
- **物理存储（仓库根目录下，均加入 `.gitignore`）**：
  - `local-shows/_index.json`：记录 `defaultShowId` 与 `updatedAt`（下划线前缀保证永远不与合法剧目 ID 冲突）。
  - `local-shows/items/<id>.json`：单场用户/AI 剧目蓝图，单文件上限 `256 KiB`。
  - `local-media/audio/<id>/track.pcm` + `track.json`：PC 预处理后的 48 kHz 双声道 int16 音频流与元数据（`bytes`, `sha256`, `durationSec`, `sampleRate: 48000`, `channels: 2`, `bpm`, `firstDownbeatSec`, `originalName`）。
  - `local-media/sequences/<id>/...` + `manifest.json`：本地 `.gsseq` 序列及其预计算 `bytes` / `sha256` / `version`（避免运行时同步哈希整文件阻塞请求线程）。
- **合法 `<id>` 规范**：匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，且禁止保留字 `^(index|default|presets|new|builtin)$` 与内置舞台 ID 冲突时视为“基于该内置舞台的覆盖草稿”（删除覆盖草稿即一键「恢复默认」）。
- **内置派生剧目**：当 `local-shows/items/<stageId>.json` 不存在时，`show_store.py` 从 `ar/content/stages/<stageId>/show.json` 实时派生只读基线蓝图（标记 `builtin: true, overridden: false`）。用户/AI 对其编辑保存后，仅写入 `local-shows/items/<stageId>.json`（`overridden: true`）；点击「恢复默认」即 `DELETE /api/shows/<stageId>`，立刻还原原始派生蓝图。

### 2.2 坐标系与空间权威约定
- **StageRoot 为唯一空间权威**：
  - 原点 `[0, 0, 0]` = 舞台中心地面；右手系，`+Y` 向上，单位米，`+Z` 面向观众。
  - 桌面预览下 `StageRoot` 固定于世界原点；PICO XR 下沿用 `stage-root.js` `inFrontOf(viewer)`（4.2 m 前方真实地面），**不再从 `motions[0]` 反推**，`layoutId` 固定为 `${blueprint.id}:${blueprint.stage.id}`。
- **演员标定解耦（消除 `id01` 硬编码）**：
  - 将 `ar/xr/premiere/scene.js` L201–205 中 `id01` 的横向居中偏移 `0.23m` 与 `spectacle.js` L142 的 `1.56m` 避让宽度下沉为素材元数据（`content/catalog.json` 或 `config.json` 中的 `performanceCenter: [0.23, 0, 0]`、`travelWidth: 1.56`）。
  - 蓝图 `cast[0].position` 表示**表演包络中心**在 StageRoot 局部的位置，统一由纯函数计算世界位姿：
    ```text
    anchor = root ⊗ ( cast.position + R_y(cast.yaw) · performanceCenter )
    yaw_world = root.yaw + cast.yaw
    ```
  - 粒子避让宽度直接读取当前演员的 `travelWidth`；编辑器视口同步绘制半透明表演包络参考框。
- **桌面道具单一事实坐标**：
  - 当道具绑定 `tableId` 时，仅存储桌面局部坐标 `slot: { x, z, yaw }`（由 `tabletop()` 实时推导世界位姿，杜绝世界坐标与桌子位置脱节）；
  - 当 `tableId` 为 `null` 时，存储 StageRoot 局部坐标 `position: [x, y, z]` 与 `yaw`。
  - V1 展示桌固定原始比例（禁止缩放 `tables[].scale`，确保 `TABLE_SLOTS` 与 `tabletop()` 碰撞精确）。

### 2.3 完整 JSON Schema 结构（附 AI/人类协作元数据）
同时提交机器可读的 `ar/xr/show-blueprint.schema.json`（JSON Schema 2020-12）与 CLI 校验脚本 `node tools/shows/validate-show.cjs <file>`（使用 JSON Pointer 报错并输出 PICO 预算结论）。

```json
{
  "schemaVersion": 1,
  "id": "water-moon-custom",
  "revision": 3,
  "title": "水月引 · 个人版",
  "subtitle": "Celestial Pavilion",
  "description": "月落镜湖，玉影初醒。轻触一瓣流金，拨响湖上的弦。",
  "notes": "AI 初稿已配好三幕光影；柴犬摆件已由我手动摆在右前方展示桌上，请勿移动。",
  "meta": {
    "baseStageId": "celestial-pavilion",
    "author": "human",
    "updatedAt": "2026-12-16T14:20:00Z",
    "tags": ["国风", "水镜"]
  },
  "stage": {
    "id": "celestial-pavilion",
    "mode": "vr",
    "transition": "blueprint",
    "reducedMotion": false
  },
  "atmosphere": {
    "tint": [1.04, 0.998, 0.949],
    "gold": [1.0, 0.61, 0.19],
    "lightIntensity": 1.0,
    "desktopOnly": {
      "bloom": true,
      "exposureBias": 0.0
    }
  },
  "timeline": {
    "duration": 28.0,
    "bpm": 120,
    "clipPeriod": 10.0,
    "openingDuration": 10.5,
    "awakenAtSec": 6.0,
    "petalAtSec": 12.0,
    "freezeAtSec": 16.0,
    "releaseAtSec": 18.0,
    "dissolveAtSec": 26.2,
    "acts": [
      { "id": "act-1", "name": "月下独白", "start": 0, "end": "petal" },
      { "id": "act-2", "name": "屏息剪影", "start": "petal", "end": "release" },
      { "id": "act-3", "name": "万象流金", "start": "release", "end": "end" }
    ]
  },
  "cast": [
    {
      "id": "actor-main",
      "role": "primary",
      "source": { "kind": "catalog", "assetId": "id01" },
      "position": [0, 0, 0],
      "yaw": 0,
      "height": 1.6,
      "grounded": true,
      "locked": false,
      "by": "ai"
    }
  ],
  "tables": [
    {
      "id": "table-1",
      "position": [1.25, 0, -0.4],
      "yaw": -0.35,
      "appear": 0,
      "dissolve": "end",
      "locked": true,
      "by": "human"
    }
  ],
  "props": [
    {
      "id": "prop-shiba-1",
      "name": "柴犬摆件",
      "assetId": "shiba",
      "behavior": "grabbable",
      "tableId": "table-1",
      "slot": { "x": 0, "z": 0, "yaw": 0 },
      "scale": 1.0,
      "decorMotion": { "floatAmp": 0, "spinSpeed": 0, "desktopOnly": true },
      "appear": "awaken+0.0",
      "dissolve": "dissolve+0.0",
      "locked": true,
      "by": "human"
    }
  ],
  "effects": [
    {
      "id": "fx-twilight",
      "type": "twilight-sky",
      "enabled": true,
      "start": 0,
      "end": "awaken+0.1",
      "intensity": 1.0,
      "color": null,
      "by": "ai"
    },
    {
      "id": "fx-star-core",
      "type": "star-core",
      "enabled": true,
      "start": 0,
      "end": "awaken-2.55",
      "intensity": 1.0,
      "color": null,
      "by": "ai"
    },
    {
      "id": "fx-emblem",
      "type": "floating-emblem",
      "enabled": true,
      "motif": "default",
      "start": "petal+0.0",
      "end": "freeze+0.0",
      "intensity": 1.0,
      "by": "ai"
    },
    {
      "id": "fx-shaft",
      "type": "follow-shaft",
      "enabled": true,
      "start": "awaken+0.0",
      "end": "dissolve+0.0",
      "intensity": 1.0,
      "by": "ai"
    },
    {
      "id": "fx-swarm",
      "type": "particle-swarm",
      "enabled": true,
      "motif": "default",
      "start": "awaken+0.0",
      "end": "end",
      "intensity": 1.0,
      "density": 1.0,
      "color": null,
      "by": "ai"
    },
    {
      "id": "fx-floor",
      "type": "floor-sigil",
      "enabled": false,
      "variant": "portal",
      "start": "awaken+0.0",
      "end": "dissolve+0.0",
      "intensity": 0.85,
      "by": "ai"
    },
    {
      "id": "fx-dust",
      "type": "ambient-dust",
      "enabled": false,
      "start": 0,
      "end": "end",
      "intensity": 0.8,
      "by": "ai"
    },
    {
      "id": "fx-relic",
      "type": "lotus-relic",
      "enabled": false,
      "start": "awaken+0.0",
      "end": "end",
      "position": [0.45, 1.0, 0.85],
      "by": "ai"
    }
  ],
  "audio": {
    "source": { "kind": "stage", "stageId": "celestial-pavilion" },
    "volume": 0.91,
    "offsetSec": 0,
    "fit": "trim",
    "stingersEnabled": true
  },
  "interactions": {
    "allowIgnite": true,
    "allowPetalPick": true,
    "allowWaveRipple": true,
    "allowPalmMode": true,
    "allowXrayLens": true,
    "allowPropGrab": true
  }
}
```

### 2.4 核心契约规则（前后端同构校验）
- **时间锚点语法**：任意 `start`/`end`/`appear`/`dissolve` 支持绝对秒数（`number`）或相对节点表达式（`start|awaken|petal|freeze|release|dissolve|end` 搭配 `[+-]<seconds>`，如 `"awaken+0.5"`）。拖动主节点时所有挂靠特效与道具自动跟随，`compileCueSheet()` 编译为绝对秒并钳制至 `[0, duration]`。
- **严格单调时间轴**（与 `ShowTransport.select()` 完全同构，共享 `assertCueSheet()`）：
  - `5 <= duration <= 180`；`40 <= bpm <= 220`；`clipPeriod > 0`；
  - `firstDownbeatSec` 由编译器恒定推导为 `awakenAtSec`（消除不一致）；
  - 严格不等式且相邻节点间距 `>= 0.2s`：`0 < awakenAtSec < petalAtSec < freezeAtSec < releaseAtSec < dissolveAtSec < duration`。
- **V1 硬边界**：
  - `stage.id ∈ {'celestial-pavilion', 'prism-nova', 'abyssal-aurora', 'cyber-observatory'}`（移除 `off` 与 `studio`，避免销毁 `StageDirector` 或在 `scoreFor()` 抛错）。
  - `cast.length === 1`（V1 单主演员，去掉逐演员 `playbackRate/appear/dissolve`，避免与渲染器共享时钟冲突）。
  - `effects[].motif ∈ {'default', 'prism', 'tide', 'orbit'}`（`default` 编译为 `undefined`，准确对应天宫镜水丝绸花瓣，修复 `BoxGeometry` 错配）。
- **扩展性与协作保护**：
  - 允许 `x-*` 自定义实验字段（校验器透传忽略）；
  - `locked: true` 字段写入 `AGENTS.md` 规范并在 `validate-show.cjs --against <prev.json>` 中支持回归检查，防止 AI 下一轮重构覆盖人类锁定微调。

---

## 3. 运行时引擎架构改造（PC 编排台 & PICO 星穹剧场共用）

### 3.1 统一蓝图编译器与求值器：`ar/xr/show-blueprint.js`
1. `validateShowBlueprint(raw, catalogMeta)`：校验 Schema 并输出 `budget: { propSplats, maxSinglePropSplats, overlayDraws, audioPcmBytes, picoVerdict: 'pass'|'warn'|'block', reasons[] }`。
2. `compileCueSheet(blueprint)`：
   - 输出 `ShowTransport` 合法的 `line`（包含 `awakenAtSec`, `firstDownbeatSec`, `petalAtSec`, `petalUntilSec`, `coreUntilSec`, `twilightUntilSec`, `freezeAtSec`, `releaseAtSec`, `dissolveAtSec`, `duration`, `clipPeriod`, `bpm`, `openingDuration`）；
   - **特效与交互联动编译**：当 `star-core` 禁用时自动关闭 `allowIgnite` 目标；当 `floating-emblem` 禁用时自动关闭 `allowPetalPick` 目标，杜绝“看不见但能点到的幽灵目标”。
3. `evaluateBlueprintAtTime(blueprint, compiled, t)`：
   - **由运行时与编辑器共同消费**（单一逻辑），返回时刻 `t` 下每个特效的淡入淡出包络（首尾 `0.35s`）、最终 `intensity`/`color`、以及每个展示桌和道具的显隐进度与 `decor` 确定性位姿。
4. `classifyChange(prevBlueprint, nextBlueprint)`：基于声明式 `FIELD_TIER` 自动推导最小重建层级，彻底取代手写 `diffHint`：
   - `'hot'`：`atmosphere.tint/gold/lightIntensity`, `effects.*.intensity/color/density/enabled/start/end`, `timeline.*`（走 `retime`）, `cast[0].position/yaw/height`, `props.*.slot/position/yaw/scale/appear/dissolve` → 同一帧生效；
   - `'spectacle'`：`effects.*.motif` → 仅 `dispose/rebuild` Spectacle 子模块；
   - `'props'`：`tables`/`props` 增删或 `behavior` 切换；
   - `'audio'`：`audio.source/offsetSec/fit`；
   - `'actor'`：`cast[0].source`；
   - `'stage'`：`stage.id`（走既有 `changeVenue` 状态机）。

### 3.2 `ShowTransport` 与去硬编码重构（Phase 0 核心）
- 新增 **`ShowTransport.retime(line)`**：原地更新 `this.line`，**保持当前 `time`、`playing`、`previewSeekTime` 不重置为 0**（仅当 `time > line.duration` 时钳制），让编辑器拖动时间轴节点时画面原地即时响应。
- 彻底清除硬编码时间戳：
  - `ar/xr/premiere/scene.js` L169–171：`core`、`origin`、`petal` 的时间窗口全部改为读取 `d.clock.line`（`coreUntilSec`、`awakenAtSec`、`petalAtSec`、`petalUntilSec`）。
  - `ar/xr/premiere/spectacle.js` L232–264：`auto`、`heavens`、`flower` 的淡入淡出区间改为读取 `line` 与 `evaluatedEffects`。
  - `ar/xr/premiere/score.js` L43：`lighting()` 统一读取 `show.line` 而非 `show.shortForm.openingDuration`。
  - 4 套默认舞台编译出的默认值与当前硬编码数值完全等价，先做状态快照回归确认“行为零变化”。

### 3.3 特效积木参数化与 PICO 性能优化
| 特效 `type` | 底层改造点 | 关键约束与优化 |
|---|---|---|
| `twilight-sky` / `star-core` / `follow-shaft` | `spectacle.js` 暴露 `hue`/各子项 `alpha` 与时间窗 uniform | 全部 `'hot'` 层更新，零 shader 重编 |
| `floating-emblem` / `particle-swarm` | 将 `spectacle.js` 拆分为可独立 `dispose/rebuild` 的子对象；`motif: 'default'` 映射 `undefined` | 改 `intensity`/`density`/`color` 为 `'hot'`；改 `motif` 仅重建 spectacle（编辑器 `pointerup` 提交）；粒子最大实例数遵循 `spectacle.js` 真实上限（~384）并受 `AdaptiveQuality` 缩放 |
| `floor-sigil` | 在 `stage-effects.js` 新增独立 **`timedDecal`** 绘制路径，直接由 `evaluateBlueprintAtTime()` 的 `progress ∈ (0, 1)` 驱动 | **不复用** `display.transition`（Premiere 下 `transition` 恒为 `null`） |
| `ambient-dust` | 将 `stage-lighting.js` 的 48 次 `drawTexture` 重构为 **单次 Instanced Draw**，时钟改用演出时间 **`clock.time`**（拖动时间轴可精确复现）；仅解锁 `renderer.js` **L377**（不解锁 L355 的 MR 双色光池） | 每眼从 48 draw calls 降至 **1 draw call**；`AdaptiveQuality.level >= 2` 自动关闭 |
| `lotus-relic` | 复用 `premiere/relic.js`，初始位置与显隐窗口由蓝图控制 | 无新增碰撞系统 |

### 3.4 展示桌、3DGS 静态道具与物理手势（最小复杂度方案）
1. **资源加载**：
   - 在 `premiere/runtime.js` 的 `mount()` 中显式传入 `ar/objects/assets.js` 的 `loadObject` 与 `TABLE_ENTRY` 加载器（补齐现有 `media` API 缺失的加载路径）；
   - 编辑器层维护按 `assetId` 去重的 `decodedAssets` 缓存；切换剧目时若 `ObjectRenderer.total > 1.5 × 当前蓝图所需 splats`，显式重建 `ObjectRenderer` 完成图集紧凑回收（规避 `addAll()` 只增不减导致的显存膨胀）。
2. **统一碰撞世界（消除 PC 与 PICO 差异）**：
   - 新增 StageRoot 局部的 **`StageFloor`**（12m × 12m 平面碰撞体）与展示桌桌面碰撞体；
   - 在 Premiere 模式下**显式禁用 `practice-table`** 并用 `StageFloor` 替代 viewer-centered `reference-floor`，彻底消除“空气桌子”和舞台后方掉进虚空问题。
3. **双行为模式**：
   - **`decor` 模式**：不建 Rapier 刚体，直接设置 `fixedPose`（满足 `drawLayers()` L398–399）；`decorMotion` 仅在桌面或 `AdaptiveQuality.level < 2` 生效（PICO 档默认静止，避免每帧击穿静态道具排序缓存）。
   - **`grabbable` 模式**：创建专用碰撞组 Rapier 刚体（与 `StageFloor`/展示桌/其他道具碰撞）；复用 `LotusRelic` 的**运动学跟随（`setLinvel` 追目标，上限 32 m/s + 0.75 m 眼盒排斥）+ 110 ms 历史测速抛掷**，**绝不接回 legacy `hand-interaction.js`**；`replay()` 时用蓝图初始位姿重置所有刚体（`setTranslation/setRotation/setLinvel(0)/sleep()`）。
   - **视觉融入**：为 `ObjectRenderer` 补一条轻量 `stageState.grade`（`tint`/`exposure`）uniform 通道，使道具在暗场舞台上自然吃光不“贴纸”。
4. **手势仲裁扩展（`ar/xr/premiere/input.js`）**：
   - 将单目标 `prop` 扩展为 `props: Array<{id, position, radius}>`，遍历命中取最近者；
   - **V1 保持全局单手持有**（与现有 `this.held` 标量一致，双手各抓一件留作 V2），保持现行优先级：`dock(1) > held(2) > core(3) > lens/palm(4) > prop-hover(2) > petal/snap/wave(5)`；
   - 桌面预览复用 `relic-pointer.js` 的 capture 拾取，在 PC 端也能试抓试抛验证物理手感。

### 3.5 PICO 性能与显存硬门槛（可执行准入标准）
将 `objectSplats` 与 `overlayDrawCalls` 接入 `AdaptiveQuality.tick()` 与编辑器常驻 **PICO 预算 HUD**，超标时禁用「设为 PICO 默认首映」并明确提示原因：

| 指标 | PICO 硬门槛 | 数据来源 / 执行策略 |
|---|---|---|
| 道具总 splats | **≤ 60,000**（单件 ≤ 20,000；桌面编辑档 ≤ 300,000） | `renderer.diagnosticsSnapshot().objectSplats`（取代“按件数 ≤ 16”） |
| 道具 CPU 排序 | 每帧 **≤ 1 次**（立体双眼共享 viewer 中心视点排序），p95 ≤ 1.5 ms | 改造 `ObjectRenderer` / `drawLayers` 避免双眼重复重排 |
| Overlay Draw Calls | **≤ 2 次/眼**（instanced dust + timed decal） | 渲染器统计计数；`AdaptiveQuality L2` 关 dust、`L3` 隐藏非交互 `decor` |
| 4DGS 演员数 | **= 1** | Schema 强制 |
| 主曲 PCM 内存驻留 | **≤ 2 × 8s 窗口（~6 MiB）** | `WindowTrack` 分窗流式，PICO 永不解码压缩音频 |
| 帧率与 GPU | 72 Hz 下 p95 帧间隔 ≤ 15 ms，GPU ≤ 11 ms | `FrameGpuMeter` / `XRMeasurement` |

### 3.6 自定义音乐与时间轴时钟（彻底消除 PICO 解码 OOM）
- **`timeline.duration` 为唯一权威**（`5–180s`），音乐为可选伴随时钟；音频未就绪/静音/结束后自动回退 `ShowClock` display dt（现有健壮逻辑）。
- **音频管线拆分（`ar/xr/premiere/audio.js`）**：
  - 将 `loadVenue()` 拆分为 `loadStingers(stageId)`（负责舞台 8–12 个 stingers + 空间混响 IR）与 `loadMain(source)`。
  - `audio.source.kind === 'stage'`：继续走原严格哈希校验路径，100% 兼容。
  - `audio.source.kind === 'local-media'`：**PC 编排台在上传时**利用桌面 `OfflineAudioContext(2, n, 48000)` 预解码重采样为 48 kHz 双声道 int16 `track.pcm` + `track.json`（含 `sha256`、`bytes`、`durationSec`、`bpm`、`firstDownbeatSec`），硬上限 `180s`（~34.5 MiB 磁盘，按字节在落盘和播放前预校验）；PICO 端复用从 `symphony.js` 抽离的通用 **`WindowTrack`**，通过 HTTP Range 仅驻留 2 个 8s 窗口（~6 MiB RAM）。
- **时长适配（`audio.fit`）与节拍对齐**：
  - `"trim"`（默认）：曲目长于 `duration` 时在结尾 0.8s 平滑淡出；
  - `"loop"`：曲目短于 `duration` 时循环，循环点自动吸附小节线；
  - `"pad"`：曲目短时后段静音并自动回退 display dt；
  - `offsetSec` 严格沿用 `ShowAudio` 语义（演出 0s 对应曲目时刻，负值为静默前奏）；编辑器内置 **Tap Tempo + 节拍 onset 检测** 与时间轴节拍网格，确保 `ShowTransport.trigger()` 八分音符量化精准踩拍。

### 3.7 远程 `.gsseq` 序列加载规范
- 序列文件物理存放在 `<repo>/local-media/sequences/`（在 `ar/` 之外），由 `show_store.py` 扫描并缓存 `manifest.json`（`bytes`、`sha256`、`version`、`codec`），通过 `/ar/content/local-media/sequences/<id>/...` 虚拟暴露，支持强 ETag 与 HTTP `Range` / `If-Range`。
- **加载路径明确分流**（不再模糊宣称“直接复用 `RangeSource`”）：
  - **v5 (`i3dv-anchor` 远程格式)**：扩展 `remote-sequence.js` 白名单允许 `local-media/sequences/<id>/actor.gsseq`，走既有 `RemoteSequence`。
  - **v1–v4 (`.gsseq` 序列)**：实现轻量 **`RangeFile` 适配器**（暴露 `size` 与 `slice(start, end).arrayBuffer()`，内部发 `Range` + `If-Range` 请求），无缝接入 `ar/ply-sequence-source.js` 的 `inspectGsseqFile()` 及 Worker 逐帧按需拉取，PICO 同样无需整文件载入内存。

---

## 4. PC 端可视化演出编排台（`/ar/xr/editor/`）设计

### 4.1 文件结构（零 CDN，全相对路径）
```text
ar/xr/editor/
├── index.html          # 顶栏 / 左大纲素材 / 中 3D 视口 / 右属性检查器 / 底多轨时间轴
├── editor.css          # 深色影视工作台样式（系统字体 + ar/content/stages/_shared/lumina-sc.woff2）
├── app.js              # 编辑器状态机、脏标记、乐观锁轮询（2s 感知 AI 外改 + 三方合并提示）、快捷键
├── history.js          # 不可变 JSON 快照 + 事务合并 Undo/Redo 栈（跨 stage 连续撤销仅执行终态防加载风暴）
├── api.js              # /api/shows、/api/show-default、/api/local-media 封装（Bearer Token + If-Match + 静态只读降级）
├── audio-prep.js       # OfflineAudioContext 48 kHz int16 PCM 预处理 + Tap Tempo / Onset 节拍检测
├── viewport.js         # 复用 PremiereScene + XRObjectRenderer + PremiereTarget + TheatreCamera + PICO 预览档切换 + 预算 HUD
├── gizmo.js            # pointer-events:none 2D 投影层 + #output capture 阶段拾取（W 移动 / E Y轴旋转 / R 等比缩放 / G 贴地或贴桌）
├── inspector.js        # 上下文属性检查器（含 locked 锁、notes 备注、desktopOnly 标注）
└── timeline.js         # 多轨时间轴（播放头 clock.preview() 实时拖动、演员素材覆盖度红区提示、节拍网格、节点相对锚点跟随）
```

### 4.2 关键交互工程细节
1. **解决相机与 Gizmo 指针冲突**：
   - `gizmoOverlay` Canvas 设 `pointer-events: none` 仅负责绘制 3D 投影 Gizmo、选中框、表演包络框与坐标读数；
   - 拾取与拖拽沿用 `ar/xr/premiere/relic-pointer.js` 模式，在 `#output` 上注册 **`capture` 阶段**事件监听：命中 Gizmo 手柄或可拾取物体时调用 `stopImmediatePropagation()` + `setPointerCapture`，未命中时放行给 `TheatreCamera`（复用 `premiere/camera.js`，保证运镜预览与观演端一致）。
2. **精简务实的舞台 Gizmo**：
   - V1 专注舞台真实摆位习惯：**XZ 地面平移 +（`decor` 可选）Y 高度平移 + 绕 Y 轴旋转 + 等比缩放 + 一键贴地/贴桌（`G`）**；不做任意三轴翻滚以免破坏 Rapier 刚体初始姿态。
3. **时间轴防坑**：
   - 拖动播放头统一调用 `director.clock.preview(t)` / `commitPreview(t)`（不调用 `director.seek()`）；
   - 拖动主节点时通过 `ShowTransport.retime()` 原地生效不回零，并自动重算挂靠相对锚点的所有特效与道具条；
   - 额外绘制一条 **「演员素材覆盖度」辅助条**，标示 `actorClipTime` 超出素材周期时的循环/停帧区间。
4. **星穹剧场大厅升级（`ar/xr/premiere/app.js`）**：
   - 移除硬编码的 4 行 `shows` 数组，改为启动时 `GET /api/shows` 动态渲染剧目卡片并自动选中 `defaultShowId`；
   - 用户自建剧目若无自定义封面，自动复用其 `stage.id` 对应的 `./review/<stageId>.jpg`；
   - 蓝图观演模式下，头显内 Dock 的 `venue` 按钮切换为「下一出剧目」（或单剧目时隐藏），防止误切舞台导致蓝图失配。

---

## 5. 双服务端统一存储层、安全边界与打包契约

### 5.1 共享后端模块：`show_store.py`（仓库根目录）
将 `serve.py` 与 `tools/stages/premiere_lan.py` 之间的所有数据读取与协议细节收拢至单一模块，彻底消除行为漂移：
1. **统一可选资产合并**：将 `serve.py` 现有的 `merge_optional_{content,env,objects}_catalog` 迁入 `show_store.py`，`premiere_lan.py` 同步调用——修复“PC 8443 能选 `menggu-dance` 而 PICO Wi-Fi 443 找不到”的既有漂移。
2. **统一 HTTP Range 与强 ETag**：合并 `serve.py byte_range()` 与 `review.bounds()` 为单一实现（正确处理 `.wav`、`.pcm`、`.gsseq`、后缀范围与 416），并补充 `.pcm` 到 `STATIC_TYPES`；大文件 ETag 使用预存 manifest SHA-256 或 `inode-mtime-size` 强 ETag，杜绝首次请求同步哈希阻塞。
3. **动态路由优先于静态缓存**：`premiere_lan.py` 在 `TheatreHandler` 中优先拦截 `/api/shows*`、`/api/local-media*`、`/ar/content/local-media/*` 及三个动态 catalog JSON，绕过启动期 `server.files` 缓存，无需重启 `Start-PICO-WiFi.cmd` 即可同步最新剧目。

### 5.2 API 契约与乐观锁
| 方法与路径 | 提供方 | 鉴权 | 说明 |
|---|---|---|---|
| `GET /api/shows` | `serve.py` & `premiere_lan.py` | 只读公开（局域网） | 返回派生内置剧目 + `local-shows/` 摘要列表（含 `revision`、`etag`）、`defaultShowId`、`writeEnabled` |
| `GET /api/shows/<id>` | `serve.py` & `premiere_lan.py` | 只读公开（局域网） | 返回完整蓝图 JSON + `ETag` + `Cache-Control: no-store` |
| `PUT /api/shows/<id>` | **仅 `serve.py`** | **Host 白名单 + Bearer Token** | 校验 `If-Match`（冲突返回 `412`）、保留 ID、Schema 校验、`revision` 递增、线程锁 + 临时文件 `os.replace` 原子写盘 |
| `DELETE /api/shows/<id>` | **仅 `serve.py`** | **Host 白名单 + Bearer Token** | 删除用户剧目（或删除对内置剧目的覆盖文件以实现「恢复默认」） |
| `PUT /api/show-default` | **仅 `serve.py`** | **Host 白名单 + Bearer Token** | 更新 `local-shows/_index.json` 的 `defaultShowId`（不再复用 `/api/shows/default` 避免冲突） |
| `GET /api/local-media` | `serve.py` & `premiere_lan.py` | 只读公开（局域网） | 列出 `local-media/audio/` 与 `local-media/sequences/` manifest 摘要 |
| `POST /api/local-media/audio` | **仅 `serve.py`** | **Host 白名单 + Bearer Token** | 接收 PC 预处理后的 `track.pcm` + 元数据 JSON（上限 180s PCM / 36 MiB），校验字节数与哈希后原子落盘 |
| `GET/HEAD /ar/content/local-media/...` | `serve.py` & `premiere_lan.py` | 只读公开（局域网） | 虚拟挂载 `<repo>/local-media/`，支持 `Range` / `If-Range` 与强 ETag |

### 5.3 纵深安全防御（关闭 DNS Rebinding 与 `adb reverse` 绕过）
1. **Host 白名单（双端必选）**：`serve.py` 补齐与 `premiere_lan.py` 同等级的 `Host` 白名单校验，仅允许 `127.0.0.1:<port>`、`localhost:<port>` 及本机已绑定网卡 LAN IP；不在白名单直接 `403`（根治 DNS rebinding）。
2. **每次启动随机编辑 Token（主鉴权凭据）**：
   - `serve.py` 启动时生成 128-bit 随机 `edit_token`，仅打印在本机控制台及已 gitignore 的 `test-results/editor-session.json`（含带 `#token=...` 的本机编排台直达链接）；
   - 编辑器前端读取 `location.hash` 中的 `token` 存入 `sessionStorage` 并立即 `history.replaceState` 清除 URL hash，所有写请求携带 `Authorization: Bearer <token>`；
   - **即使 PICO 通过 `adb reverse` 映射为 `127.0.0.1`，因不持有 token 仍严格返回 `403`**；`netsh portproxy`、IDE 端口转发、多网卡/VPN 均无误判；
   - `--allow-lan-edit` 的语义改为：打印带 `#token=...` 的局域网分享链接供团队另一台电脑打开（而非无条件放开 IP 写入）。
3. **写接口物理隔离**：`tools/stages/premiere_lan.py` 始终保持纯只读（仅 GET/HEAD + 原有 opt-in `/_premiere_trace`），不暴露任何剧目/媒体写路由。
4. **HTTP/1.1 Keep-Alive 保护**：`serve.py` 所有 PUT/POST 早退错误分支（400/401/403/412/413）统一设置 `self.close_connection = True`，防止未读完请求体污染长连接。

### 5.4 静态打包与仓库防膨胀契约
- `.gitignore` 新增：
  ```gitignore
  local-shows/
  local-media/
  ```
- `tools/build/package-ar.py`：
  - 由于 `local-shows/` 与 `local-media/` 位于 `ar/` 之外，`validate_entries()` 与 `copytree` **零冲突、零夹带大文件**；
  - 保留 `tools/stages/v2/test-entries.py` 全部 38 项负向用例不变；
  - 校验 `ar/xr/editor/*.js` 全部遵守相对 `import` 规则；静态发布包打开 `/ar/xr/editor/` 时自动探测 `/api/shows` 不可用并降级为「本地导入/导出 JSON + 派生 4 套内置剧目预览」模式。

---

## 6. 分阶段实施路线与验收门槛

### Phase 0：运行时可参数化重构与共享只读层（纯重构，行为零变化）
- **改造内容**：
  1. `StageRoot` 权威化 + `actorWorldTransform()` + `id01` 偏移下沉至元数据 `performanceCenter` / `travelWidth`。
  2. `ShowTransport.retime(line)` + 去除 `scene.js`、`spectacle.js`、`score.js` 硬编码时间戳。
  3. `PremiereAudio` 拆分 `loadStingers` / `loadMain` 并从 `symphony.js` 抽离通用 `WindowTrack`。
  4. `stage-lighting.js` 漂浮微尘改为单次 Instanced Draw + `clock.time`；`stage-effects.js` 新增独立 `timedDecal` 路径。
  5. 新建 `show_store.py` 共享层：统一 optional-assets catalog 合并、统一 Range/ETag、补齐 `.pcm` MIME、为 `serve.py` 补 Host 白名单。
- **验收门槛**：既有 9 项回归测试全绿 + 4 座舞台默认演出状态快照对比与重构前一致 + 新增双服务端 catalog/Range 一致性测试。

### Phase 1：蓝图 Schema、派生剧目、外置存储与 Token 鉴权写接口
- **改造内容**：
  1. 落地 `ar/xr/show-blueprint.js`（`validateShowBlueprint`、`compileCueSheet`、`evaluateBlueprintAtTime`、`classifyChange`）、`ar/xr/show-blueprint.schema.json` 与 `tools/shows/validate-show.cjs`。
  2. `show_store.py` 实现 4 套内置剧目派生、`local-shows/` CRUD + `revision/If-Match/412` + `PUT /api/show-default`、`local-media/` 虚拟挂载与音频落盘、启动 Token 鉴权（仅 `serve.py` 可写，`premiere_lan.py` 保持只读）。
  3. 更新 `.gitignore`。
- **验收门槛**：`tools/tests/test-show-store.py` 全绿（覆盖 Host 403、无 Token 403 含 `127.0.0.1` 模拟 `adb reverse`、保留 ID 400、路径穿越 400、并发 PUT 412、`.pcm/.wav/.gsseq` Range/416、双服务端只读响应逐字节一致）+ Node 蓝图单测全绿。

### Phase 2：Premiere 蓝图驱动与道具/音频/大厅升级
- **改造内容**：
  1. `PremiereScene` / `runtime.js` 接入蓝图挂载与分级热更新（`hot` / `spectacle` / `props` / `audio` / `actor` / `stage`）。
  2. 实现 `StageFloor`（禁用 `practice-table`）、展示桌与 3DGS 道具加载、`decor`（`fixedPose`）与 `grabbable`（运动学跟随 + `InputOwnershipStack` 多目标单持有）+ 道具吃光 `grade` + 立体共享排序 + `AdaptiveQuality` 接入。
  3. 接入自定义流式 PCM 音频（`audio.fit`）与 `local-media` `.gsseq`（v5 扩展白名单 + v1–v4 `RangeFile` 适配器）。
  4. 升级 `ar/xr/premiere.html` / `app.js` 动态大厅（读取 `/api/shows`、默认剧目置顶、封面回退、Dock `venue` 适配）。
- **验收门槛**：既有 9 项回归测试全绿 + Playwright 验证 4 套派生剧目与含道具/自定义音频剧目无报错播放 + 内存/排序预算断言通过。

### Phase 3：PC 端可视化演出编排台与统一主页接入
- **改造内容**：
  1. 分两步实现 `/ar/xr/editor/`：
     - Step 3a：工作台壳 + 实时 3D 视口（`TheatreCamera` + PICO 预览档 + 预算 HUD）+ 多轨时间轴（播放头、相对锚点、节拍网格、演员覆盖度）+ 属性检查器 + Undo/Redo + 保存/推送默认首映 + 2s 外部修改检测。
     - Step 3b：2D 投影层 + `#output` capture 阶段拾取 Gizmo（XZ/Y 移动、Y 轴旋转、等比缩放、贴地/贴桌 `G`）+ `OfflineAudioContext` 音频预处理上传与 Tap Tempo。
  2. 在 `ar/home/index.html` 注册「演出编排台」顶栏导航与卡片；在 `start-lan.ps1` 启动日志输出带 `#token=` 的编排台直达链接。
- **验收门槛**：
  - Playwright E2E 完整走通：打开编排台 → 切舞台/调色 → 添加展示桌与道具 → 拖 Gizmo 并贴桌 → 拖时间轴主节点观察相对特效跟随 → 切 PICO 预览档检查预算 → Undo/Redo → 保存 → 设为 PICO 默认首映 → 打开星穹剧场验证改动生效；
  - **资源泄漏压力回归**：连续切换舞台 20 次 + 增删道具 20 次 + Undo/Redo 50 次，断言 `ledger.trackedBytes` 与 `stage.textures/geometries` 回到基线 ±5% 且 `glLost === false`。

### Phase 4：文档同步与 PICO 真机佩戴验收
- 更新 `AGENTS.md`（补充 `ShowBlueprint v1` 规范、相对锚点、`locked` 保护规则与 `validate-show.cjs` 校验命令，让所有协作者的 AI Agent 都能直接当导演编排剧目）与 `README.md`。
- 输出 PICO 真机端到端验收清单（Wi-Fi 443 与 LAN 8443 双通道、道具抓取手感、72 Hz 帧率与 `FrameGpuMeter` 实测）。
