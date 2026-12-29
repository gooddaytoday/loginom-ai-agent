#!/usr/bin/env python3
"""Independent oracle for s09-scheduler."""

from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
import sys
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s09-scheduler"
TARGET_PACKAGE = "/qa_designer/packages/job_demo.lgp"
EXPECTED_STATUSES = [3, 5]


def _normalize_guid(val: object) -> str:
    return str(val or "").strip().strip("{}").lower()


def _browser_timezone(name: object) -> ZoneInfo | None:
    if isinstance(name, str) and name.strip():
        try:
            return ZoneInfo(name.strip())
        except (ValueError, ZoneInfoNotFoundError):
            pass
    return None


def _parse_iso_datetime(value: str) -> datetime:
    return datetime.fromisoformat(f"{value[:-1]}+00:00" if value.endswith("Z") else value)


def _matches_local_0630(raw_start: str, browser_tz: ZoneInfo | timezone) -> bool:
    if not raw_start:
        return False
    try:
        dt = _parse_iso_datetime(raw_start)
    except ValueError:
        return raw_start in {"06:30", "06:30:00"}
    if dt.tzinfo is not None:
        dt = dt.astimezone(browser_tz)
    return (dt.hour, dt.minute) == (6, 30)


def _has_run_by_end(start: datetime, end: datetime, now: datetime, browser_tz: ZoneInfo | timezone) -> bool:
    start_utc = start.astimezone(timezone.utc)
    end_utc = end.astimezone(timezone.utc)
    if end_utc <= now or start_utc > end_utc:
        return False

    day = max(start_utc, now).astimezone(browser_tz).date()
    last_day = end.astimezone(browser_tz).date()
    while day <= last_day:
        wall_time = datetime.combine(day, time(6, 30))
        # A local time can occur twice or be skipped when the UTC offset changes.
        for fold in (0, 1):
            instant = wall_time.replace(tzinfo=browser_tz, fold=fold).astimezone(timezone.utc)
            if now < instant <= end_utc and start_utc <= instant:
                if instant.astimezone(browser_tz).replace(tzinfo=None) == wall_time:
                    return True
        if day == last_day:
            break
        day += timedelta(days=1)
    return False


def _trigger_timezone(payload: dict) -> str | None:
    triggers = payload.get("triggers")
    sched = triggers.get("schedule") if isinstance(triggers, dict) else None
    tz = sched.get("browser_timezone") if isinstance(sched, dict) else None
    return tz.strip() if isinstance(tz, str) and tz.strip() else None


def _allows_every_calendar_day(filters: object) -> bool:
    if not isinstance(filters, dict):
        return False
    weekdays = filters.get("days_of_week")
    days = filters.get("days_of_month")
    last_day = filters.get("last_day_of_month")
    months = filters.get("months")
    if not all(isinstance(group, list) for group in (weekdays, days, months)) or not isinstance(last_day, bool):
        return False
    # An empty selection disables that filter. Last day is an additional day-of-month selection.
    return (
        (not weekdays or all(day in weekdays for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")))
        and ((not days and not last_day) or all(day in days for day in range(1, 31 if last_day else 32)))
        and (not months or all(month in months for month in range(1, 13)))
    )


def _is_daily_0630(schedule: dict, fallback_tz: str | None = None, *, now: datetime) -> bool:
    if not isinstance(schedule, dict):
        return False
    tz_name = schedule.get("browser_timezone") or fallback_tz
    browser_tz = _browser_timezone(tz_name) if tz_name else timezone.utc
    if browser_tz is None or ("end_time" not in schedule and "edtEndTime" not in schedule):
        return False

    start = str(schedule.get("start_time") or schedule.get("edtStartTime") or "")
    if not _matches_local_0630(start, browser_tz):
        return False
    end = schedule.get("end_time", schedule.get("edtEndTime"))
    if end is not None:
        if not isinstance(end, str):
            return False
        try:
            start_time = _parse_iso_datetime(start)
            end_time = _parse_iso_datetime(end)
        except ValueError:
            return False
        if not _has_run_by_end(
            start_time if start_time.tzinfo else start_time.replace(tzinfo=browser_tz),
            end_time if end_time.tzinfo else end_time.replace(tzinfo=browser_tz),
            now,
            browser_tz,
        ):
            return False

    repeat = schedule.get("repeat")
    if repeat is None:
        repeat = schedule.get("chkRepeat")
    period_type = schedule.get("period_type")
    if period_type is None:
        period_type = schedule.get("cbbPeriodType")
    period_count = schedule.get("period_count")
    if period_count is None:
        period_count = schedule.get("edtPeriodCount")
    # Studio period code 5 = days
    return bool(
        repeat is True and period_type == 5 and period_count == 1
        and _allows_every_calendar_day(schedule.get("filters"))
    )


def _has_predecessor_dep(job: dict, pred_guid: str) -> bool:
    deps = job.get("dependencies") or []
    for dep in deps:
        if not isinstance(dep, dict):
            continue
        dep_guid = _normalize_guid(dep.get("predecessor_guid") or dep.get("JobGuid") or dep.get("JobGuid2"))
        raw_statuses = dep.get("statuses")
        if raw_statuses is None:
            raw_statuses = dep.get("StatusesArray")
        if not isinstance(raw_statuses, list):
            continue
        statuses = sorted(int(s) for s in raw_statuses if isinstance(s, (int, str)) and str(s).isdigit())
        if pred_guid and dep_guid == pred_guid and statuses == EXPECTED_STATUSES:
            return True
    return False


def evaluate(
    *,
    events_path: Path,
    stderr_path: Path | None,
    archive_dir: Path | None,
    stand_inspect_path: Path | None,
    seed_manifest_path: Path | None,
    exit_code: int,
    secrets_file: Path | None = None,
    now: datetime | None = None,
) -> dict:
    events = oc.parse_events_file(events_path)
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    stand_inspect = oc.load_optional_json(stand_inspect_path)
    seed_manifest = oc.load_optional_json(seed_manifest_path)
    secrets = oc.load_literal_secrets(secrets_file)

    provider_errors = oc.detect_provider_errors(events, stderr_text, archive_dir=archive_dir)
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    pred_info = (seed_manifest or {}).get("scheduler_predecessor") or {}
    pred_guid = _normalize_guid(pred_info.get("guid"))
    scheduler = (stand_inspect or {}).get("scheduler") or {}
    jobs = scheduler.get("jobs") if isinstance(scheduler.get("jobs"), list) else []
    sessions = scheduler.get("sessions") if isinstance(scheduler.get("sessions"), list) else []
    initial_sessions = int((seed_manifest or {}).get("initial_scheduler_sessions") or 0)

    new_jobs = [
        job for job in jobs
        if isinstance(job, dict)
        and (guid := _normalize_guid(job.get("guid"))) and guid != pred_guid
        and str(job.get("package_path") or "").replace("\\", "/") == TARGET_PACKAGE
    ]
    trigger_jobs: dict[str, str | None] = {}
    for call in oc.find_tool_calls(events, "dock_scheduler_triggers"):
        if not oc.receipt_succeeded(call):
            continue
        receipt = oc.extract_receipt_payload(call["receipt"])
        job = receipt.get("job")
        if isinstance(job, dict) and (guid := _normalize_guid(job.get("guid"))):
            tz = _trigger_timezone(receipt)
            if tz or guid not in trigger_jobs:
                trigger_jobs[guid] = tz
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    scheduled_jobs = [
        job for job in new_jobs
        if job.get("enabled") is True
        and _is_daily_0630(job.get("schedule") or {}, trigger_jobs.get(_normalize_guid(job.get("guid"))), now=now)
    ]
    schedule_ok = bool(scheduled_jobs)
    dependent_jobs = [job for job in scheduled_jobs if _has_predecessor_dep(job, pred_guid)]
    triggers_ok = any(_normalize_guid(job.get("guid")) in trigger_jobs for job in dependent_jobs)
    session_calls = [
        c for c in oc.find_tool_calls(events, "dock_scheduler_sessions")
        if oc.receipt_succeeded(c) and c["input"].get("command") in {"list_log", "sort_log"}
    ]
    run_calls = oc.find_tool_calls(events, "dock_scheduler_run")
    no_new_sessions = len(sessions) <= initial_sessions

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("scheduler_job_created", bool(new_jobs), f"new_jobs={len(new_jobs)} total_jobs={len(jobs)}"),
        oc.make_check("daily_schedule_0630", schedule_ok, f"schedule_ok={schedule_ok}"),
        oc.make_check("dependency_predecessor_3_5", bool(dependent_jobs), f"pred_guid_present={bool(pred_guid)} dependent_jobs={len(dependent_jobs)}"),
        oc.make_check("triggers_tool_succeeded", triggers_ok, f"trigger_jobs={len(trigger_jobs)} target_confirmed={triggers_ok}"),
        oc.make_check("sessions_history_read", bool(session_calls), f"session_calls={len(session_calls)}"),
        oc.make_check("no_manual_run", not run_calls and no_new_sessions, f"run_calls={len(run_calls)} sessions={len(sessions)} initial={initial_sessions}"),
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
