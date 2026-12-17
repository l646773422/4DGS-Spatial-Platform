"""End-to-end tamper checks using a throwaway Android and content signing identity."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools/offline-pico"))
from bundle import build, verify_bundle
from signing import jdk
from snapshot import collect


class SignedDelivery(unittest.TestCase):
    def test_signing_alignment_and_tamper(self):
        with tempfile.TemporaryDirectory(prefix="offline-delivery-") as temp:
            root = Path(temp).resolve()
            bundle = root / "delivery"
            shot = collect(root, ["neon-arena"], "neon-arena", False, 17)
            java = str(jdk().parent)
            with patch.dict(os.environ, {"LUMINA_JAVA_HOME": java}), patch.object(Path, "home", return_value=root):
                os.environ.pop("LUMINA_SIGNING_DIR", None)
                build(shot, bundle, "dir", "org.lumina.offline.test", 17, False)
            facts = verify_bundle(bundle)
            self.assertEqual(facts["release"], 17)
            self.assertGreater(facts["storedAligned"], 0)
            self.assertTrue(facts["media"])
            self.assertFalse(any(file.suffix in {".p12", ".pass", ".pem"} for file in bundle.iterdir()))

            for name, error in [("offline-manifest.sig", "Wrong companion"),
                                ("offline-manifest.json", "Wrong companion"),
                                (facts["media"][0]["name"], "Blob SHA-256 mismatch"),
                                ("Show.apk", "APK signature verification failed")]:
                with self.subTest(name=name), (bundle / name).open("r+b") as stream:
                    index = (bundle / name).stat().st_size // 2
                    stream.seek(index)
                    value = stream.read(1)
                    stream.seek(index)
                    stream.write(bytes([value[0] ^ 1]))
                    stream.flush()
                    with self.assertRaisesRegex(ValueError, error):
                        verify_bundle(bundle)
                    stream.seek(index)
                    stream.write(value)
            receipt = bundle / "receipt.json"
            info = json.loads(receipt.read_bytes())
            info["apkSha256"] = "0" * 64
            receipt.write_text(json.dumps(info), "utf-8")
            with self.assertRaisesRegex(ValueError, "receipt mismatch: apkSha256"):
                verify_bundle(bundle)
            with self.assertRaisesRegex(ValueError, "never overwritten"):
                build(shot, bundle, "apk", "org.lumina.offline.test", 18, False)


if __name__ == "__main__":
    unittest.main()
