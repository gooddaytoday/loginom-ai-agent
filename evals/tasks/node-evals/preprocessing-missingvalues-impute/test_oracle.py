import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class ImputationOracleTest(unittest.TestCase):
    def test_replaces_only_nulls_in_each_configured_field(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["RowID", "Amount", "Count", "Label", "Keep"],
            ["30", "2.5", "4", "unknown", "?"],
            ["9", "0", "0", "", "alpha"],
            ["17", "8.5", "0", "null", "beta"],
            ["3", "2.5", "0", "ok", "?"],
            ["62", "-1", "2", "zero", "delta"],
            ["14", "2.5", "-2", "unknown", "zeta"],
        ])

    def test_all_null_mean_stays_null_but_zero_and_constant_fill(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "measurements.csv"
            source.write_text("RowID,Amount,Count,Label,Keep\n2,?,?,?,?\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, row = csv.reader(io.StringIO(actual))
        self.assertEqual(row, ["2", "?", "0", "unknown", "?"])
