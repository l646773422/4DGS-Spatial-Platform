"""LAN-only, in-memory command and telemetry relay shared by both listeners."""
from collections import deque
import json
import re
import select
import socket
import threading
import time
from urllib.parse import parse_qs, urlsplit


DEVICE_ID = re.compile(r"[A-Za-z0-9_-]{1,80}")
ROUTE = re.compile(r"/(?:ar/|4dgs/)?api/director/(.*)")
INTERVAL = .05
DISCOVERY_MAGIC = b"LUMINA-DIRECTOR-DISCOVER-V1"
DISCOVERY_PORT = 18765


class DiscoveryBeacon:
    """Responds to LAN UDP probes so offline PICO hosts find the Director Hub automatically."""

    def __init__(self, http_port, bind_host="0.0.0.0", udp_port=DISCOVERY_PORT, name=None):
        self.http_port = int(http_port)
        self.name = (name or socket.gethostname() or "LUMINA Director")[:48]
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind((bind_host or "0.0.0.0", int(udp_port)))
        self.sock.settimeout(0.5)
        self.udp_port = self.sock.getsockname()[1]
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="director-discovery", daemon=True)
        self._thread.start()

    def _loop(self):
        payload = json.dumps({
            "service": "lumina-director",
            "version": 1,
            "port": self.http_port,
            "name": self.name,
        }, separators=(",", ":")).encode("utf-8")
        while not self._stop.is_set():
            try:
                data, addr = self.sock.recvfrom(256)
            except socket.timeout:
                continue
            except OSError:
                break
            if data.startswith(DISCOVERY_MAGIC):
                try:
                    self.sock.sendto(payload, addr)
                except OSError:
                    pass

    def close(self):
        self._stop.set()
        try:
            self.sock.close()
        except OSError:
            pass
        self._thread.join(timeout=1.5)


def start_discovery_beacon(http_port, bind_host="0.0.0.0", udp_port=DISCOVERY_PORT, name=None):
    try:
        return DiscoveryBeacon(http_port, bind_host=bind_host, udp_port=udp_port, name=name)
    except OSError:
        return None


def valid_id(value):
    return isinstance(value, str) and DEVICE_ID.fullmatch(value)


def allowed(handler):
    origins = handler.headers.get_all("Origin", [])
    if not origins:
        return True
    if len(origins) != 1:
        return False
    try:
        origin = urlsplit(origins[0])
        host = urlsplit("//" + handler.headers["Host"]).hostname
        return (origin.scheme in ("http", "https") and not origin.username
                and not (origin.path or origin.query or origin.fragment)
                and origin.port in (handler.server.server_port, 8765, 8443)
                and (origin.hostname == host or
                     {origin.hostname, host} <= {"127.0.0.1", "localhost"}))
    except ValueError:
        return False


class DirectorHub:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.changed = threading.Condition()
        self.devices = {}
        self.seen = {}
        self.commands = {}
        self.acks = deque(maxlen=256)
        self.seq = self.revision = self.number = self.receipt = 0

    def _expire(self):
        now = self.clock()
        for key, stamp in list(self.seen.items()):
            age = now - stamp
            if age >= 60:
                del self.devices[key], self.seen[key], self.commands[key]
                self.revision += 1
            elif age >= 12 and self.devices[key]["online"]:
                self.devices[key]["online"] = False
                self.revision += 1

    def _touch(self, key):
        device = self.devices[key]
        if not device.get("online"):
            self.revision += 1
        device.update(online=True, lastSeenMs=int(time.time() * 1000))
        self.seen[key] = self.clock()

    def snapshot(self):
        with self.changed:
            self._expire()
            return {"devices": [d.copy() for d in self.devices.values()]}

    def post(self, path, data):
        with self.changed:
            self._expire()
            result = self._update(path, data)
            self.changed.notify_all()
            return result

    def _update(self, path, data):
        if path == "devices/register":
            key = data.get("deviceId")
            if not valid_id(key) or not isinstance(data.get("name", ""), str):
                raise ValueError("Invalid device")
            if key not in self.devices:
                self.number += 1
                self.devices[key] = dict(deviceId=key, name=f"头显 #{self.number}",
                                         telemetry=None, lastAck=None, localCasts=[], availableShows=None)
                self.commands[key] = deque(maxlen=128)
            device = self.devices[key]
            name = data.get("name", "").strip()
            if name:
                device["name"] = name[:48]
            for field in ("userAgent", "capabilities", "localCasts"):
                if field in data:
                    device[field] = data[field]
            if isinstance(data.get("availableShows"), list):
                device["availableShows"] = [
                    {k: str(row[k])[:80] for k in ("id", "title", "stageId") if k in row}
                    for row in data["availableShows"][:64]
                    if isinstance(row, dict) and isinstance(row.get("id"), str)
                ]
            self._touch(key)
            self.revision += 1
            return dict(deviceId=key, name=device["name"], serverTime=device["lastSeenMs"],
                        cursor=self.seq)
        if path == "command":
            targets = data.get("targets")
            action, payload = data.get("action"), data.get("payload", {})
            if targets == "all":
                targets = list(self.devices)
            if (not isinstance(targets, list) or not all(map(valid_id, targets))
                    or not isinstance(action, str) or not action or not isinstance(payload, dict)):
                raise ValueError("Invalid command")
            self.seq += 1
            cmd = dict(cmdId=self.seq, seq=self.seq, action=action, payload=payload)
            delivered = [k for k in dict.fromkeys(targets) if self.devices.get(k, {}).get("online")]
            for key in delivered:
                self.commands[key].append(cmd)
            return dict(cmdId=self.seq, delivered=delivered)

        route = re.fullmatch(r"devices/([^/]+)/(telemetry|ack|rename)", path)
        if not route:
            raise KeyError(path)
        key, op = route.groups()
        device = self.devices[key]
        if op == "rename":
            if not isinstance(data.get("name"), str) or not data["name"].strip():
                raise ValueError("Missing name")
            device["name"] = data["name"].strip()[:48]
            self.revision += 1
            return {"name": device["name"]}
        if op == "ack":
            if not isinstance(data.get("cmdId"), int) or not isinstance(data.get("ok"), bool):
                raise ValueError("Invalid receipt")
            device["lastAck"] = dict(data, deviceId=key)
            self.receipt += 1
            self.acks.append((self.receipt, device["lastAck"]))
        else:
            # A headset sends a complete keyframe periodically and small pose/clock
            # deltas in between. Replace objects so pending readers see stable data.
            if data.pop("delta", False) and device["telemetry"]:
                previous = device["telemetry"]
                if isinstance(previous.get("clock"), dict) and isinstance(data.get("clock"), dict):
                    data["clock"] = {**previous["clock"], **data["clock"]}
                data = {**previous, **data}
            device["telemetry"] = data
            if "localCasts" in data and data["localCasts"] != device["localCasts"]:
                device["localCasts"] = data["localCasts"]
                self.revision += 1
        self._touch(key)
        return {"ok": True}

    def _stream(self, handler, key=None):
        # Independent reader cursors. Never hold the registry lock during socket I/O.
        query = parse_qs(urlsplit(handler.path).query)
        cursor = int(handler.headers.get("Last-Event-ID", query.get("since", ["0"])[0]))
        with self.changed:
            queue = self.commands[key] if key else None
            receipt = self.receipt
        handler.close_connection = True
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream")
        handler.send_header("Cache-Control", "no-cache")
        handler.send_header("X-Accel-Buffering", "no")
        handler.send_header("Connection", "close")
        handler.end_headers()
        handler.connection.settimeout(5)
        revision, name, sent = -1, None, {}
        ping = time.monotonic() + 15
        while True:
            events = []
            with self.changed:
                self._expire()
                now = time.monotonic()
                deadline = min(now + .5, ping)
                if key:
                    if self.commands.get(key) is not queue:
                        return
                    current = self.devices[key]["name"]
                    if current != name:
                        name = current
                        events.append(("device", {"name": name}, None))
                    for cmd in queue:
                        if cmd["seq"] > cursor:
                            cursor = cmd["seq"]
                            events.append(("command", cmd, cursor))
                else:
                    if revision != self.revision:
                        events.append(("devices", self.snapshot(), None))
                        revision = self.revision
                        sent = {k: v for k, v in sent.items() if k in self.devices}
                    for number, ack in self.acks:
                        if number > receipt:
                            events.append(("ack", ack, None))
                            receipt = number
                    for k, device in self.devices.items():
                        data = device["telemetry"]
                        previous, due = sent.get(k, (None, 0))
                        if data is previous:
                            continue
                        if now < due:
                            deadline = min(deadline, due)
                            continue
                        sent[k] = (data, now + INTERVAL)
                        events.append(("telemetry", dict(deviceId=k, telemetry=data,
                                       lastSeenMs=device["lastSeenMs"]), None))
                if not events and now < ping:
                    self.changed.wait(deadline - now)
            if select.select([handler.connection], [], [], 0)[0]:
                # A client FIN (or pipelined input) ends this one-way connection.
                return
            if events:
                for kind, data, seq in events:
                    prefix = f"id: {seq}\n" if seq is not None else ""
                    encoded = json.dumps(data, separators=(",", ":"))
                    handler.wfile.write(f"{prefix}event: {kind}\ndata: {encoded}\n\n".encode())
            elif time.monotonic() >= ping:
                handler.wfile.write(b": ping\n\n")
            else:
                continue
            ping = time.monotonic() + 15

    def handle(self, handler, path):
        match = ROUTE.fullmatch(path)
        if not match:
            return False
        route = match[1]
        head = handler.command == "HEAD"
        try:
            if handler.command == "POST":
                if not allowed(handler):
                    handler.send_json(403, {"error": "Invalid origin"})
                    return True
                size = int(handler.headers.get("Content-Length", "0"))
                if not 0 < size <= 16384 or handler.headers.get("Transfer-Encoding"):
                    handler.send_json(413, {"error": "Body must be 1–16384 bytes"})
                    return True
                data = json.loads(handler.rfile.read(size))
                if not isinstance(data, dict):
                    raise ValueError()
                json.dumps(data, allow_nan=False)
                handler.send_json(200, self.post(route, data))
            elif route == "ping":
                handler.send_json(200, {"ok": True, "service": "lumina-director", "version": 1}, head)
            elif route == "devices":
                handler.send_json(200, self.snapshot(), head)
            elif not head and route == "stream":
                self._stream(handler)
            elif not head and (m := re.fullmatch(r"devices/([^/]+)/commands", route)):
                self._stream(handler, m[1])
            else:
                raise KeyError(route)
        except KeyError:
            handler.send_json(404, {"error": "Unknown device or route"}, head)
        except (ValueError, RecursionError):
            handler.send_json(400, {"error": "Invalid director request"}, head)
        except OSError:
            handler.close_connection = True
        return True
