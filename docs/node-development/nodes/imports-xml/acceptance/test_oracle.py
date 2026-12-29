import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class OracleCheckTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.node = Path(directory.name) / "imports-xml"
        shutil.copytree(Path(__file__).resolve().parents[1], self.node)
        self.manifest_path = self.node / "fixtures/manifest.json"

    def check(self, *args):
        return subprocess.run(
            [sys.executable, "acceptance/oracle.py", "--check", *args],
            cwd=self.node,
            capture_output=True,
            text=True,
        )

    def test_check_rejects_substituted_xsd(self):
        shutil.copyfile(self.node / "fixtures/alternate.xsd", self.node / "acceptance/data/schema.xsd")
        result = self.check()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("IMPORTS_XML_ORACLE_MANIFEST_MISMATCH: acceptance/data/schema.xsd", result.stderr)

    def test_check_hashes_each_fixture_even_when_size_matches(self):
        manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        for entry in manifest["files"]:
            name = entry["path"]
            with self.subTest(path=name):
                path = self.node / name
                original = path.read_bytes()
                path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                try:
                    result = self.check()
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    self.assertIn(f"IMPORTS_XML_ORACLE_MANIFEST_MISMATCH: {name}", result.stderr)
                finally:
                    path.write_bytes(original)

    def test_check_rejects_invalid_manifest_inventory(self):
        manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        files = manifest["files"]
        variants = {
            "missing XML": [entry for entry in files if entry["path"] != "acceptance/data/orders.xml"],
            "missing XSD": [entry for entry in files if entry["path"] != "acceptance/data/schema.xsd"],
            "duplicate": [*files[:-1], files[0]],
            "outside node": [*files[:-1], files[-1] | {"path": "../external.xml"}],
        }
        for change, entries in variants.items():
            with self.subTest(change=change):
                self.manifest_path.write_text(json.dumps(manifest | {"files": entries}), encoding="utf-8")
                result = self.check()
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("IMPORTS_XML_ORACLE_MANIFEST_INVALID", result.stderr)

    def test_check_rejects_fixture_symlink_outside_node(self):
        schema = self.node / "acceptance/data/schema.xsd"
        outside = schema.rename(self.node.parent / "outside.xsd")
        schema.symlink_to(outside)
        result = self.check()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("IMPORTS_XML_ORACLE_MANIFEST_INVALID", result.stderr)

    def test_check_rejects_manifest_column_drift(self):
        manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        first, *rest = manifest["reference_output"]["columns"]
        variants = {
            "name": [first | {"name": "wrong_name"}, *rest],
            "label": [first | {"label": "wrong_label"}, *rest],
            "type": [first | {"type": "integer"}, *rest],
            "order": [rest[0], first, *rest[1:]],
        }
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

        for change, columns in variants.items():
            with self.subTest(change=change):
                manifest["reference_output"]["columns"] = columns
                self.manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                result = self.check()
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("IMPORTS_XML_ORACLE_MANIFEST_MISMATCH", result.stderr)


if __name__ == "__main__":
    unittest.main()
