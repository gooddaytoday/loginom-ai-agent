import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import oracle


class HoldoutModelTest(unittest.TestCase):
    def assert_oracle_rejects(self, output):
        with tempfile.TemporaryDirectory() as directory:
            candidate = Path(directory) / "expected.json"
            candidate.write_bytes(oracle.render(output))
            result = subprocess.run(
                [sys.executable, "-B", str(oracle.HERE / "oracle.py"),
                 "--check", "--expected", str(candidate)],
                capture_output=True, text=True, check=False,
            )
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("expected.json: differs from recomputed fixture reference", result.stderr)

    def test_training_with_holdout_is_rejected_even_when_assignments_match(self):
        tables, _ = oracle.read_inputs()
        expected = json.loads((oracle.HERE / "expected.json").read_bytes())
        contaminated = oracle.reference_outputs({
            **tables, "points": tables["points"] + tables["holdout"],
        })

        key = "holdout_saved_model"
        self.assertNotEqual(
            contaminated["points"]["model_centers"], expected["points"]["model_centers"],
        )
        self.assertEqual(contaminated[key]["assignments"], expected[key]["assignments"])
        self.assert_oracle_rejects({**expected, key: contaminated[key]})

    def test_apply_after_refit_requires_centers_from_replacement_model(self):
        tables, _ = oracle.read_inputs()
        output = oracle.reference_outputs(tables)
        key = "holdout_retrained_model"
        applied = output[key]
        self.assertEqual(applied["model_centers"], output["replace_retrained"]["model_centers"])
        self.assertNotEqual(applied["model_centers"], output["points"]["model_centers"])
        self.assert_oracle_rejects({
            **output, key: {**applied, "model_centers": output["points"]["model_centers"]},
        })
