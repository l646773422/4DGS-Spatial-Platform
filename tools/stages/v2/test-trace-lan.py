"""Exercise the Wi-Fi handler on loopback, without certificates or a headset."""
from http.client import HTTPConnection
import io
import json
import logging
from pathlib import Path
import sys
from threading import Thread

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from premiere_lan import HOME, LocalServer, TheatreHandler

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
        query = 'xrQuality=light&trace=lan'
        for url, destination in [('/', HOME), ('/?' + query, '/ar/xr/premiere.html?profile=v2&' + query)]:
            client = HTTPConnection(*server.server_address, timeout=2)
            client.request('GET', url)
            response = client.getresponse()
            assert response.status == 302 and response.getheader('Location') == destination
            client.close()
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
        assert submit([dict(sample, event='eye-output', task='dance', leftLit=220, rightLit=239,
                            leftAlpha=255, rightAlpha=256)]) == 204
    finally:
        server.shutdown()
        worker.join()
print('PASS: default off, exact route, origin, type, size, shape and timing receipt')
