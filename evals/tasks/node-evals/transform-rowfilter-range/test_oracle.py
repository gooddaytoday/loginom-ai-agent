import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class RowFilterOracleTest(unittest.TestCase):
    def test_selects_both_branches_in_input_order(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["RequestID", "Region", "Amount", "Note"],
            ["34", "North", "10.5", "нижняя граница"],
            ["88", "Review", "?", "ручная, проверка"],
            ["21", "North", "20.49", "внутри диапазона"],
            ["9", "North", "15", "?"],
        ])

    def test_keeps_header_when_no_rows_match(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "requests.csv"
            source.write_text("RequestID,Region,Amount,Note\n1,Review,0,known\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        self.assertEqual(actual, "RequestID,Region,Amount,Note\n")
