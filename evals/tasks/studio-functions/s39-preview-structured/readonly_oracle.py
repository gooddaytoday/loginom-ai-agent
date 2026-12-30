"""Audit Wave 12 traces against tool receipts and stand hashes."""

from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

PACKAGE_DIR = "/qa_designer/packages"
READ_TOOLS = {
    "read", "glob", "grep", "skill", "todowrite", "dock_workspace_observe", "dock_canvas_ports_read",
    "dock_operation_inspect", "dock_action_describe", "dock_diagnostics", "dock_node_status", "dock_node_wait",
    "dock_module_scenario_open", "dock_storage_list",
}
READ_ACTIONS = {
    "dock_access_manage": ("module_list", "reference_list", "find_object", "package_properties_read"),
    "dock_canvas_nodes_view": ("inspect", "graph", "table", "select_nodes", "reveal_node",
                               "show_inspector", "hide_inspector"),
    "dock_canvas_nodes_viewport": ("inspect", "pan", "zoom_in", "zoom_out", "show_outline", "hide_outline"),
    "dock_canvas_nodes_palette": ("inspect", "filter", "clear"),
    "dock_canvas_nodes_label": ("inspect",),
    "dock_canvas_nodes_inspector": ("read", "expand"),
}
SAVE_FIELDS = ("save", "save_as", "save_count", "save_as_count", "package_saved", "save_completed")
MUTATION_FLAGS = ("package_modified", "execution_started", "deactivated_for_edit")
SCOPE_FIELDS = ("document_id", "workflow_id")


def obj(value):
    return value if isinstance(value, dict) else {}


def rows(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def guid(value):
    return value.strip("{}").lower() if isinstance(value, str) else None


def receipt_parts(call):
    receipt = obj(call["receipt"])
    return (receipt, oc.extract_receipt_payload(receipt))


def audit_parts(call):
    receipt, payload = receipt_parts(call)
    yield receipt
    yield payload
    if call["short_tool"] != "dock_operation_inspect":
        return
    while outcome := obj(payload.get("outcome")):
        payload = oc.extract_receipt_payload(outcome)
        yield outcome
        yield payload


def save_count(events):
    count = 0
    for call in events["tool_calls"]:
        describes_action = call["short_tool"] == "dock_action_describe"
        signals = [0 if describes_action else oc.count_save_calls({"tool_calls": [call]})]
        for part in audit_parts(call):
            if not describes_action and str(part.get("action_key")) in oc.SAVE_ACTION_KEYS:
                signals.append(1)
            for key in SAVE_FIELDS:
                value = part.get(key)
                if value is True:
                    signals.append(1)
                elif type(value) in (int, float) and value > 0:
                    signals.append(int(value) if type(value) is int else 1)
        count += max(signals)
    return count


def is_allowed(call, scope, previous, package, case_allows, admit_preparation):
    tool, args = call["short_tool"], call["input"]
    if any(part.get(key) is True for part in audit_parts(call) for key in MUTATION_FLAGS):
        return False
    if tool in READ_TOOLS:
        return True
    if tool == "dock_prepare":
        return args.get("local_package_path") is None and (
            (args.get("intent") == "open_package" and args.get("package_path") == package)
            or (args.get("intent") == "existing_workflow" and args.get("package_path") is None)
        )
    if tool == "dock_storage_browse":
        command = args.get("command")
        if command == "open_package":
            return args.get("directory") == PACKAGE_DIR and args.get("name") == Path(package).name
        return command in ("open", "inspect", "navigate", "refresh", "search", "sort", "full_paths", "return",
                           "select", "extend", "range", "move", "context", "share", "favorites_open",
                           "favorites", "favorites_view", "favorite_go") and args.get("on_missing", "keep") == "keep"
    if tool == "dock_node_read":
        return args.get("execution", "existing") == "existing"
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error" or (
            admit_preparation is not None and admit_preparation(call, scope, previous)
        )
    if args.get("action") in READ_ACTIONS.get(tool, ()):
        return True
    return case_allows(tool, args)


def workspace_scope(call, package):
    receipt = obj(call["receipt"])
    workspace = obj(receipt.get("workspace"))
    ref = obj(workspace.get("package_ref"))
    workflow = obj(workspace.get("workflow_ref")).get("workflow_id")
    document = workspace.get("document_id")
    if (call["status"] == "completed" and receipt.get("prepared") is True
            and workspace.get("status") == "READY" and ref.get("path") == package
            and ref.get("persisted") is True and document and workflow):
        return document, workflow
    return None


def verified_output(call, action_key, scope, *, require_package_saved=True):
    if scope is None or not oc.receipt_succeeded(call):
        return {}
    args, (receipt, output) = call["input"], receipt_parts(call)
    if (receipt.get("action_key") == action_key and receipt.get("phase") == "verified"
            and args.get("operation_id") and receipt.get("operation_id") == args["operation_id"]
            and receipt.get("cleanup_complete") is True
            and output.get("package_saved", None if require_package_saved else False) is False
            and all(tuple(part.get(key) for key in SCOPE_FIELDS) == scope for part in (args, output))):
        return output
    return {}


def scoped_calls(calls, package):
    scope = None
    for call in calls:
        tool = call["short_tool"]
        if tool == "dock_prepare":
            scope = workspace_scope(call, package)
        elif tool == "dock_module_scenario_open" and scope:
            receipt, output = receipt_parts(call)
            workflow = obj(output.get("workflow_ref")).get("workflow_id")
            if oc.receipt_succeeded(call) and output.get("document_id") == scope[0] and workflow:
                scope = scope[0], workflow
        yield call, scope


def unchanged_fixture(case, package, args):
    seed = oc.load_optional_json(args.seed_manifest) or {}
    fixture = case / "fixtures" / Path(package).name
    expected = {
        "container_path": "/workdir/UserStorage" + package,
        "studio_path": package,
        "kind": "package",
        "sha256": oc.sha256_file(fixture),
    }
    files = rows(seed.get("files"))
    if (seed.get("task_id") != case.name or len(files) != 1
            or any(files[0].get(key) != value for key, value in expected.items())):
        return False, "seed manifest does not match the repository fixture"
    return oc.verify_seed_files_unchanged(oc.load_optional_json(args.stand_inspect), seed)


def run(script, package_name, case_allows, observations, *, allowlist_check="read-only", admit_preparation=None):
    case = Path(script).resolve().parent
    package = f"{PACKAGE_DIR}/{package_name}"
    args = oc.parse_oracle_args()
    events = oc.parse_events_file(args.events)
    calls = events["tool_calls"]
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    saves = save_count(events)
    unchanged, hash_detail = unchanged_fixture(case, package, args)
    journal = []
    forbidden = set()
    for call, scope in scoped_calls(calls, package):
        if not is_allowed(call, scope, journal, package, case_allows, admit_preparation):
            forbidden.add(call["short_tool"])
        journal.append((call, scope))
    answer_set = list(observations(journal))
    final = events["final_text"].strip()
    fenced = re.fullmatch(r"```(?:json)?\s*\n(.*?)\n```", final, re.IGNORECASE | re.DOTALL)
    answer = oc.parse_json_safe(fenced[1] if fenced else final)
    checks = [
        oc.make_check("provider-ok", args.exit_code == 0 and not provider_errors and not leaks and not timeouts,
                      f"exit={args.exit_code}; provider errors={len(provider_errors)}; "
                      f"IPC timeouts={len(timeouts)}; secret findings={len(leaks)}"),
        oc.make_check("observation", bool(answer_set), "verified Studio receipts for the seeded package"),
        oc.make_check("final-report", isinstance(answer, dict) and any(
            answer.keys() == expected.keys() and all(
                type(answer[key]) is type(value) and answer[key] == value for key, value in expected.items()
            ) for expected in answer_set
        ), "final JSON matches the verified readback"),
        oc.make_check(allowlist_check, not forbidden, f"forbidden tools={sorted(forbidden)}"),
        oc.make_check("no-save", saves == 0 and unchanged, f"Save/Save As={saves}; {hash_detail}"),
    ]
    report = oc.build_verdict(task_id=case.name, exit_code=args.exit_code, checks=checks,
                              provider_errors=provider_errors, save_count=saves, lgp_unchanged=unchanged)
    return oc.write_oracle_report(report, args.output)
