import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")
HEADER = ["LeftId", "LKey", "LeftValue", "RightId", "RightValue"]


class LeftJoinOracleTest(unittest.TestCase):
    def test_preserves_left_rows_and_expands_every_matching_pair(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["1", "A", "first", "11", "blue"],
            ["1", "A", "first", "12", "NULL"],
            ["2", "A", "second", "11", "blue"],
            ["2", "A", "second", "12", "NULL"],
            ["3", "B", "left", "14", "green"],
            ["4", "Z", "missing", "NULL", "NULL"],
            ["5", "NULL", "null-key", "13", "linked"],
            ["6", "a", "case", "NULL", "NULL"],
        ])

    def test_does_not_match_missing_key_to_literal_null_text(self):
        with tempfile.TemporaryDirectory() as directory:
            left = Path(directory) / "changed-left.csv"
            right = Path(directory) / "changed-right.csv"
            left.write_text("LeftId,LKey,LeftValue\n20,NULL,blank\n3,null,literal\n", encoding="utf-8")
            right.write_text("RightId,RKey,RightValue\n4,null,text\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, left, right], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["3", "null", "literal", "4", "text"],
            ["20", "NULL", "blank", "NULL", "NULL"],
        ])
