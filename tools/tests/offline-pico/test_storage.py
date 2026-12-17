from pathlib import Path
import subprocess
import tempfile
import unittest

from mount import CORE, jdk


class StorageTest(unittest.TestCase):
    def test_import(self):
        home = jdk()
        sources = [CORE / (name + ".java") for name in ("LogicalFile", "MediaImport", "Integrity")]
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([home / "javac", "-encoding", "UTF-8", "-d", tmp, *sources,
                            Path(__file__).with_name("StorageTest.java")], check=True)
            subprocess.run([home / "java", "-cp", tmp, "org.lumina.offline.StorageTest", tmp], check=True)


if __name__ == "__main__":
    unittest.main()
