import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class FormattedExportOracleTest(unittest.TestCase):
    def test_exact_utf8_delimiters_header_quotes_and_nulls(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE])
        self.assertEqual(actual, (
            'Parcel;Note;Quantity\n'
            'BX-1;"Восток; склад";4\n'
            'BX-2;"Передать ""лично""";?\n'
            'BX-3;?;0\n'
            'BX-4;ящик, бумага;-2\n'
        ).encode("utf-8"))

    def test_converts_null_marker_and_doubles_quotes_in_fresh_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "replacement.csv"
            source.write_bytes(b'Parcel,Note,Quantity\nP-2,"dock; ""west""",NULL\nP-3,,0\n')
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source])
        self.assertEqual(actual, b'Parcel;Note;Quantity\nP-2;"dock; ""west""";?\nP-3;;0\n')
