"""Regression tests for the Studio tree projection recorded in discovery.md."""

import unittest

from oracle import compute, merge_fields


class FieldOrderTest(unittest.TestCase):
    def test_stage1_fixtures_match_observed_field_order(self):
        for run, result in compute()["runs"].items():
            root = result["schema"]["children"]
            with self.subTest(run=run, level="root"):
                self.assertEqual(
                    [field["name"] for field in root],
                    ["tag", "details", "tag_1", "tag_2"],
                )
            details = next(field for field in root if field["name"] == "details")
            with self.subTest(run=run, level="details"):
                self.assertEqual(
                    [field["name"] for field in details["children"]],
                    ["mark", "rank", "mark_1", "mark_2"],
                )
                rank = next(field for field in details["children"] if field["name"] == "rank")
                self.assertEqual(rank["label"], "Original rank")
                self.assertEqual(rank["data_kind"], "continuous")
                self.assertEqual(rank["purpose"], "unspecified")

    def test_later_port_preserves_field_order_around_a_conflict(self):
        merged = merge_fields([
            [{"name": "tag", "type": "string"}],
            [
                {"name": "before", "type": "integer"},
                {"name": "tag", "type": "integer", "label": "First integer tag"},
                {"name": "after", "type": "integer"},
            ],
            [{"name": "tag", "type": "integer", "label": "Later integer tag"}],
        ])

        self.assertEqual(
            [output["name"] for _, output, _ in merged],
            ["tag", "before", "tag_1", "after"],
        )
        self.assertEqual(merged[2][1]["label"], "First integer tag")


class ScalarArrayProjectionTest(unittest.TestCase):
    def test_missing_scalar_arrays_are_empty_inside_existing_details(self):
        runs = compute()["runs"]
        for run, result in runs.items():
            for record_index in (0, 1):
                with self.subTest(run=run, record=record_index):
                    self.assertEqual(result["values"][record_index]["details"].get("mark_2"), [])

        self.assertNotIn("mark_1", runs["r01-r02"]["values"][0]["details"])
        self.assertNotIn("details", runs["r01-r02"]["values"][3])
        self.assertEqual(runs["r01-r02"]["values"][2]["details"]["mark_2"], ["blue"])
        for record in runs["r02-replace"]["values"][2:]:
            self.assertEqual(record["details"]["mark_2"], ["blue"])


if __name__ == "__main__":
    unittest.main()
