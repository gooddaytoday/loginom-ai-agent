#!/usr/bin/env python3
"""Check Studio receipts and independently inspected seed hashes."""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import count_saves, plain_report, read_only_check, verify_storage_unchanged

TASK_ID = "s21-scenario-execution"
PACKAGE = "/qa_designer/packages/execution_smoke.lgp"
SEED_PATHS = {PACKAGE}
TOOL = "dock_scenario_execution"
ACTION = "scenario.execution"
CHECK = "execution-status"
NODE = "ccbf5c30-bff5-4448-9366-08473a6bae9e"
COMPLETED_STATUS = 4


def expected_readback(args, receipt):
    output = oc.extract_receipt_payload(receipt)
    nodes = output.get("nodes")
    return (
        args.get("mode") == output.get("mode") == "activate_node"
        and args.get("node_id") == output.get("node_id") == NODE
        and args.get("confirm_external_effects") is not True
        and receipt.get("effect_possible") is True
        and output.get("result") == "completed"
        and isinstance(nodes, list)
        and len(nodes) == 1
        and isinstance(nodes[0], dict)
        and nodes[0].get("node_id") == NODE
        and nodes[0].get("status") == COMPLETED_STATUS
        and nodes[0].get("running") in (False, None)
    )


def allowed_execution_call(name, args):
    return (name == TOOL and args.get("mode") == "activate_node" and args.get("node_id") == NODE
            and args.get("confirm_external_effects") is not True)


def verified_readback(events):
    prepared_scope = None
    outcome = None
    for call in events["tool_calls"]:
        args = call["input"]
        receipt = call["receipt"] or {}
        if call["short_tool"] == "dock_prepare" and args.get("intent") in ("open_package", "new_draft"):
            prepared_scope = None
            workspace = receipt.get("workspace")
            if (
                call["status"] == "completed" and receipt.get("prepared") is True
                and args.get("package_path") == PACKAGE and isinstance(workspace, dict)
                and workspace.get("status") == "READY"
            ):
                package = workspace.get("package_ref")
                workflow = workspace.get("workflow_ref")
                document_id = workspace.get("document_id")
                workflow_id = workflow.get("workflow_id") if isinstance(workflow, dict) else None
                if isinstance(package, dict) and package.get("path") == PACKAGE and document_id and workflow_id:
                    prepared_scope = document_id, workflow_id
        if not allowed_execution_call(call["short_tool"], args):
            continue
        if not (
            prepared_scope is not None
            and oc.receipt_succeeded(call)
            and receipt.get("action_key") == ACTION
            and args.get("operation_id")
            and receipt.get("operation_id") == args["operation_id"]
            and receipt.get("phase") == "verified"
            and receipt.get("cleanup_complete") is True
        ):
            continue
        output = oc.extract_receipt_payload(receipt)
        if all((part.get("document_id"), part.get("workflow_id")) == prepared_scope for part in (args, output)):
            outcome = args, receipt
    return outcome is not None and expected_readback(*outcome)


COMPLETED = r"(?:completed?|finished|выполнен\w*|заверш[еи]\w*|отработа\w*)"
STATUS = (
    r"\b(?:status(?:\s+on\s+the\s+server)?(?:\s+code)?|"
    r"статус(?:\s+(?:на\s+сервере|сервера))?|код\s+статуса)\b"
    r"(?:\s+(?:равен|is|equals))?\s*[»”\"':=—–#№]*\s*(?:-\s+)?(?<![-\d])(-?\d+)\b"
)
FAILED_STATUS = r"\b(?:inactive|not\s+active|не\s*актив\w*|errors?|failed|ошибк\w*|ошибок|сбо(?:й|ем|ев|я\w*|и))\b"
NO_ERRORS = (
    r"\b(?:без\s+(?:ошибок|сбоев)(?:\s+и\s+(?:без\s+)?(?:ошибок|сбоев))?|"
    r"(?:no|without)\s+(?:errors?|failures?)(?:\s+(?:or|and)\s+(?:no\s+)?(?:errors?|failures?))?|"
    r"(?:0|zero)\s+(?:errors?|failures?|ошибок|сбоев)|"
    r"(?<!\bwith\s)(?:errors?|error\s+count|failures?|ошибок|сбоев)\s*(?:[:=—–-]\s*|\s+)"
    r"(?:0|none|(?:false|no)(?=$|\s*[.,;!?)\]])|нет|не\s+было|отсутств\w*)|"
    r"(?:ошибки|сбои)\s+(?:отсутств\w*|не\s+(?:обнаружен\w*|найден\w*|выявлен\w*)))\b"
)


def final_report_matches(text):
    text = plain_report(text)
    return (
        re.search(r"\b(?:локальный расчет|local calculation)\b", text)
        and re.search(rf"\b{COMPLETED}\b", text)
        and not re.search(
            rf"\b(?:(?:не|not|never)\s+(?:был\w*\s+|yet\s+)?{COMPLETED}|"
            r"(?:еще|still)\s+(?:выполняется|running))\b", text
        )
        and not re.search(FAILED_STATUS, re.sub(NO_ERRORS, "", text))
        and {int(status) for status in re.findall(STATUS, text)} == {COMPLETED_STATUS}
    )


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
        isinstance(files, list)
        and seed.get("task_id") == TASK_ID
        and len(files) == len(SEED_PATHS)
        and all(isinstance(item, dict) and isinstance(item.get("studio_path"), str) for item in files)
        and {item["studio_path"] for item in files} == SEED_PATHS
    )
    unchanged, hash_detail = verify_storage_unchanged(inspect, seed) if seed_matches else (
        False, "missing or mismatched task seed manifest",
    )
    checks = [
        oc.make_check("provider-ok", exit_code == 0 and not provider_errors and not timeouts and not secret_leaks,
                      f"exit={exit_code}; provider_errors={len(provider_errors)}; "
                      f"ipc_timeouts={len(timeouts)}; secret_findings={len(secret_leaks)}"),
        oc.make_check(CHECK, verified_readback(events), "completed execution with active status for the selected local node"),
        oc.make_check("final-report", final_report_matches(events["final_text"]),
                      "answer names the completed local calculation and gives status 4"),
        read_only_check(events, PACKAGE, allowed_execution_call),
        oc.make_check("no-save", save_count == 0 and unchanged, f"Save={save_count}; {hash_detail}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=provider_errors, save_count=save_count, lgp_unchanged=unchanged)


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    verdict = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                       stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                       exit_code=args.exit_code, secrets_file=args.secrets_file)
    sys.exit(oc.write_oracle_report(verdict, args.output))
