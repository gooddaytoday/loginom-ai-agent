"""Verify the journal and seeded files for the three Wave 14 cases."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc


READ_TOOLS = frozenset({
    "read", "skill", "dock_workspace_observe", "dock_canvas_ports_read",
    "dock_operation_inspect", "dock_action_describe", "dock_diagnostics",
    "dock_ports_inspect",
})
SAVE_COUNTERS = ("save", "save_as")
SAVE_FIELDS = (*SAVE_COUNTERS, "save_count", "save_as_count", "package_saved", "save_completed")
WORKSPACE_KEYS = {"operation_id", "document_id", "workflow_id"}


def obj(value):
    return value if isinstance(value, dict) else {}


def scope(value):
    return value.get("document_id"), value.get("workflow_id")


def in_workspace(args, workspace):
    operation_id = args.get("operation_id")
    return (workspace is not None and scope(args) == workspace
            and isinstance(operation_id, str) and bool(operation_id))


def activate_importer(call, workspace, node):
    args = call["input"]
    return (call["short_tool"] == "dock_scenario_execution" and in_workspace(args, workspace)
            and args.get("mode") == "activate_node" and args.get("node_id") == node
            and set(args) <= WORKSPACE_KEYS | {"mode", "node_id", "wait_ms", "confirm_external_effects"}
            and isinstance(args.get("confirm_external_effects", False), bool))


def prepared_scope(call, package):
    receipt = obj(call["receipt"])
    workspace = obj(receipt.get("workspace"))
    identity = workspace.get("document_id"), obj(workspace.get("workflow_ref")).get("workflow_id")
    if (call["status"] == "completed" and receipt.get("prepared") is True
            and workspace.get("status") == "READY" and obj(workspace.get("package_ref")).get("path") == package
            and all(isinstance(part, str) and part for part in identity)):
        return identity
    return None


def verified_output(call, action, workspace, *, document_only=False):
    args, receipt = call["input"], obj(call["receipt"])
    operation_id = args.get("operation_id")
    output = obj(receipt.get("output"))
    identities = (args, output)
    if (workspace is None or not oc.receipt_succeeded(call) or not isinstance(operation_id, str)
            or not operation_id or receipt.get("operation_id") != operation_id
            or receipt.get("action_key") != action or receipt.get("phase") != "verified"
            or receipt.get("cleanup_complete") is not True):
        return {}
    if document_only:
        return output if all(part.get("document_id") == workspace[0] for part in identities) else {}
    return output if all(scope(part) == workspace for part in identities) else {}


def read_only(call, package, admit_profile):
    tool, args = call["short_tool"], call["input"]
    if tool in READ_TOOLS:
        return True
    if tool == "dock_prepare":
        return (args.get("intent") == "open_package" and args.get("package_path") == package
                or args.get("intent") == "existing_workflow" and args.get("package_path") in (None, package))
    if tool == "dock_node_read":
        return args.get("execution") in (None, "existing")
    return admit_profile(call)


def has_save_marker(value):
    if isinstance(value, list):
        return any(has_save_marker(item) for item in value)
    if not isinstance(value, dict):
        return False
    return (any(isinstance(value.get(key), (int, float)) and value[key] > 0
                and (key not in SAVE_COUNTERS or not isinstance(value[key], bool)) for key in SAVE_FIELDS)
            or any(has_save_marker(item) for item in value.values()))


def journal_receipt(call):
    # OpenCode records the Dock receipt as the error message for NOT_APPLIED and other refusals.
    if call["status"] == "error" and isinstance(call["error"], str):
        return obj(oc.first_json_object(call["error"]))
    return obj(call["receipt"])


def has_save_evidence(call):
    receipt = journal_receipt(call)
    tool = call["short_tool"]
    if tool == "dock_operation_inspect":
        outcome = obj(obj(receipt.get("output")).get("outcome"))
        if str(outcome.get("action_key")) in oc.SAVE_ACTION_KEYS:
            return True
    return has_save_marker(receipt) or (
        tool != "dock_action_describe" and oc.count_save_calls({"tool_calls": [call]}) > 0
    )


def seed_hashes(case_dir, fixtures, seed, inspection):
    files = seed.get("files")
    if seed.get("task_id") != case_dir.name or not isinstance(files, list) or len(files) != len(fixtures):
        return False, "missing or mismatched task seed manifest"
    expected = {
        "/workdir/UserStorage" + studio_path: oc.sha256_file(case_dir / "fixtures" / name)
        for name, studio_path in fixtures.items()
    }
    recorded = {
        entry["container_path"]: entry.get("sha256") for entry in map(obj, files)
        if isinstance(entry.get("container_path"), str)
    }
    if recorded != expected:
        return False, "seed manifest differs from the checked-in fixtures"
    return oc.verify_seed_files_unchanged(inspection, seed)


def evaluate(case_file, fixtures, admit_profile, readback, *, events_path, stderr_path, archive_dir,
             stand_inspect_path, seed_manifest_path, exit_code, secrets_file, admit_preparation=None):
    case_dir = Path(case_file).resolve().parent
    package = next(path for name, path in fixtures.items() if name.endswith(".lgp"))
    events = oc.parse_events_file(events_path)
    calls = events["tool_calls"]
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir)
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    secrets = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    save_count = sum(has_save_evidence(call) for call in calls)
    unchanged, hash_detail = seed_hashes(
        case_dir, fixtures, obj(oc.load_optional_json(seed_manifest_path)), oc.load_optional_json(stand_inspect_path),
    )
    workspace = None
    scoped_calls = []
    disallowed = []
    for call in calls:
        if not read_only(call, package, admit_profile) and not (
            admit_preparation and admit_preparation(call, workspace, scoped_calls)
        ):
            disallowed.append(call["short_tool"])
        if call["short_tool"] == "dock_prepare":
            resumed = prepared_scope(call, package)
            if call["input"].get("intent") == "open_package" or resumed != workspace:
                scoped_calls.clear()
            workspace = resumed
        if workspace is not None:
            scoped_calls.append(call)
    checks = [
        oc.make_check("clean-run", exit_code == 0 and not provider_errors and not timeouts and not secrets,
                      f"exit={exit_code}; provider errors={len(provider_errors)}; "
                      f"IPC timeouts={len(timeouts)}; secret findings={len(secrets)}"),
        oc.make_check("read-only", not disallowed, f"disallowed calls: {', '.join(disallowed)}" if disallowed else
                      "all journal calls match the task allowlist"),
        oc.make_check("no-save", save_count == 0 and unchanged, f"Save/Save As evidence={save_count}; {hash_detail}"),
        *readback(scoped_calls, workspace),
    ]
    return oc.build_verdict(task_id=case_dir.name, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


def run(case_file, fixtures, admit_profile, readback, *, admit_preparation=None):
    args = oc.parse_oracle_args()
    report = evaluate(
        case_file, fixtures, admit_profile, readback,
        events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
        stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
        exit_code=args.exit_code, secrets_file=args.secrets_file, admit_preparation=admit_preparation,
    )
    return oc.write_oracle_report(report, args.output)
