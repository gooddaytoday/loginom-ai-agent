#!/usr/bin/env python3
"""Independent oracle for s04-table-layout."""

from __future__ import annotations

from collections import Counter
import csv
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s04-table-layout"
FIXTURE_CSV = Path(__file__).resolve().parent / "fixtures" / "sales_sample.csv"
DATA_COLUMNS = {"orderid", "region", "category", "amount"}
SERVICE_HEADERS = {"#", "№"}


def _to_float(val: object) -> float:
    return float(str(val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))


def _cell_text(cell: object) -> str:
    if isinstance(cell, float) and cell.is_integer():
        return str(int(cell))
    return str(cell).strip()


def _table_identity(payload: dict) -> tuple[str, ...] | None:
    identity = tuple(payload.get(key) for key in ("document_id", "workflow_id", "node_id", "output_port", "view_guid"))
    return identity if all(isinstance(value, str) and value for value in identity) else None


def _check_xlsx(xlsx_path: Path, expected: list[dict[str, str]]) -> tuple[bool, str]:
    if not expected:
        return False, "fixture CSV has no data rows"
    try:
        rows = oc.read_xlsx_rows(xlsx_path)
    except Exception as exc:
        return False, f"xlsx read error: {type(exc).__name__}"
    if len(rows) < 2:
        return False, f"xlsx too short: rows={len(rows)}"
    header = [str(cell or "").strip().casefold() for cell in rows[0]]
    headers = set(header)
    if len(headers) != len(header) or headers - SERVICE_HEADERS != {name.casefold() for name in expected[0]}:
        return False, f"xlsx headers do not match fixture CSV: {header}"
    columns = {name: header.index(name.casefold()) for name in expected[0]}
    data_rows = [row for row in rows[1:] if any(cell is not None and str(cell).strip() != "" for cell in row)]
    if any(cell is not None and str(cell).strip() != "" for row in data_rows for cell in row[len(header):]):
        return False, "xlsx has non-empty cells outside header columns"
    if len(data_rows) != len(expected):
        return False, f"row_count mismatch: got={len(data_rows)} expected={len(expected)}"
    try:
        actual_amounts = [_to_float(row[columns["Amount"]]) for row in data_rows]
        actual_values = Counter(
            tuple(f"{amount:.2f}" if name == "Amount" else _cell_text(row[index]) for name, index in columns.items())
            for row, amount in zip(data_rows, actual_amounts)
        )
    except (IndexError, ValueError):
        return False, "xlsx has missing cells or a non-numeric Amount"
    if any(a < b - 1e-6 for a, b in zip(actual_amounts, actual_amounts[1:])):
        return False, "xlsx Amount column is not sorted descending"
    expected_values = Counter(
        tuple(f"{_to_float(row[name]):.2f}" if name == "Amount" else row[name].strip() for name in columns)
        for row in expected
    )
    if actual_values != expected_values:
        return False, "xlsx row values do not match fixture CSV"
    return True, f"file={xlsx_path.name} rows={len(data_rows)} total={sum(actual_amounts):.2f} desc=True"


def _amount_pattern(amount: str) -> str:
    whole, cents = f"{_to_float(amount):,.2f}".split(".")
    fraction_digits = cents.rstrip("0")
    variants = []
    for grouping, decimal in ((",", "."), (".", ","), (" ", "."), (" ", ","), ("", "."), ("", ",")):
        digits = re.escape(whole.replace(",", grouping)).replace(r"\ ", r"[ \u00a0\u202f]")
        fraction = re.escape(decimal) + (fraction_digits + "0*" if fraction_digits else "0+")
        variants.append(digits + (fraction if fraction_digits else f"(?:{fraction})?"))
    return "(?:" + "|".join(variants) + ")"


def _table_cells(line: str, delimiter: str) -> list[str]:
    if delimiter == "|":
        cells = line.strip().removeprefix("|").removesuffix("|").split("|")
    else:
        try:
            cells = next(csv.reader([line], delimiter=delimiter, skipinitialspace=True, strict=True))
        except csv.Error:
            return []
    return [cell.strip() for cell in cells]


def _check_final_top_ten(text: str, expected: list[dict[str, str]]) -> tuple[bool, str]:
    if not text.strip() or not expected:
        return False, "final answer or fixture rows are missing"
    top_rows = sorted(expected, key=lambda row: _to_float(row["Amount"]), reverse=True)[:10]
    lines = text.translate(str.maketrans("", "", "*`")).casefold().splitlines()
    success = f"reported_rows={len(top_rows)}"

    def matches(rows: list[dict[str, str]]) -> bool:
        return len(rows) == len(top_rows) and all(
            all(actual.get(name.casefold()) == row[name].strip().casefold() for name in ("OrderId", "Region", "Category"))
            and re.fullmatch(_amount_pattern(row["Amount"]), actual.get("amount", ""))
            for actual, row in zip(rows, top_rows)
        )

    for index, line in enumerate(lines):
        for delimiter in "|,\t;":
            if delimiter not in line:
                continue
            header = _table_cells(line, delimiter)
            names = set(header)
            if len(names) != len(header) or names - (SERVICE_HEADERS | {"rank"}) != DATA_COLUMNS:
                continue
            start = index + 1
            if delimiter == "|" and start < len(lines):
                divider = _table_cells(lines[start], delimiter)
                if len(divider) == len(header) and all(re.fullmatch(r":?-+:?", cell) for cell in divider):
                    start += 1
            rows = []
            for data_line in lines[start:start + len(top_rows)]:
                cells = _table_cells(data_line, delimiter)
                if len(cells) != len(header):
                    break
                rows.append(dict(zip(header, cells)))
            if matches(rows):
                return True, success

    labels = re.compile(r"(?:^|[\s,;|/—–·•])(orderid|region|category|amount)\s*[:=]\s*")
    trailing_separator = re.compile(r"(?:\s+[-—–/|·•]+|[,;|—–/·•]+)\s*$")
    rows = []
    for line in lines:
        parts = labels.split(line)
        names = parts[1::2]
        if len(names) == len(DATA_COLUMNS) and set(names) == DATA_COLUMNS:
            values = [trailing_separator.sub("", value).strip() for value in parts[2::2]]
            values[-1] = values[-1].removesuffix(".").rstrip()
            rows.append(dict(zip(names, values)))
            if len(rows) == len(top_rows):
                break
    if matches(rows):
        return True, success
    return False, "missing, incorrect or out-of-order rows under the reported headers or labels"


def evaluate(
    *,
    events_path: Path,
    stderr_path: Path | None,
    archive_dir: Path | None,
    stand_inspect_path: Path | None,
    seed_manifest_path: Path | None,
    exit_code: int,
    secrets_file: Path | None = None,
    csv_path: Path = FIXTURE_CSV,
) -> dict:
    events = oc.parse_events_file(events_path)
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    stand_inspect = oc.load_optional_json(stand_inspect_path)
    seed_manifest = oc.load_optional_json(seed_manifest_path)
    secrets = oc.load_literal_secrets(secrets_file)

    provider_errors = oc.detect_provider_errors(events, stderr_text, archive_dir=archive_dir)
    ipc_timeouts = oc.detect_ipc_timeouts(events, stderr_text)
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    hallucinated = oc.find_tool_calls(events, "dock_action_inspect")
    detail_receipts = (
        oc.extract_receipt_payload(call["receipt"])
        for call in oc.find_tool_calls(events, "dock_visualizer_table_detail")
        if oc.receipt_succeeded(call)
    )
    open_details = {
        identity for result in detail_receipts
        if result.get("open") is True and isinstance(result.get("rows"), list) and result["rows"]
        and (identity := _table_identity(result)) is not None
    }
    export_hashes = set()
    for call in oc.find_tool_calls(events, "dock_visualizer_table_layout"):
        if call["input"].get("action") != "export" or not oc.receipt_succeeded(call):
            continue
        result = oc.extract_receipt_payload(call["receipt"])
        export = result.get("export")
        if _table_identity(result) in open_details and isinstance(export, dict) and export.get("format") == "xlsx":
            sha256 = export.get("sha256")
            if isinstance(sha256, str) and sha256:
                export_hashes.add(sha256)

    expected = oc.load_csv_rows(csv_path, delimiter=",") if csv_path.is_file() else []
    final_ok, final_detail = _check_final_top_ten(events["final_text"], expected)
    xlsx_ok, xlsx_detail = False, "no archived XLSX matches a verified export from the detailed table"
    if archive_dir and export_hashes:
        for xlsx in sorted(archive_dir.rglob("*.xlsx")):
            if xlsx.is_file() and oc.sha256_file(xlsx) in export_hashes:
                xlsx_ok, xlsx_detail = _check_xlsx(xlsx, expected)
                if xlsx_ok:
                    break

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_ipc_timeouts", not ipc_timeouts, f"ipc_timeouts={ipc_timeouts}"),
        oc.make_check("no_dock_action_inspect", not hallucinated, f"hallucinated_calls={len(hallucinated)}"),
        oc.make_check("detail_panel_checked", bool(export_hashes), f"matched_export_hashes={len(export_hashes)}"),
        oc.make_check("xlsx_matches_oracle", xlsx_ok, xlsx_detail),
        oc.make_check("final_top_ten", final_ok, final_detail),
        oc.make_check("save_count_zero", save_count == 0, f"save_count={save_count}"),
        oc.make_check("lgp_unchanged", lgp_ok, lgp_detail),
        oc.make_check("archived_db", db_ok, db_detail),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(
        task_id=TASK_ID,
        exit_code=exit_code,
        checks=checks,
        provider_errors=provider_errors,
        save_count=save_count,
        lgp_unchanged=lgp_ok,
    )


def main(argv: list[str] | None = None) -> int:
    args = oc.parse_oracle_args(argv)
    report = evaluate(
        events_path=args.events,
        stderr_path=args.stderr,
        archive_dir=args.archive,
        stand_inspect_path=args.stand_inspect,
        seed_manifest_path=args.seed_manifest,
        exit_code=args.exit_code,
        secrets_file=args.secrets_file,
    )
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
