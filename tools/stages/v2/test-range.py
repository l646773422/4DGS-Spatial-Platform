"""Run identical HTTP media and failure cases against both shipped handlers."""
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
import json, sys, tempfile
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT),str(ROOT/'tools/stages')]
import serve, review

def check(host):
    def request(url,status,expected,extra=None,method='GET'):
        conn=HTTPConnection('127.0.0.1',host.server_port,timeout=5)
        conn.request(method,url,headers=extra or {})
        r=conn.getresponse()
        body=r.read()
        assert r.status==status and body==expected,(url,r.status,status,body[:20],extra)
        conn.close()
        return r.headers
    count=0
    for suffix,mime in MIME.items():
        for prefix in ('/ar/','/4dgs/'):
            url=prefix+'score.'+suffix
            h=request(url,200,PCM)
            assert h['Content-Type']==mime and h['Accept-Ranges']=='bytes' and h['ETag']
            count+=1
            for interval,a,b in [('0-0',0,0),('4-',4,255),('-3',253,255),('8-900',8,255),('-500',0,255)]:
                req={'Range':'bytes='+interval,'If-Range':h['ETag']}
                ph=request(url,206,PCM[a:b+1],req)
                assert ph['Content-Range']==f'bytes {a}-{b}/256' and int(ph['Content-Length'])==b+1-a
                assert request(url,206,b'',req,'HEAD')['Content-Range']==ph['Content-Range']
                count+=2
            for invalid in ('256-','2-1','-0','0-1,5-6','x-x','-'):
                assert request(url,416,b'',{'Range':'bytes='+invalid})['Content-Range']=='bytes */256'
                count+=1
            for stale in ('"old"','W/'+h['ETag']):
                request(url,200,PCM,{'Range':'bytes=1-2','If-Range':stale})
            request(url,206,PCM[1:3],{'Range':'bytes=1-2','If-Range':h['Last-Modified']})
            request(url,304,b'',{'If-None-Match':h['ETag']})
            count+=4
    for url in ['/dist/actor.gsseq','/ar/%2e%2e/secret.gsseq','/4dgs/.secret.opus']:
        c=HTTPConnection('127.0.0.1',host.server_port,timeout=5)
        c.request('GET',url,headers={'Range':'bytes=1-4'})
        assert c.getresponse().status==404
        c.close()
        count+=1
    return count

PCM=bytes(range(256))
MIME={'ogg':'audio/ogg','opus':'audio/ogg; codecs=opus','m4a':'audio/mp4','mp3':'audio/mpeg',
      'ftc':'application/octet-stream','gsseq':'application/octet-stream'}
results={}
with tempfile.TemporaryDirectory() as tmp,patch.object(serve,'AR_ROOT',Path(tmp).resolve()):
    for ext in MIME:
        (Path(tmp)/('score.'+ext)).write_bytes(PCM)
    for key,handler in [('serve',serve.Handler),('review',review.Handler)]:
        with serve.ThreadingHTTPServer(('127.0.0.1',0),handler) as host,patch.object(handler,'log_message',lambda *args:None):
            host.files={p.name:p for p in Path(tmp).glob('score.*')}
            host.version='test'
            Thread(target=host.serve_forever,daemon=True).start()
            try:
                results[key]=check(host)
            finally:
                host.shutdown()
print(json.dumps({'requests':results,'types':MIME}))

