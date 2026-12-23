"""Follow executable entry points and add the dynamic worker, codec and license edges."""
from html import escape
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import posixpath
import re
import subprocess
from urllib.parse import urlsplit

IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']""")
LITERAL = re.compile(r"""(?:new\s+(?:URL|Worker)|fetch)\(\s*['"]([^'"]+)['"]\s*[,)]""")
CSS = re.compile(r"""(?:url\(\s*|@import\s+)['"]?([^'"\s)]+)""")
EXTERNAL = re.compile(r"""(?:new\s+(?:URL|Worker|WebSocket)|fetch|import)\s*\(\s*['"\x60](?:(?:https?|wss?|file):|//)""", re.I)
DYNAMIC = [
    "generated/ftc-core.js", "generated/ftc-worker.js", "generated/PAKO-LICENSE.txt",
    "ply-sequence-worker.js", "anchor-sequence-worker.js", "sequence-format.js",
    "vendor/objects/rapier.js", "vendor/objects/Rapier-LICENSE.txt",
    "xr/objects/stage/intro.json", "xr/premiere/audio/probe.ogg", "xr/premiere/audio/probe.m4a",
    "xr/offline/offline.css", "xr/offline/session.js",
]


class Entry(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key.startswith("on") or tag in ("iframe", "base", "object"):
                raise ValueError(f"Unexpected active HTML: {tag} {key}")
            if key in ("src", "href", "poster") and value:
                if tag == "a" and value in ("./", "../home/"):
                    continue
                self.urls.append(value)


def edge(parent, url):
    parts = urlsplit(url)
    if parts.scheme == "data" and url.startswith(("data:image/", "data:,")):
        return None
    if (parts.scheme or parts.netloc or not url.startswith(("./", "../")) or
            re.search(r"[%\\\x00-\x20]", url)):
        raise ValueError(f"{parent}: expected a local relative resource, got {url!r}")
    result = posixpath.normpath(posixpath.join(posixpath.dirname(parent), parts.path))
    if result.startswith("../") or result.startswith("/"):
        raise ValueError(f"{parent}: resource escapes ar/: {url}")
    return result


def markup(name, text, release, count, classic):
    text = text.replace("<html ", f'<html data-offline="{release}" data-shows="{count}" data-classic="{1 if classic else 0}" ', 1)
    text = text.replace("</head>", '<link rel="stylesheet" href="./offline/offline.css">\n'
                        '<script type="module" src="./offline/session.js"></script>\n</head>')
    if name == "xr/premiere.html":
        text = text.replace("</head>", '<link rel="manifest" href="./offline/manifest.webmanifest">\n</head>', 1)
        text = text.replace('<button id="receipt"', '<button id="offlineSave">导出离线诊断</button>\n  <button id="receipt"')
    else:
        text = re.sub(r'<a class="header-probe".*?</a>', '', text)
        text = re.sub(r'<nav class="asset-links".*?</nav>', '<a id="ordinaryAr" hidden href="../home/">主页</a>', text)
        text = text.replace("</head>", '<link rel="icon" href="data:,"></head>')
    if 'data-offline="' not in text or 'src="./offline/session.js"' not in text:
        raise ValueError(f"Unknown entry template: {name}")
    return text


def home(show, classic, release):
    link = '<a href="../xr/">沉浸式交互示例</a>' if classic else ''
    return f"""<!doctype html>
<html lang="zh-CN" data-offline="{release}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><link rel="stylesheet" href="../xr/offline/offline.css">
<script type="module" src="../xr/offline/session.js"></script>
<title>星穹剧场 · 离线演出</title></head><body class="offline-home"><main>
<small>LUMINA · 离线演出</small><h1>{escape(show['title'])}</h1>
<a href="../xr/premiere.html?profile=v2&amp;all=1&amp;show={show['id']}">进入星穹剧场</a>{link}
<p>演出结束后，可从任务栏返回星穹剧场应用，或点击桌面图标停止服务。</p>
</main></body></html>"""


def manifest_doc(show, count):
    name = "星穹剧场" if count > 1 else f"星穹剧场 · {show['title']}"
    return {
        "name": name,
        "short_name": "星穹剧场",
        "display": "standalone",
        "background_color": "#080e19",
        "theme_color": "#080e19",
        "start_url": f"../premiere.html?profile=v2&all=1&show={show['id']}",
    }


def add_runtime(snapshot, show, stages, classic, release):
    snapshot.generated("/ar/home/index.html", home(show, classic, release).encode())
    snapshot.generated("/ar/xr/offline/manifest.webmanifest", manifest_doc(show, len(snapshot.shows)))
    worker = subprocess.check_output(["node", Path(__file__).with_name("basis-worker.mjs")])
    snapshot.generated("/ar/xr/offline/basis-worker.js", worker)
    entries = {"xr/premiere.html"}
    if classic:
        entries.add("xr/index.html")
    todo = [*entries, *DYNAMIC]
    for stage in stages:
        review = f"xr/review/{stage}.jpg"
        if (Path(__file__).resolve().parents[2] / "ar" / review).is_file():
            todo.append(review)
    for resource in snapshot.json("vendor/three/manifest.json")["files"]:
        snapshot.static("vendor/three/" + resource["path"], resource)
    for name in ("left.glb", "right.glb", "LICENSE.md", "SOURCE.txt"):
        snapshot.static("vendor/hands/" + name)
    seen = set()
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        ext = PurePosixPath(name).suffix
        if name.startswith(("vendor/", "generated/")) or ext not in (".js", ".css", ".html"):
            snapshot.static(name)
            continue
        source = snapshot.read(name).decode("utf-8")
        if ext == ".html":
            source = markup(name, source, release, len(snapshot.shows), classic)
            parser = Entry()
            parser.feed(source)
            urls = parser.urls
        elif ext == ".css":
            urls = CSS.findall(source)
        else:
            if EXTERNAL.search(source):
                raise ValueError(f"{name}: external resource")
            urls = IMPORT.findall(source)
            for url in LITERAL.findall(source):
                if url.startswith(("./", "../")) and not url.endswith("/"):
                    # Content catalogs are rebuilt below. The raw URL is never an asset directory.
                    path = edge(name, url)
                    if path.startswith("content/") or path in ("report", "xr/offline/basis-worker.js"):
                        continue
                    urls.append(url)
        snapshot.generated("/ar/" + name, source.encode())
        for url in urls:
            path = edge(name, url)
            if path is None or path in ("bench/xr-session.js", "xr/offline/manifest.webmanifest"):
                continue
            if path.startswith(("xr/editor/", "bench/", "setup/", "upload/")):
                raise ValueError(f"{name}: non-release dependency {path}")
            todo.append(path)
