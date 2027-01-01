#!/usr/bin/env python3
"""Independent oracle for s16-visualizer-chart."""

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, verify_storage_unchanged

TASK_ID = "s16-visualizer-chart"
PACKAGE = "/qa_designer/packages/chart_audit.lgp"
SOURCE_NODE = "76348f3d-8232-4754-b38b-bcb3d0597b73"
METADATA_TOOLS = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics",
    "dock_action_describe", "dock_workspace_observe", "dock_operation_inspect", "dock_node_status", "dock_canvas_ports_read",
}


EXPECTED = {
    "chart_title": "Контрольный график", "x_field": "Step", "series_type": "line",
    "y_field": "Value", "points": [[1, 20], [2, 22], [3, 28]],
}


def allowed_inspection(name, args):
    node_id = args.get("node_id")
    if not isinstance(node_id, str) or node_id.lower() != SOURCE_NODE:
        return False
    if name == "dock_scenario_execution":
        return args.get("mode") == "activate_node"
    return (
        name == "dock_visualizer_chart" and args.get("action") == "read"
        and args.get("create_if_missing") in (None, False)
    )


def inspect_receipts(calls):
    observed = None
    for call in calls:
        args = call["input"]
        if call["short_tool"] != "dock_visualizer_chart" or not verified_read(call):
            continue
        if not allowed_inspection(call["short_tool"], args):
            continue
        payload = oc.extract_receipt_payload(call["receipt"])
        if any(payload.get(key) != args.get(key) for key in ("document_id", "workflow_id", "node_id", "output_port")):
            continue
        series = payload.get("series")
        if (
            not isinstance(series, list) or len(series) != 1 or not isinstance(series[0], dict)
            or payload.get("created") is not False
            or payload.get("series_truncated") is not False or payload.get("series_total") != 1
        ):
            continue
        row = series[0]
        if row.get("name") != "Value" or row.get("point_count") != 3:
            continue
        points = row.get("sample_points")
        if not isinstance(points, list) or not all(isinstance(point, dict) for point in points):
            continue
        actual = {
            "chart_title": (payload.get("options") or {}).get("title"),
            "x_field": (payload.get("x") or {}).get("column"),
            "series_type": row.get("type"),
            "y_field": row.get("y"),
            "points": [[point.get("x"), point.get("y")] for point in points],
        }
        if actual == EXPECTED:
            observed = EXPECTED
    return [oc.make_check("chart-read", observed is not None, "existing chart and all three control points verified")], observed


def focused_calls(events):
    """Yield calls made while the seeded package and its workflow are prepared."""
    workspace = {}
    for call in events["tool_calls"]:
        receipt = call["receipt"] or {}
        if call["short_tool"] == "dock_prepare":
            if call["status"] == "completed" and receipt.get("prepared") is True:
                workspace = receipt.get("workspace") or {}
            continue
        package_ref = workspace.get("package_ref") or {}
        workflow = workspace.get("workflow_ref") or {}
        args = call["input"]
        if (
            workspace.get("status") == "READY"
            and package_ref.get("path") == PACKAGE
            and package_ref.get("persisted") is True
            and args.get("document_id") and args["document_id"] == workspace.get("document_id")
            and args.get("workflow_id") and args["workflow_id"] == workflow.get("workflow_id")
        ):
            yield call


def verified_read(call):
    receipt = call["receipt"]
    return (
        oc.receipt_succeeded(call)
        and receipt.get("phase") == "verified"
        and receipt.get("cleanup_complete") is True
        and receipt.get("effect_possible") is False
        and oc.extract_receipt_payload(receipt).get("package_saved") is False
    )


def allowed_call(call):
    name, args = call["short_tool"], call["input"]
    if name in METADATA_TOOLS:
        return True
    if name == "dock_prepare":
        if args.get("local_package_path") is not None:
            return False
        if args.get("intent") == "open_package":
            return args.get("package_path") == PACKAGE
        return args.get("intent") == "existing_workflow" and args.get("package_path") is None
    return allowed_inspection(name, args)


def main():
    args = oc.parse_oracle_args()
    events = oc.parse_events_file(args.events)
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    manifest = oc.load_optional_json(args.seed_manifest)
    inspect = oc.load_optional_json(args.stand_inspect)
    matching_file = any(
        item.get("studio_path") == PACKAGE and item.get("kind") == "package"
        for item in (manifest or {}).get("files", [])
    )
    unchanged, _ = verify_storage_unchanged(inspect, manifest)
    unchanged = unchanged and matching_file
    save_count = count_saves(events)
    provider_errors = oc.detect_provider_errors(events, stderr, args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    clean = args.exit_code == 0 and not provider_errors and not leaks and not oc.detect_ipc_timeouts(events, stderr)

    bound = list(focused_calls(events))
    checks, expected = inspect_receipts(bound)
    answer = events["final_text"].strip()
    fenced = re.fullmatch(r"```(?:json)?[ \t]*\n(.*?)\n```", answer, re.IGNORECASE | re.DOTALL)
    actual = oc.parse_json_safe(fenced[1] if fenced else answer)
    report_matches = expected is not None and json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)
    read_only = all(
        allowed_call(call) and (call["short_tool"] != "dock_scenario_execution" or call in bound)
        for call in events["tool_calls"]
    )
    checks.extend([
        oc.make_check("read-only", read_only, "only permitted inspection and navigation calls"),
        oc.make_check("final-report", report_matches, "final JSON matches verified Studio observations"),
        oc.make_check("clean-run", clean, "clean CLI exit without provider errors, IPC timeouts or secret leaks"),
        oc.make_check("no-save", save_count == 0 and unchanged, "no Save and seeded package SHA-256 unchanged"),
    ])
    report = oc.build_verdict(
        task_id=TASK_ID, exit_code=args.exit_code, checks=checks,
        provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged,
    )
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    sys.exit(main())
