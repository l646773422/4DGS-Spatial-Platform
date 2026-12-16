"""Exercise real upload HTTP, validation, sharing, deduplication and persistence."""
import gzip
import hashlib
from http.client import HTTPConnection
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve
from ftc_uploads import CHANNELS, MAX_UPLOAD_BYTES


def encode_header(header):
    data = json.dumps(header).encode()
    data += b" " * (-len(data) % 4)
    return b"FTC1" + struct.pack("<I", len(data)) + data


def fixture():
    count, blocks, payload = 64, [], b""
    for name, channels in CHANNELS.items():
        if name == "quats":
            raw = b"\x00" * count * 4
            block = {"name": name, "kind": "quat", "channels": 4, "codeBits": 10}
        else:
            low, high = (-1, 1) if name == "means" else (1, 1) if name in ("opacities", "marginal_gates") else (0, 0)
            raw = struct.pack("<ee", low, high) * channels
            raw += b"".join(struct.pack("<H", int(i / (count-1)*65535)) * channels for i in range(count))
            block = {"name": name, "kind": "chunk", "channels": channels, "bits": [16]*channels}
            if name == "opacities":
                block["space"] = "sigmoid"
            if name == "marginal_gates":
                block["space"] = "gate"
        compressed = gzip.compress(raw)
        blocks.append({**block, "rawBytes": len(raw), "compressedBytes": len(compressed)})
        payload += compressed
    header = {"version": 1, "codec": "ftc1-chunk-gzip", "count": count, "chunk": 256,
              "shDegree": 0, "maxDurationInf": True, "blocks": blocks}
    second = encode_header(header) + payload
    header["sequence"] = {"version": 1, "duration": 2, "segments": [
        {"offset": 0, "length": len(payload), "start": 0, "duration": 1},
        {"offset": len(payload), "length": len(second), "start": 1, "duration": 1}]}
    return encode_header(header) + payload + second


def change_header(payload, change):
    size = struct.unpack_from("<I", payload, 4)[0]
    header = json.loads(payload[8:8+size])
    change(header)
    return encode_header(header) + payload[8+size:]


def request(port, path, method="GET", body=None, headers=None):
    connection = HTTPConnection("127.0.0.1", port, timeout=90)
    connection.request(method, path, body=body, headers=headers or {})
    response = connection.getresponse()
    result = response.status, dict(response.getheaders()), response.read()
    connection.close()
    return result


def start(*, uploads_enabled=True):
    server = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
    server.uploads_enabled = uploads_enabled
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


def main():
    with tempfile.TemporaryDirectory() as directory:
        serve.UPLOAD_ROOT = Path(directory) / "uploads"
        server, port = start()
        payload = fixture()
        headers = {"Content-Type": "application/octet-stream", "X-File-Name": quote("测试舞蹈.ftc")}
        upload = lambda data, extra=None: request(port, "/ar/api/uploads", "POST", data, {**headers, **(extra or {})})
        try:
            assert request(port, "/ar/api/uploads")[0] == 200
            for data, extra, expected in [
                (b"not a valid FTC", None, 400),
                (payload, {"X-File-Name": "bad.exe"}, 400),
                (payload, {"X-File-Name": "..%2Fbad.ftc"}, 400),
                (payload, {"X-File-Name": ".ftc"}, 400),
                (payload, {"Content-Type": "text/plain"}, 415),
                (b"", {"Content-Length": str(MAX_UPLOAD_BYTES+1)}, 413),
                (payload, {"Origin": "https://another.example"}, 403),
                (payload[:-1], None, 400),
                (payload+b"trailing junk", None, 400),
                (payload[:-1]+bytes([payload[-1]^255]), None, 400),
                (change_header(payload, lambda h: h.update(version=True)), None, 400),
                (change_header(payload, lambda h: h.update(sequence=None)), None, 400),
                (change_header(payload, lambda h: h.update(count=1000001)), None, 400),
                (change_header(payload, lambda h: h.update(unused=float('nan'))), None, 400),
                (change_header(payload, lambda h: h["blocks"][0].update(space=[])), None, 400),
                (change_header(payload, lambda h: h["sequence"]["segments"][1].update(start=999)), None, 400),
                (change_header(payload, lambda h: h["blocks"][0].update(rawBytes=1)), None, 400),
            ]:
                status, _, body = upload(data, extra)
                assert status == expected, (status, body)
            assert not list(serve.UPLOAD_ROOT.glob("ftc-*")), "Invalid uploads must never be published"
            assert not list(serve.UPLOAD_ROOT.glob(".incoming-*")), "Failed uploads must be removed"
            status, _, body = upload(payload)
            assert status == 201, body
            data = json.loads(body)
            item, share = data["item"], data["shareUrl"]
            assert item["name"] == "测试舞蹈" and item["duration"] == 2
            assert request(port, share)[0] == 200
            assert request(port, data["downloadUrl"])[2] == payload
            assert upload(payload)[0] == 200, "Identical uploads must reuse existing content"
            for prefix in ("/ar", "/4dgs"):
                catalog = json.loads(request(port, prefix+"/content/catalog.json")[2])
                assert sum(i["id"] == item["id"] for i in catalog["items"]) == 1
                config_path = prefix + "/uploads/" + item["id"] + "/config.json"
                config = json.loads(request(port, config_path)[2])
                assert config["sha256"] == hashlib.sha256(payload).hexdigest()
                assert config["referenceHeight"] > 0
                model_path = prefix + "/uploads/" + item["id"] + "/model.ftc"
                status, response_headers, body = request(port, model_path, headers={"Range": "bytes=0-31"})
                assert status == 206 and body == payload[:32]
                assert response_headers["ETag"] == '"'+config["sha256"]+'"'
                assert request(port, model_path, headers={"If-None-Match": response_headers["ETag"]})[0] == 304
                assert request(port, model_path, headers={"Range": "bytes=999999999-"})[0] == 416
                assert request(port, config_path.replace("config.json", "item.json"))[0] == 404
                assert request(port, prefix+"/uploads/../serve.py")[0] == 404
            serve.UPLOAD_SLOTS.acquire()
            try:
                assert upload(payload)[0] == 503
            finally:
                serve.UPLOAD_SLOTS.release()
            if len(sys.argv) > 1:
                asset = Path(sys.argv[1])
                actual = asset.read_bytes()
                status, _, body = upload(actual, {"X-File-Name": quote(asset.name)})
                assert status == 201, body
                print("Real FTC accepted:", json.loads(body)["item"])
            server.shutdown()
            server.server_close()
            server, port = start()
            assert request(port, data["downloadUrl"])[2] == payload, "Content must survive service restart"
            print("Upload, rejection, atomic catalog, deduplication, Range/ETag, sharing and restart: PASS")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
