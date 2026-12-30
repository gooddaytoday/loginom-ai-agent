"""Check the CLOPE oracle against the two output tables documented in LAB-9334."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


def output(port, columns, rows):
    return {
        "output_node_type": "datamining.clope",
        "output_port": port,
        "column_order": "exact",
        "ordered": False,
        "columns": columns,
        "rows": [dict(zip((column["name"] for column in columns), row)) for row in rows],
    }


class ClopeOracleTest(unittest.TestCase):
    def check_snapshot(self, reverse_port_zero=False, wrong_label_port=None):
        assignments = output(
            0,
            [
                {"name": "Cluster", "type": "integer", "label": "Номер кластера"},
                {"name": "Transaction", "type": "string"},
            ],
            [(0, "T1"), (0, "T2"), (1, "T3"), (1, "T4"), (2, "T5")],
        )
        statistics = output(
            1,
            [
                {"name": "Cluster", "type": "integer", "label": "Номер кластера"},
                {"name": "N", "type": "integer"},
                {"name": "W", "type": "integer"},
                {"name": "S", "type": "integer"},
            ],
            [(0, 2, 2, 4), (1, 2, 2, 4), (2, 1, 3, 3)],
        )
        if reverse_port_zero:
            assignments["columns"].reverse()

        outputs = [assignments, statistics]
        if wrong_label_port is not None:
            outputs[wrong_label_port]["columns"][0]["label"] = "Cluster"

        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory) / "snapshot.json"
            snapshot.write_text(json.dumps({"outputs": outputs}), encoding="utf-8")
            oracle = Path(__file__).with_name("oracle.py")
            return subprocess.run(
                [sys.executable, str(oracle), "--check", "--actual", str(snapshot)],
                capture_output=True,
                text=True,
            )

    def test_native_order_with_zero_based_labels(self):
        result = self.check_snapshot()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("CLOPE_ORACLE_OK", result.stdout)

    def test_rejects_reversed_port_zero_columns(self):
        result = self.check_snapshot(reverse_port_zero=True)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("output schema, field order or port mismatch", result.stderr)

    def test_rejects_wrong_cluster_label_on_either_port(self):
        for port in (0, 1):
            with self.subTest(port=port):
                result = self.check_snapshot(wrong_label_port=port)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("output schema, field order or port mismatch", result.stderr)


if __name__ == "__main__":
    unittest.main()
