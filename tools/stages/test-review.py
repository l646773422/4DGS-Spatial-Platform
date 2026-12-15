"""No hardware required. The launcher must leave existing USB mappings intact."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from review import pico_usb, sources


class Phone:
    def __init__(self, mapping=None, model='PICO 4'):
        self.mapping=mapping
        self.devices='demo device\n'
        self.model=model
        self.opened=[]
        self.removed=[]
        self.disconnected=False

    def __call__(self,*args):
        if args==('devices',):
            return self.devices
        assert args[:2]==('-s','demo')
        args=args[2:]
        if args[:2]==('shell','getprop'):
            return self.model
        if args[:3]==('shell','am','start'):
            self.opened.append(args[-1])
            return ''
        if args==('reverse','--list'):
            if self.disconnected:
                raise OSError('Device unplugged')
            return 'UsbFfs tcp:18769 '+self.mapping if self.mapping else ''
        if args==('reverse','--no-rebind','tcp:18769','tcp:18769'):
            assert not self.mapping
            self.mapping=args[-1]
            return ''
        if args==('reverse','--remove','tcp:18769'):
            self.removed.append(args[-1])
            self.mapping=None
            return ''
        raise AssertionError(args)


@patch.dict(os.environ,{'XR_ADB_SERIAL':''})
class Review(unittest.TestCase):
    def test_reverse(self):
        adb=Phone()
        with pico_usb(18769,command=adb):
            self.assertEqual(adb.mapping,'tcp:18769')
            self.assertEqual(adb.opened,['http://127.0.0.1:18769/ar/xr/review.html'])
        self.assertIsNone(adb.mapping)
        self.assertEqual(adb.removed,['tcp:18769'])

    def test_existing_or_replaced(self):
        adb=Phone(mapping='tcp:18769')
        with pico_usb(18769,False,adb):
            self.assertFalse(adb.opened)
        self.assertEqual(adb.mapping,'tcp:18769')
        adb=Phone()
        with pico_usb(18769,command=adb):
            adb.mapping='tcp:8888'
        self.assertEqual(adb.mapping,'tcp:8888')
        self.assertFalse(adb.removed)

    def test_interrupt(self):
        adb=Phone()
        with self.assertRaises(KeyboardInterrupt):
            with pico_usb(18769,command=adb):
                raise KeyboardInterrupt()
        self.assertIsNone(adb.mapping)
        with pico_usb(18769,command=adb):
            adb.disconnected=True

    def test_refusals(self):
        for adb in (Phone('tcp:9999'),Phone(model='Phone')):
            with self.assertRaises(RuntimeError),pico_usb(18769,command=adb):
                self.fail()
            self.assertFalse(adb.opened)
        adb=Phone()
        for devices in ('','demo unauthorized\n','a device\nb device\n'):
            adb.devices=devices
            with self.assertRaises(RuntimeError),pico_usb(18769,command=adb):
                self.fail()
        adb.devices='demo device\nother device\n'
        with patch.dict(os.environ,{'XR_ADB_SERIAL':'demo'}),pico_usb(18769,command=adb):
            self.assertTrue(adb.opened)

    def test_reject_incorrect_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve()
            (root/'test.js').write_bytes(b'x')
            for name in ['../test.js','/test.js','test.js','..\\test.js','C:/test.js','./test.js']:
                log={'version':'test','files':[{'path':name,'bytes':1,'sha256':'0'*64}]}
                (root/'release.json').write_text(json.dumps(log),'utf8')
                with self.assertRaises(ValueError):
                    sources(root)


if __name__=='__main__':
    unittest.main()

