#!/usr/bin/env python3
"""Verify read-only Studio receipts and independently collected seed hashes."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s33-connections-soap"
PACKAGE = "/qa_designer/packages/soap_smoke.lgp"
CHECK = "soap-configuration-read"
TOOL = "dock_connection_soap"
ACTION = "connection.soap"
NODE = "e75e37cb-fa0d-58c2-9193-3c36e935374b"
READBACK_DETAIL = "Прочитаны путь локального WSDL, состояние неактивного подключения, сигнатура операции и три выхода узла SOAP-запроса."
CONNECTION = "d1da0c3c-91a4-53ce-a60e-8dbc799f3574"
WSDL = "/qa_designer/inputs/soap_smoke.wsdl"
FIXTURES = (PACKAGE, WSDL)
REQUEST_PORTS = {
    0: "58f7e6c3-511e-39d7-8853-036e0a1a7612",
    1: "49d6bcee-ac92-3273-89b6-9fd2e2ee4b1d",
    2: "922db711-38ca-3257-95b2-7114499cdf84",
}

READ_TOOLS = (
    "read", "glob", "grep", "skill", "todowrite", "dock_workspace_observe",
    "dock_canvas_ports_read",
    "dock_operation_inspect", "dock_action_describe", "dock_diagnostics", "dock_scenario_preview",
)
READ_ACTIONS = {
    "dock_access_manage": ("module_list", "reference_list", "find_object", "package_properties_read"),
    "dock_canvas_nodes_view": ("inspect", "graph", "table", "select_nodes", "reveal_node",
                               "show_inspector", "hide_inspector"),
    "dock_canvas_nodes_viewport": ("inspect", "pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"),
    "dock_canvas_nodes_palette": ("inspect", "filter", "clear"),
    "dock_canvas_nodes_label": ("inspect",),
    "dock_canvas_nodes_inspector": ("read", "expand"),
    "dock_preview_panel": ("inspect", "open", "set_placement", "select_tab", "select_canvas", "inspect_port_menu"),
    "dock_preview_table": ("read", "form_navigate", "form_search"),
    "dock_connection_card": ("read",),
    "dock_connection_manage": ("list", "read_access"),
    "dock_soap_request": ("inspect", "output", "open", "read", "back", "cancel", "keep_editing", "expand", "filter"),
}


def is_read_only(call):
    tool, args = call["short_tool"], call["input"]
    if tool == "dock_prepare":
        return args.get("intent") in ("open_package", "existing_workflow")
    if tool == "dock_node_read":
        return args.get("execution") in (None, "existing")
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    action = args.get("action")
    if tool == TOOL:
        # Opening the settings of an active card can persist a deactivation.
        return action == "read" and args.get("allow_deactivate") in (None, False)
    if tool == "dock_soap_request" and action == "next":
        return args.get("allow_warning") in (None, False)
    return tool in READ_TOOLS or action in READ_ACTIONS.get(tool, ())


def prepared_scope(call):
    receipt = call["receipt"] or {}
    workspace = receipt.get("workspace")
    if call["status"] != "completed" or receipt.get("prepared") is not True or not isinstance(workspace, dict):
        return None
    package = workspace.get("package_ref")
    workflow = workspace.get("workflow_ref")
    if (
        workspace.get("status") == "READY"
        and isinstance(package, dict) and package.get("path") == PACKAGE
        and isinstance(workflow, dict) and workflow.get("workflow_id")
        and workspace.get("document_id")
    ):
        return {"document_id": workspace["document_id"], "workflow_id": workflow["workflow_id"]}
    return None


def verified_output(call, scope, action_key):
    if not oc.receipt_succeeded(call):
        return {}
    args, receipt = call["input"], call["receipt"]
    output = oc.extract_receipt_payload(receipt)
    if (
        receipt.get("action_key") == action_key and receipt.get("phase") == "verified"
        and receipt.get("cleanup_complete") is True and receipt.get("effect_possible") is False
        and args.get("operation_id") and receipt.get("operation_id") == args["operation_id"]
        and all(args.get(key) == output.get(key) == value for key, value in scope.items())
    ):
        return output
    return {}


def matches_connection(call, scope):
    args = call["input"]
    output = verified_output(call, scope, ACTION)
    settings = output.get("settings")
    return (
        args.get("action") == output.get("action") == "read"
        and output.get("package_saved") is False
        and output.get("connection_id") == CONNECTION and output.get("provider") == "soap"
        and output.get("active") is False and output.get("status") in ("untested", "off")
        and isinstance(settings, dict) and settings.get("wsdl_source") == WSDL
    )


def matches_request(call, scope):
    args = call["input"]
    output = verified_output(call, scope, "soap.request")
    if (
        args.get("action") != "inspect" or args.get("node_id") != NODE
        or output.get("node_id") != NODE or output.get("page") != "graph"
        or any(type(output.get(key)) is not int or output[key] != 0 for key in ("save_count", "save_as_count"))
    ):
        return False

    state = output.get("state")
    if not isinstance(state, dict):
        return False
    ports, properties = state.get("ports"), state.get("properties")
    if not isinstance(ports, list) or len(ports) != 3 or not isinstance(properties, list):
        return False
    if any(not isinstance(port, dict) or type(port.get("index")) is not int
           or port.get("status") not in ("unknown", "inactive") for port in ports):
        return False

    port_ids = {port["index"]: port.get("guid") for port in ports}
    return port_ids == REQUEST_PORTS and any(
        isinstance(prop, dict) and prop.get("name") == "Сигнатура выбранной операции"
        and isinstance(prop.get("value"), str) and "GetCursOnDateXML" in prop["value"]
        for prop in properties
    )


def verified_readback(events):
    scope = None
    connection_read = request_read = False
    for call in events["tool_calls"]:
        tool = call["short_tool"]
        if tool == "dock_prepare":
            scope = prepared_scope(call)
            connection_read = request_read = False
        elif scope and tool == TOOL and matches_connection(call, scope):
            connection_read = True
        elif scope and tool == "dock_soap_request" and matches_request(call, scope):
            request_read = True
        if connection_read and request_read:
            return True
    return False


def verify_fixtures(seed_manifest_path, stand_inspect_path):
    seed = oc.load_optional_json(seed_manifest_path)
    files = seed.get("files") if isinstance(seed, dict) else None
    if not isinstance(files, list) or len(files) != len(FIXTURES) or seed.get("task_id") != TASK_ID:
        return False, "missing or mismatched task seed manifest"
    expected = {
        "/workdir/UserStorage" + path: (path, oc.sha256_file(
            Path(__file__).with_name("fixtures") / path.rsplit("/", 1)[1]
        ))
        for path in FIXTURES
    }
    for entry in files:
        if not isinstance(entry, dict) or not isinstance(entry.get("container_path"), str):
            return False, "invalid seed manifest entry"
        target = expected.pop(entry["container_path"], None)
        if target != (entry.get("studio_path"), entry.get("sha256")):
            return False, "mismatched fixture path or hash"
    return oc.verify_seed_files_unchanged(oc.load_optional_json(stand_inspect_path), seed)


def has_positive_save_counter(output):
    for field in ("save", "save_as"):
        value = output.get(field)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return True
    return False


def has_inspected_save(call):
    outcome = oc.extract_receipt_payload(call["receipt"]).get("outcome")
    if not isinstance(outcome, dict):
        return False

    output = outcome.get("output")
    return (
        str(outcome.get("action_key")) in oc.SAVE_ACTION_KEYS
        or (isinstance(output, dict) and has_positive_save_counter(output))
    )


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path,
             seed_manifest_path, exit_code, secrets_file):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir)
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    secret_leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    save_count = oc.count_save_calls({"tool_calls": [
        call for call in events["tool_calls"] if call["short_tool"] != "dock_action_describe"
    ]})
    forbidden = sorted({call["short_tool"] for call in events["tool_calls"] if not is_read_only(call)})
    save_receipt = any(
        payload.get("package_saved") is True
        or has_positive_save_counter(payload)
        or any(type(payload.get(key)) is int and payload[key] > 0
               for key in ("save_count", "save_as_count"))
        for call in events["tool_calls"]
        for payload in (call["receipt"] or {}, oc.extract_receipt_payload(call["receipt"]))
    ) or any(has_inspected_save(call) for call in oc.find_tool_calls(events, "dock_operation_inspect"))
    unchanged, hash_detail = verify_fixtures(seed_manifest_path, stand_inspect_path)
    checks = [
        oc.make_check("provider-ok", exit_code == 0 and not provider_errors and not timeouts and not secret_leaks,
                      f"exit={exit_code}; provider_errors={len(provider_errors)}; "
                      f"ipc_timeouts={len(timeouts)}; secret_findings={len(secret_leaks)}"),
        oc.make_check(CHECK, verified_readback(events), READBACK_DETAIL),
        oc.make_check("read-only", not forbidden, f"forbidden tools: {', '.join(forbidden) or 'none'}"),
        oc.make_check("no-save", save_count == 0 and not save_receipt and unchanged,
                      f"Save/SaveAs calls={save_count}; positive receipt counters={save_receipt}; {hash_detail}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    verdict = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                       stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                       exit_code=args.exit_code, secrets_file=args.secrets_file)
    sys.exit(oc.write_oracle_report(verdict, args.output))
