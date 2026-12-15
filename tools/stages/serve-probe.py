"""Loopback only. Expose one v3 fixture, never the full dist/ directory."""
import argparse
import random
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, default=18768)
args = parser.parse_args()
for name in ('probe.html', 'probe.js', 'canary.js', 'checks.js'):
    serve.FILES['/' + name] = ('tools/stages/' + name, serve.STATIC_TYPES[Path(name).suffix])
serve.FILES['/actor.gsseq'] = ('dist/I3DV_Anchor_690_v3.gsseq', 'application/octet-stream')
# Some Windows dynamic ranges include 5060/5061. Chromium rejects them
# before making a request. Bind directly, without a probe-then-rebind race.
for attempt in range(24):
    try:
        port = args.port or random.randrange(20000, 40000)
        server = serve.ThreadingHTTPServer(('127.0.0.1', port), serve.Handler)
        break
    except OSError:
        if args.port or attempt == 23:
            raise
print(server.server_port, flush=True)
server.serve_forever()
