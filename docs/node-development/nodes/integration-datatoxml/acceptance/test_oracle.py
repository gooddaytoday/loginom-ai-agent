import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


HERE = Path(__file__).resolve().parent
ORDERS = "orders.csv"
TYPES = "types-escaping.csv"
WHEN = "2024-02-29T23:30:01.250000+03:00"


class OracleCheckTest(unittest.TestCase):
    def check_xml(self, case, original, replacement, error=None):
        reference = json.loads((HERE / "expected.json").read_text(encoding="utf-8"))
        record = reference["cases"][case]["single"][0]
        self.assertIn(original, record["xml"])
        record["xml"] = record["xml"].replace(original, replacement, 1)

        with TemporaryDirectory() as directory:
            expected = Path(directory) / "expected.json"
            expected.write_text(json.dumps(reference), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, HERE / "oracle.py", "--check", "--expected", expected],
                capture_output=True,
                text=True,
            )

        self.assertEqual(result.returncode, 0 if error is None else 1, result.stdout + result.stderr)
        if error is None:
            self.assertEqual(result.stdout.strip(), "DATA_TO_XML_ORACLE_OK")
        else:
            self.assertIn("ORACLE_MISMATCH: " + error, result.stderr)

    def test_code_uses_all_text(self):
        with self.subTest(value=10):
            self.check_xml(ORDERS, "<Code>10</Code>", "<Code>1<!-- split -->0</Code>")
        with self.subTest(value=100):
            self.check_xml(
                ORDERS, "<Code>10</Code>", "<Code>10<!-- split -->0</Code>",
                "semantic reference differs",
            )

    def test_when_preserves_fractional_precision(self):
        with self.subTest(fraction=".2500000"):
            self.check_xml(TYPES, WHEN, "2024-02-29T23:30:01.2500000+03:00")
        with self.subTest(fraction=".2500001"):
            self.check_xml(
                TYPES, WHEN, "2024-02-29T23:30:01.2500001+03:00",
                "semantic reference differs",
            )

    def test_when_uses_all_text_and_preserves_offset(self):
        self.check_xml(TYPES, WHEN, "2024-02-29T23:30:01.25<?split?>0000+03:00")
        for value in ("2024-02-29T23:30:01.250000+04:00", "2024-02-29T20:30:01.250000Z"):
            with self.subTest(value=value):
                self.check_xml(TYPES, WHEN, value, "semantic reference differs")

    def test_date_uses_all_text(self):
        with self.subTest(offset=None):
            self.check_xml(TYPES, "<Date>2024-02-29</Date>", "<Date>2024-02-<!-- split -->29</Date>")
        with self.subTest(offset="+03:00"):
            self.check_xml(
                TYPES, "<Date>2024-02-29</Date>", "<Date>2024-02-29<!-- split -->+03:00</Date>",
                "semantic reference differs",
            )

    def test_invalid_xsd_content_is_rejected(self):
        self.check_xml(ORDERS, "<Code>10</Code>", "<Code>10<!-- split -->x</Code>", "Element ")

    def test_doctype_is_rejected(self):
        self.check_xml(ORDERS, "<Order ", "<!DOCTYPE Order []><Order ", "unexpected document type declaration")


if __name__ == "__main__":
    unittest.main()
