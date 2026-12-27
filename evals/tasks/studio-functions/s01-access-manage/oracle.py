#!/usr/bin/env python3
"""Independent oracle for s01-access-manage."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s01-access-manage"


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

    def has_action(action: str, predicate) -> tuple[bool, str]:
        matches = [c for c in calls if c["input"].get("action") == action and oc.receipt_succeeded(c)]
        for call in matches:
            payload = oc.extract_receipt_payload(call.get("receipt"))
            if predicate(call["input"], payload):
                return True, f"action={action} confirmed"
        return False, f"action={action} missing or unconfirmed (calls={len(matches)})"

    rename_ok, rename_detail = has_action(
        "module_rename",
        lambda inp, out: inp.get("new_label") == "Выручка"
        and (out.get("label") == "Выручка" or (out.get("module") or {}).get("label") == "Выручка"),
    )
    vis_ok, vis_detail = has_action(
        "module_set_visibility",
        lambda inp, out: inp.get("visibility") == "internal"
        and (out.get("visibility") == "internal" or (out.get("module") or {}).get("visibility") == "internal"),
    )
    ref_ok, ref_detail = has_action(
        "reference_add",
        lambda inp, out: "shared_lib.lgp" in str(inp.get("package_path") or inp.get("open_package_name") or "")
        or "shared_lib.lgp" in str((out.get("reference") or {}).get("hint_path") or "")
        or "shared_lib" in str((out.get("reference") or {}).get("name") or ""),
    )
    props_ok, props_detail = has_action(
        "package_properties_read",
        lambda _inp, out: isinstance(out.get("locale"), str) or isinstance(out.get("version"), str),
    )

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors} http_400={http_400}"),
        oc.make_check("module_rename", rename_ok, rename_detail),
        oc.make_check("module_set_visibility", vis_ok, vis_detail),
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
