#!/usr/bin/env python3
"""Check verified Studio readback and independent seed hashes."""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, is_read_only as read_only_tool, plain_report, verify_storage_unchanged

TASK_ID = "s27-submodel-structure"
PACKAGE = "/qa_designer/packages/submodel_structure_smoke.lgp"
TOOL = "dock_submodel_access"
ACTION = "scenario.submodel.access"
CHECK = "structure-read"
EXPECTED = "verified entry and return, with private access read back for both fixture nodes"
SUBMODEL = "a18ddd3d-d6dd-400f-b2e6-532a569b5205"
INNER_NODE = "fa837349-4695-443c-b441-d4878e02ebad"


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


def node_id(value):
    return value.lower() if isinstance(value, str) else None


def reads_private_node(output, args, expected):
    requested = args.get("node_id")
    if requested is None:
        nodes = output.get("nodes")
        if not isinstance(nodes, list):
            return False
        matches = [node for node in nodes if isinstance(node, dict) and node_id(node.get("node_id")) == expected]
        if len(matches) != 1:
            return False
        node = matches[0]
    elif node_id(requested) == node_id(output.get("node_id")) == expected:
        node = output
    else:
        return False
    return (
        node.get("guid") == "{" + expected.upper() + "}"
        and node.get("modifier") == "private"
        and node.get("supports_visibility") is True
    )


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
        return args.get("kind") in ("read", "list_targets")
    if tool == "dock_derived_component":
        change = args.get("change")
        return (
            isinstance(change, dict)
            and change.get("kind") == "list"
            and change.get("scope", "module") in ("module", "palette")
        )
    return False


def verified_readback(events):
    scope = None
    depth = None
    outer_read = inner_read = returned = False
    for call in events["tool_calls"]:
        if not is_read_only(call):
            return False
        tool, args = call["short_tool"], call["input"]
        if tool == "dock_prepare":
            active_scope, path = workspace(call)
            if args.get("intent") == "open_package":
                scope = active_scope if path == args.get("package_path") == PACKAGE else None
                depth = "root" if scope else None
                continue
            if active_scope is None:
                continue
            navigation = args.get("graph_navigation")
            if navigation is None:
                if active_scope != scope or path != PACKAGE:
                    scope = depth = None
                continue
            source = args.get("workflow_ref")
            same_package = (
                path == PACKAGE and scope is not None and active_scope[0] == scope[0] and active_scope != scope
                and isinstance(source, dict) and source.get("workflow_id") == scope[1]
            )
            if not isinstance(navigation, dict) or not same_package:
                scope = depth = None
                continue
            target = navigation.get("node_ref")
            if (
                depth == "root" and navigation.get("direction") == "enter" and isinstance(target, dict)
                and (target.get("document_id"), target.get("workflow_id")) == scope
                and node_id(target.get("node_id")) == SUBMODEL
            ):
                scope, depth = active_scope, "nested"
            elif depth == "nested" and navigation.get("direction") == "leave":
                scope, depth = active_scope, "root"
                returned = returned or inner_read
            else:
                scope = depth = None
        if tool == TOOL and args.get("kind") == "read":
            output = readback(call, ACTION, scope)
            if output.get("kind") != "read":
                continue
            if depth == "root" and reads_private_node(output, args, SUBMODEL):
                outer_read = True
            if depth == "nested" and reads_private_node(output, args, INNER_NODE):
                inner_read = True
    return outer_read and inner_read and returned


SUBMODEL_LABEL = r"\b(?:проверка структуры|structure check|structure verification)\b"
INNER_LABEL = r"\b(?:внутренний расчет|internal calculation|inner calculation)\b"
INNER_NODE_MENTION = rf"(?:[—–-]\s*)?[«“\"']?{INNER_LABEL}[»”\"']?"
NODE = r"(?:node|уз(?:ел|л\w*))\b"
PRIVATE = r"\b(?:private|приватн\w*|закрыт\w*|частн\w*)\b"
INTERNAL = r"\b(?:internal|внутренн\w*)\b"
ACCESS_FIELD = r"\b(?:доступ\w*|модификатор\w*|видимост\w*|access|modifier|visibility)\b"
DESCRIBED_NOUN = (
    rf"(?:{NODE}|сценари\w*|scenario|подмодел\w*|submodel|свойств\w*|содержим\w*|"
    rf"структур\w*|(?:приватн\w*|private)\s+{NODE}|расчет\w*|calculation)\b"
)
ACCESS_SEPARATOR = r"(?:(?:and|и|or|или)\b|[,/])"
MIXED_ACCESS = (
    rf"{PRIVATE}\s*{ACCESS_SEPARATOR}\s*{INTERNAL}(?!\s+{DESCRIBED_NOUN})"
    rf"|{INTERNAL}\s*{ACCESS_SEPARATOR}\s*{PRIVATE}(?!\s+{NODE})"
)
OTHER_ACCESS = (
    r"\b(?:public|protected|публичн\w*|открыт\w*|защищен\w*)\b"
    rf"|\b(?:not|не)\s+{PRIVATE}"
    rf"|(?:{ACCESS_FIELD}|[:=—–-]|\b(?:is|are)\b)\s*{INTERNAL}(?!\s+{DESCRIBED_NOUN})"
    rf"|{INTERNAL}\s+{ACCESS_FIELD}"
    rf"|{MIXED_ACCESS}"
    rf"|\(\s*{INTERNAL}\s*\)"
)
SHARED_ACCESS = (
    r"\b(?:оба|обе|both)\b|"
    rf"{SUBMODEL_LABEL}[»”\"']?\s+(?:and|и)\s+"
    rf"(?:(?:ее|its|the)\s+)?(?:{INTERNAL}\s+)?(?:{NODE}\s+)?"
    rf"[«“\"']?{INNER_LABEL}[»”\"']?(?:\s+{NODE})?"
)


def final_report_matches(text):
    labels = {SUBMODEL_LABEL, INNER_LABEL}
    private_labels = set()
    cleaned = text.translate(str.maketrans("", "", "*`")).casefold().replace("ё", "е")
    # Keep a comma between conflicting modifiers in the same clause as their node.
    cleaned = re.sub(MIXED_ACCESS, lambda match: match[0].replace(",", "/"), cleaned)
    for part in re.split(r"[.!?\n]+|[;,](?![^()]*\))", cleaned):
        clause = plain_report(part)
        mentioned = {label for label in labels if re.search(label, clause)}
        if not mentioned:
            continue
        if re.search(OTHER_ACCESS, re.sub(INNER_NODE_MENTION, " ", clause)):
            return False
        if len(mentioned) == 1 or re.search(SHARED_ACCESS, clause):
            if re.search(PRIVATE, clause):
                private_labels.update(mentioned)
            continue
        # A containment statement can describe the access on either side separately.
        for description in re.split(r"\b(?:contains|содержит|находится)\b", clause):
            described = {label for label in mentioned if re.search(label, description)}
            if len(described) == 1 and re.search(PRIVATE, description):
                private_labels.update(described)
    return private_labels == labels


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
                      "answer identifies the inner node and reports private access for both nodes"),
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
