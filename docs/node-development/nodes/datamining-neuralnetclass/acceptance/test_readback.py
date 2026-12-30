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
SUMMARY = {
    "TotalSamples": 36, "TotalSelectedSamples": 36, "TrainSamples": 36,
    "TrainRMSError": 0.01, "TrainClsErrorPercentage": 0.0, "TrainAvgCE": 0.01,
    "GTest_X": 1.0, "GTestDF_X": 1, "GTestPValue_X": 0.1, "MutualInf_X": 0.2,
    "GTest_Y": 1.0, "GTestDF_Y": 1, "GTestPValue_Y": 0.1, "MutualInf_Y": 0.2,
}


class ReadbackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected = json.loads((HERE / "expected.json").read_text(encoding="utf-8"))
        manifest = HERE.parent / "fixtures" / "manifest.json"
        cls.files = json.loads(manifest.read_text(encoding="utf-8"))["files"]

    def readback(self, profile):
        reference = self.expected["profiles"][profile]
        runs = {}
        for stage in STAGES:
            fit = reference["runs"]["retrained" if stage == "reopened" else stage]
            runs[stage] = {
                "fit_sha256": fit["fit_sha256"],
                "train_rows": fit["train_rows"],
                "node_id": "node-1",
                "execution_id": f"execute-{stage}",
                "mode": "apply",
                "settings_applied": False,
                "draft_discarded": True,
                "training": {"status": "not_requested"},
                "summary": {
                    "execution_id": f"execute-{stage}",
                    "values": {**SUMMARY, "TrainRMSError": 0.02 if stage == "initial" else 0.01},
                },
                "rows": [[row_id, label, 0.9] for row_id, label in fit["rows"]],
            }
        runs["retrained"]["retrain"] = [
            {"action": "deactivate", "node_id": "node-1", "verified": True},
            {"action": "teach", "node_id": "node-1", "status": "trained",
             "execution_id": "teach-replacement", "fit_sha256": runs["retrained"]["fit_sha256"]},
        ]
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

    def test_requires_each_apply_proof_without_model_id_substitutes(self):
        for stage in STAGES:
            for field, substitute, diagnostic in (
                ("node_id", 1, "missing node_id"),
                ("execution_id", " ", "missing execution_id"),
                ("mode", "manual", "mode must be apply"),
                ("settings_applied", 0, "settings must remain unapplied"),
                ("draft_discarded", 1, "draft discard must be confirmed"),
                ("training", {"status": "trained"}, "training must be not_requested"),
                ("summary", [], "missing Summary"),
            ):
                for missing in (True, False):
                    with self.subTest(stage=stage, field=field, missing=missing):
                        actual = self.readback("binary")
                        run = actual["runs"][stage]
                        run.update(model_id_before_apply="legacy-model", model_id="legacy-model")
                        if missing:
                            del run[field]
                        else:
                            run[field] = substitute
                        self.assert_rejected(actual, f"{stage}: {diagnostic}")

    def test_rejects_disguised_training_in_any_apply(self):
        for stage in STAGES:
            for training in ({}, {"status": "not_requested", "execution_id": "hidden-teach"}):
                with self.subTest(stage=stage, training=training):
                    actual = self.readback("binary")
                    actual["runs"][stage]["training"] = training
                    self.assert_rejected(actual, f"{stage}: training must be not_requested")

    def test_rejects_node_replacement_and_replayed_executions(self):
        for stage in ("retrained", "reopened"):
            with self.subTest(stage=stage):
                actual = self.readback("binary")
                actual["runs"][stage]["node_id"] = "different-node"
                self.assert_rejected(actual, "node replaced")

        for old_stage, stage in (("initial", "retrained"), ("initial", "reopened"), ("retrained", "reopened")):
            with self.subTest(old_stage=old_stage, stage=stage):
                actual = self.readback("binary")
                run = actual["runs"][stage]
                run["execution_id"] = run["summary"]["execution_id"] = actual["runs"][old_stage]["execution_id"]
                self.assert_rejected(actual, "Apply reused an execution")

    def test_rejects_node_id_used_as_execution_id(self):
        actual = self.readback("binary")
        run = actual["runs"]["initial"]
        run["execution_id"] = run["summary"]["execution_id"] = run["node_id"]
        self.assert_rejected(actual, "initial: execution_id aliases node_id")

    def test_requires_ordered_deactivation_and_teach_for_changed_predictions(self):
        for action, field, substitute in (
            (0, "action", "close"), (0, "verified", 1), (0, "node_id", "different-node"),
            (1, "action", "execute"), (1, "status", "requested"), (1, "node_id", "different-node"),
            (1, "execution_id", "execute-retrained"), (1, "fit_sha256", "different-source"),
        ):
            for missing in (True, False):
                with self.subTest(action=action, field=field, missing=missing):
                    actual = self.readback("binary")
                    receipt = actual["runs"]["retrained"]["retrain"][action]
                    if missing:
                        del receipt[field]
                    else:
                        receipt[field] = substitute
                    self.assert_rejected(actual, "retrained: expected explicit Deactivate then Teach")

        for change in (None, [], [1], [1, 0], [0, 0, 1]):
            with self.subTest(order=change):
                actual = self.readback("binary")
                run = actual["runs"]["retrained"]
                if change is None:
                    del run["retrain"]
                else:
                    run["retrain"] = [run["retrain"][index] for index in change]
                self.assert_rejected(actual, "retrained: expected explicit Deactivate then Teach")

    def test_rejects_retraining_during_cold_reopen(self):
        actual = self.readback("binary")
        runs = actual["runs"]
        runs["reopened"]["retrain"] = runs["retrained"]["retrain"]
        self.assert_rejected(actual, "reopened: unexpected retraining")

    def test_requires_complete_summary_from_each_apply_execution(self):
        for stage in STAGES:
            for missing in (True, False):
                with self.subTest(stage=stage, missing=missing):
                    actual = self.readback("binary")
                    summary = actual["runs"][stage]["summary"]
                    if missing:
                        del summary["execution_id"]
                    else:
                        summary["execution_id"] = "foreign-execution"
                    self.assert_rejected(actual, f"{stage}: Summary belongs to a different execution")
        for field, substitute in (
            ("TrainSamples", True), ("TrainAvgCE", float("inf")), ("GTestDF_Y", 1.5),
            ("GTest_X", "1.0"), ("MutualInf_Y", None),
        ):
            for missing in (True, False):
                with self.subTest(field=field, missing=missing):
                    actual = self.readback("binary")
                    summary = actual["runs"]["reopened"]["summary"]["values"]
                    if missing:
                        del summary[field]
                    else:
                        summary[field] = substitute
                    self.assert_rejected(actual, "reopened: invalid Summary values")

    def test_rejects_changed_labels_posteriors_and_summary_after_reopen(self):
        for field, diagnostic in (
            ("labels", "RowID or prediction differs from the ordered reference"),
            ("posterior", "posterior changed after reopen"),
            ("summary", "Summary changed after reopen"),
        ):
            with self.subTest(field=field):
                actual = self.readback("binary")
                reopened = actual["runs"]["reopened"]
                if field == "labels":
                    reopened["rows"][0][1] = "wrong-label"
                elif field == "posterior":
                    reopened["rows"][0][2] = 0.8
                else:
                    reopened["summary"]["values"]["TrainAvgCE"] = 0.02
                self.assert_rejected(actual, diagnostic)

    def test_preserves_frozen_sources_and_posterior_tolerance(self):
        actual = self.readback("binary")
        actual["runs"]["reopened"]["rows"][0][2] += self.expected["posterior"]["reopen_atol"] / 2
        result = self.run_oracle(actual)
        self.assertEqual(result.returncode, 0, result.stderr)
        actual["runs"]["retrained"]["fit_sha256"] = actual["runs"]["initial"]["fit_sha256"]
        self.assert_rejected(actual, "retrained: wrong training source")


if __name__ == "__main__":
    unittest.main()
