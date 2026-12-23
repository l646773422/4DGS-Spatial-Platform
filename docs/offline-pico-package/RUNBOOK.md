# 星穹剧场离线制包与安装

首批测试对象是 PICO Space Pro（Swan B3110，OS 6.3.1，Android 16，arm64-v8a）。交付包只读。头显只用本机回环地址，播放时可以拔线、拔盘，不需要运行制作端服务器。实际佩戴、断网和画质验收步骤见[本轮记录](ACCEPTANCE.md)。

## 准备制作机

在仓库根目录运行命令。准备 Python、支持 ES 模块和 Web Crypto 的 Node.js，以及 Android SDK Platform 34、Build Tools 34.0.0、JDK 17 或 24。制作端验证使用 Python 3.15.2、Node 24.22.1、JDK 17.0.16。`ANDROID_HOME` 指向 SDK。可用 `LUMINA_JAVA_HOME` 明确指定 JDK，否则工具检查用户目录下的 `.jdks` 和 `JAVA_HOME`。无需将 Java、ADB 或 SDK 工具放入全局 PATH。

```powershell
python android/offline-pico/build_host.py
python tools/offline-pico/package.py --help
```

命令行制包直接使用本机 aapt2、javac、D8 和 apksigner。Android Studio 工程在 `android/offline-pico/`。Gradle 8.7 与 AGP 8.5.1 的离线构建需要额外缓存 Maven 依赖和元数据。单独编译的宿主用于检查工具链，完整演出应由下面的命令生成。

## 选择剧目与打包

`--source-root` 指向含 `local-shows` 和 `local-media` 的工作区，缺省为当前仓库。运行时代码、内置资产和蓝图规则来自执行工具的工作树。先在编排台保存剧目并完成本机媒体索引。示例用环境变量 `LUMINA_SOURCE_ROOT` 指向有实拍拉丁舞的工作区。

```powershell
$dest = Join-Path $env:TEMP 'lumina-offline-pico-out'
$source = (Resolve-Path -LiteralPath $env:LUMINA_SOURCE_ROOT).Path
python -X utf8 tools/offline-pico/package.py --show latin-neon-arena --source-root $source --check-only
python -X utf8 tools/offline-pico/package.py --show celestial-pavilion --format auto --target pico-space-pro --application-id org.lumina.offline.celestial --output "$dest/celestial"
python -X utf8 tools/offline-pico/package.py --show latin-neon-arena --source-root $source --format dir --target pico-space-pro --application-id org.lumina.offline.latin --output "$dest/latin"
```

- 每次构建使用仓库之外的新目录，已有交付目录不会被覆盖。默认 `--release` 使用构建时的 Unix 秒数。相同包名的更新沿用签名身份，版本号必须递增。
- 重复 `--show` 可选多剧，`--default` 指定首映，默认取第一项。`--classic` 增加经典交互、雪景和可切换的五座舞台。单演出隐藏换场控件。
- `auto` 预留对齐和签名空间。预计超限、签名后超过 1,792 MiB 或包含多个不同序列时转为伴随包。`apk` 超限拒绝。`dir` 强制伴随分发，单片最大 1 GiB。示例拉丁舞本身可装入单包，此处主动验证跨片。
- `--check-only` 运行蓝图、依赖、逐帧重建与目标预算校验。`warn` 提醒高负载，`block` 或无法完成预检时中止。测试档按 4096 纹理上限、无半精度支持估算，记录为 `pending-device`。这些值只用于判断容量，不会改写素材、降低分辨率或调整渲染档位。

首次测试构建在用户主目录的 `.lumina-offline-pico/keys/` 生成本机测试身份。APK 使用 PKCS12 中的 `lumina` 别名，清单使用独立的 P-256 内容密钥。`local.pass` 与私钥同机，应限制目录权限。生产签名需另行配置受控的仓库外 `LUMINA_SIGNING_DIR`，内含 `apk.p12` 和 `content.pem`。用受保护的进程环境传入 `LUMINA_STORE_PASS`，不把口令写入命令、仓库或交付目录。保存签名身份备份，在可信制作端另行保存收据和证书指纹。

## 验包与安装

```powershell
python -X utf8 tools/offline-pico/package.py --verify "$dest/celestial"
python -X utf8 tools/offline-pico/package.py --verify "$dest/latin"
$adb = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
& $adb devices -l
$serial = $env:PICO_SERIAL
& $adb -s $serial install -r "$dest/celestial/Show.apk"
.\tools\offline-pico\deploy.ps1 -Serial $serial -Bundle "$dest/latin"
```

先把 `PICO_SERIAL` 设为 `devices -l` 显示的目标设备。核对收据中的 APK、清单和证书摘要。验包器逐项检查包名、版本、v3 签名、内容签名、物理偏移、STORED、分片与完整逻辑文件摘要。可信证书指纹需从制作方取得，随包收据只方便核对内容。

**单包安装** 只需安装 `Show.apk`。从桌面点带剧名的星穹剧场，首次启动核对文件。点「启动剧场」，在 PICO Browser 门厅点「步入星穹剧场」，按系统提示允许手势和空间追踪。互动开场还需点「开演」或做响指动作。

**U 盘导入** 将 `Show.apk`、`offline-manifest.json`、`offline-manifest.sig` 和全部 `media-*.bin` 放在一个普通子目录中。安装 APK 后点「导入演出目录」，选择子目录。若固件不提供树选择器，可改选清单、签名和全部分片。按提示核对空间，显示离线就绪后才拔盘。取消或拔盘后重选原目录，已验证的片可复用。错误签名、缺片、错误长度或校验失败不会激活新内容。

**布展电脑部署** 安装脚本核对 B3110、ABI、空间、版本和已安装 APK 摘要。脚本会先打开宿主，由应用创建专属的 `files/import/<release>/` 子目录。脚本检查目录归属后传输分片，逐片复核摘要，最后写入清单。Swan 会阻止应用读取 shell 创建的版本目录，切勿预建子目录或改权限。若目录归属异常或设备不允许写入，请走 U 盘或系统文件选择器。

传送完成后在头显点击「导入电脑已传送的演出」。暂存文件和应用私有副本各占一份空间。主机脚本不会卸载已有应用、覆盖未知文件、修改网络、授予权限或设置端口转发。

停演时在通知栏或宿主点「停止演出」。浏览器标签页由使用者关闭。演出期间运行快照只读，更新前先停止服务。已安装版本只接受与 APK 一致的签名清单。需回退内容时，用原签名和更高版本号重发已验证的内容。网页可导出脱敏诊断，宿主可另存本机校验、服务和传输统计。

## 复测

原站序列回归直接读取本工作区已忽略的 `dist/latin_250_259.gsseq` 和 `dist/I3DV_Anchor_690_v3.gsseq`。本轮使用主工作区 `dist/` 中同名且 SHA-256 一致的测试夹具。这两个文件不进入站点或交付包。

```powershell
python -X utf8 -m unittest discover -s tools/tests/offline-pico -v
$env:PLAYWRIGHT_MODULE = (Resolve-Path "$source/dist/object-deps/playwright/package").Path
$env:CHROME_EXECUTABLE = Join-Path $env:ProgramFiles 'Google/Chrome/Application/chrome.exe'
python -X utf8 tools/tests/offline-pico/replay.py "$dest/celestial" --full
python -X utf8 tools/tests/offline-pico/replay.py "$dest/latin" --source-root $source --full
```

回放先验包，再用最终 APK 的 ZIP 物理偏移和外置分片挂载生产 JVM 响应器。逐条检查 HEAD、目录和媒体交界，启动全新 Chrome 配置，拒绝回环会话之外的请求。`--full` 按正常播放时钟验收。短场等到谢幕，连续剧目检查跨越编排长度后仍能正常循环。省略它可快速抽查开场、苏醒和尾段。

仅在专用测试设备且已停止演出时使用下面的探针。它需要制作端同一签名身份和设备上完全一致的测试 APK。临时安装单独的 `android:testOnly` 测试组件，结束后移除该组件。只读取本应用的已签名演出。`--idle` 会额外等待实际的 10 分钟超时。`--activate` 才会导入同版本的电脑暂存文件。附加 `--clear-staging` 会在本次成功新导入之后，逐个校验并清除匹配的电脑暂存副本，再从私有存储启动。U 盘与制作机文件保持原样。

```powershell
python -X utf8 tools/tests/offline-pico/probe.py --serial $serial --bundle "$dest/celestial" --idle
python -X utf8 tools/tests/offline-pico/probe.py --serial $serial --bundle "$dest/latin" --activate
```

如果已在头显上导入，复测时省略 `--activate`。脚本会比对实际版本、活动状态、浏览器解析、前台服务自检、旧会话失效、停止状态和分片交界摘要。另行查看 `webViewChecks` 及 `secure_xr_ar_vr_webgl2_maxTexture_float16_preflight`。能力探测结果为 `false`、`error` 或 `inconclusive` 的项目须单独排查。探针不申请沉浸会话，不播放声音。
