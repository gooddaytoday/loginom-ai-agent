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

TASK_ID = "s20-visualizer-regression"
PACKAGE = "/qa_designer/packages/regression_smoke.lgp"
SEED_PATHS = {PACKAGE}
TOOL = "dock_visualizer_regression"
ACTION = "visualizer.regression"
CHECK = "regression-read"
NODE = "5a3f77e2-144b-4b62-ae3c-f1b4208bfee1"
VIEW = "25adced1-9c2c-45ee-a42c-b003f689938c"
COMPONENT_PORT = "e98be5ba-c627-3a55-af82-a399dd13c73b"
CRITERIA = ("f_pvalue", "r2", "adj_r2", "aic", "aicc", "bic", "hqc")


def expected_readback(args, receipt):
    output = oc.extract_receipt_payload(receipt)
    report = output.get("report")
    return (
        args.get("action") == output.get("action") == "read"
        and args.get("node_id") == output.get("node_id") == NODE
        and args.get("allow_untrained") is True
        and args.get("create_if_missing") is not True
        and receipt.get("effect_possible") is False
        and output.get("view_guid") == VIEW
        and output.get("port_guid") == COMPONENT_PORT
        and output.get("created") is False
        and output.get("trained") is False
        and output.get("returned_to_scenario") is True
        and output.get("package_saved") is False
        and output.get("save") == output.get("save_as") == output.get("wizard") == 0
        and isinstance(report, dict)
        and report.get("kind") == "linear"
        and report.get("criteria") == [{"name": name, "value": code} for code, name in enumerate(CRITERIA)]
    )


def allowed_regression_call(name, args):
    return name == TOOL and args.get("action") == "read" and args.get("create_if_missing") is not True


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


TRAINED = r"(?:trained|обучен(?:[аоы]|н\w*)?)"
UNTRAINED = (
    rf"\b(?:untrained|not (?:yet )?{TRAINED}|not been trained|"
    rf"не\s*{TRAINED}|{TRAINED}\s*[:=—-]\s*(?:no|false|нет)|без обучения)\b"
)
RU_NEG = r"(?:не|нет|без|ни)"
RU_TRAIN_DONE = (
    r"(?:завершен[аоы]?|завершенн\w*|выполнен[аоы]?|выполненн\w*"
    r"|проведен[аоы]?|проведенн\w*|пройден[аоы]?|пройденн\w*"
    r"|закончен[аоы]?|окончен[аоы]?|прошл[аои]|прошел"
    r"|(?:завершил|выполнил|закончил|окончил|состоял)[аои]?с[ья]|успешн\w*)"
)
RU_TRAIN_DONE_KV = rf"(?:{RU_TRAIN_DONE}|да|true|yes)"
RU_TRAIN_DONE_PRE = (
    r"(?:завершен[аоы]?|завершенн\w*|выполнен[аоы]?|выполненн\w*"
    r"|проведен[аоы]?|проведенн\w*|пройден[аоы]?|пройденн\w*"
    r"|закончен[аоы]?|окончен[аоы]?|прошл[аои]|прошел|завершил[аои]?|выполнил[аои]?|провел[аои]?)"
)
EN_NEG = r"(?:not|no|never|without)"
EN_TRAIN_DONE = r"(?:completed?|finished|succeeded|successful(?:ly)?|done|passed|performed|executed)"
EN_TRAIN_DONE_KV = rf"(?:{EN_TRAIN_DONE}|yes|true)"
TRAINING_COMPLETED = (
    rf"(?<!\bбез )\bобучени[ея](?:\s+(?!\b{RU_NEG}\b)\w+){{0,3}}\s*[:=—–-]\s*(?:(?!\b{RU_NEG}\b)\w+\s+){{0,2}}{RU_TRAIN_DONE_KV}\b"
    rf"|(?<!\bбез )\bобучение\s+(?:(?!\b{RU_NEG}\b)\w+\s+){{0,3}}{RU_TRAIN_DONE}\b"
    rf"|(?<!\bне )(?<!\bбез )(?<!\bне было )(?<!\bне была )(?<!\bне был )(?<!\bне были )\b{RU_TRAIN_DONE_PRE} (?:(?!\b{RU_NEG}\b)\w+ ){{0,2}}обучени[ея]\b"
    rf"|(?<!\bno )(?<!\bwithout )\btraining(?:\s+(?!\b{EN_NEG}\b)\w+){{0,3}}\s*[:=—–-]\s*(?:(?!\b{EN_NEG}\b)\w+\s+){{0,2}}{EN_TRAIN_DONE_KV}\b"
    rf"|(?<!\bno )(?<!\bwithout )\btraining\s+(?:(?!\b{EN_NEG}\b)\w+\s+){{0,3}}{EN_TRAIN_DONE}\b"
    rf"|(?<!\bnot )(?<!\bno )(?<!\bnever )(?<!\bwithout )(?<!\bnot yet )\b{EN_TRAIN_DONE} (?:(?!\b{EN_NEG}\b)\w+ ){{0,2}}training\b"
)
R_SQUARED = r"(?:r\s*(?:\^?\s*2|²|[- ]?squared))"
ADJUSTED_R_SQUARED = rf"(?:adj(?:usted)?[_. -]+|скорректированн\w*\s+){R_SQUARED}"
CRITERION_LABELS = (
    r"(?:f[_. -]+p[- ]?value|p[- ]?value\s*(?:\(\s*)?f\b|p[- ]?(?:value|значение))",
    R_SQUARED,
    ADJUSTED_R_SQUARED,
    r"aic", r"aicc", r"bic", r"hqc",
)
CRITERION_ANY_LABEL = "(?:" + "|".join(CRITERION_LABELS) + ")"
CRITERION = r"(?:criteria|критери\w*)"
COUNT = r"(?:\d+|seven|семь)"
CRITERION_COUNT = (
    rf"\b{CRITERION}\s*\(\s*({COUNT})\s*\)"
    rf"|\b{CRITERION}(?:\s*[:=—–-]\s*|\s+)({COUNT})\b"
    rf"|\b(?:({COUNT})\s+(?:of|из)\s+)?({COUNT})\s+(?:(?:available|доступн\w*)\s+)?{CRITERION}\b"
)
CRITERION_LIST_MARKER = re.compile(rf"([.)]) {CRITERION_ANY_LABEL}")
OTHER_METRIC = r"\b(?:rmse|mae|mse|mape|smape|msle|wape|mase|medae)\b"


def normalize_lines(text):
    cleaned = text.translate(str.maketrans("", "", "*`")).casefold().replace("ё", "е")
    return "\n".join(re.sub(r"[^\S\r\n]+", " ", line).strip() for line in cleaned.splitlines())


def inside_open_paren(text, pos):
    depth = 0
    for ch in text[:pos]:
        if ch == "(":
            depth += 1
        elif ch == ")" and depth > 0:
            depth -= 1
    return depth > 0


def final_report_matches(text):
    lines = normalize_lines(text)
    text = plain_report(text)
    counts = set()
    has_count_colon = False
    for match in re.finditer(CRITERION_COUNT, lines):
        if match.group(2) in ("0", "1"):
            marker = CRITERION_LIST_MARKER.match(lines, match.end())
            if marker and (marker.group(1) == "." or not inside_open_paren(lines, match.start())):
                continue
        counts.update(value for value in match.groups() if value)
        if re.match(r"\s*:", lines[match.end():]):
            has_count_colon = True
    without_adjusted = re.sub(ADJUSTED_R_SQUARED, "", text)
    labels = {
        label
        for label in CRITERION_LABELS
        if re.search(rf"(?<!\w){label}(?!\w)", without_adjusted if label == R_SQUARED else text)
    }
    has_list = bool(labels) or has_count_colon
    return (
        re.search(r"\b(?:linear|линейн\w*)\b", text)
        and re.search(r"\b(?:regression|регресси\w*)\b", text)
        and not re.search(r"\b(?:logistic|логистическ\w*)\b", text)
        and re.search(UNTRAINED, text)
        and not re.search(r"\b(?:not|не)\s+(?:untrained|необучен\w*)\b", text)
        and not re.search(rf"\b{TRAINED}\b", re.sub(UNTRAINED, "", text))
        and not re.search(TRAINING_COMPLETED, lines)
        and not re.search(OTHER_METRIC, text)
        and counts <= {str(len(CRITERIA)), "seven", "семь"}
        and (len(labels) == len(CRITERION_LABELS) if has_list else bool(counts))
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
        oc.make_check(CHECK, verified_readback(events), "existing untrained linear report, all criteria, and return to scenario"),
        oc.make_check("final-report", final_report_matches(events["final_text"]),
                      "answer describes the untrained linear regression report and its criteria"),
        read_only_check(events, PACKAGE, allowed_regression_call),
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
