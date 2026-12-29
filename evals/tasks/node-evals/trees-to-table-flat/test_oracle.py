import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class TreeToTableOracleTest(unittest.TestCase):
    def test_flattens_items_in_tree_order_without_repeating_parent_fields(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["id", "active", "sku", "qty", "price", "note"],
            ["9007199254741011", "false", "K-2", "3", "2.75", "?"],
            ["?", "?", "A-1", "0", "0.5", ""],
            ["?", "?", "K-2", "2", "1.25", 'синий, "S"'],
            ["?", "?", "B-3", "1", "0.25", "?"],
        ])

    def test_reads_an_alternative_document_and_uses_its_first_item(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            with source.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(("RowID", "Document"))
                writer.writerow((2, '{"id":7,"active":true,"items":[{"sku":"Z","qty":1,"price":0.0}]}'))
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, row = csv.reader(io.StringIO(actual))
        self.assertEqual(row, ["7", "true", "Z", "1", "0.0", "?"])
