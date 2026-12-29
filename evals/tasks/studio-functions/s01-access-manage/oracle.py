#!/usr/bin/env python3
"""Independent oracle for s01-access-manage."""

from __future__ import annotations

import posixpath
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s01-access-manage"
PACKAGE_DIR = "/qa_designer/packages"
TARGET_REFERENCE = PACKAGE_DIR + "/shared_lib.lgp"
# fixtures/base_mod.lgp: Unit_0/Info.xml (Расчёт)
SEED_MODULE = ("Unit1", "a9702b04-d97b-4350-8d58-ba5cf900a05d")


def _module_identity(payload: dict) -> tuple[str, str, str] | None:
    module = payload.get("module")
    if not isinstance(module, dict):
        return None
    document_id, module_id, guid = payload.get("document_id"), module.get("module_id"), module.get("guid")
    if all(isinstance(value, str) and value for value in (document_id, module_id, guid)):
        return document_id, module_id, guid.strip('{}').lower()
    return None


def evaluate(
    *,
    events_path: Path,
    stderr_path: Path | None,
    archive_dir: Path | None,
    stand_inspect_path: Path | None,
    seed_manifest_path: Path | None,
    exit_code: int,
    secrets_file: Path | None = None,
) -> dict:
    events = oc.parse_events_file(events_path)
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    stand_inspect = oc.load_optional_json(stand_inspect_path)
    seed_manifest = oc.load_optional_json(seed_manifest_path)
    secrets = oc.load_literal_secrets(secrets_file)

    provider_errors = oc.detect_provider_errors(events, stderr_text, archive_dir=archive_dir)
    http_400 = [e for e in provider_errors if e.startswith("HTTP_400")]
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    calls = oc.find_tool_calls(events, "dock_access_manage")

    def successful_actions(action: str) -> list[tuple[dict, dict]]:
        return [
            (call["input"], oc.extract_receipt_payload(call.get("receipt")))
            for call in calls
            if call["input"].get("action") == action and oc.receipt_succeeded(call)
        ]

    def has_action(action: str, predicate) -> tuple[bool, str]:
        matches = successful_actions(action)
        if any(predicate(inp, out) for inp, out in matches):
            return True, f"action={action} confirmed"
        return False, f"action={action} missing or unconfirmed (calls={len(matches)})"

    renamed_modules = {
        identity for inp, out in successful_actions("module_rename")
        if inp.get("new_label") == "Выручка"
        and (identity := _module_identity(out)) is not None
        and identity[1:] == SEED_MODULE
        and out["module"].get("label") == "Выручка"
    }
    confirmed_docs = {
        identity[0] for inp, out in successful_actions("module_set_visibility")
        if inp.get("visibility") == "internal" and (identity := _module_identity(out)) in renamed_modules
        and out["module"].get("visibility") == "internal"
    }

    def reference_matches(_inp: dict, out: dict) -> bool:
        reference = out.get("reference")
        hint = reference.get("hint_path") if isinstance(reference, dict) else None
        return (
            out.get("document_id") in confirmed_docs
            and isinstance(hint, str)
            and posixpath.normpath(posixpath.join(PACKAGE_DIR, hint.replace("\\", "/"))) == TARGET_REFERENCE
        )

    ref_ok, ref_detail = has_action(
        "reference_add", reference_matches,
    )
    props_ok, props_detail = has_action(
        "package_properties_read",
        lambda _inp, out: out.get("document_id") in confirmed_docs
        and (isinstance(out.get("locale"), str) or isinstance(out.get("version"), str)),
    )

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors} http_400={http_400}"),
        oc.make_check("module_rename", bool(renamed_modules), f"confirmed_modules={len(renamed_modules)}"),
        oc.make_check("module_set_visibility", bool(confirmed_docs), f"confirmed_documents={len(confirmed_docs)}"),
        oc.make_check("reference_add", ref_ok, ref_detail),
        oc.make_check("package_properties_read", props_ok, props_detail),
        oc.make_check("save_count_zero", save_count == 0, f"save_count={save_count}"),
        oc.make_check("lgp_unchanged", lgp_ok, lgp_detail),
        oc.make_check("archived_db", db_ok, db_detail),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(
        task_id=TASK_ID,
        exit_code=exit_code,
        checks=checks,
        provider_errors=provider_errors,
        save_count=save_count,
        lgp_unchanged=lgp_ok,
    )


def main(argv: list[str] | None = None) -> int:
    args = oc.parse_oracle_args(argv)
    report = evaluate(
        events_path=args.events,
        stderr_path=args.stderr,
        archive_dir=args.archive,
        stand_inspect_path=args.stand_inspect,
        seed_manifest_path=args.seed_manifest,
        exit_code=args.exit_code,
        secrets_file=args.secrets_file,
    )
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
