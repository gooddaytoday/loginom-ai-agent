"""Exercise the normalized readback contract through oracle.py --actual."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
PROFILES = ("binary", "multiclass")
STAGES = ("initial", "retrained", "reopened")
MODEL_FIELDS = ("model_id_before_apply", "model_id")


class ReadbackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected = json.loads((HERE / "expected.json").read_text(encoding="utf-8"))
        manifest = HERE.parent / "fixtures" / "manifest.json"
        cls.files = json.loads(manifest.read_text(encoding="utf-8"))["files"]

    def readback(self, profile):
        reference = self.expected["profiles"][profile]
        runs = {}
        for stage, model_id in zip(STAGES, ("model-1", "model-2", "model-2")):
            fit = reference["runs"]["retrained" if stage == "reopened" else stage]
            runs[stage] = {
                "fit_sha256": fit["fit_sha256"],
                "train_rows": fit["train_rows"],
                "node_id": "node-1",
                "model_id_before_apply": model_id,
                "model_id": model_id,
                "rows": [[row_id, label, 0.9] for row_id, label in fit["rows"]],
            }
        return {
            "profile": profile,
            "columns": [*self.expected["columns"], {"name": "Posterior", "type": "real"}],
            "holdout_sha256": self.files[reference["holdout"]["input"]]["sha256"],
            "runs": runs,
        }

    def run_oracle(self, actual):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "readback.json"
            path.write_text(json.dumps(actual), encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(HERE / "oracle.py"), "--actual", str(path)],
                capture_output=True,
                text=True,
            )

    def assert_rejected(self, actual, diagnostic):
        result = self.run_oracle(actual)
        self.assertEqual(result.returncode, 1, (result.stdout, result.stderr))
        self.assertIn(diagnostic, result.stderr)

    def test_accepts_stable_applies_with_retrain_and_reopen(self):
        for profile in PROFILES:
            with self.subTest(profile=profile):
                result = self.run_oracle(self.readback(profile))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_model_change_during_each_apply(self):
        for profile in PROFILES:
            for stage in STAGES:
                with self.subTest(profile=profile, stage=stage):
                    actual = self.readback(profile)
                    actual["runs"][stage]["model_id_before_apply"] = "model-0"
                    self.assert_rejected(actual, f"{stage}: model changed during Apply")

    def test_requires_both_model_ids_for_each_apply(self):
        for profile in PROFILES:
            for stage in STAGES:
                for field in MODEL_FIELDS:
                    for case in ("missing", "empty", "blank", "non-string"):
                        with self.subTest(profile=profile, stage=stage, field=field, case=case):
                            actual = self.readback(profile)
                            run = actual["runs"][stage]
                            if case == "missing":
                                del run[field]
                            else:
                                run[field] = {"empty": "", "blank": " ", "non-string": 1}[case]
                            self.assert_rejected(actual, f"{stage}: missing {field}")

    def test_requires_new_model_after_explicit_retraining(self):
        for profile in PROFILES:
            with self.subTest(profile=profile):
                actual = self.readback(profile)
                for stage in ("retrained", "reopened"):
                    for field in MODEL_FIELDS:
                        actual["runs"][stage][field] = actual["runs"]["initial"][field]
                self.assert_rejected(actual, "model identity mismatch")

    def test_rejects_node_or_model_replacement_after_reopen(self):
        for profile in PROFILES:
            for fields, replacement, diagnostic in (
                (("node_id",), "node-2", "node replaced"),
                (MODEL_FIELDS, "model-3", "model identity mismatch"),
            ):
                with self.subTest(profile=profile, fields=fields):
                    actual = self.readback(profile)
                    for field in fields:
                        actual["runs"]["reopened"][field] = replacement
                    self.assert_rejected(actual, diagnostic)


if __name__ == "__main__":
    unittest.main()
