import subprocess
import sys
import unittest
from pathlib import Path


class SlidingWindowDiffTest(unittest.TestCase):
    def test_retains_input_order_and_preserves_edge_and_source_nulls(self):
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("oracle.py"))],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(
            result.stdout,
            "RowID,Value_H_1,Value,Diff\n"
            "4,?,10,?\n"
            "2,10,3,-7\n"
            "8,3,3,0\n"
            "1,3,?,?\n"
            "6,?,-2,?\n"
            "3,-2,7,9\n",
        )
