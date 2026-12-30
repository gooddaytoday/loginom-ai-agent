#!/usr/bin/env python3
"""Verify the readback from Studio and independently collected package hashes."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s28-scenario-links"
PACKAGE = "/qa_designer/packages/links_smoke.lgp"
CHECK = "scenario-links-read"
TOOL = "dock_workspace_observe"
ACTION = "workspace.observe"
SOURCE = "e00639bb-6091-56f6-be65-2385ac3db9fc"
TARGET = "cfb8264d-85db-58bc-80e6-ce1f9112cf4f"
READBACK_DETAIL = "one verified table link from Source output 0 to Sorted input 0"


def is_read_only(call):
    tool, args = call["short_tool"], call["input"]
    if tool == "dock_prepare":
        return args.get("intent") in ("open_package", "existing_workflow")
    if tool in ("dock_workspace_observe", "dock_operation_inspect", "dock_action_describe", "dock_diagnostics",
                "dock_canvas_ports_read"):
        return True
    if tool == "dock_node_read":
        return args.get("execution") != "execute"
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    if tool == "dock_access_manage":
        return args.get("action") in ("module_list", "reference_list", "find_object", "package_properties_read")

    return not tool.startswith("dock_") and tool not in ("bash", "edit", "write", "apply_patch")


def prepared_workspace(call):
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
        return workspace
    return None

def matches_readback(call, workspace):
    receipt = call["receipt"]
    output = oc.extract_receipt_payload(receipt)
    page, graph = output.get("page"), output.get("graph_identity")
    package, workflow = output.get("package_identity"), output.get("workflow_ref")
    ui = output.get("ui")
    truncated = ui.get("truncated") if isinstance(ui, dict) else None
    if not (
        receipt.get("action_key") == ACTION and receipt.get("effect_possible") is False
        and output.get("observation_id")
        and isinstance(page, dict) and page.get("scope") in ("graph", "all")
        and isinstance(graph, dict) and graph.get("status") == "observed"
        and isinstance(package, dict) and package.get("path") == PACKAGE
        and isinstance(workflow, dict) and workflow.get("tab_tid")
        and workflow["tab_tid"] == workspace["workflow_ref"].get("tab_tid")
        and isinstance(truncated, dict) and truncated.get("links") is False
        and truncated.get("nodes") is False
    ):
        return False

    nodes, links = output.get("nodes"), output.get("links")
    prefix = graph.get("native_prefix")
    if not isinstance(nodes, list) or not isinstance(prefix, str) or not prefix.endswith(";Graph;"):
        return False
    endpoints = {}
    for node in nodes:
        if not isinstance(node, dict):
            continue
        node_id, ref = node.get("node_id"), node.get("node_ref")
        if node_id not in (SOURCE, TARGET) or not isinstance(ref, dict):
            continue
        label = ref.get("node_label")
        if not isinstance(label, str) or not label or node_id in endpoints:
            return False
        endpoints[node_id] = label
    return set(endpoints) == {SOURCE, TARGET} and links == [
        f"{prefix}{endpoints[SOURCE]}|Output_Data-0|{endpoints[TARGET]}|Input_Data-0"
    ]


def verified_readback(events):
    workspace = None
    for call in events["tool_calls"]:
        if call["short_tool"] == "dock_prepare":
            workspace = prepared_workspace(call)
        elif workspace and call["short_tool"] == TOOL and oc.receipt_succeeded(call):
            if matches_readback(call, workspace):
                return True
    return False


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path,
             seed_manifest_path, exit_code, secrets_file):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir)
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    secret_leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    save_count = oc.count_save_calls(events)
    forbidden = sorted({call["short_tool"] for call in events["tool_calls"] if not is_read_only(call)})
    save_receipt = any(
        any(type(output.get(key)) is int and output[key] > 0 for key in ("save", "save_as"))
        for output in (oc.extract_receipt_payload(call["receipt"]) for call in events["tool_calls"])
    )

    seed = oc.load_optional_json(seed_manifest_path)
    files = seed.get("files") if seed else None
    if (
        isinstance(files, list) and len(files) == 1 and isinstance(files[0], dict)
        and seed.get("task_id") == TASK_ID and files[0].get("studio_path") == PACKAGE
        and files[0].get("container_path") == "/workdir/UserStorage" + PACKAGE
        and files[0].get("sha256") == oc.sha256_file(
            Path(__file__).with_name("fixtures") / PACKAGE.rsplit("/", 1)[1])
    ):
        unchanged, hash_detail = oc.verify_seed_files_unchanged(oc.load_optional_json(stand_inspect_path), seed)
    else:
        unchanged, hash_detail = False, "missing or mismatched task seed manifest"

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
