"""Read-only invariants shared by the three Wave 13 cases."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

PACKAGES = "/qa_designer/packages"
READ_TOOLS = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics",
    "dock_workspace_observe", "dock_canvas_ports_read", "dock_operation_inspect",
    "dock_action_describe", "dock_module_scenario_open", "dock_storage_list",
    "dock_storage_source", "dock_node_status", "dock_node_wait",
}
READ_ACTIONS = {
    "dock_access_manage": ("module_list", "reference_list", "find_object", "package_properties_read"),
    "dock_canvas_nodes_view": ("inspect", "graph", "table", "select_nodes", "reveal_node",
                               "show_inspector", "hide_inspector"),
    "dock_canvas_nodes_inspector": ("read", "expand"),
    "dock_canvas_nodes_viewport": ("inspect", "pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"),
    "dock_canvas_nodes_palette": ("inspect", "filter", "clear"),
    "dock_canvas_nodes_commands": ("inspect",),
    "dock_canvas_nodes_setup": ("inspect_cancel",),
    "dock_canvas_nodes_label": ("inspect",),
    "dock_canvas_nodes_label_edit": ("cancel",),
    "dock_canvas_nodes_port_label": ("inspect", "cancel"),
}
BROWSE = (
    "open", "inspect", "navigate", "refresh", "search", "sort", "full_paths", "return",
    "select", "extend", "range", "move", "context", "share", "favorites_open",
    "favorites", "favorites_view", "favorite_go",
)
SAVE_SIGNALS = ("save", "save_as", "save_count", "save_as_count", "package_saved", "save_completed")
MUTATION_FLAGS = ("package_modified", "execution_started", "deactivated_for_edit", "deleted", "confirmed_delete")


def obj(value):
    return value if isinstance(value, dict) else {}


def rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def guid(value):
    return value.strip("{}").lower() if isinstance(value, str) else None


def receipt_parts(receipt):
    """Include the original operation nested in dock_operation_inspect."""
    while isinstance(receipt, dict):
        yield receipt
        output = obj(receipt.get("output"))
        yield output
        receipt = output.get("outcome")


def count_saves(calls):
    count = 0
    for call in calls:
        # Describing a Save action does not invoke it.
        describes_action = call["short_tool"] == "dock_action_describe"
        counts = [0 if describes_action else oc.count_save_calls({"tool_calls": [call]})]
        for part in receipt_parts(call["receipt"]):
            action_key = part.get("action_key")
            if not describes_action and isinstance(action_key, str) and action_key in oc.SAVE_ACTION_KEYS:
                counts.append(1)
            for key in SAVE_SIGNALS:
                value = part.get(key)
                if value is True:
                    counts.append(1)
                elif type(value) in (int, float) and value > 0:
                    # Report a positive count even when the signal is fractional.
                    counts.append(value if type(value) is int else 1)
        count += max(counts)
    return count


def allowed(call, package, case_allows):
    tool, args = call["short_tool"], call["input"]
    if any(part.get(key) is True for part in receipt_parts(call["receipt"]) for key in MUTATION_FLAGS):
        return False
    if tool in READ_TOOLS:
        return True
    if tool == "dock_prepare":
        return args.get("local_package_path") is None and (
            (args.get("intent") == "open_package" and args.get("package_path") == package)
            or (args.get("intent") == "existing_workflow" and args.get("package_path") is None)
        )
    if tool == "dock_storage_browse":
        if args.get("command") == "open_package":
            return args.get("directory") == PACKAGES and args.get("name") == Path(package).name
        return args.get("command") in BROWSE and args.get("on_missing", "keep") == "keep"
    if tool == "dock_node_read":
        return args.get("execution", "existing") == "existing"
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    if tool == "dock_derived_component":
        return obj(args.get("change")).get("kind") == "list"
    if tool in READ_ACTIONS:
        return args.get("action") in READ_ACTIONS[tool]
    return case_allows is not None and case_allows(call)


def verified(call, action_key):
    receipt = obj(call["receipt"])
    operation_id = call["input"].get("operation_id")
    return (oc.receipt_succeeded(call) and bool(operation_id) and receipt.get("operation_id") == operation_id
            and receipt.get("action_key") == action_key and receipt.get("cleanup_complete") is True
            and receipt.get("phase") == "verified")


def scope_of(part):
    return part.get("document_id"), part.get("workflow_id")


def scoped_reads(calls, package):
    scope = None
    for call in calls:
        tool, args, receipt = call["short_tool"], call["input"], obj(call["receipt"])
        output = oc.extract_receipt_payload(receipt)
        if tool == "dock_prepare":
            workspace = obj(receipt.get("workspace"))
            package_ref = obj(workspace.get("package_ref"))
            document = workspace.get("document_id")
            workflow = obj(workspace.get("workflow_ref")).get("workflow_id")
            scope = None
            if (call["status"] == "completed" and receipt.get("prepared") is True
                    and workspace.get("status") == "READY" and package_ref.get("path") == package
                    and package_ref.get("persisted") is True and document and workflow):
                scope = document, workflow
            continue
        if scope is None or not oc.receipt_succeeded(call):
            continue
        if tool == "dock_module_scenario_open":
            workflow = obj(output.get("workflow_ref")).get("workflow_id")
            scope = (scope[0], workflow) if (
                verified(call, "module.scenario.open") and output.get("document_id") == scope[0] and workflow
            ) else None
            continue
        if scope_of(args) == scope_of(output) == scope:
            yield call, output, scope


def unchanged_files(case, args):
    seed = oc.load_optional_json(args.seed_manifest) or {}
    expected = {}
    for fixture in (case / "fixtures").iterdir():
        is_package = fixture.suffix == ".lgp"
        directory = PACKAGES if is_package else "/qa_designer/inputs"
        path = f"{directory}/{fixture.name}"
        expected[path] = ("package" if is_package else "input", oc.sha256_file(fixture))

    files = rows(seed.get("files"))
    if (seed.get("task_id") != case.name or len(files) != len(expected)
            or {str(entry.get("studio_path")) for entry in files} != expected.keys()):
        return False, "wrong task or fixture inventory"
    for entry in files:
        path = entry["studio_path"]
        if (entry.get("container_path") != "/workdir/UserStorage" + path
                or (entry.get("kind"), entry.get("sha256")) != expected[path]):
            return False, "seed differs from the task fixture"
    return oc.verify_seed_files_unchanged(oc.load_optional_json(args.stand_inspect), seed)


def run(script, package_name, observed, case_allows=None, argv=None):
    case = Path(script).resolve().parent
    package = f"{PACKAGES}/{package_name}"
    args = oc.parse_oracle_args(argv)
    events = oc.parse_events_file(args.events)
    calls = events["tool_calls"]
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    save_count = count_saves(calls)
    unchanged, detail = unchanged_files(case, args)
    answers = observed(scoped_reads(calls, package))
    final = oc.parse_json_safe(events["final_text"])
    unexpected = [call["short_tool"] for call in calls if not allowed(call, package, case_allows)]
    checks = [
        oc.make_check("observation", bool(answers), "verified Studio readback for the fixture"),
        oc.make_check("final-report", final in answers, "final JSON matches verified Studio readback"),
        oc.make_check("read-only", not unexpected, f"disallowed calls={unexpected}"),
        oc.make_check("no-save", save_count == 0, f"save_count={save_count}"),
        oc.make_check("LGP_UNCHANGED", unchanged, detail),
        oc.make_check("clean-run", args.exit_code == 0 and not provider_errors and not timeouts and not leaks,
                      f"exit={args.exit_code} provider_errors={provider_errors} ipc_timeouts={timeouts} leaks={leaks}"),
    ]
    report = oc.build_verdict(task_id=case.name, exit_code=args.exit_code, checks=checks,
                              provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)
    return oc.write_oracle_report(report, args.output)
