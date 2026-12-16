"""Run the unchanged legacy suite with its existing trusted local HTTPS origin."""
from pathlib import Path
import ssl, sys, subprocess, threading, socket
root=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(root))
import serve
address=('192.168.0.100',8443)
class SelfOnly(serve.ThreadingHTTPServer):
    def verify_request(self, request, client_address):
        return client_address[0]==address[0]
    def finish_request(self, request, client_address):
        with tls.wrap_socket(request,server_side=True) as conn:
            self.RequestHandlerClass(conn, client_address, self)
with socket.socket() as client:
    client.settimeout(1)
    external=client.connect_ex(address)==0
if not external:
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(root/'.tls/server.pem',root/'.tls/server-key.pem')
    host=SelfOnly(address,serve.Handler)
    host.upload_storage=serve.LocalUploadStorage(root/'test-results/lumina-v2/tls-uploads')
    host.uploads_enabled=False
    host.https_port=8443
    host.is_tls=True
    threading.Thread(target=host.serve_forever,daemon=True).start()
try:
    sys.exit(subprocess.call([sys.executable,'tools/stages/regress.py','--timeout','420',*sys.argv[1:]],cwd=root))
finally:
    if not external:
        host.shutdown()
        host.server_close()
