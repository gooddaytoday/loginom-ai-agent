import csv
import io
from pathlib import Path
import subprocess
import sys
import unittest


class ColUnionNamedOracleTest(unittest.TestCase):
    def test_named_output_keeps_column_sources_and_row_positions(self):
        result = subprocess.check_output(
            [sys.executable, Path(__file__).with_name("oracle.py")], encoding="utf-8"
        )
        self.assertEqual(list(csv.reader(io.StringIO(result))), [
            ["RowID", "AttachedCode", "MainCode", "Rate", "Amount"],
            ["21", "K1", "K2", "0.5", "0"],
            ["11", "K2", "K1", "?", "12.5"],
            ["31", "?", "K3", "?", "?"],
        ])
