import csv
import io
from pathlib import Path
import subprocess
import sys
import unittest


class EnrichCompositeOracleTest(unittest.TestCase):
    def test_left_join_uses_both_keys_and_distinguishes_empty_from_null(self):
        result = subprocess.check_output(
            [sys.executable, Path(__file__).with_name("oracle.py")], encoding="utf-8"
        )
        self.assertEqual(list(csv.reader(io.StringIO(result))), [
            ["RowID", "Code", "Zone", "RefName"],
            ["1", "1", "A", "north"],
            ["2", "1", "B", "south"],
            ["3", "2", "A", "east"],
            ["4", "3", "A", "?"],
            ["5", "?", "A", "null-code"],
            ["6", "1", "?", "null-zone"],
            ["7", "1", "", "empty-zone"],
        ])
