import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class LogisticRegressionOracleTest(unittest.TestCase):
    def assert_predictions(self, source, expected):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")
        rows = list(csv.reader(io.StringIO(actual)))
        self.assertEqual(rows[0], ["RowID", "Target_predicted", "PredictionProbability"])
        self.assertEqual([int(row[0]) for row in rows[1:]], list(expected))
        for row_id, predicted, probability in rows[1:]:
            expected_class, expected_probability = expected[int(row_id)]
            self.assertEqual(predicted, expected_class)
            self.assertAlmostEqual(float(probability), expected_probability, places=12)

    def test_fits_the_event_and_applies_the_requested_threshold(self):
        self.assert_predictions(ORACLE.with_name("inputs") / "train.csv", {
            8: ("yes", 0.8), 3: ("no", 0.5), 11: ("no", 2 / 3),
            1: ("no", 0.5), 5: ("no", 2 / 3), 6: ("yes", 0.8),
            9: ("yes", 0.8), 7: ("no", 2 / 3), 4: ("yes", 0.8),
            10: ("yes", 0.8),
        })

    def test_reversing_training_labels_reverses_the_fitted_slope(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "changed.csv"
            with (ORACLE.with_name("inputs") / "train.csv").open(encoding="utf-8") as original:
                rows = list(csv.reader(original))
            with source.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(rows[0])
                for row_id, x, label in rows[1:]:
                    writer.writerow((row_id, x, {"yes": "no", "no": "yes"}[label]))

            self.assert_predictions(source, {
                8: ("no", 0.2), 3: ("no", 0.5), 11: ("no", 1 / 3),
                1: ("no", 0.5), 5: ("no", 1 / 3), 6: ("no", 0.2),
                9: ("no", 0.2), 7: ("no", 1 / 3), 4: ("no", 0.2),
                10: ("no", 0.2),
            })
