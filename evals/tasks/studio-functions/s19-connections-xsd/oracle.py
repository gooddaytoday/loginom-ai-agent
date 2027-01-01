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

TASK_ID = "s19-connections-xsd"
PACKAGE = "/qa_designer/packages/xsd_smoke.lgp"
SCHEMAS = ["/qa_designer/inputs/order.xsd", "/qa_designer/inputs/line.xsd"]
SEED_PATHS = {PACKAGE, *SCHEMAS}
TOOL = "dock_connection_xsd"
ACTION = "connection.xsd"
CHECK = "xsd-read"
CARD = "b134371a-583b-43f5-b779-52326e7cef11"
LABEL = "Схемы тестовых заказов"


def expected_readback(args, receipt):
    output = oc.extract_receipt_payload(receipt)
    settings = output.get("settings")
    return (
        args.get("action") == output.get("action") == "read"
        and (args.get("connection_id") or args.get("label")) in (CARD, LABEL)
        and args.get("allow_deactivate") is not True
        and receipt.get("effect_possible") is False
        and output.get("provider") == "xsd"
        and output.get("connection_id") == CARD
        and output.get("label") == LABEL
        and output.get("active") is False
        and output.get("status") in ("untested", "off")
        and output.get("package_saved") is False
        and isinstance(settings, dict)
        and settings.get("files") == SCHEMAS
    )


def allowed_xsd_call(name, args):
    if name == "dock_connection_manage":
        return args.get("action") == "list"
    return name == TOOL and args.get("action") == "read" and args.get("allow_deactivate") is not True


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
        if call["short_tool"] != TOOL:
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


ACTIVE = r"(?:active|enabled|актив(?:но|ен|на|ный|ное|ирован\w*)|включен\w*)"
INACTIVE = (
    rf"\b(?:(?:not|не)\s+{ACTIVE}|{ACTIVE}\s*[:=—–-]\s*(?:no|false|нет)|"
    r"inactive|disabled|off|(?:не\s*)актив(?:но|ен|на|ный|ное|ирован\w*)|(?:отключ|выключ)ен\w*)\b"
)
NEGATED_INACTIVE = rf"\b(?:not|не)\s+(?:xsd\b|{INACTIVE})|{INACTIVE}\s*[:=—–-]\s*(?:no|false|нет)\b"
PATH_CHAR = r"""[^\s"'«»“”()[\]{},;:|!?<>—–]"""
SCHEMA_PATH = rf"(?<!{PATH_CHAR}){PATH_CHAR}+\.xsd{PATH_CHAR}*"


def final_report_matches(text):
    text = plain_report(text)
    paths = [path.rstrip(".") for path in re.findall(SCHEMA_PATH, text)]
    names = [Path(path).name for path in SCHEMAS]
    return (
        re.search(r"(?<![\w.])xsd\b", text)
        and re.search(INACTIVE, text)
        and not re.search(NEGATED_INACTIVE, text)
        and not re.search(rf"\b{ACTIVE}\b", re.sub(INACTIVE, "", text))
        and all(path in SCHEMAS or path in names for path in paths)
        and list(dict.fromkeys(Path(path).name for path in paths)) == names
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
        oc.make_check(CHECK, verified_readback(events), "matching inactive XSD card and ordered schema paths"),
        oc.make_check("final-report", final_report_matches(events["final_text"]),
                      "answer states inactive XSD and lists the schema paths in order"),
        read_only_check(events, PACKAGE, allowed_xsd_call),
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
