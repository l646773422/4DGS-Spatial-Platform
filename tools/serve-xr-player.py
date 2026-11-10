"""Loopback-only project host for adb reverse; no COS/dotenv setup required."""
import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import serve

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=18765)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('Use a TCP port between 1 and 65535')
    server = serve.ThreadingHTTPServer(('127.0.0.1', args.port), serve.Handler)
    server.upload_storage = serve.LocalUploadStorage(serve.UPLOAD_ROOT)
    print(f'WebXR loopback: http://localhost:{args.port}/ar/xr/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
