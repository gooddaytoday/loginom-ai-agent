import csv
from decimal import Decimal
from pathlib import Path
import unittest

from oracle import calculate

ROOT = Path(__file__).resolve().parent


class CollapseTests(unittest.TestCase):
    def setUp(self):
        with (ROOT / "inputs/metric-readings.csv").open(encoding="utf-8", newline="") as stream:
            self.source = list(csv.DictReader(stream))

    def test_expands_non_null_cells_in_configured_order_and_keeps_zero(self):
        cells = [(row_id, metric, value) for row_id, metric, value, _ in calculate(self.source)]

        self.assertEqual(cells, [(30, "Faults", 0), (30, "Count", 5),
                                 (30, "Drift", Decimal("0.75")), (10, "Faults", -1),
                                 (20, "Count", 0), (20, "Drift", Decimal("-1.25"))])

    def test_carries_integer_and_real_subtypes_and_type_codes(self):
        rows = calculate(self.source)

        self.assertEqual([(type(value), kind) for _, _, value, kind in rows],
                         [(int, 4), (int, 4), (Decimal, 3),
                          (int, 4), (int, 4), (Decimal, 3)])
