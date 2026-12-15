"""Build LuminaSC 600 locally from the pinned OFL source. No network dependency.
Install: python -m pip install fonttools==4.62.1 brotli==1.2.0
Rebuild: python tools/stages/font-subset.py [--text optional-utf8-file]
Verify:  python tools/stages/font-subset.py --check
"""
import argparse
import hashlib
import io
import json
import string
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

BASE = Path(__file__).resolve().parent
STAGES = BASE.parents[1] / "ar/content/stages"
SOURCE = BASE / "font-source"
TTF = "NotoSerifSC[wght].ttf"
OFL = "OFL.txt"
WEB = "_shared/lumina-sc.woff2"
LICENSE = "_shared/OFL.txt"
ORIGIN = "https://github.com/google/fonts/tree/8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/notoserifsc"
SOURCE_HASH = "050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9"
LICENSE_HASH = "5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6"
TEXT = """
星穹幻境 星耀之书 时空档案 全息舞台 序章 星穹棱镜竞技场 棱镜星门
天宫镜水·流金浮台 深渊极光圣殿 赛博星轨天文台 灯光排练场 环形排练厅
舞者 表演者 演员 高斯点 帧率 万 每秒帧 伸手轻触卡片 翻页 轻触继续
已就绪 片段 预演 实时 人物 测试 第壹贰叁肆五六七八九十章 开场 默认 序幕
本地 舞蹈 蒙古舞 孟古 手势 捏合 进入演出 加载中 尚无数据 查看 当前 章节
零一二三四百千万亿 全景 观众 选择 剧目 曲名 内容 开始 体验 退出 结束
跳过 详情 演示 响指 确认 下一幕 伸出右手 暂停 重播 自动 混合 交互 触碰
时空虫洞 极速穿行 全息圣物 水晶 图腾 物化 入场 即刻 直达 速览 完整
起舞 星空 璀璨 月下 星辰 幻梦 绽放 光之律动 星际旅程 星河之境 舞动 星光
跳过 重播 解冻 定格 继续 响指 菜单 掌上 归台 换台 星海之约 题名 星轨 亮台
，。！？：；（）【】《》、·—–…「」『』‘’“”％×／＋＊＃｜＠　°
"""


def sha(b):
    return hashlib.sha256(b).hexdigest()


def build(extra):
    raw = (SOURCE / TTF).read_bytes()
    license_data = (SOURCE / OFL).read_bytes().replace(b"\r\n", b"\n")
    if sha(raw) != SOURCE_HASH or sha(license_data) != LICENSE_HASH:
        raise ValueError("Unexpected font source or license digest. See " + ORIGIN)
    font = TTFont(io.BytesIO(raw), recalcTimestamp=False)
    chars = set(TEXT + string.printable + extra) - set("\t\r\n\v\f")
    missing = sorted(c for c in chars if ord(c) not in font.getBestCmap())
    if missing:
        raise ValueError("Glyphs unavailable: " + "".join(missing))
    options = subset.Options()
    options.name_IDs = list(range(15)) + [16, 17]
    options.name_languages = [0x409]
    options.hinting = False
    sub = subset.Subsetter(options)
    sub.populate(unicodes=sorted(map(ord, chars)))
    sub.subset(font)
    instantiateVariableFont(font, {"wght": 600}, inplace=True)
    names = {1: "LuminaSC", 2: "SemiBold", 3: "LuminaSC 600 subset of Noto Serif SC 2.003",
             4: "LuminaSC SemiBold", 6: "LuminaSC-SemiBold", 16: "LuminaSC", 17: "SemiBold"}
    for key, value in names.items():
        font["name"].removeNames(nameID=key)
        font["name"].setName(value, key, 3, 1, 0x409)
    font.flavor = "woff2"
    output = io.BytesIO()
    font.save(output)
    packed = TTFont(io.BytesIO(output.getvalue()))
    if not set(map(ord, chars)).issubset(packed.getBestCmap()) or packed["OS/2"].usWeightClass != 600:
        raise ValueError("Incomplete font subset")
    print(len(chars), "characters")
    return {WEB: output.getvalue(), LICENSE: license_data}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--text", type=Path, help="Additional characters or a production script in UTF-8")
    cli.add_argument("--check", action="store_true")
    args = cli.parse_args()
    files = build(args.text.read_text(encoding="utf-8-sig") if args.text else "")
    catalog_path = STAGES / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    existing = {record["path"]: record for record in catalog["files"]}
    for name, data in files.items():
        record = dict(path=name, bytes=len(data), sha256=sha(data), license=LICENSE)
        path = STAGES / name
        if args.check:
            if existing.get(name) != record or path.read_bytes() != data:
                raise ValueError("Subset or manifest drift: " + name)
        else:
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
            existing[name] = record
        print(name, len(data), record["sha256"])
    if not args.check:
        catalog["files"] = list(existing.values())
        catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
                                encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
