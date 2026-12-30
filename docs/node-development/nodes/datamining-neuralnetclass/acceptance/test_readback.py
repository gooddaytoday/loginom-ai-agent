"""Exercise the normalized readback contract through oracle.py --actual."""

from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
STAGES = ("initial", "before_teach", "retrained", "reopened")
# Synthetic readbacks for the groups described in discovery.md, in RowID order.
PREDICTIONS = {
    "binary": ("AAABBBAAA", "BBBAAAAAA"),
    "multiclass": ("AAABBBCCC", "BBBAAACCC"),
}
SUMMARY = {
    "TotalSamples": 36, "TotalSelectedSamples": 36, "TrainSamples": 36,
    "TrainRMSError": 0.01, "TrainClsErrorPercentage": 0.0, "TrainAvgCE": 0.01,
    "GTest_X": 1.0, "GTestDF_X": 1, "GTestPValue_X": 0.1, "MutualInf_X": 0.2,
    "GTest_Y": 1.0, "GTestDF_Y": 1, "GTestPValue_Y": 0.1, "MutualInf_Y": 0.2,
}


class ReadbackTest(unittest.TestCase):
    def readback(self, profile):
        data_dir = HERE / "data"
        if profile == "binary":
            data_dir /= "binary"
        digests = {name: sha256((data_dir / f"{name}.csv").read_bytes()).hexdigest()
                   for name in ("train", "replace", "holdout")}
        initial_labels, retrained_labels = PREDICTIONS[profile]
        runs = {}
        for stage in STAGES:
            original_model = stage in ("initial", "before_teach")
            labels = initial_labels if original_model else retrained_labels
            execution_id = f"execute-{stage}"
            runs[stage] = {
                "fit_sha256": digests["train" if original_model else "replace"],
                "train_rows": 36,
                "node_id": "node-1",
                "execution_id": execution_id,
                "mode": "apply",
                "settings_applied": False,
                "draft_discarded": True,
                "training": {"status": "not_requested"},
                "summary": {
                    "execution_id": execution_id,
                    "values": {**SUMMARY, "TrainRMSError": 0.02 if original_model else 0.01},
                },
                "rows_execution_id": execution_id,
                "rows": [[row_id, label, 0.9] for row_id, label in enumerate(labels, start=101)],
            }
        for stage, event_index in (("initial", 10), ("before_teach", 30), ("retrained", 60)):
            runs[stage]["event_index"] = event_index
        runs["before_teach"]["source_replacement"] = {"sha256": digests["replace"], "event_index": 20}
        runs["retrained"]["retrain"] = [
            {"action": "deactivate", "node_id": "node-1", "verified": True, "event_index": 40},
            {"action": "teach", "node_id": "node-1", "status": "trained",
             "execution_id": "teach-replacement", "fit_sha256": runs["retrained"]["fit_sha256"], "event_index": 50},
        ]
        return {
            "profile": profile,
            "columns": [{"name": "RowID", "type": "integer"},
                        {"name": "PredictedClass", "type": "string"},
                        {"name": "Posterior", "type": "real"}],
            "holdout_sha256": digests["holdout"],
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
        for profile in PREDICTIONS:
            with self.subTest(profile=profile):
                result = self.run_oracle(self.readback(profile))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_requires_readback_after_source_replacement_and_before_teach(self):
        actual = self.readback("binary")
        del actual["runs"]["before_teach"]
        self.assert_rejected(actual, "expected initial, before_teach, retrained and reopened readbacks")

    def test_rejects_changed_predictions_or_summary_before_teach(self):
        for field, diagnostic in (
            ("label", "RowID or prediction differs from the ordered reference"),
            ("posterior", "predictions changed before Teach"),
            ("summary", "Summary changed before Teach"),
        ):
            with self.subTest(field=field):
                actual = self.readback("binary")
                before_teach = actual["runs"]["before_teach"]
                if field == "label":
                    before_teach["rows"][0][1] = actual["runs"]["retrained"]["rows"][0][1]
                elif field == "posterior":
                    before_teach["rows"][0][2] = 0.8
                else:
                    before_teach["summary"]["values"]["TrainAvgCE"] = 0.02
                self.assert_rejected(actual, diagnostic)

    def test_requires_evidence_of_replacement_before_the_fresh_apply(self):
        for invalid in (None, {}, {"sha256": "wrong-source", "event_index": 20}):
            with self.subTest(replacement=invalid):
                actual = self.readback("binary")
                run = actual["runs"]["before_teach"]
                if invalid is None:
                    del run["source_replacement"]
                else:
                    run["source_replacement"] = invalid
                self.assert_rejected(actual, "before_teach: expected replacement source")

    def test_requires_warm_events_in_observed_order(self):
        for index, value in ((0, 20), (1, 31), (2, 19), (2, 41), (2, 51), (3, 51),
                             (4, 61), (5, 50), (2, None), (0, True), (0, -1), (2, 30.0)):
            with self.subTest(event=index, value=value):
                actual = self.readback("binary")
                runs = actual["runs"]
                before_teach = runs["before_teach"]
                retrained = runs["retrained"]
                events = (runs["initial"], before_teach["source_replacement"], before_teach,
                          *retrained["retrain"], retrained)
                if value is None:
                    del events[index]["event_index"]
                else:
                    events[index]["event_index"] = value
                self.assert_rejected(actual, "expected ordered source replacement, Apply, Deactivate and Teach")

    def test_requires_predictions_from_each_apply_execution(self):
        for stage in STAGES:
            for evidence in (None, "foreign-execution"):
                with self.subTest(stage=stage, evidence=evidence):
                    actual = self.readback("binary")
                    run = actual["runs"][stage]
                    if evidence is None:
                        del run["rows_execution_id"]
                    else:
                        run["rows_execution_id"] = evidence
                    self.assert_rejected(actual, f"{stage}: predictions belong to a different execution")

        for previous, stage in (("initial", "before_teach"), ("before_teach", "retrained")):
            with self.subTest(previous=previous, stage=stage):
                actual = self.readback("binary")
                runs = actual["runs"]
                runs[stage]["rows_execution_id"] = runs[previous]["execution_id"]
                self.assert_rejected(actual, f"{stage}: predictions belong to a different execution")

    def test_rejects_warm_predictions_replayed_after_reopen(self):
        actual = self.readback("binary")
        runs = actual["runs"]
        runs["reopened"]["rows_execution_id"] = runs["retrained"]["execution_id"]
        self.assert_rejected(actual, "reopened: predictions belong to a different execution")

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
        for stage in STAGES[1:]:
            with self.subTest(stage=stage):
                actual = self.readback("binary")
                actual["runs"][stage]["node_id"] = "different-node"
                self.assert_rejected(actual, "node replaced")

        for old_stage, stage in combinations(STAGES, 2):
            with self.subTest(old_stage=old_stage, stage=stage):
                actual = self.readback("binary")
                run = actual["runs"][stage]
                execution_id = actual["runs"][old_stage]["execution_id"]
                run["execution_id"] = run["rows_execution_id"] = run["summary"]["execution_id"] = execution_id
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

    def test_requires_exact_native_training_counts(self):
        counters = ("TotalSamples", "TotalSelectedSamples", "TrainSamples")
        actual = self.readback("binary")
        for stage in ("retrained", "reopened"):
            actual["runs"][stage]["summary"]["values"]["TrainSamples"] = 9
        with self.subTest(case="nine training samples in warm and cold readbacks"):
            self.assert_rejected(actual, "retrained: wrong Summary TrainSamples")

        actual = self.readback("binary")
        for run in actual["runs"].values():
            run["summary"]["values"].update(dict.fromkeys(counters, -123))
        with self.subTest(case="all three counters wrong in every phase"):
            self.assert_rejected(actual, "wrong Summary")

        for stage in STAGES:
            for field in counters:
                with self.subTest(stage=stage, field=field):
                    actual = self.readback("binary")
                    actual["runs"][stage]["summary"]["values"][field] = 9
                    self.assert_rejected(actual, f"{stage}: wrong Summary {field}")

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
        actual["runs"]["reopened"]["rows"][0][2] += 5e-9
        result = self.run_oracle(actual)
        self.assertEqual(result.returncode, 0, result.stderr)
        actual["runs"]["retrained"]["fit_sha256"] = actual["runs"]["initial"]["fit_sha256"]
        self.assert_rejected(actual, "retrained: wrong training source")


if __name__ == "__main__":
    unittest.main()
