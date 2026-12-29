"""Contract tests for the calculated data quality summary."""

import json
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


def configure_event(*, snapshot=None, status="SUCCEEDED", **options):
    calc = quality_events()[0]["part"]["state"]
    return smoke_event("dock_visualizer_data_quality", {
        **{key: value for key, value in calc["input"].items() if key != "operation_id"},
        "action": "configure", **options,
    }, {**json.loads(calc["output"])["output"], **(snapshot or {})}, status=status)


REPORT = "Количество записей: 5; количество полей: 2 (RecordId, Amount); полных записей: 4 (80%)."


def evaluate_quality(events, final_text=REPORT):
    return evaluate_smoke(oracle, events, final_text=final_text)


class QualityOracleTest(unittest.TestCase):
    def test_summary_requires_calculated_counts_from_fixture_csv(self):
        for events, expected in ((quality_events(), "PASS"),
                                 (quality_events(dataset={"rows": "4", "columns": "2", "full_records": "80,00%"}), "FAIL")):
            with self.subTest(expected=expected):
                result = evaluate_quality(events)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_summary_from_a_different_card_or_port(self):
        for patch in ({"view_guid": "another-card"}, {"output_port": "Output_Data-1"}):
            with self.subTest(patch=patch):
                self.assertEqual(evaluate_quality(quality_events(**patch))["verdict"], "FAIL")

    def test_rejects_readback_bound_to_a_different_requested_port(self):
        events = quality_events()
        events[1]["part"]["state"]["input"]["output_port"] = "Output_Data-1"
        self.assertEqual(evaluate_quality(events)["verdict"], "FAIL")

    def test_rejects_an_explicit_action_that_does_not_match_the_request(self):
        self.assertEqual(evaluate_quality(quality_events(action="calculate"))["verdict"], "FAIL")

    def test_rejects_unselected_or_truncated_fields(self):
        for patch in (
            {"fields_truncated": True},
            {"fields": [{"name": "RecordId", "selected": True}, {"name": "Amount", "selected": False}]},
        ):
            with self.subTest(patch=patch):
                self.assertEqual(evaluate_quality(quality_events(**patch))["verdict"], "FAIL")

    def test_rejects_read_without_calculation(self):
        self.assertEqual(evaluate_quality(quality_events()[1:])["verdict"], "FAIL")

    def test_reads_requested_summary_while_continuous_tab_is_active(self):
        calculate, read = quality_events(active_tab="continuous")
        view = configure_event(action="view", tab="continuous", snapshot={"active_tab": "continuous"})
        read["part"]["state"]["input"]["tab"] = "summary"
        result = evaluate_quality([calculate, view, read])
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_continuous_read_does_not_count_as_summary_while_summary_tab_is_active(self):
        events = quality_events()
        events[1]["part"]["state"]["input"]["tab"] = "continuous"
        result = evaluate_quality(events)
        self.assertEqual(result["verdict"], "FAIL")
        self.assertIn("summary-read", [check["id"] for check in result["checks"] if not check["passed"]])

    def test_explicit_empty_tab_does_not_fall_back_to_active_summary(self):
        events = quality_events()
        events[1]["part"]["state"]["input"]["tab"] = ""
        result = evaluate_quality(events)
        self.assertEqual(result["verdict"], "FAIL")
        self.assertIn("summary-read", [check["id"] for check in result["checks"] if not check["passed"]])

    def test_discarded_configuration_does_not_count_as_calculation(self):
        events = [configure_event(discard_dialog=True), quality_events()[1]]
        self.assertEqual(evaluate_quality(events)["verdict"], "FAIL")

    def test_configuration_without_recalculation_invalidates_the_summary(self):
        stale = quality_events() + [configure_event(calculate=False, deselect_all=True)]
        for events, expected in (
            (stale, "FAIL"),
            (stale + quality_events()[1:], "FAIL"),
            (stale + quality_events()[:1], "FAIL"),
            (stale + quality_events(), "PASS"),
            ([configure_event(select_all=True), quality_events()[1]], "PASS"),
            (quality_events() + [configure_event(discard_dialog=True)], "PASS"),
        ):
            with self.subTest(expected=expected, events=len(events)):
                result = evaluate_quality(events)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_noop_configuration_preserves_the_ready_summary(self):
        for snapshot, expected in (
            ({}, "PASS"),
            ({"changed": False, "summary_ready": True}, "PASS"),
            ({"changed": True}, "FAIL"),
            ({"ready": False}, "FAIL"),
            ({"summary_ready": False}, "FAIL"),
            ({"calculating": True}, "FAIL"),
            ({"fields": [{"name": "Amount", "selected": False}]}, "FAIL"),
        ):
            with self.subTest(snapshot=snapshot):
                event = configure_event(snapshot=snapshot, select_all=True, calculate=False)
                result = evaluate_quality([*quality_events(), event])
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_unconfirmed_configuration_requires_recalculation_and_readback(self):
        for status in ("AMBIGUOUS", "FAILED"):
            event = configure_event(status=status, calculate=False, deselect_all=True)
            state = event["part"]["state"]
            state["output"] = json.dumps({**json.loads(state["output"]), "effect_possible": True})
            stale = quality_events() + [event]
            for followup, expected in (
                ([], "FAIL"),
                (quality_events()[1:], "FAIL"),
                (quality_events()[:1], "FAIL"),
                (quality_events(), "PASS"),
            ):
                with self.subTest(status=status, followup=len(followup), expected=expected):
                    result = evaluate_quality(stale + followup)
                    self.assertEqual(result["verdict"], expected, result["failures"])

    def test_audits_non_read_calls_without_a_verified_no_effect_receipt(self):
        for action, receipt_patch, expected in (
            ("configure", None, "FAIL"),
            ("configure", {"operation_id": "unrelated-operation"}, "FAIL"),
            ("configure", {"status": "NOT_APPLIED", "effect_possible": False}, "PASS"),
            ("configure", {"status": "FAILED", "effect_possible": False}, "FAIL"),
            ("configure", {"effect_possible": False}, "PASS"),
            ("configure", {"effect_possible": True}, "FAIL"),
            ("read", None, "PASS"),
        ):
            with self.subTest(action=action, receipt_patch=receipt_patch):
                options = {"calculate": False} if action == "configure" else {}
                event = configure_event(action=action, **options)
                state = event["part"]["state"]
                if receipt_patch is None:
                    del state["output"]
                else:
                    state["output"] = json.dumps({**json.loads(state["output"]), **receipt_patch})
                result = evaluate_quality(quality_events() + [event])
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_view_preserves_the_summary_only_with_confirmed_ready_card(self):
        for snapshot, receipt_patch, expected in (
            ({}, {}, "PASS"),
            ({}, {"effect_possible": False}, "PASS"),
            ({"ready": False}, {}, "FAIL"),
            ({"calculating": True}, {}, "FAIL"),
            ({"changed": True}, {"effect_possible": False}, "FAIL"),
            ({"summary_ready": False}, {}, "FAIL"),
            ({"view_guid": "another-card"}, {}, "FAIL"),
            ({}, {"status": "AMBIGUOUS"}, "FAIL"),
            ({}, {"status": "FAILED"}, "FAIL"),
            ({}, {"operation_id": "unrelated-operation"}, "FAIL"),
            ({}, None, "FAIL"),
        ):
            with self.subTest(snapshot=snapshot, receipt_patch=receipt_patch):
                event = configure_event(
                    action="view", tab="summary", units="absolute",
                    snapshot={"units": "absolute", "dataset": None, "fields": None, **snapshot},
                )
                state = event["part"]["state"]
                if receipt_patch is None:
                    del state["output"]
                else:
                    state["output"] = json.dumps({**json.loads(state["output"]), "effect_possible": True, **receipt_patch})
                result = evaluate_quality(quality_events() + [event])
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_inspect_preserves_the_summary_only_with_confirmed_ready_card(self):
        for snapshot, receipt_patch, expected in (
            ({}, {}, "PASS"),
            ({"ready": False}, {"effect_possible": False}, "FAIL"),
            ({"changed": True}, {"effect_possible": False}, "FAIL"),
            ({"view_guid": "another-card"}, {"effect_possible": False}, "FAIL"),
            ({}, {"status": "AMBIGUOUS"}, "FAIL"),
            ({}, {"status": "FAILED"}, "FAIL"),
            ({}, None, "FAIL"),
        ):
            with self.subTest(snapshot=snapshot, receipt_patch=receipt_patch):
                calculate, read = quality_events()
                read["part"]["state"]["input"]["tab"] = "summary"
                inspect = configure_event(action="inspect", snapshot={"dataset": None, "fields": None, **snapshot})
                state = inspect["part"]["state"]
                if receipt_patch is None:
                    del state["output"]
                else:
                    state["output"] = json.dumps({**json.loads(state["output"]), "effect_possible": True, **receipt_patch})
                for events in ([calculate, inspect, read], [calculate, read, inspect]):
                    result = evaluate_quality(events)
                    self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_reported_counts_percentage_and_field_names(self):
        for text, expected in (
            (REPORT, "PASS"),
            ("5 строк, 2 поля: `RecordId`, `Amount`. Полных записей — 4 из 5 (80,00 %).", "PASS"),
            ("5 rows, 2 fields (RecordId, Amount), 4 complete records (80.0%).", "PASS"),
            ("5 записей и 2 поля (RecordId, Amount). Полных записей: 80% (4 из 5).", "PASS"),
            ("| Записи | 5 |\n| Поля | 2 |\n| Полные записи | 4 (80%) |\nRecordId, Amount", "PASS"),
            ("Всего строк: 5; полей: 2 (RecordId, Amount); полных строк: 4 (80%); неполных строк: 1 (20%).", "PASS"),
            ("", "FAIL"),
            (REPORT.replace("записей: 5", "записей: 99"), "FAIL"),
            (REPORT.replace("полей: 2", "полей: 20"), "FAIL"),
            (REPORT.replace("записей: 4", "записей: 3"), "FAIL"),
            (REPORT.replace("записей: 4", "записей: 4 из 6"), "FAIL"),
            (REPORT.replace("80%", "180%"), "FAIL"),
            (REPORT.replace("Amount", "AmountTotal"), "FAIL"),
            (REPORT + " Количество записей: 99.", "FAIL"),
            (REPORT + " Полных строк: 5.", "FAIL"),
            (REPORT + " Доля полных записей: 90%.", "FAIL"),
        ):
            with self.subTest(text=text):
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_wrong_completeness_even_with_correct_dimensions(self):
        events = quality_events(dataset={"rows": "5", "columns": "2", "full_records": "100,00%"})
        self.assertEqual(evaluate_quality(events)["verdict"], "FAIL")

    def test_checks_reported_incomplete_counts_and_percentages(self):
        for suffix, expected in (
            (" Неполных строк: 9.", "FAIL"),
            (" Неполных строк: 1 (90%).", "FAIL"),
            (" Доля неполных записей: 80%.", "FAIL"),
            (" Неполных строк: 1 (20%).", "PASS"),
            (" Неполных записей: 1.", "PASS"),
            (" Доля неполных записей: 20%.", "PASS"),
            (" Неполных строк: 1 из 5, то есть 20%.", "PASS"),
            (" Неполных строк: 1 из 6, то есть 20%.", "FAIL"),
            (" Неполных строк: 1 из 5, то есть 90%.", "FAIL"),
            (" Неполных строк: 1 (20%). Неполных записей: 2.", "FAIL"),
            (" Неполных строк: 1 (20%). Доля неполных записей: 90%.", "FAIL"),
        ):
            with self.subTest(suffix=suffix):
                result = evaluate_quality(quality_events(), REPORT + suffix)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_total_and_percentage_after_a_label_with_a_leading_count(self):
        for suffix, expected in (
            ("1 неполная строка из 6 (20%).", "FAIL"),
            ("1 неполная строка из 5 (90%).", "FAIL"),
            ("1 неполная строка из 5 (20%).", "PASS"),
            ("4 полные записи из 6 (80%).", "FAIL"),
            ("1 incomplete row of 6 (20%).", "FAIL"),
            ("4 complete records out of 5 (80%).", "PASS"),
            ("1 неполная строка из 5, то есть 90%.", "FAIL"),
        ):
            with self.subTest(suffix=suffix):
                result = evaluate_quality(quality_events(), f"{REPORT} {suffix}")
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_qualified_complete_counts_in_markdown_table(self):
        report = (
            "| Количество записей | 5 |\n"
            "| Количество полей | 2 |\n"
            "| Имена полей | `RecordId`, `Amount` |\n"
            "| Полные записи — без пропусков | 4 |\n"
            "| Доля полных записей | 80,00% |"
        )
        for text, expected in (
            (report, "PASS"),
            (report.replace("пропусков | 4", "пропусков | 5"), "FAIL"),
            (report.replace("Полные записи — без пропусков", "Полные строки (без пропусков)"), "PASS"),
        ):
            with self.subTest(text=text):
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_live_markdown_report_with_extended_qualifier(self):
        report = (
            "| Показатель | Результат |\n"
            "|---|---:|\n"
            "| Количество записей | **5** |\n"
            "| Количество полей | **2** |\n"
            "| Имена полей | `RecordId`, `Amount` |\n"
            "| Полные записи — без пропусков во всех полях | **4 из 5** |\n"
            "| Доля полных записей | **80,00%** |"
        )
        for text, expected in (
            (report, "PASS"),
            (report.replace("4 из 5", "3 из 5"), "FAIL"),
            (report.replace("4 из 5", "4 из 6"), "FAIL"),
            (report.replace("80,00%", "90%"), "FAIL"),
        ):
            with self.subTest(text=text):
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_accepts_qualified_complete_counts_in_prose(self):
        for complete in (
            "Полные записи — без пропусков — 4 из 5 (80%)",
            "4 полные записи (без пропусков во всех полях) из 5 (80%)",
        ):
            with self.subTest(complete=complete):
                result = evaluate_quality(quality_events(), f"5 записей, 2 поля (RecordId, Amount). {complete}.")
                self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_checks_complete_records_with_a_field_in_the_qualifier(self):
        dimensions = "Записей: 5, полей: 2 (RecordId, Amount)."
        share = "Доля полных записей: 80%."
        for report, expected in (
            (f"{dimensions}\n| Полные записи — без пропусков в каждом поле | **4 из 5** |\n{share}", "PASS"),
            (f"{dimensions} 4 полные записи — без пропусков в каждом поле, из 6. {share}", "FAIL"),
            (f"{dimensions} 4 полные записи — без пропусков в каждом поле (80%).", "PASS"),
            (f"{dimensions} 4 полные записи — без пропусков в каждом поле 80,00 %.", "PASS"),
        ):
            with self.subTest(report=report):
                result = evaluate_quality(quality_events(), report)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_complete_counts_with_a_field_list_in_the_table_label(self):
        for denominator, expected in ((5, "PASS"), (6, "FAIL")):
            with self.subTest(denominator=denominator):
                text = (
                    "Записей: 5, полей: 2.\n"
                    "| Показатель | Значение |\n"
                    "| --- | --- |\n"
                    f"| Полные записи — без пропусков в RecordId, Amount | **4 из {denominator}** |\n"
                    "Доля полных записей: 80%."
                )
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_denominator_after_complete_records_qualifier(self):
        report = "Записей: 5, полей: 2 (RecordId, Amount). 4 полные записи — без пропусков"
        for suffix, expected in (
            (" из 5.", "PASS"),
            (" из 6.", "FAIL"),
            (", из 5.", "PASS"),
            (", из 6.", "FAIL"),
            (" of 6.", "FAIL"),
            (" out of 6.", "FAIL"),
            (" out   of 5.", "PASS"),
            (" out   of 6.", "FAIL"),
            (".", "PASS"),
            (",", "PASS"),
        ):
            with self.subTest(suffix=suffix):
                text = f"{report}{suffix} Доля полных записей: 80%."
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_metrics_after_complete_records_qualifier(self):
        russian = "4 полные записи — без пропусков в RecordId и Amount"
        english = "4 complete records — без пропусков in RecordId and Amount"
        for text, expected in (
            (f"Записей: 5. {russian}, полей: 2. Доля полных записей: 80%.", "PASS"),
            (f"Полей: 2. {russian}, всего записей: 5. Доля полных записей: 80%.", "PASS"),
            (f"Полей: 2. {russian}, всего 5 записей. Доля полных записей: 80%.", "PASS"),
            (f"Записей: 5, полей: 2. {russian}, всего записей: 4. Доля полных записей: 80%.", "FAIL"),
            (f"Записей: 5, полей: 2. {russian}, а неполных записей: 1. Доля полных записей: 80%.", "PASS"),
            (f"Записей: 5, полей: 2. {russian}, а неполных записей: 4. Доля полных записей: 80%.", "FAIL"),
            (f"Записей: 5, полей: 2. {russian}, а неполных записей (1). Доля полных записей: 80%.", "PASS"),
            (f"Записей: 5, полей: 2. {russian}, а неполных записей (4). Доля полных записей: 80%.", "FAIL"),
            (f"Записей: 5, полей: 2. {russian}, то есть 80%.", "PASS"),
            (f"Записей: 5, полей: 2. {russian}, и доля неполных записей: 20%. Доля полных записей: 80%.", "PASS"),
            (f"Записей: 5, полей: 2. {russian}, и доля неполных записей: 80%. Доля полных записей: 80%.", "FAIL"),
            (f"Записей: 5, полей: 2. {russian} и неполных записей: 4. Доля полных записей: 80%.", "FAIL"),
            (f"Rows: 5, columns: 2. {english}, and incomplete rows: 1. Completeness: 80%.", "PASS"),
            (f"Columns: 2. {english}, total rows: 5. Completeness: 80%.", "PASS"),
            (f"Rows: 5, columns: 2. {english} and share of incomplete rows: 80%. Completeness: 80%.", "FAIL"),
        ):
            with self.subTest(text=text):
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_checks_percentages_after_complete_records_qualifier(self):
        report = "Записей: 5, полей: 2 (RecordId, Amount). 4 полные записи — без пропусков"
        share = " Доля полных записей: 80%."
        for suffix, expected in (
            (f" в RecordId и Amount, доля неполных записей 80%.{share}", "FAIL"),
            (f" в RecordId и Amount, доля неполных записей 20%.{share}", "PASS"),
            (" в RecordId и Amount, доля неполных записей 80%.", "FAIL"),
            (f" в RecordId и Amount и доля неполных записей 80%.{share}", "FAIL"),
            (f" в RecordId и Amount, доля неполных записей 80,00%.{share}", "FAIL"),
            (f" в RecordId и Amount, доля неполных записей 80.0%.{share}", "FAIL"),
            (f" в RecordId и Amount, доля неполных записей 80 %.{share}", "FAIL"),
            (f" в каждом поле, доля неполных записей 80%.{share}", "FAIL"),
            (f" в каждом поле, доля неполных записей 20%.{share}", "PASS"),
            (f" в каждом поле, неполных записей 80%.{share}", "FAIL"),
            (f" в каждом поле, неполных записей 20%.{share}", "PASS"),
            (f" в каждом поле, missing rows 80%.{share}", "FAIL"),
            (f" в каждом поле, missing rows 20%.{share}", "PASS"),
            (f" в каждом поле, incomplete rows 80%.{share}", "FAIL"),
            (" в каждом поле, доля полных записей 80%.", "PASS"),
        ):
            with self.subTest(suffix=suffix):
                result = evaluate_quality(quality_events(), report + suffix)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_accepts_row_count_in_completeness_explanation_after_table(self):
        table = (
            "| Показатель | Результат |\n"
            "|---|---:|\n"
            "| Количество записей | **5** |\n"
            "| Количество полей | **2** |\n"
            "| Имена полей | `RecordId`, `Amount` |\n"
            "| Полные записи — без пропусков во всех полях | **4 из 5** |\n"
            "| Доля полных записей | **80,00%** |\n\n"
        )
        for calculation in (
            "80% от 5 записей — 4.",
            "80% от 5 записей – 4.",
            "80% от 5 записей - 4.",
            "80,00% от 5 записей — 4.",
            "80% of 5 rows — 4.",
        ):
            with self.subTest(calculation=calculation):
                text = table + (
                    "В поле Amount обнаружен один пропуск. "
                    f"Количество полных записей соответствует показанной в сводке доле: {calculation}"
                )
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_counts_for_separate_metrics_linked_by_a_dash(self):
        for report in (
            "5 записей — 2 поля (RecordId, Amount). Полных записей: 4 (80%).",
            "5 записей – 2 поля (RecordId, Amount). Полных записей: 4 (80%).",
            "5 записей - 2 поля (RecordId, Amount). Полных записей: 4 (80%).",
            "Полей: 2 (RecordId, Amount). 5 записей — 4 полные записи (80%).",
            "5 rows — 2 columns (RecordId, Amount). 4 complete records (80%).",
        ):
            with self.subTest(report=report):
                result = evaluate_quality(quality_events(), report)
                self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_space_separated_russian_markdown_metrics(self):
        report = "**Записей:** 5   **Полей:** 2 (RecordId, Amount). **Полных записей:** 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_space_separated_english_markdown_metrics(self):
        report = "**Rows:** 5   **Columns:** 2 (RecordId, Amount). **Complete rows:** 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_space_separated_metrics_without_colons(self):
        report = "Записей 5   Полей 2 (RecordId, Amount). Полных записей 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_ratio_before_space_separated_column_metric(self):
        report = "Полных записей: 4 из 5   Полей: 2 (RecordId, Amount). Доля полных записей: 80%."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_leading_column_count_after_row_count(self):
        report = "Записей: 5   2 поля (RecordId, Amount). Полных записей: 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_counts_before_qualified_complete_metrics(self):
        report = "Записей: 5   Полных записей (без пропусков): 4 (80%). Полей: 2 (RecordId, Amount)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_counts_before_qualified_complete_metrics_in_markdown(self):
        report = "**Записей:** 5   **Полных записей (без пропусков):** 4 (80%). **Полей:** 2 (RecordId, Amount)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_counts_before_dash_qualified_complete_metrics(self):
        report = "Записей: 5   Полных записей — без пропусков по полям: 4 (80%). Полей: 2 (RecordId, Amount)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_rejects_wrong_incomplete_count_before_a_separate_complete_percentage(self):
        report = (
            "**Неполных записей:** 4   **Полных записей** (80%). "
            "Записей: 5, полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_wrong_incomplete_count_with_one_space_before_the_complete_label(self):
        report = (
            "**Неполных записей:** 4 **Полных записей** (80%). "
            "Записей: 5, полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_accepts_incomplete_count_before_a_separate_complete_percentage(self):
        report = "Неполных записей: 1   Полных записей (80%). Записей: 5, полей: 2 (RecordId, Amount). Полных записей: 4."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_a_leading_complete_count_after_a_leading_column_count(self):
        report = "5 записей — 2 поля   4 полные записи (80%). Поля RecordId и Amount."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_a_chain_of_space_separated_metrics_with_values(self):
        report = "Записей 5   Полей 2   Полных записей 4 (80%). Поля RecordId и Amount."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_a_long_chain_of_metrics_with_colons(self):
        report = "Записей: 5   Полей: 2   " * 600 + "Полных записей: 4 (80%). Поля RecordId и Amount."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_a_long_chain_of_metrics_without_colons(self):
        report = "Записей 5   " * 1100 + "Полей 2   Полных записей 4 (80%). RecordId, Amount."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_columns_after_a_percentage_calculation_without_punctuation(self):
        report = "80% от 5 записей — 4   Полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_rejects_conflicting_incomplete_percentage_in_markdown_table(self):
        report = (
            "| Неполных записей | 1 неполная запись (25%) |\n"
            "| Записей | 5 |\n"
            "| Полей | 2 (RecordId, Amount) |\n"
            "| Полных записей | 4 (80%) |"
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_incomplete_percentage_after_a_colon(self):
        report = (
            "Incomplete rows: 1 incomplete row (25%). Rows: 5, columns: 2 (RecordId, Amount). "
            "Complete rows: 4 (80%)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_complete_percentage_after_a_colon(self):
        report = (
            "Полных записей: 4 полные записи (70%). Доля полных записей: 80%. "
            "Записей: 5, полей: 2 (RecordId, Amount)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_complete_percentage_after_an_equals_sign(self):
        report = (
            "Complete rows = 4 complete rows (70%). Completeness: 80%. Rows: 5, columns: 2 (RecordId, Amount)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_incomplete_percentage_after_a_space(self):
        report = (
            "Неполных записей 1 неполная запись (25%). Записей: 5, полей: 2 (RecordId, Amount). "
            "Полных записей: 4 (80%)."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_incomplete_count_and_share_after_the_complete_label(self):
        report = (
            "Полных записей: 4 неполные записи (25%). Записей: 5, полей: 2 (RecordId, Amount). "
            "Доля полных записей: 80%."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_incomplete_count_after_the_complete_label_even_with_correct_share(self):
        report = (
            "Полных записей: 4 неполные записи (20%). Записей: 5, полей: 2 (RecordId, Amount). "
            "Доля полных записей: 80%."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_incomplete_count_after_a_nonbreaking_space(self):
        report = (
            "Полных записей: 4\u00a0неполные записи (20%). Записей: 5, полей: 2 (RecordId, Amount). "
            "Доля полных записей: 80%."
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_incomplete_count_after_unicode_whitespace_without_a_colon(self):
        for space in ("\u202f", "\u00a0", "\v"):
            with self.subTest(space=repr(space)):
                report = (
                    f"Полных записей 4{space}неполные записи (20%). Записей: 5, полей: 2 (RecordId, Amount). "
                    "Доля полных записей: 80%."
                )
                result = evaluate_quality(quality_events(), report)
                self.assertEqual(result["verdict"], "FAIL", result["failures"])
                self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_completeness_after_a_ratio_in_markdown_table(self):
        report = (
            "| Полных записей | 4 из 5 полных записей (70%) |\n"
            "| Полей | 2 (RecordId, Amount) |\n"
            "| Доля полных записей | 80% |"
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_accepts_completeness_after_a_repeated_label_in_markdown_table(self):
        report = (
            "| Полных записей | 4 полные записи (80%) |\n"
            "| Записей | 5 |\n"
            "| Полей | 2 (RecordId, Amount) |"
        )
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_completeness_after_a_ratio_in_markdown_table(self):
        report = "| Полных записей | 4 из 5 полных записей (80%) |\n| Полей | 2 (RecordId, Amount) |"
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_accepts_ratio_with_a_row_label_after_the_denominator(self):
        report = "Полных записей: 4 из 5 записей. Полей: 2 (RecordId, Amount). Доля полных записей: 80%."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_rejects_conflicting_complete_counts_without_ratio(self):
        report = "4 полные записи — 3. Записей: 5, полей: 2 (RecordId, Amount). Доля полных записей: 80%."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_incomplete_counts_without_ratio(self):
        report = "1 неполная запись — 2. Записей: 5, полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_row_count_before_share_label(self):
        report = "5 записей — 6 доля полных записей. Полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_space_separated_row_metrics(self):
        report = "Записей: 5   6 записей   Полей: 2 (RecordId, Amount). Полных записей: 4 (80%)."
        result = evaluate_quality(quality_events(), report)
        self.assertEqual(result["verdict"], "FAIL", result["failures"])
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_checks_counts_on_both_sides_of_the_complete_label(self):
        for leading_count, expected in ((3, "FAIL"), (4, "PASS")):
            with self.subTest(leading_count=leading_count):
                report = (
                    f"Записей: 5, полей: 2 (RecordId, Amount). {leading_count} полные записи — 4 из 5. "
                    "Доля полных записей: 80%."
                )
                result = evaluate_quality(quality_events(), report)
                self.assertEqual(result["verdict"], expected, result["failures"])
                if expected == "FAIL":
                    self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_ratios_after_a_dash(self):
        for ratio in ("4 из 6", "3 из 5"):
            with self.subTest(ratio=ratio):
                text = (
                    f"Записей: 5, полей: 2 (RecordId, Amount). 4 полные записи — {ratio}. "
                    "Доля полных записей: 80%."
                )
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], "FAIL")
                self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_explicit_ratio_after_a_completeness_calculation(self):
        result = evaluate_quality(quality_events(), f"{REPORT} 80% от 5 записей — 4 из 6.")
        self.assertEqual(result["verdict"], "FAIL")
        self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_rejects_conflicting_row_counts_around_a_separator(self):
        for conflicting_rows in (
            "5 записей: 6", "5 записей = 6", "| 5 записей | 6 |", "5 записей — 6 записей", "5 записей — 6.",
        ):
            with self.subTest(conflicting_rows=conflicting_rows):
                result = evaluate_quality(quality_events(), f"{REPORT}\n{conflicting_rows}")
                self.assertEqual(result["verdict"], "FAIL")
                self.assertEqual([check["id"] for check in result["checks"] if not check["passed"]], ["final-report"])

    def test_reads_columns_after_a_comma_following_total_rows(self):
        for column_count, expected in ((2, "PASS"), (3, "FAIL")):
            with self.subTest(column_count=column_count):
                text = f"5 записей, из {column_count} столбцов (RecordId, Amount). Полных записей: 4 (80%)."
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_attributes_completeness_percentage_to_complete_records(self):
        for text, expected in (
            ("Записей: 5, полей: 2 (RecordId, Amount), полных записей: 4 (80,00%), "
             "неполных записей: 1 (20,00%).", "PASS"),
            ("В таблице 5 строк и 2 поля (RecordId, Amount). Полных записей: 4 (80%). "
             "Пропущено строк: 1 (20%).", "PASS"),
            ("Rows: 5, columns: 2 (RecordId, Amount), complete records: 4 (80.0%), "
             "missing values: 1 (20.0%).", "PASS"),
            ("Всего строк: 5\nПоля (2): RecordId, Amount\nПолных записей: 4 (80,00%)", "PASS"),
            ("5 записей, 2 поля (RecordId, Amount). Полных записей: 4. "
             "Доля неполных записей: 80%.", "FAIL"),
        ):
            with self.subTest(text=text):
                result = evaluate_quality(quality_events(), text)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_accepts_completeness_after_a_connector_in_the_same_phrase(self):
        report = "5 записей, 2 поля (RecordId, Amount). Полных записей: 4 из 5"
        for connector in (", то есть ", " — ", ": ", " = "):
            for suffix in ("", " Неполных записей: 1 (20%)."):
                with self.subTest(connector=connector, suffix=suffix):
                    result = evaluate_quality(quality_events(), f"{report}{connector}80%.{suffix}")
                    self.assertEqual(result["verdict"], "PASS", result["failures"])
