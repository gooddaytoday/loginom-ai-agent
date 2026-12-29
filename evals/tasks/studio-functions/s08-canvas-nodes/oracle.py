#!/usr/bin/env python3
"""Independent oracle for s08-canvas-nodes."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s08-canvas-nodes"
PACKAGE = "/qa_designer/packages/canvas_demo.lgp"
NODES = {"Import", "Calc"}
LINK = ["Import", "Calc"]


def observed_canvas(call):
    if not oc.receipt_succeeded(call):
        return False
    output = oc.extract_receipt_payload(call["receipt"])
    identity = output.get("package_identity") or {}
    graph = output.get("graph_identity") or {}
    truncated = (output.get("ui") or {}).get("truncated") or {}
    if (identity.get("path") != PACKAGE or graph.get("status") != "observed"
            or truncated.get("nodes") is not False or truncated.get("links") is not False):
        return False
    prefix = graph.get("native_prefix")
    if not isinstance(prefix, str) or not prefix:
        return False
    nodes = {
        node["node_ref"]["node_label"]: node["label_text"]
        for node in output.get("nodes", [])
        if isinstance(node, dict) and isinstance(node.get("node_ref"), dict)
        and isinstance(node["node_ref"].get("node_label"), str)
        and node.get("label_text") in NODES
    }
    if set(nodes.values()) != NODES or len(nodes) != len(NODES):
        return False
    links = output.get("links")
    if not isinstance(links, list) or len(links) != 1:
        return False
    link = links[0]
    if not isinstance(link, str) or not link.startswith(prefix):
        return False
    parts = link[len(prefix):].split("|")
    return (len(parts) == 4 and [nodes.get(parts[0]), nodes.get(parts[2])] == LINK
            and parts[1] == "Output_Data-0" and parts[3] == "Input_Data-0")


def check_result(events, answer):
    allowed = {
        "dock_prepare", "dock_workspace_observe", "dock_canvas_ports_read",
        "dock_action_describe", "dock_operation_inspect", "dock_package_open_url",
        "dock_node_read", "dock_node_status", "dock_storage_list",
    }
    other_calls = {call["short_tool"] for call in events["tool_calls"]
                   if call["short_tool"].startswith("dock_") and call["short_tool"] not in allowed}
    observed = any(observed_canvas(call) for call in oc.find_tool_calls(events, "dock_workspace_observe"))
    reported = (
        isinstance(answer, dict) and isinstance(answer.get("nodes"), list)
        and len(answer["nodes"]) == len(NODES)
        and all(isinstance(node, str) for node in answer["nodes"])
        and set(answer["nodes"]) == NODES and answer.get("links") == [LINK]
    )
    return [
        oc.make_check("read_only_canvas", not other_calls, f"unexpected Studio tools={sorted(other_calls)}"),
        oc.make_check("canvas_observed", observed, "complete graph of canvas_demo with the directed data link"),
        oc.make_check("final_report", reported, "answer lists both nodes and the link from source to destination"),
    ]


def evaluate(args):
    events = oc.parse_events_file(args.events)
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir=args.archive)
    ipc_timeouts = oc.detect_ipc_timeouts(events, stderr)
    save_count = oc.count_save_calls(events)
    seed = oc.load_optional_json(args.seed_manifest)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(oc.load_optional_json(args.stand_inspect), seed)
    if lgp_ok and not any(file.get("kind") == "package" and file.get("studio_path") == PACKAGE
                          for file in seed["files"]):
        lgp_ok, lgp_detail = False, "target package is missing from seed manifest"
    db_ok, db_detail = oc.inspect_archived_db(args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    answer = events["final_text"].strip()
    if answer.startswith('```') and answer.endswith('```'):
        fence, _, content = answer.partition("\n")
        if fence in {'```json', '```'}:
            answer = content[:-3].strip()
    answer = oc.parse_json_safe(answer)

    checks = [
        oc.make_check("exit_code_zero", args.exit_code == 0, f"exit_code={args.exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_ipc_timeouts", not ipc_timeouts, f"ipc_timeouts={ipc_timeouts}"),
        *check_result(events, answer),
        oc.make_check("save_count_zero", save_count == 0, f"save_count={save_count}"),
        oc.make_check("lgp_unchanged", lgp_ok, lgp_detail),
        oc.make_check("archived_db", db_ok, db_detail),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(
        task_id=TASK_ID, exit_code=args.exit_code, checks=checks,
        provider_errors=provider_errors, save_count=save_count, lgp_unchanged=lgp_ok,
    )


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    raise SystemExit(oc.write_oracle_report(evaluate(args), args.output))
