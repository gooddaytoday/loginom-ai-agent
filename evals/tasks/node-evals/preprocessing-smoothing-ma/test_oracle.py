import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class MovingAverageOracleTest(unittest.TestCase):
    def test_adjacent_windows_keep_both_original_rows(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(
            actual,
            "Window,Position,X,X_S\n"
            "1,1,4,1.5\n1,2,-1,1.5\n2,1,-1,4\n2,2,9,4\n3,1,9,5.5\n"
            "3,2,2,5.5\n4,1,2,-1.5\n4,2,-5,-1.5\n5,1,-5,-2\n5,2,1,-2\n",
        )

    def test_means_are_calculated_from_input_in_file_order(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "windows.csv"
            source.write_text("Window,Position,X\n8,1,0.5\n8,2,-0.5\n2,1,-0.5\n2,2,2\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual(actual, "Window,Position,X,X_S\n8,1,0.5,0\n8,2,-0.5,0\n2,1,-0.5,0.75\n2,2,2,0.75\n")
