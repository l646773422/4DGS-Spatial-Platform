# LUMINA 2.0：《活体剧场与空间交响》长期自主研发 Goal 任务书

> **交付目标**　在当前工作树（含 M0–M5 舞台成果及未提交的 `SOG v2 / Chunk-4DV v4` 修改）基础上，严格按照经三方交叉评审冻结的 **[DESIGN.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN.md)（v2 冻结版）** 与 **[CROSS-REVIEW.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/CROSS-REVIEW.md)**，自主完成 **N0 → N4** 全链路研发、美术与音频资产构建、自动化回归与发布打包。用户最后集中进行 PICO 真机佩戴体验与主观视听验收。

---

## 1. 核心使命与开工准则

1. 开工前完整通读 `docs/lumina-v2/DESIGN.md`（唯一权威执行规范）、`docs/lumina-v2/CROSS-REVIEW.md` 及历史 `docs/stage-upgrade/DESIGN.md`。核对当前 Git 工作树未提交修改，**严禁执行 `git reset --hard`、`git checkout -- .` 或破坏既有 `v1–v4` 序列解码器与本地恢复链路**。
2. 坚持 **“少即是多、单台精品先行、零回归隔离”** 铁律：
   - 先打通 N0 底层探针与 N1 声场/交互底座，再在 **N2 将《天宫镜水》（`celestial-pavilion`）打磨为音画舞步严丝合缝的首部殿堂级垂直切片**（含 48kHz 立体声配乐与古筝/箫量化 Stingers、`10–12s` 一触唤醒开场、`28s` 120 BPM 锁拍三幕演出、`y = -0.38m` 逐眼水面舞者倒影、近场花瓣触碰共创、桌面 3 套精调大师镜头），实际渲染查看截图与录屏反复返修达标后，再在 N3/N4 升级 PBR 烘焙管线并横向扩展至其余三套舞台。
   - **严格通过 `ar/xr/premiere.html` + `Start-Premiere.cmd`（`profile: 'premiere-v2'`）承载新交互与新默认项**，100% 保护原 `review.html`、`index.html`、`Start-Lumina.cmd`（`profile: 'legacy-v1'`）、原 30 槽 Canary 以及既有 60 个回归脚本 + 79 个舞台用例实跑全绿，严禁删改旧测试断言掩盖回归。

## 2. 工程推进与真机待验分离约定

1. 本机可自动验证的图形像素探针、音频内存/同步测试、多输入路由测试与桌面多机位实录通过后，携带明确记录的 PICO 真机待验项自动推进至下一里程碑，无需在中间节点停顿等待人工审批。
2. 严禁将桌面帧率或模拟 WebXR 帧率冒充为 PICO 真机 72 FPS 签收结论；PICO 端新增光学特性（逐眼倒影、后置核心深度印章、微表面法线）必须具备独立开关与 `AdaptiveQuality` 门控。
3. 在 `docs/lumina-v2/` 下持续维护 `PROGRESS.md`、`TASKS.md`、`DECISIONS.md`、`RISKS.md` 与 `MANUAL-ACCEPTANCE-V2.md`。每完成一个里程碑，归档高清截图、带音轨实录视频、测试收据与显存/PCM 内存账本。

## 3. 最终完成与交付条件

只有当以下全部可自主实施项均已落盘并通过实测验证时，方可标记工程交付完成：

1. **源码与双入口系统**：`GaussianSharedDevice + ActorGpuSlot`、`ShowAudio 2.0`（立体声主轨 + 量化 Stingers + 8 槽 HRTF + 短 IR 混响 + Opus/AAC 双格式 + 拟音与手柄 Haptics，常驻 PCM `<= 24 MiB`）、`ShowTransport` 三域时钟、`InputOwnershipStack`（左右手手性归一化对称 + 单扳机手柄全流程激光可达 + 5 键控制坞与世界懒锚定平面二级面板）、`premiere.html` 与 `Start-Premiere.cmd` / `Start-PICO-Premiere.cmd`。
2. **四套升级舞台与演出内容**：四套舞台全部配齐专属 48kHz 配乐/Stingers/混响 IR、锁拍 `show.json`（10s 演员走 120 BPM 短篇凝练三幕剧；若存在 45–90s 长演员则自动激活五幕交响剧）、乘加暗场逆光真剪影、水月/黑曜石逐眼重排舞者倒影、后置零 MRT 核心深度花瓣遮挡、RTX GPU Cycles 高清烘焙微表面 PBR 材质与 `AnimationMixer` 动态机关、沙盒「流金莲灯」圣物及桌面 3 套大师运镜。
3. **多媒体实证与自动化测试全绿**：每套舞台多角度审美对比截图、首映开场至谢幕带声实录视频；既有 60 + 79 回归与新增 10 域专项自动化测试 100% 实跑通过；30 分钟连续换台与互动耐久压测无崩溃、无泄漏；最新便携离线 ZIP 发行包与逐项真机验收指南就绪。
