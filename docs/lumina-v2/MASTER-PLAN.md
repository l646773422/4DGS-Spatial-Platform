# PROJECT LUMINA 2.0：《活体剧场与空间交响》战略总览与文档索引（v2 冻结同步版）

> [!IMPORTANT]
> **唯一权威执行规范声明**：本项目已完成 **Codex `gpt-6.3-astra`（xhigh）**、**Codebuddy `kimi-k3.1-pro`（high）** 与 **Codebuddy `minimax-m4`（high）** 三方源码与二进制级交叉评审。所有工程实施、图形数学、音频内存账本与回归契约一律以 **[DESIGN.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN.md)（v2 最终冻结执行规范）** 为唯一准绳！

## 文档体系导航

1. **[DESIGN.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN.md)（v2 最终冻结执行规范 · 主文档）**：吸收三方评审全部 12 项收敛修正与 6 项分歧裁决后的完整架构、数学公式、音画契约、输入仲裁与 N0–N4 实施规范。
2. **[CROSS-REVIEW.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/CROSS-REVIEW.md)（三方交叉评审与裁决档案）**：三路模型独立审查结论、真实二进制/源码核验铁证、12 大 P0/P1 硬伤修正对照表及 6 大分歧主架构师裁决记录。
3. **[GOAL.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/GOAL.md)（长期自主研发 `/goal` 任务书）**：供启动长周期自主闭环研发与验收使用的标准任务契约。
4. **[DESIGN-v1-draft.md](file:///D:/Projects/i3DV/4D-Editing-Results/docs/lumina-v2/DESIGN-v1-draft.md)（历史初稿归档）**：交叉评审前的 v1 原始草案快照，仅供对比追溯，**不作为施工依据**。

---

## 核心战略裁决速览（v1 → v2 关键蜕变）

- **做减法铸精品（砍掉 Feature Creep）**：砍掉腕表 UI、VR 倒流搓盘、高开销多帧高斯残影、大小缩放传送门、多余圣物、Web 端重型 Sequencer UI 与 4K60 离线导出器；聚焦 **“48kHz 空间配乐与混响 + 10–12s 一触唤醒 + 编舞严格锁拍剧本 + 水月逐眼实时倒影 + 远场花瓣古筝节拍共创 / 近场掌上星雾微触觉 + 零死锁对称双手/手柄控制”**。
- **做数学与规范纠偏**：废除无核心 WebGL2 保证的 `RG16F` MRT 独立混合，采用全部高斯混色后的零 MRT `colorMask(false)` 前景深度印章（保护 X-Ray 挖孔）；修正《天宫镜水》真实水面高度 `y = -0.38m`、完整 `StageRoot` 变换与逐眼 `<=8,192` 稳定代表核重排倒影；将 4-Stem 138 MiB 全解码瘦身为“立体声主轨 + `<1.5s` 量化乐句 Stinger 池 + Opus/AAC 双格式保底”（总常驻 PCM `<= 24 MiB`）；修正 `.gsseq` 流式扩展为 `v5 / remote-sequence` 以保护工作树未提交 `v4 Chunk-4DV` 及逐帧动态 Anchor MLP 权重。
- **做双轨内容与零回归隔离**：针对现有 `10s ID01` 锁定 `120 BPM` 整小节交付 **`28s` 零掉拍三幕首映短片**（待 45–90s 同步长编舞就绪自动解锁完整五幕大片）；以《天宫镜水》为首部单台满分垂直切片；通过独立 `premiere.html` + `Start-Premiere.cmd`（`premiere-v2` Profile）与原入口（`legacy-v1` Profile + 原 30 槽 Canary）严格正交隔离，确保旧 60 + 79 测试 100% 真实全绿。
