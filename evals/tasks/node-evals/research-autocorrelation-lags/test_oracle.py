import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class AutocorrelationOracleTest(unittest.TestCase):
    def test_count_is_capped_and_starts_with_lag_zero(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        rows = list(csv.DictReader(io.StringIO(actual)))
        self.assertEqual(list(rows[0]), ["Lag", "X_ACF", "X_StdErr", "X_Significant"])
        self.assertEqual([row["Lag"] for row in rows], ["0", "1", "2", "3", "4", "5"])
        acf = [1, -5 / 6, 2 / 3, -1 / 2, 1 / 3, -1 / 6]
        for index, row in enumerate(rows):
            variance = 0 if index == 0 else (1 + 2 * sum(r * r for r in acf[1:index])) / 6
            self.assertAlmostEqual(float(row["X_ACF"]), acf[index], places=13)
            self.assertAlmostEqual(float(row["X_StdErr"]) ** 2, variance, places=13)
        self.assertEqual([row["X_Significant"] for row in rows], ["true", "true", "true", "false", "false", "false"])

    def test_recomputes_centered_products_for_another_series(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text("RowID,X\n3,1\n2,3\n4,7\n1,5\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual([float(r["X_ACF"]) for r in csv.DictReader(io.StringIO(actual))], [1, 0.15, -0.5, -0.15])
