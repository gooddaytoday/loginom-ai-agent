import csv
import io
import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import pearson
else:
    from oracle import pearson


class PairsTest(unittest.TestCase):
    def test_order_labels_and_pairwise_exclusion(self):
        output = subprocess.check_output([sys.executable, Path(__file__).with_name("oracle.py")], text=True)
        rows = list(csv.reader(io.StringIO(output)))
        self.assertEqual(rows[0], ["ColSet1", "ColSet1_Label", "ColSet2", "ColSet2_Label", "Pirson"])
        # Independent check with statistics.correlation on 8, 7, 7 and 6 joint observations.
        expected = [("X", "Z", -1), ("Y", "Z", -0.4313895869721605),
                    ("X", "W", 0.4718986715009733), ("Y", "W", 0.09340585524029058)]
        self.assertEqual(len(rows), 5)
        for row, (x, y, coefficient) in zip(rows[1:], expected):
            self.assertEqual(row[:-1], [x, x, y, y])
            self.assertAlmostEqual(float(row[-1]), coefficient, delta=1e-12)

    def test_zero_variance_is_null(self):
        self.assertIsNone(pearson([(1, 5), (2, 5), (3, 5)]))

    def test_zero_correlation_is_numeric(self):
        self.assertEqual(pearson([(1, 2), (2, 1), (3, 2)]), 0)
