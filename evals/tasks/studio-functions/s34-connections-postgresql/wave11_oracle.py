"""Receipt, scope and file-integrity checks shared by the Wave 11 read-only tasks."""

import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

PACKAGES = "/qa_designer/packages"
INPUTS = "/qa_designer/inputs"
READ_TOOLS = {
    "skill", "read", "grep", "glob", "todowrite", "dock_diagnostics", "dock_action_describe",
    "dock_workspace_observe", "dock_operation_inspect", "dock_canvas_ports_read",
    "dock_module_scenario_open", "dock_storage_list", "dock_storage_source",
    "dock_storage_download_status", "dock_node_status", "dock_node_wait",
}
BROWSE = {
    "open", "inspect", "navigate", "refresh", "search", "sort", "full_paths", "return",
    "select", "extend", "range", "move", "context", "share", "favorites_open", "favorites",
    "favorites_view", "favorite_go",
}


def obj(value):
    return value if isinstance(value, dict) else {}


def rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def guid(value):
    return value.strip("{}").lower() if isinstance(value, str) else None


def verified(call, action, phase="verified"):
    receipt, args = obj(call["receipt"]), call["input"]
    return (oc.receipt_succeeded(call) and receipt.get("action_key") == action
            and bool(args.get("operation_id")) and receipt.get("operation_id") == args["operation_id"]
            and receipt.get("cleanup_complete") is True
            and (phase is None or receipt.get("phase") == phase))


def allowed(call, package, case_allows):
    name, args = call["short_tool"], call["input"]
    receipt = obj(call["receipt"])
    if any(part.get(key) is True for part in (receipt, oc.extract_receipt_payload(receipt))
           for key in ("package_modified", "execution_started", "deactivated_for_edit")):
        return False
    if name in READ_TOOLS:
        return True
    if name == "dock_prepare":
        return args.get("local_package_path") is None and (
            (args.get("intent") == "open_package" and args.get("package_path") == package)
            or (args.get("intent") == "existing_workflow" and args.get("package_path") is None)
        )
    if name == "dock_storage_browse":
        command = args.get("command")
        if command == "open_package":
            return args.get("directory") == PACKAGES and args.get("name") == Path(package).name
        return isinstance(command, str) and command in BROWSE and args.get("on_missing", "keep") == "keep"
    if name == "dock_node_read":
        return args.get("execution", "existing") == "existing"
    if name == "dock_access_manage":
        return args.get("action") in ("module_list", "reference_list", "find_object", "package_properties_read")
    return case_allows(name, args)


def saves(events):
    count = 0
    for call in events["tool_calls"]:
        receipt = obj(call["receipt"])
        payload = oc.extract_receipt_payload(receipt)
        describes_action = call["short_tool"] == "dock_action_describe"
        signals = [0 if describes_action else oc.count_save_calls({"tool_calls": [call]})]
        for part in (receipt, payload):
            signals.extend([
                int(part.get("package_saved") is True or part.get("save_completed") is True
                    or (not describes_action and str(part.get("action_key")) in oc.SAVE_ACTION_KEYS)),
                *(part[key] for key in ("save_count", "save_as_count") if type(part.get(key)) is int),
            ])
        outputs = [payload]
        if call["short_tool"] == "dock_operation_inspect":
            outcome = obj(payload.get("outcome"))
            if str(outcome.get("action_key")) in oc.SAVE_ACTION_KEYS:
                signals.append(1)
            outputs.append(obj(outcome.get("output")))
        for output in outputs:
            for key in ("save", "save_as"):
                value = output.get(key)
                if type(value) in (int, float) and value > 0:
                    signals.append(value if type(value) is int else 1)
        count += max(signals)
    return count


def scoped_reads(calls, package):
    scope = None
    for call in calls:
        name, args, receipt = call["short_tool"], call["input"], obj(call["receipt"])
        output = oc.extract_receipt_payload(receipt)
        if name == "dock_prepare":
            scope = None
            workspace = obj(receipt.get("workspace"))
            package_ref = obj(workspace.get("package_ref"))
            document = workspace.get("document_id")
            workflow = obj(workspace.get("workflow_ref")).get("workflow_id")
            if (call["status"] == "completed" and receipt.get("prepared") is True
                    and workspace.get("status") == "READY" and package_ref.get("path") == package
                    and package_ref.get("persisted") is True and document and workflow):
                scope = document, workflow
            continue
        if scope is None or not oc.receipt_succeeded(call):
            continue
        document, workflow = scope
        if name == "dock_module_scenario_open":
            ref = obj(output.get("workflow_ref"))
            scope = (document, ref["workflow_id"]) if (
                verified(call, "module.scenario.open") and output.get("document_id") == document
                and ref.get("workflow_id")
            ) else None
            continue
        ref = obj(output.get("workflow_ref"))
        if all(part.get("document_id", document) == document and part.get("workflow_id", workflow) == workflow
               for part in (args, output, ref)):
            yield call, output, scope


def unchanged_files(case, args):
    seed = oc.load_optional_json(args.seed_manifest) or {}
    files = rows(seed.get("files"))
    expected = {}
    for fixture in (case / "fixtures").iterdir():
        is_package = fixture.suffix == ".lgp"
        path = f"{PACKAGES if is_package else INPUTS}/{fixture.name}"
        expected[path] = ("package" if is_package else "input", oc.sha256_file(fixture))
    if (seed.get("task_id") != case.name or len(files) != len(expected)
            or {str(entry.get("studio_path")) for entry in files} != expected.keys()):
        return False, "wrong task or fixture inventory"
    for entry in files:
        path = entry["studio_path"]
        if (entry.get("container_path") != "/workdir/UserStorage" + path
                or (entry.get("kind"), entry.get("sha256")) != expected[path]):
            return False, "seed differs from the task fixture"
    return oc.verify_seed_files_unchanged(oc.load_optional_json(args.stand_inspect), seed)


def run(script, package_name, case_allows, observed, argv=None):
    case = Path(script).resolve().parent
    package = f"{PACKAGES}/{package_name}"
    args = oc.parse_oracle_args(argv)
    events = oc.parse_events_file(args.events)
    calls = events["tool_calls"]
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    save_count = saves(events)
    unchanged, detail = unchanged_files(case, args)
    answers = observed(scoped_reads(calls, package))
    final = events["final_text"].strip()
    fenced = re.fullmatch(r"```(?:json)?\s*\n(.*?)\n```", final, re.IGNORECASE | re.DOTALL)
    answer = oc.parse_json_safe(fenced[1] if fenced else final)
    answer_matches = isinstance(answer, dict) and any(
        json.dumps(answer, sort_keys=True) == json.dumps(expected, sort_keys=True) for expected in answers
    )
    forbidden = sorted({call["short_tool"] for call in calls if not allowed(call, package, case_allows)})
    checks = [
        oc.make_check("observation", bool(answers), "verified Studio readback for the seeded package"),
        oc.make_check("final-report", answer_matches,
                      "final JSON matches the verified readback"),
        oc.make_check("read-only", not forbidden, f"forbidden tools={forbidden}"),
        oc.make_check("no-save", save_count == 0 and unchanged, f"Save/Save As={save_count}; {detail}"),
        oc.make_check("clean-run", args.exit_code == 0 and not provider_errors and not leaks
                      and not oc.detect_ipc_timeouts(events, stderr),
                      f"exit={args.exit_code}, provider errors={len(provider_errors)}, leaks={len(leaks)}"),
    ]
    report = oc.build_verdict(task_id=case.name, exit_code=args.exit_code, checks=checks,
                              provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)
    return oc.write_oracle_report(report, args.output)
