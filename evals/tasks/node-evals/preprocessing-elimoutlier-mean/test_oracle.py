import csv
import io
import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import replacements
else:
    from oracle import replacements


class MeanTest(unittest.TestCase):
    def test_population_sd_and_normal_mean(self):
        # 32 exceeds the population threshold (31.56), but not the sample threshold (32.73).
        output = subprocess.check_output([sys.executable, Path(__file__).with_name("oracle.py")], text=True)
        rows = list(csv.reader(io.StringIO(output)))
        self.assertEqual(rows[0], ["RowID", "X", "Note"])
        self.assertEqual([r[0] for r in rows[1:]], list(map(str, range(1, 11))))
        self.assertEqual([r[2] for r in rows[1:]], ["zero", "peak", "a", "b", "missing", "c", "spike", "d", "e", "f"])
        expected = [0, 19 / 7, 2, 2, None, 3, 19 / 7, 4, 2, 6]
        for row, value in zip(rows[1:], expected):
            if value is None:
                self.assertEqual(row[1], "?")
            else:
                self.assertAlmostEqual(float(row[1]), value, delta=1e-10)

    def test_both_tails_and_missing_value(self):
        self.assertEqual(replacements([-10, 2, 3, None, 4, 16]), [3, 2, 3, None, 4, 3])

    def test_no_spread(self):
        self.assertEqual(replacements([4, 4, None]), [4, 4, None])
