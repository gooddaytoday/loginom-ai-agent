import subprocess
import sys
import unittest
from pathlib import Path


class UngroupDataNullTest(unittest.TestCase):
    def test_skips_null_share_and_keeps_null_item_in_total_order(self):
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("oracle.py"))],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(
            result.stdout,
            "Group,Total,Total_Rounded,Item,OutputValue\n"
            "X,20,20,c,10\n"
            "D,8,8,?,8\n"
            "G,100,100,a,25\n"
            "G,100,100,d,75\n",
        )
