import csv
import subprocess
import sys
import unittest
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory



CASE = Path(__file__).resolve().parent


class ReplaceOracleTest(unittest.TestCase):
    def test_exact_rules_apply_once_and_preserve_unmatched_values(self):
        result = subprocess.check_output(
            [sys.executable, CASE / "oracle.py"], encoding="utf-8"
        )
        self.assertEqual(
            list(csv.reader(StringIO(result))),
            [
                ["Status", "Count", "Enabled", "Empty", "Missing"],
                ["green", "4", "False", "", "?"],
            ],
        )

    def test_case_sensitive_text_and_matching_integer(self):
        with TemporaryDirectory() as directory:
            original = (CASE / "inputs" / "replace-values.csv").read_text(encoding="utf-8")
            values = Path(directory) / "values.csv"
            values.write_text(
                original.replace("string,amber", "string,Amber").replace("integer,4", "integer,3"),
                encoding="utf-8",
            )
            result = subprocess.check_output(
                [sys.executable, CASE / "oracle.py", values], encoding="utf-8"
            )
        self.assertEqual(
            list(csv.reader(StringIO(result)))[1], ["Amber", "11", "False", "", "?"]
        )
