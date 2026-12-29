import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class BasketRulesOracleTest(unittest.TestCase):
    def test_includes_boundary_rules_and_preserves_direction_and_lift(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["Item_0_A", "Item_0_C", "Support", "Confidence", "Lift"],
            ["A", "B", "0.66666666666666667", "0.8", "1.2"],
            ["B", "A", "0.66666666666666667", "1", "1.2"],
            ["B", "C", "0.5", "0.75", "1.125"],
            ["C", "A", "0.5", "0.75", "0.9"],
            ["C", "B", "0.5", "0.75", "1.125"],
        ])

    def test_counts_distinct_baskets_including_a_basket_with_no_frequent_item(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            transactions = ORACLE.with_name("inputs").joinpath("transactions.csv").read_text(encoding="utf-8")
            source.write_text(transactions + "T01,A\nT07,D\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        self.assertEqual(actual.splitlines()[1:], [
            "A,B,0.57142857142857143,0.8,1.4",
            "B,A,0.57142857142857143,1,1.4",
        ])
