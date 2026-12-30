import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class DelimitedImportOracleTest(unittest.TestCase):
    def test_decodes_quoted_fields_and_preserves_string_ids(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE])
        self.assertEqual(actual, (
            'Code,Description,Units,Price\n'
            '0007,"Чай, зелёный",3,2.5\n'
            '0010,"Набор ""Утро"", малый",NULL,-1.25\n'
            '0000,NULL,0,NULL\n'
            '07,shown as null,-2,0.125\n'
        ).encode("utf-8"))

    def test_reads_new_values_without_coercing_the_code(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "replacement.csv"
            source.write_bytes(b'Code,Description,Units,Price\n004,"black, red",NULL,003.125\n')
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source])
        self.assertEqual(actual, b'Code,Description,Units,Price\n004,"black, red",NULL,3.125\n')
