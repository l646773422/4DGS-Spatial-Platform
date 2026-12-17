"""Regression tests for Swan's app-owned staging directory and non-destructive retries."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools/offline-pico"))
from deploy import Device


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.info = dict(packageId="org.lumina.offline.test", release=123, media=[{"name": "media-00001.bin"}])
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.names = ["media-00001.bin", "offline-manifest.sig", "offline-manifest.json"]
        for name in self.names:
            (self.folder / name).write_bytes(name.encode())
        self.uid = "10167"
        self.device = Mock(spec=Device)
        self.device.shell.side_effect = self.shell
        self.device.file_sha.side_effect = lambda path: hashlib.sha256(Path(path).name.encode()).hexdigest()

    def shell(self, *args):
        if args[:3] == ("am", "start", "-W"):
            return ""
        if args[:2] == ("test", "-d"):
            return "ready"
        if args[:3] == ("stat", "-c", "%u"):
            return self.uid if args[-1].endswith("/123") else "10167"
        if args[:2] == ("test", "-e"):
            return "exists" if args[2].endswith(".bin") else "new"
        self.fail(f"Unrecognized device operation {args}")

    def test_ownership_and_stale_data(self):
        for self.uid in ("2000", "10168", "unknown"):
            with self.subTest(uid=self.uid), self.assertRaisesRegex(RuntimeError, "own"):
                Device.stage(self.device, self.folder, self.info)
        self.uid = "10167"
        self.device.file_sha.side_effect = lambda path: "0" * 64
        with self.assertRaisesRegex(ValueError, "Refusing to replace"):
            Device.stage(self.device, self.folder, self.info)
        self.device.run.assert_not_called()

    def test_reuse_verified_media_and_publish_manifest_last(self):
        with patch("builtins.print") as output:
            Device.stage(self.device, self.folder, self.info)
        self.assertIn("Staged.", output.call_args.args[0])
        calls = self.device.shell.call_args_list
        self.assertEqual(calls[0].args[:3], ("am", "start", "-W"))
        self.assertEqual(calls[0], calls[-1])
        self.assertEqual([call.args[1].name for call in self.device.run.call_args_list], self.names[1:])
        self.assertEqual([Path(call.args[0]).name for call in self.device.file_sha.call_args_list], self.names)


if __name__ == "__main__":
    unittest.main()
