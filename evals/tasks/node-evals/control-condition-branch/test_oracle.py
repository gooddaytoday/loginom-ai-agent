import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class ConditionOracleTest(unittest.TestCase):
    def test_each_selected_output_has_the_input_table_unchanged(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["OrderID", "Region", "Amount", "Paid", "Note"],
            ["34", "West", "7.25", "true", 'доставка, "срочно"'],
            ["19", "East", "?", "false", ""],
            ["34", "East", "-2.5", "?", "?"],
            ["27", "?", "0", "true", "проверка"],
        ])

    def test_preserves_an_alternative_row_with_multiline_text(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text(
                'OrderID,Region,Amount,Paid,Note\n7,West,0,false,"two\nlines"\n',
                encoding="utf-8",
            )
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, row = csv.reader(io.StringIO(actual))
        self.assertEqual(row, ["7", "West", "0", "false", "two\nlines"])
