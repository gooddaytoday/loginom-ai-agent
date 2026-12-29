import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class JavaScriptCalculationOracleTest(unittest.TestCase):
    def test_interleaved_accounts_running_balance_and_null(self):
        actual = subprocess.check_output([sys.executable, ORACLE], encoding="utf-8")
        self.assertEqual(
            actual,
            "Id,Account,Balance\n8,007,9\n2,010,-2\n6,007,?\n1,010,-2\n9,007,5\n"
            "4,010,4\n7,007,0\n",
        )

    def test_first_missing_delta_leaves_initial_balance_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "changed.csv"
            fixture.write_text("Id,Account,Delta\n1,001,?\n2,001,-5\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, ORACLE, fixture], encoding="utf-8")
        self.assertEqual(actual, "Id,Account,Balance\n1,001,?\n2,001,-5\n")
