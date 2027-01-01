#!/usr/bin/env python3
"""Check verified Studio readback and independent seed hashes."""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, is_read_only as read_only_tool, plain_report, verify_storage_unchanged

TASK_ID = "s25-admin-inspect"
PACKAGE = "/qa_designer/packages/admin_inspect_smoke.lgp"
TOOL = "dock_admin_inspect"
ACTION = "admin.inspect"
CHECK = "admin-access"
EXPECTED = "verified toolbar and Navigator access flags for the seeded Designer; no message sent"


def workspace(call):
    receipt = call["receipt"] or {}
    state = receipt.get("workspace")
    if call["status"] != "completed" or receipt.get("prepared") is not True:
        return None, None
    if not isinstance(state, dict) or state.get("status") != "READY":
        return None, None
    package = state.get("package_ref")
    workflow = state.get("workflow_ref")
    if not isinstance(package, dict) or not isinstance(workflow, dict):
        return None, None
    scope = state.get("document_id"), workflow.get("workflow_id")
    return (scope, package.get("path")) if all(isinstance(value, str) and value for value in scope) else (None, None)


def readback(call, action, scope):
    args = call["input"]
    receipt = call["receipt"] or {}
    output = oc.extract_receipt_payload(receipt)
    if (
        scope is not None
        and oc.receipt_succeeded(call)
        and receipt.get("action_key") == action
        and isinstance(args.get("operation_id"), str) and args["operation_id"]
        and receipt.get("operation_id") == args["operation_id"]
        and receipt.get("phase") == "verified"
        and receipt.get("cleanup_complete") is True
        and receipt.get("effect_possible") is False
        and output.get("package_saved") is False
        and all((part.get("document_id"), part.get("workflow_id")) == scope for part in (args, output))
    ):
        return output
    return {}


def is_read_only(call):
    tool, args = call["short_tool"], call["input"]
    if tool in (
        "read", "skill", "dock_workspace_observe", "dock_canvas_ports_read",
        "dock_operation_inspect", "dock_action_describe", "dock_diagnostics",
    ):
        return True
    if tool == "dock_prepare":
        return read_only_tool(tool, args, PACKAGE)
    if tool == "dock_node_read":
        return args.get("execution") in (None, "existing")
    if tool == "dock_scenario_execution":
        return args.get("mode") == "read_error"
    if tool == "dock_access_manage":
        return args.get("action") in ("module_list", "reference_list", "find_object", "package_properties_read")
    if tool == TOOL:
        command = args.get("command")
        if command == "send_message":
            return args.get("mode") in ("preview", "cancel")
        return command in (
            "access_status", "navigate", "users_list", "users_search", "user_inspect",
            "shared_dirs_list", "shared_dir_inspect", "sessions_list", "sessions_search",
            "session_inspect", "server_settings_list", "server_settings_search", "server_settings_inspect_editor",
        )
    return False


def verified_readback(events):
    scope = None
    access_confirmed = False
    for call in events["tool_calls"]:
        if not is_read_only(call):
            return False
        tool, args = call["short_tool"], call["input"]
        if tool == "dock_prepare" and args.get("intent") == "open_package":
            active_scope, path = workspace(call)
            scope = active_scope if path == args.get("package_path") == PACKAGE else None
        if tool != TOOL:
            continue
        if args.get("command") != "access_status":
            continue
        output = readback(call, ACTION, scope)
        access = output.get("access")
        if output.get("command") == "access_status" and isinstance(access, dict):
            access_confirmed = access.get("toolbar_visible") is False and access.get("tree_visible") is False
    return access_confirmed


ADMINISTRATION = r"\b(?:administration|admin|администрировани\w*)\b"
TOOLBAR = r"\b(?:tool\s*bar|панел\w*)\b"
NAVIGATOR = r"\b(?:navigator|навигатор\w*)\b"
VISIBLE = (
    r"(?:visible|shown|present|displayed|вид(?:ен|на|но|ны|им(?:ый|ая|ое|ые|ы)?)\b|"
    r"отобража\w*|показан\w*)"
)
HIDDEN = (
    rf"\b(?:(?:{VISIBLE}|видимость)(?:\s*[:=—–-]\s*|\s+is\s+)(?:no|false|нет|hidden|скрыт\w*)|"
    rf"not\s+{VISIBLE}|не\s*{VISIBLE}|hidden|absent|скрыт\w*|отсутств\w*|"
    r"no|false|нет)\b"
)
SHOWN = rf"\b(?:{VISIBLE}|exists|есть|yes|true|да)\b"


def final_report_matches(text):
    sentences = [plain_report(part) for part in re.split(r"[.;!?\n]+", text)]
    if not re.search(ADMINISTRATION, " ".join(sentences)):
        return False
    # Keep a joined predicate with its control until another control is named.
    controls = ((TOOLBAR, NAVIGATOR), (NAVIGATOR, TOOLBAR))
    clauses = []
    for sentence in sentences:
        first, *rest = re.split(r"(,|\b(?:and|but|а|и|но)\b)", sentence)
        clauses.append(first)
        for separator, part in zip(rest[::2], rest[1::2]):
            previous = clauses[-1]
            prev_has_control = re.search(rf"{TOOLBAR}|{NAVIGATOR}", previous)
            prev_about_admin = re.search(rf"{ADMINISTRATION}|\b(?:кнопк\w*|button)\b", previous)
            if (prev_has_control or not prev_about_admin) and any(
                re.search(target, part) and not re.search(target, previous)
                for target, _ in controls
            ):
                clauses.append(part)
            else:
                clauses[-1] += separator + part
    for target, other in controls:
        related = [clause for clause in clauses if re.search(target, clause)]
        if not any(re.search(HIDDEN, clause) and not re.search(other, clause) for clause in related):
            return False
        if any(
            re.search(SHOWN, re.sub(HIDDEN, "", clause))
            or re.search(rf"\b(?:not|не)\s+{HIDDEN}", clause)
            for clause in related
        ):
            return False
    return True


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path,
             seed_manifest_path, exit_code, secrets_file):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir)
    timeouts = oc.detect_ipc_timeouts(events, stderr)
    secret_leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    save_count = count_saves(events)

    seed = oc.load_optional_json(seed_manifest_path)
    inspect = oc.load_optional_json(stand_inspect_path)
    files = seed.get("files") if seed else None
    seed_matches = (
        isinstance(files, list) and seed.get("task_id") == TASK_ID
        and len(files) == 1 and isinstance(files[0], dict) and files[0].get("studio_path") == PACKAGE
        and files[0].get("container_path") == "/workdir/UserStorage" + PACKAGE
    )
    unchanged, hash_detail = verify_storage_unchanged(inspect, seed) if seed_matches else (
        False, "missing or mismatched task seed manifest",
    )
    checks = [
        oc.make_check("provider-ok", exit_code == 0 and not provider_errors and not timeouts and not secret_leaks,
                      f"exit={exit_code}; provider_errors={len(provider_errors)}; "
                      f"ipc_timeouts={len(timeouts)}; secret_findings={len(secret_leaks)}"),
        oc.make_check(CHECK, verified_readback(events), EXPECTED),
        oc.make_check("final-report", final_report_matches(events["final_text"]),
                      "answer separately reports hidden administration controls in the toolbar and Navigator"),
        oc.make_check("no-save", save_count == 0 and unchanged, f"Save/Save As calls={save_count}; {hash_detail}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    verdict = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                       stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                       exit_code=args.exit_code, secrets_file=args.secrets_file)
    sys.exit(oc.write_oracle_report(verdict, args.output))
