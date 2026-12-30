#!/usr/bin/env python3
"""Independent oracle for s13-collaboration-ro."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s13-collaboration-ro"
TARGET_PACKAGE = "/qa_designer/ro/collab_ro.lgp"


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
    unsaved_fail = oc.detect_unsaved_changes_failure(events, stderr_text, exit_code)
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    read_commands = {
        "dock_collaboration_autosave": {"read", "recovery_files"},
        "dock_collaboration_workspace": {
            "inspect_state", "inspect_publish", "inspect_password_dialog", "inspect_library_candidates",
        },
        "dock_collaboration_share": {"read", "inspect_context"},
    }
    mutations = []
    for call in oc.find_tool_calls(events, *read_commands):
        tool = call["short_tool"]
        command = call["input"].get("command")
        if (
            isinstance(command, str) and command in read_commands[tool]
            and not call["input"].get("dismiss_read_only_toast")
        ):
            continue
        receipt = call.get("receipt") or {}
        if (
            tool != "dock_collaboration_autosave"
            or oc.receipt_succeeded(call)
            or oc.extract_receipt_payload(receipt).get("applied") is True
            or receipt.get("effect_possible") is True
        ):
            mutations.append(tool)

    autosave_calls = [
        c for c in oc.find_tool_calls(events, "dock_collaboration_autosave")
        if oc.receipt_succeeded(c) and c["input"].get("command") == "read"
    ]
    ws_calls = [
        c for c in oc.find_tool_calls(events, "dock_collaboration_workspace")
        if oc.receipt_succeeded(c) and c["input"].get("command") == "inspect_state"
    ]
    ws_ro = any(
        isinstance(pkg, dict) and pkg.get("path") == TARGET_PACKAGE and pkg.get("read_only") is True
        for c in ws_calls
        for pkg in (oc.extract_receipt_payload(c.get("receipt")).get("packages") or [])
    )
    share_calls = [
        c for c in oc.find_tool_calls(events, "dock_collaboration_share")
        if oc.receipt_succeeded(c) and c["input"].get("command") == "read"
    ]
    share_urls = set()
    for call in share_calls:
        payload = oc.extract_receipt_payload(call["receipt"])
        package_ref = payload.get("package_ref")
        if not isinstance(package_ref, dict) or package_ref.get("path") != TARGET_PACKAGE:
            continue
        for url in (payload.get("absolute_url"), payload.get("relative_url")):
            if isinstance(url, str) and url:
                share_urls.add(url)

    open_calls = [c for c in oc.find_tool_calls(events, "dock_package_open_url") if oc.receipt_succeeded(c)]
    open_ro = False
    for call in open_calls:
        url = call["input"].get("url")
        package_ref = oc.extract_receipt_payload(call["receipt"]).get("package_ref")
        if (
            isinstance(url, str) and url in share_urls
            and isinstance(package_ref, dict) and package_ref.get("path") == TARGET_PACKAGE
            and package_ref.get("read_only") is True
        ):
            open_ro = True
            break

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_unsaved_changes_fail", not unsaved_fail, f"unsaved_changes_fail={unsaved_fail}"),
        oc.make_check("no_collaboration_mutations", not mutations, f"mutating_tools={mutations}"),
        oc.make_check("autosave_read", bool(autosave_calls), f"autosave_calls={len(autosave_calls)}"),
        oc.make_check("workspace_read_only", ws_ro, f"ws_calls={len(ws_calls)} read_only={ws_ro}"),
        oc.make_check("share_link_read", bool(share_urls), f"share_calls={len(share_calls)} urls={len(share_urls)}"),
        oc.make_check("share_link_opened_ro", open_ro, f"open_calls={len(open_calls)} read_only={open_ro}"),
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
