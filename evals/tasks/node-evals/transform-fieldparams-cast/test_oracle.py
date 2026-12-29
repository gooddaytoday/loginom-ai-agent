import csv
from pathlib import Path
import unittest

from oracle import calculate

ROOT = Path(__file__).resolve().parent


class FieldParametersTests(unittest.TestCase):
    def test_select_rename_and_order_fields_preserving_source_rows(self):
        with (ROOT / "inputs/field-parameters.csv").open(encoding="utf-8", newline="") as stream:
            rows = calculate(csv.DictReader(stream))

        self.assertEqual(list(rows[0]), ["Station", "Units", "RowID"])
        self.assertEqual([(row["Station"], row["RowID"]) for row in rows],
                         [("007", 4), ("070", 2), ("009", 9), ("004", 1), ("010", 7)])

    def test_cast_rounds_to_nearest_and_preserves_null(self):
        with (ROOT / "inputs/field-parameters.csv").open(encoding="utf-8", newline="") as stream:
            units = [row["Units"] for row in calculate(csv.DictReader(stream))]

        self.assertEqual(units, [13, -3, -2, 0, None])
