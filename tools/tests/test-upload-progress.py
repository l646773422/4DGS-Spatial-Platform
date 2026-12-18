"""Verify incremental upload events and their final success/error contracts."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve
from upload_storage import LocalUploadStorage
spec = importlib.util.spec_from_file_location("upload_checks", Path(__file__).with_name("test-uploads.py"))
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)


def main():
    headers = {"Content-Type":"application/octet-stream", "X-File-Name":"progress.ftc", "Accept":"application/x-ndjson"}
    with tempfile.TemporaryDirectory() as directory, patch.object(serve, 'UPLOAD_ROOT', Path(directory)/'uploads'):
        server, port = checks.start()
        try:
            for payload, final_type in [(checks.fixture(),'result'), (b'not a valid FTC file','error')]:
                status, response_headers, body = checks.request(port, '/ar/api/uploads', 'POST', payload, headers)
                assert status == 200
                assert response_headers['Content-Type'].startswith('application/x-ndjson')
                messages = [json.loads(line) for line in body.splitlines()]
                assert messages[-1]['type'] == final_type, messages
                stages = [m for m in messages if m['type']=='progress']
                assert stages[0]['stage']=='upload' and stages[0]['state']=='done'
                if final_type=='result':
                    assert all(any(m['stage']==stage and m.get('state')=='done' for m in stages) for stage in ['check','validate','save'])
                    assert any(m['stage']=='validate' and m.get('completed')==1 and m['total']==2 for m in stages)
                    assert stages[-1]['stage']=='save' and stages[-1]['state']=='done'
                else:
                    assert messages[-1]['status']==400
                    assert not any(m['stage']=='save' for m in stages)
            started, release = threading.Event(), threading.Event()
            class SlowStorage(LocalUploadStorage):
                def publish(self, directory, item, config, on_progress=None):
                    started.set()
                    assert release.wait(5), 'Test did not release save gate'
                    super().publish(directory,item,config,on_progress)
            server.upload_storage=SlowStorage(serve.UPLOAD_ROOT)
            from http.client import HTTPConnection
            connection=HTTPConnection('127.0.0.1',port,timeout=10)
            payload=checks.change_header(checks.fixture(),lambda h:h.update(name='stream-before-save'))
            connection.request('POST','/ar/api/uploads',body=payload,headers=headers)
            response=connection.getresponse()
            first=json.loads(response.readline())
            try:
                assert started.wait(5)
                assert first['type']=='progress', 'Progress must arrive while saving is still blocked'
            finally:
                release.set()
            remaining=[json.loads(line) for line in response.read().splitlines()]
            assert remaining[-1]['type']=='result'
            connection.close()
            print('Upload progress stages, measured segment progress, final success and streamed error: PASS')
        finally:
            server.shutdown()
            server.server_close()


if __name__=='__main__':
    main()
