import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class QualityMetricsOracleTest(unittest.TestCase):
    def test_numeric_outlier_and_empty_string_mode_in_native_summary(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        header, numeric, text = csv.reader(io.StringIO(actual))
        self.assertEqual(header, [f"Col{index}" for index in range(10)])
        self.assertEqual(numeric[:7], ["1", "Value", "Целый", "Непрерывный", "1", "1", "0"])
        self.assertAlmostEqual(float(numeric[7]), 12 / 11, places=13)
        self.assertEqual(numeric[8:], ["1.2", "0"])
        self.assertEqual(text, ["2", "Note", "Строковый", "Дискретный", "2", "0", "0", "?", "", "?"])

    def test_upper_median_and_extreme_are_computed_from_changed_inputs(self):
        fixtures = (
            ("Value,Note\n1,B\n2,B\n3,A\n4,?\n", ["0", "0", "0", "2.5", "3.5", "3"]),
            ("Value,Note\n" + "0,A\n" * 27 + "28,B\n", ["0", "0", "1", "1", "2.33333333333333", "0"]),
        )
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            for fixture, expected in fixtures:
                with self.subTest(expected=expected):
                    source.write_text(fixture, encoding="utf-8")
                    actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
                    _, numeric, _ = csv.reader(io.StringIO(actual))
                    self.assertEqual(numeric[4:], expected)
