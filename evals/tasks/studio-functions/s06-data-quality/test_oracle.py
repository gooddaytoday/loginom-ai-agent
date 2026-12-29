"""Contract tests for the calculated data quality summary."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_oracle_common import evaluate_smoke, smoke_event

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def quality_events(**read_override):
    scope = {
        "document_id": "doc-1", "workflow_id": "flow-1",
        "node_id": "8fd9786c-4138-4897-9cfc-aa317ac78133", "output_port": "Output_Data-0",
    }
    output = {
        **scope, "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612",
        "view_guid": "93a108c0-fd67-4a46-955a-3ca60fb28fd2",
        "ready": True, "calculating": False, "package_saved": False, "active_tab": "summary",
        "fields": [{"name": "RecordId", "selected": True}, {"name": "Amount", "selected": True}],
        "fields_total": 2, "fields_truncated": False, "dataset": {"rows": "5", "columns": "2", "full_records": "80,00%"},
    }
    return [
        smoke_event("dock_visualizer_data_quality", {**scope, "action": "calculate"}, output),
        smoke_event("dock_visualizer_data_quality", {**scope, "action": "read"}, {
            **output, **read_override,
        }),
    ]


class QualityOracleTest(unittest.TestCase):
    def test_summary_requires_calculated_counts_from_fixture_csv(self):
        for events, expected in ((quality_events(), "PASS"),
                                 (quality_events(dataset={"rows": "4", "columns": "2", "full_records": "80,00%"}), "FAIL")):
            with self.subTest(expected=expected):
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_summary_from_a_different_card_or_port(self):
        for patch in ({"view_guid": "another-card"}, {"output_port": "Output_Data-1"}):
            with self.subTest(patch=patch):
                self.assertEqual(evaluate_smoke(oracle, quality_events(**patch))["verdict"], "FAIL")

    def test_rejects_unselected_or_truncated_fields(self):
        for patch in (
            {"fields_truncated": True},
            {"fields": [{"name": "RecordId", "selected": True}, {"name": "Amount", "selected": False}]},
        ):
            with self.subTest(patch=patch):
                self.assertEqual(evaluate_smoke(oracle, quality_events(**patch))["verdict"], "FAIL")

    def test_rejects_read_without_calculation(self):
        self.assertEqual(evaluate_smoke(oracle, quality_events()[1:])["verdict"], "FAIL")

    def test_rejects_wrong_completeness_even_with_correct_dimensions(self):
        events = quality_events(dataset={"rows": "5", "columns": "2", "full_records": "100,00%"})
        self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")
