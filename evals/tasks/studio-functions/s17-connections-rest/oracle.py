#!/usr/bin/env python3
"""Independent oracle for s17-connections-rest."""

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, verify_storage_unchanged

TASK_ID = "s17-connections-rest"
PACKAGE = "/qa_designer/packages/rest_audit.lgp"
METADATA_TOOLS = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics",
    "dock_action_describe", "dock_workspace_observe", "dock_operation_inspect", "dock_node_status", "dock_canvas_ports_read",
}


LABEL = "Контрольный REST"
SETTINGS = {
    "base_url": "https://smoke.invalid/v1/orders", "method": "POST", "timeout_ms": 7500,
    "response_content_type": "application/json",
}
EXPECTED = {**SETTINGS, "auth_mode": "none", "active": False}


def allowed_inspection(name, args):
    if name == "dock_connection_manage":
        return args.get("action") in ("list", "read_access")
    return (
        name == "dock_connection_rest" and args.get("action") == "read"
        and args.get("allow_deactivate") in (False, None)
        and "auth" not in args and "settings" not in args
    )


def inspect_receipts(calls):
    for call in calls:
        if call["short_tool"] != "dock_connection_rest" or not verified_read(call):
            continue
        args = call["input"]
        if not allowed_inspection(call["short_tool"], args) or args.get("scope", "wizard") != "wizard":
            continue
        payload = oc.extract_receipt_payload(call["receipt"])
        auth = payload.get("auth") or {}
        settings = payload.get("settings") or {}
        if (
            payload.get("action") == "read" and payload.get("provider") == "rest"
            and payload.get("label") == LABEL and payload.get("active") is False
            and all(payload.get(key) == args[key] for key in ("document_id", "workflow_id"))
            and auth.get("auth_mode") == "none" and auth.get("secret_applied") is False
            and all(settings.get(key) == value for key, value in SETTINGS.items())
        ):
            return [oc.make_check("rest-read", True, "inactive REST card settings verified")], EXPECTED
    return [oc.make_check("rest-read", False, "matching REST wizard readback missing")], None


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

    checks, expected = inspect_receipts(list(focused_calls(events)))
    answer = events["final_text"].strip()
    fenced = re.fullmatch(r"```(?:json)?[ \t]*\n(.*?)\n```", answer, re.IGNORECASE | re.DOTALL)
    actual = oc.parse_json_safe(fenced[1] if fenced else answer)
    report_matches = expected is not None and json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)
    read_only = all(allowed_call(call) for call in events["tool_calls"])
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
