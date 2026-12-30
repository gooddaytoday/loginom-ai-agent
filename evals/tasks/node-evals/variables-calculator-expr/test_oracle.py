import csv
import subprocess
import sys
import unittest
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory



CASE = Path(__file__).resolve().parent


class CalculatorOracleTest(unittest.TestCase):
    def test_ordered_outputs_depend_on_hidden_expression(self):
        result = subprocess.check_output(
            [sys.executable, CASE / "oracle.py"], encoding="utf-8"
        )
        self.assertEqual(
            list(csv.reader(StringIO(result))),
            [
                ["remainder", "amount", "title", "below_limit"],
                ["0", "2.375", "Квартал итог", "True"],
            ],
        )

    def test_changed_literals_drive_all_dependent_values(self):
        with TemporaryDirectory() as directory:
            values = Path(directory) / "values.csv"
            values.write_text("units,rate,label\n12,2.5,Месяц\n", encoding="utf-8")
            result = subprocess.check_output(
                [sys.executable, CASE / "oracle.py", values], encoding="utf-8"
            )
        self.assertEqual(
            list(csv.reader(StringIO(result)))[1],
            ["8", "67.5", "Месяц итог", "False"],
        )
