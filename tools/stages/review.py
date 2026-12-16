"""Loopback stage server with local XR diagnostics. Use --root to check a built release."""
from contextlib import contextmanager, nullcontext
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote
from urllib.request import urlopen
import argparse
import json
import mimetypes
import os
import re
import secrets
import socket
import subprocess
import time
import uuid
import webbrowser

HERE = Path(__file__).resolve().parent
HOME = '/ar/xr/review.html'
MIME = {
    '.wasm':'application/wasm','.js':'text/javascript; charset=utf-8',
    '.mjs':'text/javascript; charset=utf-8','.json':'application/json',
    '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
    '.jpg':'image/jpeg','.png':'image/png','.ktx2':'image/ktx2','.hdr':'application/octet-stream',
    '.woff2':'font/woff2','.glb':'model/gltf-binary','.ogg':'audio/ogg','.mp3':'audio/mpeg',
    '.opus':'audio/ogg; codecs=opus','.m4a':'audio/mp4',
    '.wav':'audio/wav','.svg':'image/svg+xml','.mp4':'video/mp4','.webp':'image/webp',
    **dict.fromkeys(('.tflite','.obj','.task','.ftc','.pcm','.gsseq','.gseq','.ply','.i3dv','.bin','.data'), 'application/octet-stream')
}


def sources(base):
    """Expose only declared release files, or ordinary static assets in a working copy."""
    table={}
    lock=base/'release.json'
    if lock.is_file():
        release=json.loads(lock.read_bytes())
        table['release.json']=lock
        for record in release['files']:
            name=record['path']
            if not isinstance(name,str) or not name or name.startswith('/') or '\\' in name or ':' in name or any(
                    part in ('','.','..') for part in name.split('/')):
                raise ValueError('Invalid release path')
            path=(base/name).resolve()
            if name in table or not path.is_relative_to(base) or not path.is_file():
                raise ValueError('Invalid release entry '+name)
            if path.stat().st_size!=record['bytes'] or sha256(path.read_bytes()).hexdigest()!=record['sha256']:
                raise ValueError('Release integrity check failed for '+name)
            table[name]=path
        version=release['version']
    else:
        for path in base.rglob('*'):
            name=path.relative_to(base)
            if name.as_posix().lower().startswith('content/cast-ext/'):
                continue
            if path.suffix.lower() not in MIME or not path.is_file() or any(k.startswith('.') for k in name.parts):
                continue
            if path.resolve().is_relative_to(base):
                table[name.as_posix()]=path
        version='workspace'
    for name in ('xr/review.html','xr/studio.html','xr/index.html','content/stages/catalog.json'):
        if name not in table:
            raise ValueError('Missing '+name)
    return table, version


def mount_cast(table, directory):
    """Only serve verified programme entries from an explicit local mount."""
    root=directory.resolve()
    manifest=root/'catalog.json'
    if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size>262144:
        raise ValueError('Invalid cast manifest')
    catalog=json.loads(manifest.read_bytes())
    if catalog.get('schemaVersion')!=1 or not catalog.get('items'):
        raise ValueError('Empty cast manifest')
    prefix='content/cast-ext/'
    if any(key.lower().startswith(prefix) for key in table):
        raise ValueError('Duplicate cast mount')
    mounted={prefix+'catalog.json':manifest}
    for item in catalog['items']:
        ident=item['id']
        if not re.fullmatch('[a-z][a-z0-9-]{0,47}',ident):
            raise ValueError('Invalid performer ID')
        assets={entry['name'] for entry in item['files']}
        if not any(assets==required for required in [
                {'actor.gsseq'},{'actor.gsseq','choreography.json','music.m4a','score.pcm'},
                {'actor.gsseq','choreography.json','music.ogg','score.pcm'}]):
            raise ValueError('Invalid cast resources')
        for entry in item['files']:
            key=ident+'/'+entry['name']
            path=root/key
            if (prefix+key in mounted or path.resolve()!=path or not path.is_file()
                    or path.stat().st_size!=entry['bytes']):
                raise ValueError('Invalid cast file '+key)
            checksum=sha256()
            with path.open('rb') as stream:
                for chunk in iter(lambda:stream.read(1048576),b''):
                    checksum.update(chunk)
            if checksum.hexdigest()!=entry['sha256']:
                raise ValueError('Cast integrity failure '+key)
            mounted[prefix+key]=path
    table.update(mounted)
    return catalog['items'][0]['id'],sha256(manifest.read_bytes()).hexdigest()[:16]


def bounds(header, size):
    if not header:
        return 0,size-1
    match=re.fullmatch(r'bytes=(\d*)-(\d*)',header.strip())
    if not match or not any(match.groups()):
        raise ValueError()
    start,end=match.groups()
    i=int(start) if start else max(0,size-int(end))
    j=min(size-1,int(end)) if start and end else size-1
    if not 0<=i<=j:
        raise ValueError()
    return i,j


class LocalServer(ThreadingHTTPServer):
    # On Windows SO_REUSEADDR allows two processes to listen on the same address.
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        super().server_bind()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, template, *args):
        pass

    def parse_request(self):
        if not super().parse_request():
            return False
        port=self.server.server_port
        if self.headers.get('Host','') not in (f'127.0.0.1:{port}',f'localhost:{port}'):
            self.send_error(403)
            return False
        return True

    def do_POST(self):
        # Retain same-origin headset health reports outside the web root.
        if urlsplit(self.path).path not in ('/report','/ar/report','/4dgs/report'):
            self.send_error(404)
            return
        if self.headers.get('Origin') not in (None,'http://'+self.headers['Host']):
            self.send_error(403)
            return
        try:
            n=int(self.headers.get('Content-Length',0))
            if not 0<n<=65536:
                self.send_error(413)
                return
            report=json.loads(self.rfile.read(n))
            if not isinstance(report,dict):
                raise ValueError()
        except (ValueError,RecursionError):
            self.send_error(400)
            return
        name=uuid.uuid4().hex+'.json'
        self.server.reports.mkdir(parents=True,exist_ok=True)
        (self.server.reports/name).write_text(json.dumps(report,indent=2),encoding='utf8')
        body=json.dumps({'id':name,'saved':True}).encode()
        self.send_response(201)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self):
        self.send_item(False)

    def do_GET(self):
        self.send_item(True)

    def send_item(self,body):
        relative=unquote(urlsplit(self.path).path).lstrip('/')
        if relative.startswith(('ar/','4dgs/')):
            relative=relative.split('/',1)[1]
        if not relative or relative.endswith('/'):
            relative+='index.html'
        if relative=='favicon.ico':
            self.send_response(204)
            self.end_headers()
            return
        source=self.server.files.get(relative)
        if not source:
            self.send_error(404)
            return
        stat=source.stat()
        size=stat.st_size
        # A representation change must never splice two media streams.
        etag=f'"{stat.st_ino:x}-{stat.st_mtime_ns:x}-{size:x}"'
        modified=self.date_time_string(stat.st_mtime)
        header=self.headers.get('Range')
        if self.headers.get('If-Range') not in (None,etag,modified):
            header=None
        if self.headers.get('If-None-Match')==etag and not header:
            self.send_response(304)
            self.send_header('ETag',etag)
            self.end_headers()
            return
        try:
            start,end=bounds(header,size)
        except ValueError:
            self.send_response(416)
            self.send_header('Content-Range',f'bytes */{size}')
            self.send_header('Content-Length','0')
            self.end_headers()
            return
        self.send_response(206 if header else 200)
        mime=MIME.get(source.suffix.lower()) or mimetypes.guess_type(source.name)[0] or 'application/octet-stream'
        self.send_header('Content-Type',mime)
        self.send_header('X-Lumina-Stage',self.server.version)
        self.send_header('Accept-Ranges','bytes')
        self.send_header('ETag',etag)
        self.send_header('Last-Modified',modified)
        self.send_header('Content-Length',str(end-start+1))
        self.send_header('Cache-Control','no-cache')
        self.send_header('X-Content-Type-Options','nosniff')
        if header:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.end_headers()
        if not body:
            return
        try:
            with source.open('rb') as stream:
                stream.seek(start)
                remaining=end-start+1
                while remaining:
                    block=stream.read(min(remaining,256*1024))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining-=len(block)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
            pass


def automatic_port(addr):
    # Avoid OS-assigned ports blocked by Chromium on some Windows hosts.
    for attempt in range(32):
        try:
            return LocalServer((addr,20000+secrets.randbelow(20000)),Handler)
        except OSError:
            if attempt==31:
                raise


def adb(*args):
    return subprocess.check_output(['adb',*args],timeout=12,encoding='utf8',errors='replace').strip()


@contextmanager
def pico_usb(port,open_page=True,command=adb):
    """Manage only this process's own reverse mapping on one authorized PICO."""
    devices=re.findall(r'^(\S+)\s+device\b',command('devices'),re.MULTILINE)
    serial=os.environ.get('XR_ADB_SERIAL') or (devices[0] if len(devices)==1 else None)
    if not serial or serial not in devices:
        raise RuntimeError('Connect and authorize one PICO via USB, or set XR_ADB_SERIAL to an authorized device.')
    def device(*args):
        return command('-s',serial,*args)
    info=[device('shell','getprop','ro.product.'+key) for key in ('brand','model','manufacturer')]
    if 'pico' not in ' '.join(info).lower():
        raise RuntimeError('The authorized device is not identified as PICO.')
    remote='tcp:'+str(port)
    def route():
        for line in device('reverse','--list').splitlines():
            parts=line.split()
            if len(parts)>=2 and parts[-2]==remote:
                return parts[-1]
    previous=route()
    if previous and previous!=remote:
        raise RuntimeError('USB port is already in use. Choose another local port with --port.')
    claimed=False
    try:
        if not previous:
            device('reverse','--no-rebind',remote,remote)
            claimed=True
        url=f'http://127.0.0.1:{port}{HOME}'
        if open_page:
            device('shell','am','start','-a','android.intent.action.VIEW','-d',url)
        print('Open in PICO Browser:',url,flush=True)
        yield
    finally:
        if claimed:
            try:
                if route()==remote:
                    device('reverse','--remove',remote)
            except (OSError,subprocess.SubprocessError):
                print('USB disconnected. Check adb reverse --list on reconnect.')


def main():
    global HOME
    parser=argparse.ArgumentParser(description=__doc__)
    base=HERE/'4dgs' if (HERE/'4dgs/release.json').is_file() else HERE.parents[1]/'ar'
    parser.add_argument('--root',type=Path,default=base)
    parser.add_argument('--no-browser',action='store_true')
    parser.add_argument('--cast-ext',type=Path,help='private folder with a verified v5 cast catalog')
    parser.add_argument('--verify',action='store_true')
    parser.add_argument('--pico',action='store_true',help='open the review on an already authorized PICO via adb')
    parser.add_argument('--port',type=int,default=18769)
    parser.add_argument('--premiere',action='store_true',help='open the standalone Premiere v2 theatre')
    args=parser.parse_args()
    if args.premiere:
        HOME='/ar/xr/premiere.html?profile=v2'
    if not 0<=args.port<65536:
        parser.error('Invalid port')
    table,version=sources(args.root.resolve())
    if args.cast_ext:
        ident,key=mount_cast(table,args.cast_ext)
        version+='-cast-'+key
        HOME='/ar/xr/premiere.html?profile=v2&cast='+ident
    if args.verify:
        print('Verified',version,len(table),'files')
        return
    addr='127.0.0.1'
    try:
        server=LocalServer((addr,args.port),Handler) if args.port else automatic_port(addr)
    except OSError:
        server=None
        url=f'http://{addr}:{args.port}{HOME}'
        try:
            with urlopen(url,timeout=1) as response:
                reuse=response.getheader('X-Lumina-Stage')==version
        except OSError:
            reuse=False
        if not reuse:
            server=automatic_port(addr)
    if server:
        server.reports=HERE/'reports' if (HERE/'4dgs/release.json').is_file() else HERE.parents[1]/'test-results/ar-reports'
        server.files=table
        server.version=version
    port=server.server_port if server else args.port
    url=f'http://{addr}:{port}{HOME}'
    print(url,flush=True)
    if not args.pico and not args.no_browser:
        webbrowser.open(url)
    if not server and not args.pico:
        return
    print(version,' |  Local preview. Keep this window open. Press Ctrl+C to stop.',flush=True)
    if os.name=='nt':
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
    try:
        with pico_usb(port,not args.no_browser) if args.pico else nullcontext():
            if server:
                server.serve_forever()
            else:
                # Another local review window already hosts the same release.
                while True:
                    time.sleep(1)
    except KeyboardInterrupt:
        pass
    except (RuntimeError,OSError,subprocess.SubprocessError) as error:
        parser.exit(1,str(error)+'\n')
    finally:
        if server:
            server.server_close()
        if os.name=='nt':
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)


if __name__=='__main__':
    main()

