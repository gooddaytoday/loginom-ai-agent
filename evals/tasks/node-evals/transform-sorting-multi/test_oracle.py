import csv
from pathlib import Path
import unittest

from oracle import calculate

ROOT = Path(__file__).resolve().parent


class SortingTests(unittest.TestCase):
    def setUp(self):
        with (ROOT / "inputs/sort-readings.csv").open(encoding="utf-8", newline="") as stream:
            self.source = list(csv.DictReader(stream))

    def test_orders_batches_numerically_with_null_first(self):
        batches = [row["Batch"] for row in calculate(self.source)]
        self.assertEqual(batches, [None, None, None, -1, 0, 0, 2, 2, 2, 2, 10])

    def test_orders_priority_descending_then_row_id_ascending_without_losing_rows(self):
        rows = calculate(self.source)

        self.assertEqual([row["RowID"] for row in rows], [22, 11, 25, 5, 13, 8, 18, 44, 31, 19, 12])
        self.assertCountEqual(
            [tuple(row.values()) for row in rows],
            [(int(row["RowID"]), None if row["Batch"] == "?" else int(row["Batch"]),
              int(row["Priority"])) for row in self.source],
        )
