import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class CalculatorOracleTest(unittest.TestCase):
    def test_computes_net_amount_in_source_order(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["LineId", "Qty", "UnitPrice", "Discount", "NetAmount"],
            ["4", "3", "7.25", "2.50", "19.25"],
            ["1", "2", "0.10", "0.05", "0.15"],
            ["3", "0", "9.99", "1.00", "-1.00"],
            ["2", "-2", "4.50", "0.50", "-9.50"],
        ])

    def test_recomputes_changed_inputs_without_rounding_to_cents(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text("LineId,Qty,UnitPrice,Discount\n8,3,0.125,0.250\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual)))[1], ["8", "3", "0.125", "0.250", "0.125"])
