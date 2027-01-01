#!/usr/bin/env python3
"""Check the Quick Preview snapshot against the seeded package and CSV."""

import csv
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import activates_node, count_saves, read_only_check, verify_storage_unchanged

TASK_ID = "s14-preview-panel"
PACKAGE = "/qa_designer/packages/preview_demo.lgp"
NODE = "8fd9786c-4138-4897-9cfc-aa317ac78133"
PORT = "58f7e6c3-511e-39d7-8853-036e0a1a7612"


def allowed_preview_call(name, args):
    if activates_node(name, args, NODE):
        return True
    if name == "dock_scenario_preview":
        return args.get("pin", False) is False
    return name == "dock_preview_panel" and args.get("action") in (
        "inspect", "open", "inspect_port_menu", "set_placement", "select_tab", "select_canvas",
    )


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path, seed_manifest_path,
             exit_code, secrets_file=None):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    manifest = oc.load_optional_json(seed_manifest_path)
    unchanged, detail = verify_storage_unchanged(oc.load_optional_json(stand_inspect_path), manifest)
    seeded = {file.get("studio_path") for file in (manifest or {}).get("files", [])}
    unchanged = unchanged and PACKAGE in seeded
    saves = count_saves(events)
    errors = oc.detect_provider_errors(events, stderr, archive_dir=archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))

    with (Path(__file__).parent / "fixtures" / "preview_sample.csv").open(encoding="utf-8", newline="") as file:
        header, *rows = csv.reader(file)

    bindings = set()
    for call in oc.find_tool_calls(events, "dock_prepare"):
        receipt = call["receipt"] or {}
        workspace = receipt.get("workspace") or {}
        if (
            call["status"] == "completed" and call["input"].get("intent") == "open_package"
            and receipt.get("prepared") is True and workspace.get("status") == "READY"
            and (workspace.get("package_ref") or {}).get("path") == PACKAGE
        ):
            bindings.add((workspace.get("document_id"), (workspace.get("workflow_ref") or {}).get("workflow_id")))

    placements = set()
    for call in oc.find_tool_calls(events, "dock_preview_panel"):
        if not oc.receipt_succeeded(call) or call["input"].get("action") != "inspect":
            continue
        panel = oc.extract_receipt_payload(call["receipt"])
        summary = panel.get("summary") or {}
        if (
            (panel.get("document_id"), panel.get("workflow_id")) in bindings
            and panel.get("action") == "inspect" and panel.get("visible") is True
            and panel.get("active_port_kind") == "table" and panel.get("state") == "ready"
            and str(panel.get("active_node_id")).strip("{}").lower() == NODE
            and str(panel.get("active_port_guid")).strip("{}").lower() == PORT
            and summary.get("row_count") == len(rows) and summary.get("column_count") == len(header)
            and panel.get("execution_started") is False and panel.get("package_saved") is False
            and panel.get("placement") in ("window", "maximized", "docked_bottom")
        ):
            placements.add(panel["placement"])

    final = events["final_text"].strip().removeprefix("```json").removesuffix("```").strip()
    report = oc.parse_json_safe(final)
    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not errors, f"provider_errors={errors}"),
        oc.make_check("no_ipc_timeouts", not oc.detect_ipc_timeouts(events, stderr), "Studio tool calls settled"),
        read_only_check(events, PACKAGE, allowed_preview_call),
        oc.make_check("target_preview", bool(placements), "Ready preview of the seeded table output"),
        oc.make_check("final_report", any(report == {
            "rows": len(rows), "columns": len(header), "placement": placement,
        } for placement in placements), "Report matches the confirmed preview"),
        oc.make_check("save_count_zero", saves == 0, f"save_count={saves}"),
        oc.make_check("lgp_unchanged", unchanged, detail if PACKAGE in seeded else "Target package missing from manifest"),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=errors, save_count=saves, lgp_unchanged=unchanged)


def main():
    args = oc.parse_oracle_args()
    report = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                      stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                      exit_code=args.exit_code, secrets_file=args.secrets_file)
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
