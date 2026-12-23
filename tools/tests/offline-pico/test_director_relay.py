"""Verify LAN UDP auto-discovery, strict RFC1918 guard, and JVM LoopbackServer DirectorRelay."""
import hashlib
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
import director_hub
import serve as lan_serve
from mount import serve


class DirectorRelayTest(unittest.TestCase):
    def _fixture_rows(self, root):
        small = b'{"schemaVersion":1,"defaultContent":"id01","items":[]}'
        (root / "cat").write_bytes(small)
        etag = hashlib.sha256(small).hexdigest()
        return [
            ("blob", "cat", "cat", 0, len(small)),
            ("file", "/ar/content/catalog.json", len(small), "application/json", etag, "cat", 0, len(small), 0),
        ]

    def _req(self, base, method, path, body=None, headers=None):
        u = urllib.parse.urlsplit(base)
        conn = http.client.HTTPConnection(u.hostname, u.port, timeout=6)
        try:
            hdrs = dict(headers or {})
            payload = None
            if body is not None:
                payload = json.dumps(body).encode("utf-8")
                hdrs["Content-Type"] = "application/json"
            conn.request(method, u.path + path, body=payload, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, dict(resp.getheaders()), raw
        finally:
            conn.close()

    def test_pure_offline_and_security_guards(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with serve(root, self._fixture_rows(root), discovery_port=19765) as base:
                status, headers, _ = self._req(base, "HEAD", "/ar/content/catalog.json")
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("X-Show-Store"), "1")
                self.assertEqual(headers.get("X-Director-Hub"), "1")

                status, _, raw = self._req(base, "GET", "/api/director/status")
                self.assertEqual(status, 200)
                info = json.loads(raw)
                self.assertTrue(info["relay"])
                self.assertFalse(info["available"])
                self.assertIsNone(info["target"])

                # Non-director POST stays rejected with 405.
                status, _, _ = self._req(base, "POST", "/ar/content/catalog.json", {"x": 1})
                self.assertEqual(status, 405)

                # Reject public internet IPs, HTTPS, hostnames, paths, and credentials.
                for bad in ("http://8.8.8.8:8765", "https://192.168.0.100:8443", "http://example.com:8765",
                            "http://192.168.0.100:8765/api", "http://user@192.168.0.100:8765"):
                    status, _, _ = self._req(base, "POST", "/api/director/config",
                                             {"action": "connect", "target": bad})
                    self.assertEqual(status, 400, f"Expected 400 for {bad}")

                # Cross-origin POST is rejected.
                status, _, _ = self._req(base, "POST", "/api/director/config",
                                         {"action": "disconnect"},
                                         headers={"Origin": "http://evil.example"})
                self.assertEqual(status, 403)

    def test_udp_discovery_sse_relay_and_disconnect(self):
        hub_server = ThreadingHTTPServer(("127.0.0.1", 0), lan_serve.Handler)
        hub_server.director_hub = director_hub.DirectorHub()
        t = threading.Thread(target=hub_server.serve_forever, daemon=True)
        t.start()
        beacon = director_hub.start_discovery_beacon(hub_server.server_port, "127.0.0.1", udp_port=0, name="TestPC")
        self.assertIsNotNone(beacon)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                with serve(root, self._fixture_rows(root), discovery_port=beacon.udp_port) as base:
                    # Auto-discovery finds the local DirectorHub without manual IP config.
                    status, _, raw = self._req(base, "GET", "/api/director/status")
                    self.assertEqual(status, 200)
                    info = json.loads(raw)
                    expected = f"http://127.0.0.1:{hub_server.server_port}"
                    self.assertTrue(info["available"], info)
                    self.assertEqual(info["target"], expected)
                    self.assertTrue(any(d["url"] == expected for d in info["discovered"]))

                    # Register offline headset via loopback relay.
                    reg = {
                        "deviceId": "pico-offline-1",
                        "name": "PICO 离线一号",
                        "capabilities": {"xr": True, "offline": True},
                        "availableShows": [{"id": "snow-sunrise-16k", "title": "雪原实景", "stageId": "snow-sunrise-16k"}],
                        "localCasts": [],
                    }
                    status, _, raw = self._req(base, "POST", "/api/director/devices/register", reg)
                    self.assertEqual(status, 200)
                    reg_reply = json.loads(raw)
                    self.assertEqual(reg_reply["name"], "PICO 离线一号")

                    snap = hub_server.director_hub.snapshot()
                    self.assertEqual(len(snap["devices"]), 1)
                    self.assertTrue(snap["devices"][0]["capabilities"]["offline"])
                    self.assertEqual(snap["devices"][0]["availableShows"][0]["id"], "snow-sunrise-16k")

                    # Open SSE stream via loopback relay and receive a command pushed from PC hub.
                    u = urllib.parse.urlsplit(base)
                    sse = http.client.HTTPConnection(u.hostname, u.port, timeout=6)
                    received = []
                    ready = threading.Event()

                    def reader():
                        sse.request("GET", u.path + "/api/director/devices/pico-offline-1/commands?since=0")
                        resp = sse.getresponse()
                        self.assertEqual(resp.status, 200)
                        ready.set()
                        kind = None
                        while True:
                            line = resp.fp.readline()
                            if not line:
                                break
                            text = line.decode("utf-8", "replace").strip()
                            if text.startswith("event:"):
                                kind = text[6:].strip()
                            elif text.startswith("data:") and kind == "command":
                                received.append(json.loads(text[5:].strip()))
                                break

                    rt = threading.Thread(target=reader, daemon=True)
                    rt.start()
                    self.assertTrue(ready.wait(3), "SSE stream did not open")
                    time.sleep(0.05)

                    cmd_res = hub_server.director_hub.post("command", {
                        "targets": ["pico-offline-1"],
                        "action": "startShow",
                        "payload": {},
                    })
                    self.assertEqual(cmd_res["delivered"], ["pico-offline-1"])
                    rt.join(3)
                    sse.close()
                    self.assertEqual(len(received), 1)
                    self.assertEqual(received[0]["action"], "startShow")

                    # Send ack back via relay.
                    status, _, _ = self._req(base, "POST", "/api/director/devices/pico-offline-1/ack",
                                             {"cmdId": cmd_res["cmdId"], "ok": True, "status": "done", "message": "已执行"})
                    self.assertEqual(status, 200)
                    self.assertTrue(hub_server.director_hub.snapshot()["devices"][0]["lastAck"]["ok"])

                    # Disconnect into pure manual mode -> available=False, telemetry returns 503.
                    status, _, raw = self._req(base, "POST", "/api/director/config", {"action": "disconnect"})
                    self.assertEqual(status, 200)
                    st = json.loads(raw)
                    self.assertFalse(st["available"])
                    self.assertTrue(st["manualOnly"])

                    status, _, _ = self._req(base, "POST", "/api/director/devices/pico-offline-1/telemetry",
                                             {"phase": "foyer", "fps": 0})
                    self.assertEqual(status, 503)

                    # Manual reconnect with host:port string restores relay.
                    status, _, raw = self._req(base, "POST", "/api/director/config",
                                             {"action": "connect", "target": f"127.0.0.1:{hub_server.server_port}"})
                    self.assertEqual(status, 200)
                    st = json.loads(raw)
                    self.assertTrue(st["available"])
                    self.assertFalse(st["manualOnly"])
                    self.assertEqual(st["target"], expected)
        finally:
            beacon.close()
            hub_server.shutdown()
            hub_server.server_close()


if __name__ == "__main__":
    unittest.main()
