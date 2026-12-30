"""Behavioral checks for the exports-xml oracle CLI."""

import csv
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree


HERE = Path(__file__).resolve().parent


class OracleTest(unittest.TestCase):
    def test_reference_preserves_csv_text_line_endings(self):
        texts = ["a\rb", "a\r\nb", "a\nb"]
        with tempfile.TemporaryDirectory(prefix="exports-xml-") as directory:
            acceptance = Path(directory)
            shutil.copyfile(HERE / "oracle.py", acceptance / "oracle.py")
            data = acceptance / "data"
            data.mkdir()
            with (data / "xml-source.csv").open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(["Id", "Text", "Occurred", "Amount"])
                for index, value in enumerate(texts, 1):
                    writer.writerow([index, value, "2024-02-29T12:30:00.000", "10"])

            oracle = [sys.executable, str(acceptance / "oracle.py")]
            payload = subprocess.check_output([*oracle, "--reference", "xml-source"])
            rows = ElementTree.fromstring(payload).findall("{*}Row")
            self.assertEqual([row.get("Text") for row in rows], texts)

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
