import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class LgdRoundtripOracleTest(unittest.TestCase):
    def test_roundtrip_preserves_rows_text_and_missing_amount(self):
        actual = subprocess.check_output([sys.executable, ORACLE], encoding="utf-8")
        self.assertEqual(
            actual,
            'Id,Code,Amount\n8,007,12.5\n2,"Юг, склад",?\n5,014,0\n3,007,-2.25\n',
        )

    def test_oracle_reads_the_supplied_source(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "changed.csv"
            fixture.write_text("Id,Code,Amount\n9,009,0\n9,009,0\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, ORACLE, fixture], encoding="utf-8")
        self.assertEqual(actual, "Id,Code,Amount\n9,009,0\n9,009,0\n")
