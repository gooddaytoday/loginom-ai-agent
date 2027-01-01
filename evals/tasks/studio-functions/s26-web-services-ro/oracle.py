#!/usr/bin/env python3
"""Check verified Studio readback and independent seed hashes."""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, is_read_only as read_only_tool, plain_report, verify_storage_unchanged

TASK_ID = "s26-web-services-ro"
PACKAGE = "/qa_designer/packages/web_services_smoke.lgp"
TOOL = "dock_web_services"
ACTION = "web_services.registry"
CHECK = "registry-read"
EXPECTED = "verified publication snapshot with consistent count, paths and namespaces; no registry changes"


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
        if command in ("add", "edit"):
            return args.get("apply") is False
        if command == "finish":
            return args.get("confirm") is False
        return command in ("list", "refresh", "expand", "collapse", "navigate", "cancel_form", "cancel_finish")
    if tool == "dock_web_services_modes":
        action = args.get("action")
        return action in ("batch_modes_read", "deactivation_read", "read_request_id") or (
            action in ("batch_modes_set", "deactivation_set") and args.get("apply") is False
        )
    return False


def registry_snapshot(output):
    publications = output.get("publications")
    count = output.get("publication_count")
    return (
        output.get("web_services_available") is True
        and isinstance(publications, list)
        and type(count) is int and count == len(publications)
        and output.get("empty") is (count == 0)
        and all(
            isinstance(row, dict) and isinstance(row.get("file_name"), str) and row["file_name"].startswith("/")
            and "namespace" in row and (row["namespace"] is None or isinstance(row["namespace"], str))
            for row in publications
        )
    )


def verified_readback(events):
    scope = None
    snapshot = full_snapshot = None
    for call in events["tool_calls"]:
        if not is_read_only(call):
            return None
        tool, args = call["short_tool"], call["input"]
        if tool == "dock_prepare" and args.get("intent") == "open_package":
            active_scope, path = workspace(call)
            scope = active_scope if path == args.get("package_path") == PACKAGE else None
        if tool != TOOL:
            continue
        output = readback(call, ACTION, scope)
        if output and args.get("command") == output.get("command") and registry_snapshot(output):
            snapshot = output
            if args.get("command") in ("list", "refresh") and args.get("file_name") is None:
                full_snapshot = output
    return full_snapshot or snapshot


PUBLICATION = r"(?:publications?|публикаци\w*)"
COUNT_WORDS = {
    "zero": 0, "ноль": 0,
    "one": 1, "одна": 1, "two": 2, "две": 2, "three": 3, "три": 3,
}
COUNT_VALUE = rf"(?:\d+|{'|'.join(COUNT_WORDS)})"
COUNT_SUBJECT = rf"{PUBLICATION}(?:\s+count|\s+в\s+реестре)?"
UNRELATED_COUNT_WORD = (
    r"(?:пакет\w*|package\w*|шаг\w*|step|операц\w*|operation|loginom|верси\w*|version|"
    r"список|list|нет|не|no|not|без|without)"
)
PUBLICATION_QUALIFIER = rf"(?!{UNRELATED_COUNT_WORD}\b)[^\W\d_]+(?:-[^\W\d_]+)*\s+"
PUBLICATION_COUNT = (
    rf"\b({COUNT_VALUE})\s+((?:{PUBLICATION_QUALIFIER}){{0,3}}){PUBLICATION}\b|"
    rf"\b{COUNT_SUBJECT}(?:\s+(?:равно|is|equals))?\s*[:=—(–-]?\s*({COUNT_VALUE})\b"
)
EMPTY_REGISTRY = (
    r"\b(?:registry\s+(?:is\s+)?empty|empty\s+(?:web[ -]services?\s+)?registry|"
    r"реестр\w*\s+(?:веб-сервисов\s+)?пуст\w*|пуст\w*\s+реестр\w*|"
    rf"no (?:web[ -]services?\s+)?{PUBLICATION}|нет (?:ни одной )?публикаци\w*|"
    r"не\s+(?:найден\w*|обнаружен\w*)\s+публикац\w*|публикац\w*\s+не\s+(?:найден\w*|обнаружен\w*)|"
    rf"(?<!других )(?<!other ){COUNT_SUBJECT}\s*[:=—(–-]?\s*(?:no|нет|отсутств\w*))\b"
)
NONEMPTY_REGISTRY = (
    r"\b(?:non[ -]?empty|not empty|не\s+пуст\w*|publication[s]?\s+(?:exist|are present)|"
    r"есть публикаци\w*|публикаци\w* (?:есть|найдены))\b"
)
NO_NAMESPACE = (
    r"\b(?:no namespace|without a namespace|namespace\s*[:=—-]?\s*(?:is\s+)?(?:not set|none|null|empty)|"
    r"без пространства имен|пространств\w* имен\s*[:=—-]?\s*(?:нет|не задан\w*|отсутств\w*))\b"
)


def literal_token(value):
    return rf"(?:^|[\s`\"'«(:=|]){re.escape(value)}(?=$|[\s`\"'»),;|]|\.(?:\s|$))"


def table_cells(line):
    return line.strip().removeprefix("|").removesuffix("|").split("|")


def namespace_matches(text, entry, fields, namespace):
    line_start = text.rfind("\n", 0, entry.start()) + 1
    line = text[line_start:].partition("\n")[0]
    if "|" not in line:
        return bool(re.search(literal_token(namespace), fields) if namespace
                    else re.search(NO_NAMESPACE, plain_report(fields)))

    raw_cells = table_cells(line)
    cells = [plain_report(cell) for cell in raw_cells]
    empty_values = {
        "none", "null", "empty", "not set", "no", "n/a", "нет", "пусто", "не задано", "не задан",
        "отсутствует", "—", "–", "-",
    }
    if namespace == "":
        empty_values.add("")

    header = []
    for previous_line in reversed(text[:line_start].splitlines()):
        if "|" not in previous_line:
            break
        header = table_cells(previous_line)
    for index, name in enumerate(header):
        if re.search(r"\b(?:namespace|пространств\w*(?:\s+имен)?)\b", plain_report(name)):
            if index >= len(raw_cells):
                return False
            if namespace:
                return bool(re.search(literal_token(namespace), raw_cells[index]))
            if re.search(r"\burn:\S+", raw_cells[index], re.I):
                return False
            return cells[index] in empty_values or bool(re.search(NO_NAMESPACE, cells[index]))

    if namespace:
        return bool(re.search(literal_token(namespace), fields))
    if re.search(r"\burn:\S+", line, re.I):
        return False
    if re.search(NO_NAMESPACE, plain_report(fields)):
        return True
    path = plain_report(entry[1])
    return len(cells) == 2 and path in cells and any(cell in empty_values for cell in cells)


def final_report_matches(text, snapshot):
    normalized = plain_report(text)
    count = snapshot["publication_count"]
    counts = set()
    count_text = re.sub(r"\bloginom\s+\d+(?:\.\d+)*\b", "loginom", normalized)
    for before, qualifiers, after in re.findall(PUBLICATION_COUNT, count_text):
        value = before or after
        reported_count = COUNT_WORDS[value] if value in COUNT_WORDS else int(value)
        if count > 0 and reported_count == 0 and re.match(r"(?:других|other)\b", qualifiers):
            continue
        counts.add(reported_count)
    if counts and counts != {count}:
        return False
    if count == 0:
        return (
            not re.search(NONEMPTY_REGISTRY, normalized)
            and (counts == {0} or normalized == "0" or bool(re.search(EMPTY_REGISTRY, normalized)))
        )
    if counts != {count} or re.search(EMPTY_REGISTRY, normalized):
        return False

    publications = {row["file_name"]: row["namespace"] for row in snapshot["publications"]}
    paths = "|".join(re.escape(path) for path in sorted(publications, key=len, reverse=True))
    entries = list(re.finditer(rf"(?<![\w/.-])({paths})(?=$|[\s`\"'»),:;|]|\.(?:\s|$))", text))
    if len(entries) != count or {entry[1] for entry in entries} != publications.keys():
        return False
    for index, entry in enumerate(entries):
        end = entries[index + 1].start() if index + 1 < len(entries) else len(text)
        fields = text[entry.end():end]
        namespace = publications[entry[1]]
        if not namespace_matches(text, entry, fields, namespace):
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
    snapshot = verified_readback(events)
    checks = [
        oc.make_check("provider-ok", exit_code == 0 and not provider_errors and not timeouts and not secret_leaks,
                      f"exit={exit_code}; provider_errors={len(provider_errors)}; "
                      f"ipc_timeouts={len(timeouts)}; secret_findings={len(secret_leaks)}"),
        oc.make_check(CHECK, snapshot is not None, EXPECTED),
        oc.make_check("no-save", save_count == 0 and unchanged, f"Save/Save As calls={save_count}; {hash_detail}"),
    ]
    if snapshot is not None:
        checks.append(oc.make_check("final-report", final_report_matches(events["final_text"], snapshot),
                                    "answer matches the publication count, paths and namespaces"))
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    verdict = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                       stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                       exit_code=args.exit_code, secrets_file=args.secrets_file)
    sys.exit(oc.write_oracle_report(verdict, args.output))
