import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class UnionOracleTest(unittest.TestCase):
    def test_stacks_by_name_preserving_duplicates_values_and_order(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["BatchID", "Code", "Value"],
            ["8", "0007", "12.25"],
            ["3", "A-2", "?"],
            ["5", "?", "0"],
            ["8", "0007", "12.25"],
            ["2", "B,1", "-1.5"],
            ["4", "0000", "0"],
        ])

    def test_empty_main_still_uses_main_column_order(self):
        with tempfile.TemporaryDirectory() as directory:
            main = Path(directory) / "main.csv"
            appended = Path(directory) / "append.csv"
            main.write_text("BatchID,Code,Value\n", encoding="utf-8")
            appended.write_text("Code,Value,BatchID\n0123,1.25,42\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, main, appended], encoding="utf-8")

        self.assertEqual(actual, "BatchID,Code,Value\n42,0123,1.25\n")
