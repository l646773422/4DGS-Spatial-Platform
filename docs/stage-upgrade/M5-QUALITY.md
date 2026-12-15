# M5 舞台自适应画质验收

2026-12-14 · [设计依据](DESIGN.md#72-迟滞自适应降级守卫由真实帧时与-gpu-timer-驱动)

**验收范围**　浏览器自动化通过。四套舞台共 20 个有效画质状态均用真实 WebGL2 渲染并检查实际参数。长时间过载、降级、稳定期和恢复用可重复的时序输入验证。模拟 XR 只验双眼接线与资源生命周期。PICO 原生回调、功耗、热状态、连续 72 Hz 和主观画质仍需真机验收。

## 使用方式

| 模式 | 默认行为 | 可直接打开的相对地址 |
| --- | --- | --- |
| 桌面看片 | 保持手动档，统计 60 Hz 目标和 GPU 时间 | [高画质预览](../../ar/xr/studio.html?stage=prism-nova&content=id01&tier=high) |
| 桌面自适应 | 按 60 Hz 自动调整 | [开启自动降级](../../ar/xr/studio.html?stage=prism-nova&content=id01&tier=high&adaptive=on) |
| XR | 按 72 Hz 自动调整，跳过桌面 Bloom | [头显入口](../../ar/xr/index.html?stage=prism-nova&showcase=1&content=id01&tier=high) |
| 限制调整范围 | 最多降到第二档 | [头显限制降级](../../ar/xr/index.html?stage=prism-nova&showcase=1&content=id01&adaptiveMax=2) |
| 手动比较 | 停止自动调整和 GPU 计时，保留帧间隔 | [固定高档](../../ar/xr/studio.html?stage=prism-nova&content=id01&tier=high&adaptive=off) |

以上地址需通过项目服务器访问，使用现有正式站点时可直接把查询串加在相应入口后。任意舞台均可用 `adaptive=on|off`、`adaptiveMax=0…4` 和 `gpuTimer=off`。最后一项只关 GPU 计时，帧间隔统计仍然可用。手动 `tier=lite` 构成各效果的画质上限，不会自动恢复到高档。关闭自动调整恢复操作员设置。原 `path=direct|float` 与演员精度独立。

桌面控制台可读取 `studio.diagnostics().adaptive`，XR 进入会话后可读取 `xrAssets.host.renderer.diagnosticsSnapshot().adaptive`。桌面运行时可用 `studio.session.scene.director.adaptive.configure({enabled:true,maxLevel:3})` 调整策略。关舞台时诊断为 `null`，原生路径不请求计时模块。

## 调整规则

[StageDirector](../../ar/xr/objects/stage/director.js) 隶属 XRObjectScene，按每帧真实回调时间驱动 [AdaptiveQuality](../../ar/xr/objects/stage/quality.js)，输出只读状态。两眼共用同一份 `stageState.effects`。帧统计独立于演员时间轴。演员的分辨率、精度、排序、累积格式和播放速率不参与降级。

| 档位 | 额外动作 | 确认方法 |
| --- | --- | --- |
| 0 | 使用当前手动配置 | 桌面高档保持原 Bloom 开关，XR 无 Bloom |
| 1 | 跳过 Bloom 的提亮和双向模糊 | 实测 `finishStage` 收到 `bloom=false`，仍保留线性目标与原 UI 偏好 |
| 2 | 缩小高覆盖光效 | 星穹 4 个光锥降到 2 个。天宫灯晕宽高乘 0.70 并省略部分水面反射代理。深渊光柱包围半径从 2.64 m 收到 1.56 m，停绘深井雾。天文台电梯光柱半径乘 0.68 |
| 3 | 降低空气粒子与轨迹覆盖 | 星穹星尘 3600 → 1650。天宫花瓣 128 → 80。深渊浮冰 832 → 304，同时裁减星光和极光副层。天文台两组轨道各 4 → 2 条，减少星光和电梯粒子 |
| 4 | 停算脚底反射光池 | 两个反射色向量归零，地面着色器跳过双瓣反射计算，保留身体软影和可用的双脚接触影 |

已有关闭项会跳过。XR 高档首个有收益的动作是第 2 档，手动轻量首个可用动作是第 4 档。档位上限是自动调整允许达到的最大数字。

- 只统计可演出且稳定可见的舞台。加载、编译预热、演员切换、隐藏、模糊、定位等待、入场、暂停、子弹时间、空间重构及 MR 停止采信。跳播、挂起、时间倒退或间隔超过 500 ms 会重建采样窗口。
- 先预热 2.2 秒。之后按不重叠的约 1.2 秒窗口估计回调频率、平均频率、帧间隔 P95/P99 和 GPU 的中位数及 P95。令 B 为一帧时间预算，F 为目标频率。
- 连续两个窗口过载才降一级。过载条件为回调频率低于 0.93 F 且平均频率低于 0.95 F，或 P95 超过 1.26 B，或 P99 超过 1.85 B 且平均频率低于 0.94 F，或至少 3 个有效 GPU 样本中 P95 超过 0.96 B 且中位数超过 0.8 B。
- 每次换档锁定 6 秒有效播放时间。只在窗口结束时判断，累计至少 12 秒连续健康窗口后恢复一级。健康条件要求回调至少 0.98 F，均值超过 0.973 F，P95 和 P99 分别低于 1.10 B、1.25 B，有 GPU 样本时其 P95 还需低于 0.74 B。
- 宿主可传入 `frame.thermalThrottled=true` 或调用 `scene.director.adaptive.lockThermal()`。连续过载达到 18 秒也会保守锁住自动回升。此锁允许继续降级，跨切台保留到当前导演销毁。WebXR 没有在本项目中接入硬件温度读数，持续过载锁只能表示性能风险。用户手动设置仍然有效。

## 计时边界和诊断

[XRObjectRenderer](../../ar/xr/objects/renderer.js) 在实际舞台加载后才创建计时器。每八帧发出一次 `TIME_ELAPSED_EXT`，覆盖同一帧的原生准备、GPU MLP、全部眼的舞台和演员绘制以及原生叠加。桌面 `target.resolve()` 最终输出、JS/CPU 等待和 XR 合成器耗时都不在 GPU 查询内，帧间隔统计仍反映实际回调节奏。

每轮最多查看一个较早查询。只有 `QUERY_RESULT_AVAILABLE` 为真时才读取结果，不等待、不回读像素、不持有 XR 帧或外部 FBO。最多 4 条在途，拥塞时跳过采样。只读取扩展规定的 disjoint 标志，失效就清空在途查询。旧代样本丢弃，切台或释放时删除查询。没有计时扩展时 GPU 统计为 `null`，自动决策仍使用回调和帧间隔。

| 字段 | 含义 |
| --- | --- |
| `enabled / targetHz / level / maxLevel / changes` | 自动开关、目标、当前降级档、上限、自动换档次数 |
| `reason` | 最近一次操作的原因。自动值包括 `callback`、`tail`、`gpu`、`recovered` |
| `status / holdMs / healthyMs / thermalLock` | 当前阶段、剩余稳定时间、健康窗口时长、回升锁 |
| `effects` | `bloom` 和 `pool` 表示启用。光束和粒子的 `beams / particles` 为 false 时走精简版 |
| `callbackHz / meanHz / p95Ms / p99Ms` | 最近完整窗口。XR 优先读宿主 record.callbackHz，缺省为间隔中位数换算 |
| `frames / windowMs / gpuSamples / gpuMs / gpuP95Ms` | 完整窗口帧数和时长、GPU 样本数、中位数与 P95 |
| `timer.supported / pending / completed / disjoint / dropped` | 支持情况、在途数、当前舞台有效样本累计、失效和丢弃计数 |

## 自动化结果与复现

从项目根运行。浏览器测试使用 `tools/stages/studio-test.cjs`，可通过 `PLAYWRIGHT_MODULE` 和 `CHROME_EXECUTABLE` 指定本机安装。基于本机 Chrome 的 WebGL2 测试与 Node 时序验证分开记录。

```powershell
node tools/test-adaptive-quality.cjs
node tools/test-adaptive-webgl.cjs
node tools/test-stage-director.cjs
node tools/test-stage-grounding.cjs
```

| 场景 | 原档与第 4 档绘制调用 | 原档与第 4 档三角形 | 图像与参数 |
| --- | --- | --- | --- |
| 星穹 | 23 → 23 | 54876 → 54764 | [原档](../../test-results/stage-upgrade/adaptive-webgl/prism-nova-0.png) · [最低档](../../test-results/stage-upgrade/adaptive-webgl/prism-nova-4.png) · [数据](../../test-results/stage-upgrade/adaptive-webgl/prism-nova.json) |
| 天宫 | 26 → 26 | 54412 → 53764 | [原档](../../test-results/stage-upgrade/adaptive-webgl/celestial-pavilion-0.png) · [最低档](../../test-results/stage-upgrade/adaptive-webgl/celestial-pavilion-4.png) · [数据](../../test-results/stage-upgrade/adaptive-webgl/celestial-pavilion.json) |
| 深渊 | 26 → 25 | 35614 → 34054 | [原档](../../test-results/stage-upgrade/adaptive-webgl/abyssal-aurora-0.png) · [最低档](../../test-results/stage-upgrade/adaptive-webgl/abyssal-aurora-4.png) · [数据](../../test-results/stage-upgrade/adaptive-webgl/abyssal-aurora.json) |
| 天文台 | 24 → 24 | 51400 → 49352 | [原档](../../test-results/stage-upgrade/adaptive-webgl/cyber-observatory-0.png) · [最低档](../../test-results/stage-upgrade/adaptive-webgl/cyber-observatory-4.png) · [数据](../../test-results/stage-upgrade/adaptive-webgl/cyber-observatory.json) |

- [真实回调样本](../../test-results/stage-upgrade/adaptive-webgl/baseline.json) 在 1024×720 浏览器视口下统计了 72 帧，均值 60.00 Hz，帧间隔 P95/P99 均 16.80 ms，8 个有效 GPU 样本中位数 2.77 ms，P95 为 4.64 ms，未误降级。该短窗口只验证计时接线，不能推断耐久或设备峰值。
- [策略时序](../../test-results/stage-upgrade/adaptive-quality/metrics.json) 用 35 ms 合成间隔，4.655、12.005、19.355、26.705 秒依次触发 1–4 档。另验独立的 GPU 和长尾触发、恢复、热锁、禁用、过期、计时池耗尽、disjoint 和扩展缺失。
- 四套舞台的逐档检查向策略输入 40 ms 的确定性间隔。执行时固定 ID01 姿势，用真实 GL 渲染，检查可见实例、几何范围、材质、Bloom 调用、演员点数与接触影。20 行结果均保持 30542 个演员点、原累积路径、high 演员精度和接触覆盖 1。调用及三角统计只含 Three 场景，缩小光柱覆盖或跳过后处理不会等比例减少该计数。
- [模拟 XR](../../test-results/stage-upgrade/adaptive-webgl/mock-stereo.json) 使用 500×512 与 524×512 两个不同宽度的眼视口。[左右眼图像](../../test-results/stage-upgrade/adaptive-webgl/mock-stereo.png) 有色像素 255960 和 268250，GL 错误为 0，未残留外部 FBO 引用。该模拟回调约 47 Hz，目标配置 72 Hz。示例只捕获第一个完整窗口。
- 原导演回归通过。[原接地测试](../../test-results/stage-upgrade/grounding/grounding.json) 覆盖 ID01 与 Anchor v3 的 Direct/Float 双眼共 72 组，Alpha 保持不变，热路径同步状态查询为 0。

