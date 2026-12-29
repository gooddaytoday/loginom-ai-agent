import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")
HEADER = ["Region", "RowCount", "Total", "MinAmount", "MaxAmount", "MeanAmount"]


class GroupingOracleTest(unittest.TestCase):
    def test_counts_null_rows_but_excludes_null_from_numeric_aggregates(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["Alpha", "5", "17", "-4", "12", "4.25"],
            ["Beta", "3", "18", "2", "8", "6"],
            ["Gamma", "1", "-5", "-5", "-5", "-5"],
        ])

    def test_recomputes_negative_average_and_keeps_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text("Region,Amount\nSolo,0\nSolo,NULL\nSolo,-3\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["Solo", "3", "-3", "-3", "0", "-1.5"],
        ])
