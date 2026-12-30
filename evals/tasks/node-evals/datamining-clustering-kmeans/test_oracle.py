import csv
import io
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class KMeansOracleTest(unittest.TestCase):
    def test_orders_assignments_and_labels_by_centers(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        rows = list(csv.reader(io.StringIO(actual)))
        self.assertEqual(rows[0], ["RowID", "ClusterLabel", "CenterX", "CenterY", "Distance"])
        self.assertEqual([row[:4] for row in rows[1:]], [
            ["10", "left", "-11", "-6"],
            ["20", "left", "-11", "-6"],
            ["30", "right", "11", "2"],
            ["40", "right", "11", "2"],
        ])
        for row, expected in zip(rows[1:], [2, 2, math.sqrt(2), math.sqrt(2)], strict=True):
            self.assertAlmostEqual(float(row[4]), expected)

    def test_moving_a_point_changes_the_center_and_distances(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            points = ORACLE.with_name("inputs").joinpath("points.csv").read_text(encoding="utf-8")
            source.write_text(points.replace("-9.0,-6.0", "-7.0,-6.0"), encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        self.assertEqual(actual.splitlines()[1:3], ["10,left,-10,-6,3", "20,left,-10,-6,3"])
