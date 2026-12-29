import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class OracleCheckTest(unittest.TestCase):
    def test_check_rejects_manifest_column_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            node = Path(directory) / "imports-xml"
            shutil.copytree(Path(__file__).resolve().parents[1], node)
            manifest_path = node / "fixtures/manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            first, *rest = manifest["reference_output"]["columns"]
            variants = {
                "name": [first | {"name": "wrong_name"}, *rest],
                "label": [first | {"label": "wrong_label"}, *rest],
                "type": [first | {"type": "integer"}, *rest],
                "order": [rest[0], first, *rest[1:]],
            }
            command = [sys.executable, "acceptance/oracle.py", "--check"]
            result = subprocess.run(command, cwd=node, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)

            for change, columns in variants.items():
                with self.subTest(change=change):
                    manifest["reference_output"]["columns"] = columns
                    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                    result = subprocess.run(command, cwd=node, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    self.assertIn("IMPORTS_XML_ORACLE_MANIFEST_MISMATCH", result.stderr)


if __name__ == "__main__":
    unittest.main()
