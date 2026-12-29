import csv
import io
import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import bin_fields
else:
    from oracle import bin_fields


class BinningTest(unittest.TestCase):
    def test_full_schema_and_native_order(self):
        output = subprocess.check_output([sys.executable, Path(__file__).with_name("oracle.py")], text=True)
        rows = list(csv.reader(io.StringIO(output)))
        self.assertEqual(rows[0], [
            "RowID", "X", "X_BinsID", "X_Number", "X_Label", "X_LowBound", "X_UppBound",
            "X_LowBoundIncl", "X_UppBoundIncl", "X_LowLimOpen", "X_UppLimOpen", "X_OutOfBins", "Note",
        ])
        self.assertEqual([r[0] for r in rows[1:]], list("12345678"))
        self.assertEqual([r[1] for r in rows[1:]], ["0", "10", "10.5", "10", "20", "?", "9.5", "5"])
        self.assertEqual([r[-1] for r in rows[1:]], ["start", "boundary", "right", "tie", "end", "?", "left", ""])
        lower = ["X", "0", "[0..10]", "0", "10", "True", "True", "False", "False", "0"]
        upper = ["X", "1", "(10..20]", "10", "20", "False", "True", "False", "False", "0"]
        missing = ["X", "?", "?", "?", "?", "?", "?", "False", "False", "?"]
        self.assertEqual([r[2:-1] for r in rows[1:]], [lower, lower, upper, lower, upper, missing, lower, lower])

    def test_exact_cut_and_neighbours(self):
        self.assertEqual([bin_fields(x)[1] for x in ("9.9999999999999999", "10", "10.0000000000000001")], [0, 0, 1])

    def test_outside_fixture_range_is_not_silently_clipped(self):
        for x in ("-1", "21"):
            with self.assertRaises(ValueError):
                bin_fields(x)
