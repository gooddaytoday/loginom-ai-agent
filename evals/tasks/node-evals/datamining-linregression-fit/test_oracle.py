import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class LinearRegressionOracleTest(unittest.TestCase):
    def test_fits_noisy_points_with_intercept(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["Name", "Y_coefficients"],
            ["<Константа>", "3.1375"],
            ["X", "-1.175"],
        ])

    def test_rounds_repeating_coefficient_only_at_decimal_output(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text("X,Y\n0.1,1\n0.2,2\n0.4,2\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, intercept, slope = csv.reader(io.StringIO(actual))
        self.assertEqual(intercept, ["<Константа>", "1"])
        self.assertEqual(slope, ["X", "2.8571428571428571"])

    def test_rejects_constant_predictor(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "constant.csv"
            source.write_text("X,Y\n1,2\n1,3\n", encoding="utf-8")
            actual = subprocess.run(
                [sys.executable, "-B", ORACLE, source], capture_output=True, check=False,
            )

        self.assertEqual(actual.returncode, 1)
        self.assertEqual(actual.stdout, b"")
