"""Synthetic lifecycle regression tests for the SONN acceptance oracle."""
import math
import unittest

from oracle import check_observed, expected_contract, load_fixtures


class ObservedLifecycleTest(unittest.TestCase):
    def setUp(self):
        inputs, _ = load_fixtures()
        self.contract = expected_contract(inputs)
        initial = [(0, 0), (20, 0), (0, 20)]
        final = [(x + 100, y - 30) for x, y in initial]
        self.captures = {
            "initial": self.snapshot("points.csv", initial),
            "repeat": self.snapshot("points.csv", initial),
            "holdout": self.snapshot("holdout.csv", initial),
            "replacement": self.snapshot("replace.csv", final),
            "final_holdout": self.snapshot("holdout.csv", final),
            "reopened_holdout": self.snapshot("holdout.csv", final),
        }

    def snapshot(self, filename, centers):
        rows = []
        for source in self.contract["inputs"][filename]["rows"]:
            distances = [math.dist(source[1:], center) for center in centers]
            winner = distances.index(min(distances))
            rows.append([winner, winner, distances[winner], *source])
        outputs = self.contract["outputs"]
        return {
            "node_id": "sonn",
            "import_node_id": "holdout" if filename == "holdout.csv" else "training",
            "partition": {"columns": outputs["partition"]["columns"], "rows": rows},
            "coordinates": {
                "columns": outputs["coordinates"]["columns"],
                "rows": [[node, node, *center] for node, center in enumerate(centers)],
            },
        }

    def test_reopened_final_model(self):
        check_observed(self.captures, self.contract)

    def test_reopened_stale_model(self):
        self.captures["reopened_holdout"] = self.captures["holdout"]
        with self.assertRaisesRegex(ValueError, "reopened_holdout: model weights"):
            check_observed(self.captures, self.contract)

    def test_final_holdout_uses_replacement_model(self):
        self.captures["final_holdout"] = self.captures["holdout"]
        with self.assertRaisesRegex(ValueError, "final_holdout: model weights"):
            check_observed(self.captures, self.contract)

    def test_reopened_assignments_match_final_holdout(self):
        # Within the geometry tolerance but outside the same-model tolerance.
        self.captures["reopened_holdout"]["partition"]["rows"][0][2] += 1e-7
        with self.assertRaisesRegex(ValueError, "reopened_holdout: .*different assignments"):
            check_observed(self.captures, self.contract)

    def test_cold_phases_are_paired(self):
        for missing in ("final_holdout", "reopened_holdout"):
            with self.subTest(missing=missing):
                incomplete = self.captures.copy()
                del incomplete[missing]
                with self.assertRaisesRegex(ValueError, "missing or unexpected phases"):
                    check_observed(incomplete, self.contract)

    def test_without_cold_phases(self):
        del self.captures["final_holdout"]
        del self.captures["reopened_holdout"]
        check_observed(self.captures, self.contract)

    def test_replacement_rejects_stale_model(self):
        self.captures["replacement"] = self.snapshot("replace.csv", [(0, 0), (20, 0), (0, 20)])
        for cold in (False, True):
            with self.subTest(cold=cold):
                captures = self.captures.copy()
                for phase in ("final_holdout", "reopened_holdout"):
                    if cold:
                        captures[phase] = captures["holdout"]
                    else:
                        del captures[phase]
                with self.assertRaisesRegex(ValueError, "replacement: model coordinates match"):
                    check_observed(captures, self.contract)

    def test_replacement_rejects_one_relabelled_center_within_tolerance(self):
        delta = self.contract["same_model_absolute_tolerance"] / 2
        replacement = self.snapshot("replace.csv", [(100, -30), (delta, 0), (100, -10)])
        for row in replacement["coordinates"]["rows"]:
            row[0], row[1] = row[0] + 10, 7
        replacement["coordinates"]["rows"].reverse()
        for row in replacement["partition"]["rows"]:
            row[0], row[1] = 7, row[1] + 10
        captures = {phase: self.captures[phase] for phase in self.contract["phases"]}
        captures["replacement"] = replacement
        with self.assertRaisesRegex(ValueError, "replacement: model coordinates match"):
            check_observed(captures, self.contract)

    def test_replacement_rejects_two_stale_centers_after_one_changes(self):
        centers = [(100, -30), (20, 0), (0, 20)]
        self.captures["replacement"] = self.snapshot("replace.csv", centers)
        self.captures["final_holdout"] = self.snapshot("holdout.csv", centers)
        self.captures["reopened_holdout"] = self.snapshot("holdout.csv", centers)
        with self.assertRaisesRegex(ValueError, "replacement: model coordinates match"):
            check_observed(self.captures, self.contract)

    def test_replacement_accepts_three_fresh_centers(self):
        centers = [(100.05, -30), (120, -30.05), (100, -10)]
        self.captures["replacement"] = self.snapshot("replace.csv", centers)
        self.captures["final_holdout"] = self.snapshot("holdout.csv", centers)
        self.captures["reopened_holdout"] = self.snapshot("holdout.csv", centers)
        check_observed(self.captures, self.contract)
