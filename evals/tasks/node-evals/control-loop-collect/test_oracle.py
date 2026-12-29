import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import collect
else:
    from oracle import collect


class LoopTest(unittest.TestCase):
    def test_every_iteration_in_source_order_including_duplicates(self):
        output = subprocess.check_output([sys.executable, Path(__file__).with_name("oracle.py")], text=True)
        self.assertEqual(output, (
            "PageNo,Limit,Skip,LastIndex\n"
            "8,4,21,24\n"
            "1,1,0,0\n"
            "5,9,12,20\n"
            "8,4,21,24\n"
            "2,3,1,3\n"
        ))

    def test_limit_one_includes_the_starting_offset(self):
        self.assertEqual(list(collect([["90", "1", "17"]])), [(90, 1, 17, 17)])

    def test_invalid_page_cannot_be_silently_skipped(self):
        for row in [["5", "?", "7"], ["5", "0", "7"], ["5", "1", "-1"], ["5", "1"]]:
            with self.assertRaises(ValueError):
                list(collect([row]))
