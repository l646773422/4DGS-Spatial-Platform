# M5 舞者交付与静态发布验收

[正式交付版本](#正式交付版本)为 `4dgs-26761708da09`，可直接[下载本机便携包](../../dist/LUMINA-Stage-Review-4dgs-26761708da09-f38d8a24.zip)或查阅[发布复测结果](evidence/m5/release.json)。

## 开发期预检

隔离打包目录为 `dist/m5-verify/4dgs`，未替换正式发布目录。下表记录首轮预检的桌面 Chrome 和移动端模拟测试。

| 检查 | 实测 |
| --- | --- |
| 完整性 | 版本 `4dgs-2b1d6cfd24f7`，296 个清单文件，262,022,551 字节，统计不含清单自身 |
| 可迁移部署 | `/`、`/ar/`、`/4dgs/` 各走一遍手机预览、默认 XR、验收台、头显启动页和四套舞台 |
| 离线 | 3 个前缀均无站外请求，手机预览与默认 XR 均无 Three、舞台资源、字体或缩略图请求。8 项旧入场菜单保留 |
| 舞台 | 四张 JPG 解码，动态加载 Three r170、Meshopt、Basis WASM、WOFF2、GLB 与 HDR。每个前缀四套舞台均有实绘三角形和 ID01 有效点，WebGL 错误均为 0 |
| 本地舞者 | `/4dgs/` 从验收台进入赛博星轨天文台，用文件选择器载入标定后的真实 v3，读取身高 1.73 m、接地时间 0.08 s |
| 旧格式 | 原有 PLY、SOG、GSEQ v1/v2、Anchor v3 的排序、GPU MLP 与 UI 用例通过。另检验 400 帧 v4 实录的容器头与摘要，使用四个版本的小型样例验证偏移重写 |
| 不在本次证明范围 | 手机实机摄像头、PICO 双眼、追踪、72 FPS、热稳定和视觉舒适度。静态站点可选的诊断 POST 返回 405，页面保持可用 |

证据见 [三前缀静态站点回归](evidence/release/ar-release.json)、[入库前后哈希与逐帧一致性](evidence/release/actor-contract.json)、[v3 标定示例](evidence/release/v3-example.json)。

追加检查采用 `dist/m5-verify/preflight/4dgs` 的 `4dgs-c0ad8fad8673` 包，296 个清单文件，262,023,297 字节。[第二次三前缀回归](evidence/release/preflight.json)同样通过。两次均等待舞台完全展开，并确认没有使用 HDR 回退。测试场景中四套舞台依次为 23、26、26、24 次 Three 绘制，实绘三角形为 54,876、54,412、35,614、51,400。采样值包含程序化效果，不代表 GPU 耗时或 PICO 帧率。

## 新舞者接入

交付演员时，先说明是否使用本机文件选择器。便携 `.gsseq` 可携带标定，在桌面和 PICO 都通过本地文件选择器打开。预装演员则使用现有分段 `.ftc` 内容目录。部署包不附带本地序列文件，也不会发送给服务器。

### 本地 v3 复现

以下命令在仓库根目录运行，使用原有 `dist/I3DV_Anchor_690_v3.gsseq`。示例指定 1.73 m、sRGB、0 EV、音频偏移 0 秒，仅为测试输入，真实数值应由拍摄团队提供。第 2 帧按零起始计数，对应源帧 686。录制方应选择双足接地、重心稳定的时刻，并检查输出的坐标轴和脚底中心。切勿用举手时的最高点推断真实身高。

```powershell
New-Item -ItemType Directory -Force dist/actor-example
python tools/stages/actor_contract.py inspect dist/I3DV_Anchor_690_v3.gsseq
node tools/stages/measure-actor.cjs dist/I3DV_Anchor_690_v3.gsseq --grounding-frame=2 --height=1.73 --transfer=sRGB --exposure-ev=0 --audio-offset=0 --out=dist/actor-example/actor.json
python tools/stages/actor_contract.py embed dist/I3DV_Anchor_690_v3.gsseq --spec dist/actor-example/actor.json --output dist/actor-example/actor.gsseq
python tools/stages/actor_contract.py inspect dist/actor-example/actor.gsseq
```

测量器逐帧调用已有的 Anchor 解码器，取指定帧的估计基准，汇总全部 10 帧参与排序的 Splat 中心包围盒。实测最大 39,171 个 Anchor 和 374,106 个有效 Splat。单槽原始纹理下界 7,316,480 字节，按现有 15% 行余量估计 8,406,016 字节。该数字不含共享 MLP 引擎、排序、舞台、合成器及驱动内存。运行时仍按本机能力选择池大小。

写入器采用新文件，拒绝覆盖。GSEQ 头新增 `actorCalibration`，按头长度收敛重算每帧绝对偏移，不改原始帧负载。内嵌的 `sha256` 覆盖头后全部字节，`digestScope` 为 `payload`。交付时另外保存 `inspect` 输出的**整文件** SHA-256，接收端重新执行并逐字对比，防止标定头也被误改。浏览器仅读取和验证元数据与帧范围，不在 XR 启动阶段重复扫描整部录制。测试对含可选足迹与采样的另一份标定包逐帧比对，10 帧全部相同，所以两份标定包的整文件哈希不同。

### FTC 预装入库

可先在临时目录复现。以下脚本把旧 ID01 当作校验样本，保留它的估计空间基准。槽位预算仅为脚本演示，用于真实发行时需由制作方给出正式测量值。

```powershell
New-Item -ItemType Directory -Force dist/ftc-example
Copy-Item ar/content/catalog.json dist/ftc-example/catalog.json
python tools/stages/actor_contract.py inspect ar/content/id01/model.ftc
$spec = Get-Content ar/content/id01/config.json -Raw -Encoding UTF8 | ConvertFrom-Json
$meta = @{schemaVersion=1; units='m'; up='Y'; transfer='sRGB'; exposureEV=0; fps=25; loop=@(0,10); audioOffset=0; version=1; codec='ftc1-chunk-gzip'; peakAnchors=0; peakSplats=109640; slots=5; slotBytes=33554432}
$spec | Add-Member -NotePropertyName actorContract -NotePropertyValue $meta
$spec | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 dist/ftc-example/actor.json
python tools/stages/actor_contract.py register ar/content/id01/model.ftc --spec dist/ftc-example/actor.json --catalog dist/ftc-example/catalog.json --id example-actor --name "Demo"
```

正式入库用目标舞者的 FTC 文件、标定文件、唯一 ID 和显示名，把 `--catalog` 指向 `ar/content/catalog.json`。导入器校验分段头、时长、峰值、标定和复制前后哈希，保留旧演员和默认 ID，拒绝重复项和已有目录。上面示例仅演示注册，旧演员不复制到临时目录。正式目录已有旧演员，打包再对全部路径与摘要检查。

### 字段约定

- 原始 `sourceRight / sourceUp / sourceFront` 为正交右手单位向量，可用于 Y-down、Z-up 等素材转换。目标坐标系是米制 Y-up。`referenceHeight` 必须为真实正身高，`pivot` 是源坐标脚底基准。`groundingTime` 使用秒，`bounds` 按源 X/Y/Z 各存一对全片最小值和最大值。
- `actorContract` v1 依照示例声明传递函数、曝光、帧率、循环左右端秒数、音轨偏移、版本、编解码器、峰值和槽位。循环区间左闭右开。传递函数、曝光、循环区间和音轨偏移是制作交付声明，现有播放器仍按原有整片时钟运行。需非零音轨偏移或裁切时应在交付母版完成对齐。
- 可选 `footContacts` 按时间严格递增，每条例如 `{"time":0.08,"left":{"position":[0.1,0,0.02],"confidence":0.92}}`，右脚同理，坐标系同 pivot。标注缺失时省略该脚。可选 `sampledGeometry` 为最多 3072 组扁平十元数，按 XYZ、速度 XYZ、透明度、时间中心、时间标准差、门控值排列。渲染优先使用逐帧解码样本，缺失时使用输入样本。
- 未附新契约的 FTC、PLY、I3DV、GSEQ 仍走既有标定逻辑。运行时不会把指定身高覆盖到旧演员。

## 发布复测

```powershell
python tools/test-package-ar.py
node tools/stages/test-actor-contract.cjs
node tools/test-ply-sequence.cjs
node tools/test-anchor-gsseq-v3.cjs
node tools/test-stage-grounding.cjs --unit
python tools/package-ar.py --output dist/m5-verify/4dgs
node tools/test-ar-release.cjs --root=dist/m5-verify/4dgs --out=test-results/release --actor=dist/actor-example/actor.gsseq
```

`--actor` 为可选本地校准包，路径对应上文复现步骤。默认发布使用 `python tools/package-ar.py` 和 `node tools/test-ar-release.cjs`，输出目录为 `dist/4dgs`。测试读取整个包重新核对摘要，只从本机回环静态服务器获取资源。线上部署需提供可信 HTTPS、正确的 JS、WASM、字体与媒体 MIME，并允许同源模块、Blob Worker 和 WebAssembly。保留目录结构，部署完成从 `xr/review.html` 进入。

## 正式交付版本

已完成正式构建 `4dgs-26761708da09`，静态目录为 `dist/4dgs`。发行清单登记 297 个文件共 262,031,788 字节。演出入口位于 `xr/review.html`。正式包再次使用 ID01 和标定后的真实 v3 跑过[三前缀部署](evidence/m5/release.json)。此前两次预检用于开发记录。

- [便携包](../../dist/LUMINA-Stage-Review-4dgs-26761708da09-f38d8a24.zip)为 217,617,040 字节，包括静态目录、启动脚本与说明。运行 `python tools/stages/bundle.py --test` 会逐个核对压缩成员，解压到带中文和空格的新路径，验证桌面播放、返回、字节范围、报告、重复打开和安卓端默认档位。
- [包摘要](evidence/m5/bundle.json)中的 SHA-256 为 `5357aedca3e691a5d63bf384235e892e288296dff5a358b0cc4687c5f817da69`。[启动器检查](evidence/m5/launcher.json)使用真实浏览器。离线包不带用户的私有 v3 文件、Blender、制作工具、测试夹具或外部网络依赖，运行服务需要已有 Python。
- 验收台可直接选演员、初始空间和质量。每个端的 60 个组合可以依次记录和导出。参数复制使用片段白名单，含片名和动作参数。本地音乐与演员不会进入链接。详见[快速启动](QUICK-START.md)。
- 隔离预检的 `dist/m5-verify/preflight` 和 `dist/m5-verify/ftc-example` 仍留在本机。自动审批以 `blocked by policy` 拒绝了清理这两个测试目录的操作。它们不在正式目录或 ZIP 内。

