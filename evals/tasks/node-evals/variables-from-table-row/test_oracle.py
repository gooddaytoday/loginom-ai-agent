import csv
import subprocess
import sys
import unittest
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory



CASE = Path(__file__).resolve().parent


class FromTableOracleTest(unittest.TestCase):
    def test_first_physical_row_and_requested_fields(self):
        result = subprocess.check_output(
            [sys.executable, CASE / "oracle.py"], encoding="utf-8"
        )
        self.assertEqual(
            list(csv.reader(StringIO(result))),
            [
                ["Region", "Enabled", "Units", "Rate"],
                ["Север", "False", "12", "0.125"],
            ],
        )

    def test_reordering_input_changes_the_selected_row(self):
        with TemporaryDirectory() as directory:
            original = (CASE / "inputs" / "source-rows.csv").read_text(encoding="utf-8")
            header, first, second, third = original.splitlines()
            rows = Path(directory) / "rows.csv"
            rows.write_text("\n".join([header, third, first, second, ""]), encoding="utf-8")
            result = subprocess.check_output(
                [sys.executable, CASE / "oracle.py", rows], encoding="utf-8"
            )
        self.assertEqual(
            list(csv.reader(StringIO(result)))[1], ["Запад", "True", "8", "1.25"]
        )
