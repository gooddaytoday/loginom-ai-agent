import csv
import subprocess
import sys
import unittest
from io import StringIO
from pathlib import Path



CASE = Path(__file__).resolve().parent


class ColumnUnionOracleTest(unittest.TestCase):
    def test_three_inputs_keep_values_and_allocate_unique_names(self):
        result = subprocess.check_output(
            [sys.executable, CASE / "oracle.py"], encoding="utf-8"
        )
        self.assertEqual(
            list(csv.reader(StringIO(result))),
            [
                ["a0", "title", "empty", "a1", "title_1", "ratio", "a2", "zero", "flag", "missing"],
                ["11", "Север", "", "29", "Юг", "0.125", "37", "0", "False", "?"],
            ],
        )

    def test_reordering_ports_changes_which_value_claims_a_name(self):
        inputs = CASE / "inputs"
        result = subprocess.check_output(
            [
                sys.executable,
                CASE / "oracle.py",
                inputs / "union-left.csv",
                inputs / "union-third.csv",
                inputs / "union-right.csv",
            ],
            encoding="utf-8",
        )
        self.assertEqual(
            list(csv.reader(StringIO(result))),
            [
                ["a0", "title", "empty", "a1", "zero", "flag", "missing", "a2", "title_1", "ratio"],
                ["11", "Север", "", "37", "0", "False", "?", "29", "Юг", "0.125"],
            ],
        )
