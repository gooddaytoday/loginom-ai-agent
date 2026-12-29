import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class PythonCalculationOracleTest(unittest.TestCase):
    def test_integer_arithmetic_with_missing_and_zero_inputs(self):
        actual = subprocess.check_output([sys.executable, ORACLE], encoding="utf-8")
        self.assertEqual(
            actual,
            "Id,GrossCents,NetCents\n8,597,572\n3,?,?\n6,0,0\n5,500,500\n2,?,?\n1,398,413\n",
        )

    def test_discount_is_subtracted_even_when_gross_is_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "changed.csv"
            fixture.write_text("Id,Quantity,UnitCents,DiscountCents\n2,0,50,12\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, ORACLE, fixture], encoding="utf-8")
        self.assertEqual(actual, "Id,GrossCents,NetCents\n2,0,-12\n")
