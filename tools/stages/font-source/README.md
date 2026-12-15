# LuminaSC 字体子集

原始字库采用 Google Fonts 分发的 [Noto Serif SC 2.003](https://github.com/google/fonts/tree/8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/notoserifsc)。此目录中的 `NotoSerifSC[wght].ttf` 与 `OFL.txt` 均保留上游内容。字库内嵌的版权声明为 © 2017–2024 Adobe。原始字体与项目修改版一同保留 [SIL Open Font License 1.1](OFL.txt)。

脚本核对源文件的 SHA-256 后，从原始可变字体选取字形、固定字重 600、去掉提示指令、将子集命名为 LuminaSC 并导出 WOFF2。部署目录只需要 `_shared/lumina-sc.woff2` 和 `_shared/OFL.txt`。二者都列在舞台目录摘要中。

在仓库根目录运行以下命令。重建和检查均不访问网络，首次安装构建工具需要本地包或网络。

```powershell
python -m pip install fonttools==4.62.1 brotli==1.2.0
python tools/stages/font-subset.py
python tools/stages/font-subset.py --check
```

为新文案固定额外字形时，可向重建和校验命令都传递 `--text 新文案.txt`。文案使用 UTF-8。运行时对额外文字按浏览器系统字体覆盖情况回退。PICO 上部署新增汉字前建议将正式文案加入生成脚本的 `TEXT` 字符串，以便离线稳定复现。
