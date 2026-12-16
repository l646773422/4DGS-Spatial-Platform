"""Read-only Premiere over Wi-Fi, using the project's LAN TLS certificate."""
import argparse
from http.client import HTTPSConnection, HTTPException
from http.server import BaseHTTPRequestHandler
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import socket
import ssl
from threading import Thread
from urllib.parse import urlsplit

from review import Handler, LocalServer, sources

ROOT = Path(__file__).resolve().parents[2]
HOME = '/ar/xr/premiere.html?profile=v2'
PRIVATE = tuple(map(IPv4Network, ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')))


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


class TheatreHandler(Handler):
    def parse_request(self):
        if not BaseHTTPRequestHandler.parse_request(self):
            return False
        ip, port = self.server.server_address
        host = self.headers.get('Host')
        if host != f'{ip}:{port}' and not (port == 443 and host == ip):
            self.send_error(403)
            return False
        if self.command not in ('GET', 'HEAD'):
            self.send_error(405)
            return False
        return True

    def send_item(self, body):
        url = urlsplit(self.path)
        if url.path == '/':
            self.send_response(302)
            self.send_header('Location', HOME + ('&' + url.query if url.query else ''))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', '0')
            self.end_headers()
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
        server.files = {name: path for name, path in table.items()
                        if not name.startswith(('setup/', 'relocalize/', 'vendor/web-slam/', 'uploads/'))}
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
