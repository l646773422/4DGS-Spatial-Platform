"""Isolated editor and read-only theatre for browser checks. No real library writes."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tools/stages")]
from premiere_lan import TheatreHandler
from review import LocalServer, sources
import serve
from show_store import ShowStore


class QuietEditor(serve.Handler):
    def log_message(self, *args):
        pass


def start(stack, handler, store, root):
    # Windows can allocate ephemeral ports that Chromium disallows.
    for attempt in range(32):
        try:
            server = stack.enter_context(LocalServer(("127.0.0.1", 20000 + secrets.randbelow(20000)), handler))
            break
        except OSError:
            if attempt == 31:
                raise
    if handler is TheatreHandler:
        server.files, server.version = sources(ROOT / "ar")
    server.shows = store
    if store and handler is QuietEditor and os.getenv("DIRECTOR_HUB_TEST") == "1":
        server.director_hub = serve.DirectorHub()
    server.upload_storage = serve.LocalUploadStorage(root / "uploads")
    worker = threading.Thread(target=server.serve_forever, args=(.05,), daemon=True)
    worker.start()
    stack.callback(worker.join)
    stack.callback(server.shutdown)
    return f"http://127.0.0.1:{server.server_port}"


with ExitStack() as stack:
    root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="show-browser-"))).resolve()
    token = secrets.token_hex(16)
    pc = ShowStore(root, ar_root=ROOT / "ar", edit_token=token)
    wifi = ShowStore(root, ar_root=ROOT / "ar")
    print(json.dumps(dict(origin=start(stack, QuietEditor, pc, root),
                          wifi=start(stack, TheatreHandler, wifi, root),
                          static=start(stack, QuietEditor, None, root),
                          token=token, library=str(root))), flush=True)
    sys.stdin.readline()
