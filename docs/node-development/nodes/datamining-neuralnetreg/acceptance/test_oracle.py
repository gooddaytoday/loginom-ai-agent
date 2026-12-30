"""Exercise the Stage 0 oracle against synthetic readbacks."""

import csv
import json
from math import sqrt
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
ORACLE = HERE / "oracle.py"
PREDICTION = "Y_predicted"
LABEL = "Y|Прогноз"


def synthetic_table(filename):
    with (HERE / "data" / filename).open(encoding="utf-8", newline="") as stream:
        rows = [
            {
                PREDICTION: float(row["Y"]),
                "RowID": int(row["RowID"]),
                "X": float(row["X"]),
                "Y": float(row["Y"]),
                "IsTest": row["IsTest"] == "true",
            }
            for row in csv.DictReader(stream)
        ]
    return {
        "columns": [
            {"name": PREDICTION, "label": LABEL, "type": "real"},
            {"name": "RowID", "label": "RowID", "type": "integer"},
            {"name": "X", "label": "X", "type": "real"},
            {"name": "Y", "label": "Y", "type": "real"},
            {"name": "IsTest", "label": "IsTest", "type": "boolean"},
        ],
        "rows": rows,
    }


class OracleTests(unittest.TestCase):
    def setUp(self):
        self.actual = {
            "outputs": [synthetic_table("replace.csv")],
            "checkpoints": {
                "initial_train": synthetic_table("train.csv"),
                "holdout": synthetic_table("holdout.csv"),
            },
        }
        checkpoints = self.actual["checkpoints"]
        checkpoints["holdout"]["TrainSamples"] = len(checkpoints["initial_train"]["rows"])

    def check_actual(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "actual.json"
            path.write_text(json.dumps(self.actual), encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(ORACLE), "--actual", str(path)],
                capture_output=True,
                text=True,
            )

    def test_accepts_observed_schema_for_all_three_readbacks(self):
        result = self.check_actual()
        self.assertEqual(result.returncode, 0, result.stderr)
        metrics = json.loads(result.stdout)
        self.assertEqual(set(metrics), {"initial_train", "holdout", "replacement"})
        for table_metrics in metrics.values():
            self.assertEqual(table_metrics["rmse"], 0)

    def test_rejects_incorrect_holdout_training_sample_count(self):
        holdout = self.actual["checkpoints"]["holdout"]
        for count in (len(holdout["rows"]), 40, 42, "41", 41.0, True, None):
            with self.subTest(count=count):
                holdout["TrainSamples"] = count
                result = self.check_actual()
                self.assertEqual(result.returncode, 1)
                self.assertIn("checkpoints.holdout.TrainSamples", result.stderr)

    def test_requires_holdout_training_sample_count(self):
        del self.actual["checkpoints"]["holdout"]["TrainSamples"]
        result = self.check_actual()
        self.assertEqual(result.returncode, 1)
        self.assertIn("checkpoints.holdout.TrainSamples", result.stderr)

    def test_rejects_prediction_column_in_last_position(self):
        columns = self.actual["outputs"][0]["columns"]
        columns.append(columns.pop(0))
        result = self.check_actual()
        self.assertEqual(result.returncode, 1)
        self.assertIn("output schema, field order or row count differs", result.stderr)

    def test_rejects_prediction_label_as_technical_name(self):
        table = self.actual["outputs"][0]
        table["columns"][0]["name"] = LABEL
        for row in table["rows"]:
            row[LABEL] = row.pop(PREDICTION)
        result = self.check_actual()
        self.assertEqual(result.returncode, 1)
        self.assertIn("output schema, field order or row count differs", result.stderr)

    def test_cold_tolerance_applies_only_to_replacement_prediction(self):
        result = subprocess.run(
            [sys.executable, str(ORACLE)], capture_output=True, text=True, check=True
        )
        reference = json.loads(result.stdout)
        replacement = reference["outputs"][0]
        limit = sqrt(len(replacement["rows"])) * reference["rmse_limit"]
        tolerances = {
            column["name"]: column["tolerance"]
            for column in replacement["columns"]
            if "tolerance" in column
        }
        self.assertEqual(tolerances, {PREDICTION: {"abs": limit}})
        for table in reference["checkpoints"].values():
            self.assertTrue(all("tolerance" not in column for column in table["columns"]))


if __name__ == "__main__":
    unittest.main()
