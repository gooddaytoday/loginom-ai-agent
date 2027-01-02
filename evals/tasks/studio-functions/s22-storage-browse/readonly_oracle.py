"""Shared Studio smoke checks for read-only traces and save evidence."""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

DIRECTORY = "/qa_designer/packages"
METADATA = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics", "dock_action_describe",
    "dock_workspace_observe", "dock_operation_inspect", "dock_node_status", "dock_node_wait",
    "dock_module_scenario_open", "dock_storage_list", "dock_storage_source", "dock_canvas_ports_read",
    "dock_ports_inspect",
}
READ_ONLY_ACTIONS = {
    "dock_canvas_nodes_view": frozenset({
        "inspect", "graph", "table", "select_nodes", "reveal_node", "show_inspector", "hide_inspector",
    }),
    "dock_canvas_nodes_inspector": frozenset({
        "read", "expand", "collapse", "expand_all", "collapse_all",
    }),
}
BROWSE = {
    "open", "inspect", "navigate", "refresh", "search", "sort", "full_paths", "return", "select",
    "extend", "range", "move", "context", "share", "favorites_open", "favorites", "favorite_go",
}


def obj(value):
    return value if isinstance(value, dict) else {}


def plain_report(text):
    return re.sub(r"\s+", " ", text.translate(str.maketrans("", "", "*`")).strip()).casefold().replace("ё", "е")


def is_read_only(name, args, package):
    if name == "dock_prepare":
        return args.get("local_package_path") is None and (
            (args.get("intent") == "open_package" and args.get("package_path") == package)
            or (args.get("intent") == "existing_workflow" and args.get("package_path") is None)
        )
    if name == "dock_node_read":
        return args.get("execution") in (None, "existing")
    if name == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    if name in READ_ONLY_ACTIONS:
        action = args.get("action")
        return isinstance(action, str) and action in READ_ONLY_ACTIONS[name]
    return name in METADATA


def read_only_check(events, package, admit_task_call):
    forbidden = set()
    for call in events["tool_calls"]:
        name, args = call["short_tool"], call["input"]
        if not (is_read_only(name, args, package) or admit_task_call(name, args)):
            forbidden.add(name)
    return oc.make_check("read-only", not forbidden, f"unexpected tools or operations: {sorted(forbidden)}")


def activates_node(name, args, node):
    node_id = args.get("node_id")
    return (
        name == "dock_scenario_execution" and args.get("mode") == "activate_node"
        and isinstance(node_id, str) and node_id.lower().strip("{}") == node
    )


def allowed(call, package, inspection):
    name, args = call["short_tool"], call["input"]
    receipt = call["receipt"] or {}
    if any(part.get("package_modified") is True or part.get("execution_started") is True
           for part in (receipt, oc.extract_receipt_payload(receipt))):
        return False
    if "command" in args and name != "dock_storage_browse":
        return False
    if args.get("execution") == "execute":
        return False
    if name in METADATA:
        return not any(k in args for k in ("change", "mode", "action", "finish"))
    if name == "dock_prepare":
        return args.get("local_package_path") is None and (
            (args.get("intent") == "open_package" and args.get("package_path") == package)
            or (args.get("intent") == "existing_workflow" and args.get("package_path") is None)
        )
    if name == "dock_storage_browse":
        command = args.get("command")
        if command == "open_package":
            return args.get("directory") == DIRECTORY and args.get("name") == Path(package).name
        return (isinstance(command, str) and command in BROWSE
                and args.get("on_missing", "keep") == "keep")
    if name == "dock_node_read":
        return (args.get("execution", "existing") == "existing"
                and not any(k in args for k in ("finish", "mode", "change", "action")))
    if name == "dock_access_manage":
        return args.get("action") in ("module_list", "reference_list", "find_object", "package_properties_read")
    if name == "dock_variables_mapping":
        return (args.get("kind") == "mapping" and args.get("change") in ("inspect", "find")
                or args.get("kind") == "derived_output" and args.get("change") == "inspect")
    if name == "dock_scenario_preview":
        return args.get("pin", False) is False
    if name == "dock_preview_panel":
        return args.get("action") in ("inspect", "inspect_port_menu", "open", "select_tab", "select_canvas")
    if name in ("dock_preview_structured", "dock_preview_table"):
        return args.get("action") == "read"
    return inspection(name, args)


def has_save_evidence(call):
    name = call["short_tool"]
    describes = name == "dock_action_describe"
    if not describes and (name.startswith("dock_package_save") or oc.count_save_calls({"tool_calls": [call]})):
        return True

    receipt = call["receipt"] or {}
    output = oc.extract_receipt_payload(receipt)
    parts = [receipt, output]
    if name == "dock_operation_inspect":
        for result in (receipt, output):
            outcome = obj(result.get("outcome"))
            parts.extend((outcome, oc.extract_receipt_payload(outcome)))
    return any(
        (not describes and str(part.get("action_key")) in oc.SAVE_ACTION_KEYS)
        or part.get("package_saved") is True
        or part.get("save_completed") is True
        or any(type(part.get(key)) in (int, float) and part[key] > 0
               for key in ("save", "save_as", "save_count", "save_as_count"))
        for part in parts
    )


def count_saves(events):
    return sum(has_save_evidence(call) for call in events["tool_calls"])


def verified(call, action):
    receipt = call["receipt"] or {}
    args = call["input"]
    return (oc.receipt_succeeded(call) and receipt.get("action_key") == action
            and args.get("operation_id") and receipt.get("operation_id") == args["operation_id"]
            and receipt.get("cleanup_complete") is True
            and (action == "storage.list" or receipt.get("phase") == "verified"))


def observations(calls, package):
    """Bind each read to the document and workflow active at that point in the trace."""
    document = None
    workflow_ref = {}
    panel_revision = 0
    for call in calls:
        name, args = call["short_tool"], call["input"]
        if not name.startswith("dock_") or name in ("dock_action_describe", "dock_diagnostics", "dock_operation_inspect"):
            continue
        receipt = call["receipt"] or {}
        output = oc.extract_receipt_payload(receipt)
        workflow = workflow_ref.get("workflow_id")
        # A roots observation can identify the active tab without a workflow_id.
        observed_ref = output.get("workflow_ref", {})
        same_scope = (isinstance(observed_ref, dict)
                      and all(observed_ref[k] == workflow_ref[k] for k in ("workflow_id", "tab_tid", "prefix")
                              if k in observed_ref and k in workflow_ref)
                      and all(part.get("document_id", document) == document and part.get("workflow_id", workflow) == workflow
                              for part in (args, output)))
        # Files and package lists navigate away. A variable read opens and closes
        # its own preview. All three can report effect_possible=false.
        passive = (name in ("dock_workspace_observe", "dock_canvas_ports_read")
                   or (name == "dock_preview_structured" and output.get("kind") == "variables"))
        if not (passive and same_scope and oc.receipt_succeeded(call) and receipt.get("effect_possible") is False):
            panel_revision += 1
        if name == "dock_prepare":
            document = None
            workflow_ref = {}
            workspace = obj(receipt.get("workspace"))
            ref = obj(workspace.get("package_ref"))
            if (call["status"] == "completed" and receipt.get("prepared") is True
                    and workspace.get("status") == "READY" and ref.get("path") == package
                    and ref.get("persisted") is True):
                document = workspace.get("document_id")
                workflow_ref = obj(workspace.get("workflow_ref"))
            continue
        if (not isinstance(document, str) or not document or not isinstance(workflow, str) or not workflow
                or not oc.receipt_succeeded(call)):
            continue
        if name == "dock_module_scenario_open":
            workflow_ref = (obj(observed_ref)
                            if verified(call, "module.scenario.open") and output.get("document_id") == document
                            else {})
            continue
        if same_scope:
            yield dict(call, panel_revision=panel_revision), output, (document, workflow)


def verify_storage_unchanged(inspect, seed):
    unchanged, detail = oc.verify_seed_files_unchanged(inspect, seed)
    if not unchanged:
        return unchanged, detail
    # The ephemeral stand starts with an empty UserStorage before the manifest is seeded.
    original_paths = {entry["container_path"] for entry in seed["files"]}
    added_packages = sorted(path for path in inspect["storage_files"].keys() - original_paths
                            if path.lower().endswith(".lgp"))
    if added_packages:
        return False, f"new packages in storage: {added_packages}"
    return unchanged, detail


def unchanged_files(args, task_dir, names):
    seed = oc.load_optional_json(args.seed_manifest) or {}
    files = seed.get("files")
    if (seed.get("task_id") != task_dir.name or not isinstance(files, list) or len(files) != len(names)
            or not all(isinstance(f, dict) and f.get("kind") == "package"
                       and isinstance(f.get("studio_path"), str)
                       and f.get("container_path") == "/workdir/UserStorage" + f["studio_path"] for f in files)
            or {f["studio_path"] for f in files} != {f"{DIRECTORY}/{name}" for name in names}):
        return False, "wrong task or package inventory"
    for entry in files:
        fixture = task_dir / "fixtures" / Path(entry["studio_path"]).name
        if not fixture.is_file() or entry.get("sha256") != oc.sha256_file(fixture):
            return False, "seed differs from the task fixture"
    return verify_storage_unchanged(oc.load_optional_json(args.stand_inspect), seed)


def run(script, names, inspection, observed, matches):
    task_dir = Path(script).resolve().parent
    package = f"{DIRECTORY}/{names[0]}"
    args = oc.parse_oracle_args()
    events = oc.parse_events_file(args.events)
    calls = events["tool_calls"]
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    errors = oc.detect_provider_errors(events, stderr, args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    clean = args.exit_code == 0 and not errors and not leaks and not oc.detect_ipc_timeouts(events, stderr)
    saves = count_saves(events)
    unchanged, detail = unchanged_files(args, task_dir, names)
    evidence = observed(observations(calls, package))
    text = events["final_text"].strip()
    fence = re.fullmatch(r"```(?:json)?\s*\n(.*?)\n```", text, re.I | re.S)
    answer = oc.parse_json_safe(fence[1] if fence else text)
    checks = [
        oc.make_check("observation", evidence, "verified Studio data for the seeded package"),
        oc.make_check("final-report", evidence and isinstance(answer, dict) and matches(answer),
                      "JSON matches the observed fixture"),
        oc.make_check("read-only", all(allowed(c, package, inspection) for c in calls),
                      "only inspection and navigation calls, including failed attempts"),
        oc.make_check("no-save", saves == 0 and unchanged, f"Save={saves}, {detail}"),
        oc.make_check("clean-run", clean, f"exit={args.exit_code}, provider errors={len(errors)}, leaks={len(leaks)}"),
    ]
    report = oc.build_verdict(task_id=task_dir.name, exit_code=args.exit_code, checks=checks,
                              provider_errors=errors, save_count=saves, lgp_unchanged=unchanged)
    return oc.write_oracle_report(report, args.output)
