import csv
import io
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class CoarseClassesApplyOracleTest(unittest.TestCase):
    def test_scoring_retains_holdout_order_nulls_and_training_statistics(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        rows = list(csv.DictReader(io.StringIO(actual)))
        self.assertEqual(
            [
                (r["RowID"], r["Segment"], r["Segment_ClassNum"], r["Segment_ClassMark"], r["Target"], r["Note"])
                for r in rows
            ],
            [("105", "B", "1", "[B]", "?", ""), ("101", "A", "0", "[A]", "?", "?"),
             ("112", "B", "1", "[B]", "?", "после, обучения"), ("102", "A", "0", "[A]", "?", "keep")],
        )
        self.assertEqual(len(rows), 4)
        for row, ratio in zip(rows, (25 / 7, 14 / 5, 25 / 7, 14 / 5), strict=True):
            self.assertAlmostEqual(float(row["Segment_ClassSignificant"]), 18 / 35 * math.log(ratio), places=13)

    def test_reversing_training_events_changes_the_class_at_apply(self):
        train = ORACLE.parent / "inputs/train.csv"
        holdout = ORACLE.parent / "inputs/holdout.csv"
        with tempfile.TemporaryDirectory() as directory:
            swapped = Path(directory) / "train.csv"
            with train.open(encoding="utf-8", newline="") as source, swapped.open("w", encoding="utf-8", newline="") as out:
                reader = csv.DictReader(source)
                writer = csv.DictWriter(out, fieldnames=reader.fieldnames)
                writer.writeheader()
                for row in reader:
                    row["Target"] = {"yes": "no", "no": "yes"}[row["Target"]]
                    writer.writerow(row)
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, swapped, holdout], encoding="utf-8")
        self.assertEqual([r["Segment_ClassNum"] for r in csv.DictReader(io.StringIO(actual))], ["0", "1", "0", "1"])
