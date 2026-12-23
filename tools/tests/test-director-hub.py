"""Exercise the real LAN HTTP handler on ephemeral loopback ports."""
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import serve
from director_hub import DirectorHub


class Quiet(serve.Handler):
    def log_message(self, *args):
        pass


class HubTest(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.hub = DirectorHub(lambda: self.now)
        self.ports = []
        for _ in range(2):
            server = serve.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
            server.director_hub = self.hub
            threading.Thread(target=server.serve_forever, args=(.02,), daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            self.ports.append(server.server_port)

    def request(self, path, data=None, status=200, headers=None, listener=0, stream=False):
        conn = HTTPConnection("127.0.0.1", self.ports[listener], timeout=2)
        self.addCleanup(conn.close)
        conn.request("GET" if data is None else "POST", "/api/director/" + path,
                     None if data is None else json.dumps(data), headers or {})
        reply = conn.getresponse()
        self.assertEqual(reply.status, status)
        if stream:
            self.addCleanup(reply.close)
            self.assertEqual(reply.getheader("Content-Type"), "text/event-stream")
            self.assertEqual(reply.getheader("X-Accel-Buffering"), "no")
            return reply
        return json.loads(reply.read())

    def event(self, stream, kind):
        while True:
            fields = {}
            while (line := stream.readline()) != b"\n":
                self.assertTrue(line)
                k, _, v = line.decode().strip().partition(": ")
                fields[k] = v
            if fields.get("event") == kind:
                return fields.get("id"), json.loads(fields["data"])

    def register(self, key, **extra):
        return self.request("devices/register", dict(deviceId=key, **extra))

    def test_registry(self):
        self.assertEqual(self.register("a")["name"], "头显 #1")
        self.assertEqual(self.register("b", name="乙")["name"], "乙")
        self.request("devices/a/rename", {"name": "甲"})
        self.now = 12
        a, b = self.request("devices", listener=1)["devices"]
        self.assertFalse(a["online"])
        self.assertEqual(self.register("a")["name"], "甲")
        self.assertEqual(self.request("command", dict(action="pause", targets="all"))["delivered"], ["a"])
        self.now = 60
        self.assertEqual(len(self.request("devices")["devices"]), 1)
        self.now = 72
        self.assertEqual(self.request("devices")["devices"], [])

    def test_commands(self):
        for key in "ab":
            self.register(key)
        console = self.request("stream", stream=True)
        self.assertEqual(len(self.event(console, "devices")[1]["devices"]), 2)
        stream = self.request("devices/a/commands", stream=True, listener=1)
        first = self.request("command", dict(action="play", targets=["a"]))
        self.assertEqual(first["delivered"], ["a"])
        seq, cmd = self.event(stream, "command")
        self.assertEqual(int(seq), first["cmdId"])
        stream.close()
        both = self.request("command", dict(action="seek", targets="all", payload={"time": 2}))
        self.assertEqual(both["delivered"], ["a", "b"])
        for key in "ab":
            replay = self.request(f"devices/{key}/commands", stream=True,
                                  headers={"Last-Event-ID": seq if key == "a" else "0"})
            self.assertEqual(self.event(replay, "command")[1]["cmdId"], both["cmdId"])
        self.request("devices/a/ack", dict(cmdId=both["cmdId"], ok=True, status="done"))
        ack = self.event(console, "ack")[1]
        self.assertEqual(ack["deviceId"], "a")
        self.assertEqual(self.request("devices")["devices"][0]["lastAck"], ack)

    def test_latest_sample(self):
        self.register("a")
        console = self.request("stream", stream=True)
        self.request("devices/a/telemetry", {"frame": 0})
        self.event(console, "telemetry")
        before = time.monotonic()
        for frame in range(1, 101):
            self.hub.post("devices/a/telemetry", {"frame": frame})
        self.assertEqual(self.event(console, "telemetry")[1]["telemetry"]["frame"], 100)
        self.assertGreater(time.monotonic() - before, .035)
        self.request("devices/a/telemetry", {"clock": {"time": 0, "duration": 30}})
        self.request("devices/a/telemetry", {"delta": True, "clock": {"time": 1}})
        self.assertEqual(self.hub.snapshot()["devices"][0]["telemetry"]["clock"],
                         {"time": 1, "duration": 30})

    def test_limits(self):
        self.register("a")
        url = "devices/a/telemetry"
        self.request(url, {"foo": "x"*16384}, 413)
        self.request(url, {}, 403, {"Origin": "https://evil.test:8443"})
        self.request(url, {}, headers={"Origin": "https://localhost:8443"})
        conn = HTTPConnection("127.0.0.1", self.ports[0])
        self.addCleanup(conn.close)
        conn.request("HEAD", "/ar/content/catalog.json")
        self.assertEqual(conn.getresponse().getheader("X-Director-Hub"), "1")


if __name__ == "__main__":
    unittest.main()
