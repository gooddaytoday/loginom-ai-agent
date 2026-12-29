"""Behavioral checks for the exports-xml oracle CLI."""

from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree


HERE = Path(__file__).resolve().parent


class OracleTest(unittest.TestCase):
    def test_check_rejects_schema_that_requires_unmapped_date(self):
        with tempfile.TemporaryDirectory(prefix="exports-xml-") as directory:
            node = Path(directory) / "exports-xml"
            shutil.copytree(HERE.parent, node)
            schema = node / "acceptance/data/schema.xsd"
            optional_date = b'<xs:element name="Date" type="xs:date" minOccurs="0"/>'
            original = schema.read_bytes()
            self.assertEqual(original.count(optional_date), 1)
            schema.write_bytes(original.replace(optional_date, optional_date.replace(b'"0"', b'"1"')))

            oracle = [sys.executable, str(node / "acceptance/oracle.py")]
            manifest = subprocess.check_output([*oracle, "--manifest"])
            (node / "fixtures/manifest.json").write_bytes(manifest)
            result = subprocess.run([*oracle, "--check"], capture_output=True, text=True)

            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertIn("xml-source: XSD", result.stderr)

    def test_original_fixtures_pass_and_keep_both_duplicate_rows_in_order(self):
        oracle = [sys.executable, str(HERE / "oracle.py")]
        self.assertIn(b"EXPORTS_XML_ORACLE_OK", subprocess.check_output([*oracle, "--check"]))
        payload = subprocess.check_output([*oracle, "--reference", "duplicates"])
        rows = ElementTree.fromstring(payload).findall("{*}Row")
        self.assertEqual(
            [(row.get("Text"), row.findtext("{*}Details/{*}Value")) for row in rows],
            [("A", "15"), ("A", "5")],
        )


if __name__ == "__main__":
    unittest.main()
