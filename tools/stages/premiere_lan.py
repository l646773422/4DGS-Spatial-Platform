"""Read-only Premiere over Wi-Fi, using the project's LAN TLS certificate."""
import argparse
import json
from logging import Logger
from logging.handlers import RotatingFileHandler
from math import isfinite
import re
from http.client import HTTPSConnection, HTTPException
from http.server import BaseHTTPRequestHandler
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import socket
import ssl
from threading import Thread
from urllib.parse import parse_qs, unquote, urlsplit

from review import Handler, LocalServer, sources
import show_store

ROOT = Path(__file__).resolve().parents[2]
HOME = '/ar/home/'
PRIVATE = tuple(map(IPv4Network, ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')))
TRACE_FIELDS = set('''run seq at ms event phase doc focus xr mode stage activation where name
    gate loading hud status ready warmed primed tracking frames stereo sinceFrame gap render
    playing score source actor drawn audio audioTime contextLost errors width height renderScale
    planes anchors task bytes leftLit rightLit leftAlpha rightAlpha'''.split())


def trace_rows(payload):
    rows = json.loads(payload)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 64:
        raise ValueError('Invalid batch')
    for row in rows:
        if not isinstance(row, dict) or row.keys() - TRACE_FIELDS:
            raise ValueError('Invalid fields')
        if not isinstance(row.get('event'), str) or not all(
                type(row.get(k)) is int for k in ('run', 'seq', 'at', 'ms')):
            raise ValueError('Missing trace identity')
        for value in row.values():
            if isinstance(value, str) and re.fullmatch(r'[a-zA-Z0-9_.-]{1,40}', value):
                continue
            if value is None or isinstance(value, (int, float)) and abs(value) < 1e16 and isfinite(value):
                continue
            raise ValueError('Invalid trace value')
    return rows


def lan_ip(requested=None):
    candidates = [requested] if requested else socket.gethostbyname_ex(socket.gethostname())[2]
    for address in candidates:
        if any(IPv4Address(address) in network for network in PRIVATE):
            return str(IPv4Address(address))
    raise ValueError('No private LAN IPv4 address found. Connect to Wi-Fi or specify --ip.')


class TheatreServer(LocalServer):
    def verify_request(self, request, address):
        return any(IPv4Address(address[0]) in network for network in PRIVATE)

    def finish_request(self, request, address):
        # Handshake in the worker. A speculative browser socket must not block other viewers.
        request.settimeout(15)
        try:
            with self.tls.wrap_socket(request, server_side=True) as stream:
                super().finish_request(stream, address)
        except (ssl.SSLError, TimeoutError, ConnectionError):
            pass


class TheatreHandler(show_store.CloseWriteRequests, Handler):
    report_enabled = False

    def parse_request(self):
        if not BaseHTTPRequestHandler.parse_request(self):
            return False
        ip, port = self.server.server_address
        host = self.headers.get('Host')
        if len(self.headers.get_all('Host', [])) != 1 or (host != f'{ip}:{port}' and not (port == 443 and host == ip)):
            self.send_error(403)
            return False
        if (self.command == 'POST' and self.path == '/_premiere_trace'
                and getattr(self.server, 'trace_log', None)):
            if (self.headers.get('Origin') != 'https://' + host
                    or self.headers.get('Sec-Fetch-Site', 'same-origin') != 'same-origin'
                    or self.headers.get_content_type() != 'application/json'
                    or 'Transfer-Encoding' in self.headers):
                self.send_error(403)
                return False
            return True
        if self.command not in ('GET', 'HEAD'):
            self.send_error(405)
            return False
        return True

    def do_POST(self):
        # Only the opt-in, same-origin diagnostic route can reach this method.
        try:
            count = int(self.headers['Content-Length'])
            if not 0 < count <= 32768:
                raise ValueError()
            rows = trace_rows(self.rfile.read(count))
        except (ValueError, TypeError, RecursionError):
            self.send_error(400)
            return
        for row in rows:
            self.server.trace_log.info(json.dumps(row, separators=(',', ':')))
        self.send_response(204)
        self.end_headers()

    def send_item(self, body):
        url = urlsplit(self.path)
        # A diagnostic bookmark must reach the show with tracing intact, even
        # when the normal landing page has links to several different apps.
        if url.path == '/':
            diagnostic = parse_qs(url.query).get('trace') == ['lan']
            location = '/ar/xr/premiere.html?profile=v2' if diagnostic else HOME
            if url.query:
                location += ('&' if '?' in location else '?') + url.query
            self.send_response(302)
            self.send_header('Location', location)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        store = getattr(self.server, 'shows', None)
        if store and store.read(self, unquote(url.path), not body):
            return
        relative = unquote(url.path).lstrip('/')
        if relative.startswith(('ar/', '4dgs/')):
            relative = relative.split('/', 1)[1]
        if relative in show_store.CATALOGS:
            root = getattr(self.server, 'ar_root', ROOT / 'ar')
            show_store.send_json(self, 200, show_store.read_catalog(root, relative), not body)
            return
        super().send_item(body)


def existing_show(ip, port, context):
    client = HTTPSConnection(ip, port, timeout=3, context=context)
    try:
        client.request('HEAD', HOME)
        response = client.getresponse()
        return response.status == 200 and response.getheader('X-Lumina-Stage') == 'workspace'
    except (OSError, HTTPException):
        return False
    finally:
        client.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ip')
    parser.add_argument('--port', type=int, default=443)
    parser.add_argument('--trace', action='store_true', help='Accept opt-in Premiere timings from ?trace=lan')
    args = parser.parse_args()
    ip = lan_ip(args.ip)
    tls = ROOT / '.tls'
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(tls / 'server.pem', tls / 'server-key.pem')
    # Validate identity, dates and CA without ever reading the CA signing key.
    check = ssl.create_default_context(cafile=str(tls / 'ca.pem'))
    table, version = sources(ROOT / 'ar')
    try:
        listener = TheatreServer((ip, args.port), TheatreHandler)
    except OSError:
        if not existing_show(ip, args.port, check):
            raise
        suffix = '' if args.port == 443 else f':{args.port}'
        print(f'Already running. Open https://{ip}{suffix}/ in PICO Browser.')
        return
    with listener as server:
        if args.trace:
            path = ROOT / 'test-results/lumina-v2/pico/wifi-trace.jsonl'
            path.parent.mkdir(parents=True, exist_ok=True)
            server.trace_log = Logger('premiere-trace')
            server.trace_log.addHandler(RotatingFileHandler(
                path, maxBytes=2*1024*1024, backupCount=1, encoding='utf-8'))
            print(f'Optional diagnostic URL suffix ?trace=lan writes timings to {path}', flush=True)
        server.files = {name: path for name, path in table.items()
                        if not name.startswith(('setup/', 'relocalize/', 'vendor/web-slam/', 'uploads/'))}
        server.shows = show_store.ShowStore(ROOT)
        server.shows.media.listing()
        server.version = version
        server.tls = context
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with socket.create_connection(server.server_address, timeout=5) as raw:
                with check.wrap_socket(raw, server_hostname=ip):
                    pass
            port = server.server_port
            suffix = '' if port == 443 else f':{port}'
            print(f'PICO Browser (same Wi-Fi): https://{ip}{suffix}/', flush=True)
            print('Keep this window open. Press Ctrl+C to stop.', flush=True)
            while worker.is_alive():
                worker.join(1)
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError) as error:
        raise SystemExit(f'Cannot start Wi-Fi preview: {error}') from error
