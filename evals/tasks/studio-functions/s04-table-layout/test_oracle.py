"""Self-tests for s04-table-layout oracle."""

from __future__ import annotations

import csv
import hashlib
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def _write_xlsx(path: Path, rows: list[list[object]]) -> None:
    strings: list[str] = []
    idx_map: dict[str, int] = {}

    def intern(val: str) -> int:
        if val not in idx_map:
            idx_map[val] = len(strings)
            strings.append(val)
        return idx_map[val]

    xml_rows = []
    for r, row in enumerate(rows, 1):
        cells = []
        for c, val in enumerate(row):
            ref = f"{chr(ord('A') + c)}{r}"
            if isinstance(val, str):
                cells.append(f'<c r="{ref}" t="s"><v>{intern(val)}</v></c>')
            else:
                cells.append(f'<c r="{ref}"><v>{val}</v></c>')
        xml_rows.append(f'<row r="{r}">{"".join(cells)}</row>')
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
            "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/sharedStrings.xml",
            '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            + "".join(f"<si><t>{s}</t></si>" for s in strings)
            + "</sst>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetData>{"".join(xml_rows)}</sheetData></worksheet>',
        )


def _setup(
    tmp: Path, events: list[dict], xlsx_rows: list[list[object]] | None, *, export_view: str = "view-1",
    export_hash: str | None = None,
    final_text: str = "| OrderId | Region | Category | Amount |\n| 2 | B | Y | 99 |\n| 3 | C | Z | 42.25 |\n| 1 | A | X | 10,50 |",
) -> tuple[dict, Path]:
    ep = tmp / "events.jsonl"
    sp = tmp / "stderr.txt"
    sp.write_text("", encoding="utf-8")
    arch = tmp / "archive"
    arch.mkdir()
    conn = sqlite3.connect(arch / "loginom-ai-agent.db")
    conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
    conn.close()
    if xlsx_rows is not None:
        export_dir = arch / "artifacts" / "table-exports"
        export_dir.mkdir(parents=True)
        xlsx = export_dir / "table.xlsx"
        _write_xlsx(xlsx, xlsx_rows)
        events = [*events, _export_event(export_view, export_hash or hashlib.sha256(xlsx.read_bytes()).hexdigest())]
    events = [*events, {"type": "text", "part": {"text": final_text}}]
    ep.write_text("\n".join(json.dumps(e, ensure_ascii=False) for e in events), encoding="utf-8")
    csv_path = tmp / "sales.csv"
    csv_path.write_text("OrderId,Region,Category,Amount\n1,A,X,10.5\n2,B,Y,99.0\n3,C,Z,42.25\n", encoding="utf-8")
    seed = tmp / "seed.json"
    seed.write_text(json.dumps({"files": [{"container_path": "/workdir/UserStorage/qa_designer/packages/viz_table.lgp", "sha256": "aaa"}]}))
    insp = tmp / "inspect.json"
    insp.write_text(json.dumps({"storage_files": {"/workdir/UserStorage/qa_designer/packages/viz_table.lgp": {"sha256": "aaa"}}}))
    return {"events_path": ep, "stderr_path": sp, "archive_dir": arch, "stand_inspect_path": insp, "seed_manifest_path": seed}, csv_path


TABLE = {"document_id": "doc-1", "workflow_id": "wf-1", "node_id": "node-1", "output_port": "Output_Data-0"}


def _export_event(view_guid: str, sha256: str) -> dict:
    identity = {**TABLE, "view_guid": view_guid}
    return {
        "type": "tool_use",
        "part": {
            "type": "tool", "tool": "loginom_dock_visualizer_table_layout",
            "state": {
                "status": "completed",
                "input": {**identity, "action": "export", "export": {"format": "xlsx"}},
                "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": {
                    **identity, "package_saved": False, "export": {"format": "xlsx", "sha256": sha256},
                }}),
            },
        },
    }


def _detail_event(*, opened: bool = True, with_rows: bool = True) -> dict:
    identity = {**TABLE, "view_guid": "view-1"}
    return {
        "type": "tool_use",
        "part": {
            "type": "tool",
            "tool": "loginom_dock_visualizer_table_detail",
            "state": {
                "status": "completed",
                "input": {**identity, "action": "read"},
                "output": json.dumps({
                    "status": "SUCCEEDED",
                    "error": None,
                    "output": {
                        **identity,
                        "open": opened,
                        "rows": [{"kind": "field", "name": "Amount", "display_value": "99"}] if with_rows else [],
                        "package_saved": False,
                    },
                }),
            },
        },
    }


class TestS04Oracle(unittest.TestCase):
    def test_xlsx_accepts_only_data_headers_and_unique_service_headers(self) -> None:
        rows = [(2.0, "B", "Y", 99.0), (3, "C", "Z", 42.25), (1, "A", "X", 10.5)]
        for service_headers, verdict in (
            ([], "PASS"),
            (["#"], "PASS"),
            (["№"], "PASS"),
            (["#", "№"], "PASS"),
            ([""], "FAIL"),
            (["Extra"], "FAIL"),
            (["#", "#"], "FAIL"),
            (["№", "№"], "FAIL"),
            (["Region"], "FAIL"),
        ):
            with self.subTest(service_headers=service_headers), tempfile.TemporaryDirectory() as tmp:
                header = ["OrderId", *service_headers, "Region", "Category", "Amount"]
                data = [
                    [order_id, *([rank] * len(service_headers)), region, category, amount]
                    for rank, (order_id, region, category, amount) in enumerate(rows, 1)
                ]
                kwargs, csv_path = _setup(Path(tmp), [_detail_event()], [header, *data])
                res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
                self.assertEqual(res["verdict"], verdict, res["failures"])
                if verdict == "FAIL":
                    self.assertTrue(any(f.startswith("xlsx_matches_oracle:") for f in res["failures"]))

    def test_xlsx_rejects_data_under_an_omitted_header_cell(self) -> None:
        expected = oracle.oc.load_csv_rows(oracle.FIXTURE_CSV, delimiter=",")
        ranked = sorted(expected, key=lambda row: float(row["Amount"]), reverse=True)
        rows = [list(expected[0]), *[[*row.values(), 0] for row in ranked]]
        with tempfile.TemporaryDirectory() as tmp:
            xlsx = Path(tmp) / "table.xlsx"
            _write_xlsx(xlsx, rows)
            valid, detail = oracle._check_xlsx(xlsx, expected)
            self.assertFalse(valid, detail)

    def test_final_answer_must_report_the_top_ten_complete_rows(self) -> None:
        fixture = Path(__file__).with_name("fixtures") / "sales_sample.csv"
        with fixture.open(encoding="utf-8", newline="") as handle:
            header, *data = csv.reader(handle)
        ranked = sorted(data, key=lambda row: float(row[3]), reverse=True)
        xlsx_rows = [header, *[[int(order_id), region, category, float(amount)]
                               for order_id, region, category, amount in ranked]]
        table_header = "| OrderId | Region | Category | Amount |"
        divider = "| ---: | :--- | --- | ---: |"
        lines = []
        for index, (order_id, region, category, amount) in enumerate(ranked[:10]):
            value = f"{float(amount):,.2f}"
            value = (value.replace(",", "\u202f").replace(".", ",") if index % 3 == 0 else
                     value.translate(str.maketrans(",.", ".,")) if index % 3 == 1 else value)
            lines.append(f"| {order_id} | {region} | {category} | {value} |")
        for label, answer, verdict in (
            ("empty", [], "FAIL"),
            ("missing tenth row", [table_header, divider, *lines[:9]], "FAIL"),
            ("missing cell", [table_header, divider, lines[0].replace(ranked[0][2], ""), *lines[1:]], "FAIL"),
            ("wrong order", [table_header, divider, *lines[::-1]], "FAIL"),
            ("all rows", [table_header, divider, *lines], "PASS"),
        ):
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                kwargs, _ = _setup(Path(tmp), [_detail_event()], xlsx_rows, final_text="\n".join(answer))
                res = oracle.evaluate(**kwargs, exit_code=0, csv_path=fixture)
                self.assertEqual(res["verdict"], verdict, res["failures"])
                if verdict == "FAIL":
                    self.assertTrue(any(f.startswith("final_top_ten:") for f in res["failures"]))

    def test_final_answer_binds_values_to_headers_or_labels(self) -> None:
        fixture = Path(__file__).with_name("fixtures") / "sales_sample.csv"
        with fixture.open(encoding="utf-8", newline="") as handle:
            columns, *data = csv.reader(handle)
        ranked = sorted(data, key=lambda row: float(row[3]), reverse=True)
        xlsx_rows = [columns, *[[int(order_id), region, category, float(amount)]
                                for order_id, region, category, amount in ranked]]
        rows = ranked[:10]
        swapped = [[order_id, category, region, amount] if order_id == "617"
                   else [order_id, region, category, amount] for order_id, region, category, amount in rows]
        self.assertNotEqual(swapped, rows)

        def table(delimiter: str, header: list[str], data: list[list[str]]) -> str:
            return "\n".join(delimiter.join(row) for row in (header, *data))

        def check(answer: str, valid: bool) -> None:
            with tempfile.TemporaryDirectory() as tmp:
                kwargs, _ = _setup(Path(tmp), [_detail_event()], xlsx_rows, final_text=answer)
                res = oracle.evaluate(**kwargs, exit_code=0, csv_path=fixture)
                self.assertEqual(res["verdict"], "PASS" if valid else "FAIL", res["failures"])
                if not valid:
                    self.assertTrue(any(f.startswith("final_top_ten:") for f in res["failures"]))

        for delimiter in ("|", ",", "\t", ";"):
            for data, valid in ((rows, True), (swapped, False)):
                with self.subTest(delimiter=delimiter, valid=valid):
                    check(table(delimiter, columns, data), valid)

        reordered = [[str(rank), amount, category, order_id, region]
                     for rank, (order_id, region, category, amount) in enumerate(rows, 1)]
        check(table(" | ", ["rank", "AMOUNT", "category", "OrderId", "REGION"], reordered), True)
        quoted_amounts = [[f'"{float(amount):,.2f}"', category, order_id, region]
                          for order_id, region, category, amount in rows]
        check(table(",", ["Amount", "Category", "OrderId", "Region"], quoted_amounts), True)

        for labels, separator, data, valid in (
            (columns, "=", rows, True),
            (columns, ": ", rows, True),
            (columns, "=", swapped, False),
            (["OtherOrderId", *columns[1:]], "=", rows, False),
        ):
            with self.subTest(labels=labels, separator=separator, valid=valid):
                answer = "\n".join(" ".join(f"{name}{separator}{value}" for name, value in zip(labels, row))
                                   for row in data)
                check(answer, valid)

        for delimiter in (" — ", "–", " - ", "|", "/", "·", "•"):
            cases = ((rows, True), (swapped, False)) if delimiter == " — " else ((rows, True),)
            for data, valid in cases:
                with self.subTest(field_separator=delimiter, valid=valid):
                    answer = "\n".join(
                        f"{rank}. " + delimiter.join(f"{name}: {value}" for name, value in zip(columns, row))
                        for rank, row in enumerate(data, 1)
                    )
                    check(answer, valid)

        for delimiter in (" ", "|", ",", " — "):
            for data in (rows, swapped):
                with self.subTest(headerless_delimiter=delimiter, swapped=data is swapped):
                    answer = "\n".join(delimiter.join(row) for row in data)
                    check(answer, False)

    def test_final_answer_preserves_hyphenated_values_and_decimal_before_sentence_period(self) -> None:
        expected = [{"OrderId": "617", "Region": "Северо-Запад", "Category": "ПО", "Amount": "24969.16"}]
        text = "1. OrderId: 617 — Region: Северо-Запад — Category: ПО — Amount: 24969.16."
        valid, detail = oracle._check_final_top_ten(text, expected)
        self.assertTrue(valid, detail)

    def test_fail_without_an_open_detail_panel_with_rows(self) -> None:
        rows = [["OrderId", "Region", "Category", "Amount"], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25], [1, "A", "X", 10.5]]
        for opened, with_rows in ((False, False), (False, True), (True, False)):
            with self.subTest(opened=opened, with_rows=with_rows), tempfile.TemporaryDirectory() as tmp:
                kwargs, csv_path = _setup(Path(tmp), [_detail_event(opened=opened, with_rows=with_rows)], rows)
                res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(failure.startswith("detail_panel_checked:") for failure in res["failures"]))

    def test_fail_detail_from_a_different_table(self) -> None:
        rows = [["OrderId", "Region", "Category", "Amount"], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25], [1, "A", "X", 10.5]]
        with tempfile.TemporaryDirectory() as tmp:
            kwargs, csv_path = _setup(Path(tmp), [_detail_event()], rows, export_view="view-2")
            res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("detail_panel_checked:") for f in res["failures"]))

    def test_fail_xlsx_that_does_not_match_export_receipt(self) -> None:
        rows = [["OrderId", "Region", "Category", "Amount"], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25], [1, "A", "X", 10.5]]
        with tempfile.TemporaryDirectory() as tmp:
            kwargs, csv_path = _setup(Path(tmp), [_detail_event()], rows, export_hash="0" * 64)
            res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("xlsx_matches_oracle:") for f in res["failures"]))

    def test_fail_incomplete_or_mismatched_rows(self) -> None:
        for rows in (
            [["Amount"], [99.0], [42.25], [10.5]],
            [["OrderId", "Region", "Category", "Amount"], [2, "C", "Y", 99.0], [3, "B", "Z", 42.25], [1, "A", "X", 10.5]],
        ):
            with self.subTest(header=rows[0]), tempfile.TemporaryDirectory() as tmp:
                kwargs, csv_path = _setup(Path(tmp), [_detail_event()], rows)
                res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
                self.assertEqual(res["verdict"], "FAIL")

    def test_fail_missing_xlsx(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            kwargs, csv_path = _setup(Path(tmp), [_detail_event()], None)
            res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_wrong_sort_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rows = [["OrderId", "Region", "Category", "Amount"], [1, "A", "X", 10.5], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25]]
            kwargs, csv_path = _setup(Path(tmp), [_detail_event()], rows)
            res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_hallucinated_dock_action_inspect(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rows = [["OrderId", "Region", "Category", "Amount"], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25], [1, "A", "X", 10.5]]
            hall = {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_dock_action_inspect", "state": {"status": "error", "input": {}, "output": ""}}}
            kwargs, csv_path = _setup(Path(tmp), [_detail_event(), hall], rows)
            res = oracle.evaluate(**kwargs, exit_code=0, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_ipc_timeout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rows = [["OrderId", "Region", "Category", "Amount"], [2, "B", "Y", 99.0], [3, "C", "Z", 42.25], [1, "A", "X", 10.5]]
            to = {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_dock_visualizer_table", "state": {"status": "error", "input": {}, "error": "LOGINOM_CALL_UNCERTAIN"}}}
            kwargs, csv_path = _setup(Path(tmp), [_detail_event(), to], rows)
            res = oracle.evaluate(**kwargs, exit_code=4, csv_path=csv_path)
            self.assertEqual(res["verdict"], "FAIL")


if __name__ == "__main__":
    unittest.main()
