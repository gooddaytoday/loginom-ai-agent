#!/usr/bin/env python3
"""Independent oracle for s18-collaboration-share."""

import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, verify_storage_unchanged

TASK_ID = "s18-collaboration-share"
PACKAGE = "/qa_designer/packages/share_audit.lgp"
METADATA_TOOLS = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics",
    "dock_action_describe", "dock_workspace_observe", "dock_operation_inspect", "dock_node_status", "dock_canvas_ports_read",
}


ABSOLUTE = "#packages/qa_designer/packages/share_audit.lgp/Unit1/workflow"
PERSONAL = "#packages/./packages/share_audit.lgp/Unit1/workflow"


def allowed_inspection(name, args):
    if name == "dock_web_services":
        return args.get("command") == "list"
    if name == "dock_collaboration_share":
        return args.get("command") in ("read", "inspect_context") and "link_kind" not in args
    return (
        name == "dock_collaboration_workspace"
        and args.get("command") in ("inspect_state", "inspect_publish")
        and args.get("dismiss_read_only_toast") is not True
    )


def share_report(payload):
    package_ref = payload.get("package_ref") or {}
    if (
        package_ref.get("path") != PACKAGE or package_ref.get("persisted") is not True
        or package_ref.get("read_only") is not False
        or payload.get("share_available") is not True or payload.get("saved") is not True
        or payload.get("has_relative_url") is not True or payload.get("inputs_readonly") is not True
        or payload.get("target_kind") != "workflow" or payload.get("target_path") != "Unit1/workflow"
    ):
        return None
    absolute, personal = payload.get("absolute_url"), payload.get("relative_url")
    if not isinstance(absolute, str) or not isinstance(personal, str):
        return None
    try:
        urls = (urlsplit(absolute), urlsplit(personal))
    except ValueError:
        return None
    if (
        any(url.scheme not in ("http", "https") or not url.netloc or "@" in url.netloc for url in urls)
        or urls[0][:3] != urls[1][:3]
        or ("#" + unquote(urls[0].fragment), "#" + unquote(urls[1].fragment)) != (ABSOLUTE, PERSONAL)
    ):
        return None
    return {"absolute_fragment": "#" + urls[0].fragment, "personal_fragment": "#" + urls[1].fragment,
            "package_read_only": False}


def publish_report(payload):
    command = payload.get("command")
    if command not in ("inspect_publish", "list"):
        return None
    available = payload.get("web_services_available")
    count = payload.get("publication_count")
    if available is False and "publication_count" not in payload:
        can_publish = False
    elif available is True and type(count) is int and count == 0:
        buttons = payload.get("buttons")
        add = buttons.get("btnAdd") if isinstance(buttons, dict) else None
        if not isinstance(add, dict) or not all(type(add.get(key)) is bool for key in ("visible", "disabled")):
            return None
        can_publish = add["visible"] is True and add["disabled"] is False
        if command == "inspect_publish" and not add["visible"] and not add["disabled"]:
            return None
    else:
        return None
    if command == "inspect_publish" and payload.get("can_publish") is not can_publish:
        return None
    return {"web_services_available": available, "can_publish": can_publish, "publication_count": count}


def inspect_receipts(calls):
    sharing = publishing = None
    for call in calls:
        name, args = call["short_tool"], call["input"]
        if not allowed_inspection(name, args) or not verified_read(call):
            continue
        payload = oc.extract_receipt_payload(call["receipt"])
        if name == "dock_collaboration_share" and args.get("command") == "read":
            sharing = share_report(payload) or sharing
        if name in ("dock_collaboration_workspace", "dock_web_services") and all(
            payload.get(key) == args[key] for key in ("command", "document_id", "workflow_id")
        ):
            publishing = publish_report(payload) or publishing
    return [
        oc.make_check("share-read", sharing is not None, "both root workflow links and package access verified"),
        oc.make_check("publish-read", publishing is not None, "publication capability and fresh registry verified"),
    ], {**sharing, **publishing} if sharing is not None and publishing is not None else None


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
