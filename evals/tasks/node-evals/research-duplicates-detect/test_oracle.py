import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")
HEADER = [
    "Duplicate", "DuplicateGroup", "Contradiction", "ContradictionGroup",
    "RowId", "ItemKey", "Status", "Note",
]


class DuplicatesOracleTest(unittest.TestCase):
    def test_marks_all_copies_and_conflicting_rows_and_preserves_unique_rows(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["True", "1", "False", "NULL", "1", "A", "ready", "first source"],
            ["True", "1", "False", "NULL", "2", "A", "ready", "duplicate from another source"],
            ["False", "NULL", "True", "1", "3", "B", "closed", "second source"],
            ["False", "NULL", "False", "NULL", "4", "C", "open", "only source"],
            ["False", "NULL", "True", "1", "5", "B", "open", "third source"],
        ])

    def test_single_row_has_no_flags_or_group_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            source.write_text('RowId,ItemKey,Status,Note\n20,B,open,"one, only"\n', encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            HEADER,
            ["False", "NULL", "False", "NULL", "20", "B", "open", "one, only"],
        ])
