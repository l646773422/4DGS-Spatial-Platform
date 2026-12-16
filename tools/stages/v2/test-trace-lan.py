"""Exercise the Wi-Fi handler on loopback, without certificates or a headset."""
from http.client import HTTPConnection
import io
import json
import logging
from pathlib import Path
import sys
from threading import Thread

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from premiere_lan import LocalServer, TheatreHandler

with LocalServer(('127.0.0.1', 0), TheatreHandler) as server:
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    origin = f'https://127.0.0.1:{server.server_port}'
    sample = dict(run=1, at=1, seq=1, ms=0, event='click', mode='immersive-vr')

    def submit(body, target='/_premiere_trace', source=origin, content='application/json'):
        client = HTTPConnection(*server.server_address, timeout=2)
        try:
            client.request('POST', target, body=json.dumps(body),
                           headers={'Origin': source, 'Content-Type': content})
            response = client.getresponse()
            response.read()
            return response.status
        finally:
            client.close()

    try:
        assert submit([sample]) == 405
        capture = io.StringIO()
        server.trace_log = logging.Logger('test')
        server.trace_log.addHandler(logging.StreamHandler(capture))
        assert submit([sample], target='/report') == 405
        assert submit([sample], source='https://other.invalid') == 403
        assert submit([sample], content='text/plain') == 403
        assert submit([sample, dict(sample, viewerMatrix=[1, 2, 3])]) == 400
        assert submit([dict(sample, stage='https://example.org/')]) == 400
        assert submit([sample]*65) == 400
        assert submit([sample]*500) == 400
        assert not capture.getvalue()
        assert submit([sample]) == 204
        assert json.loads(capture.getvalue()) == sample
    finally:
        server.shutdown()
        worker.join()
print('PASS: default off, exact route, origin, type, size, shape and timing receipt')
