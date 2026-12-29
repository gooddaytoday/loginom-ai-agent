"""Self-tests for s09-scheduler oracle."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle

PRED = "11111111-1111-1111-1111-111111111111"
NEW_JOB = "22222222-2222-2222-2222-222222222222"
NOW = datetime(2020, 2, 1, 4, tzinfo=timezone.utc)


def _setup(tmp: Path, events: list[dict], *, jobs: list[dict], sessions: list[dict] | None = None) -> dict:
    ep = tmp / "events.jsonl"
    ep.write_text("\n".join(json.dumps(e, ensure_ascii=False) for e in events), encoding="utf-8")
    sp = tmp / "stderr.txt"
    sp.write_text("", encoding="utf-8")
    arch = tmp / "archive"
    arch.mkdir()
    conn = sqlite3.connect(arch / "loginom-ai-agent.db")
    conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
    conn.close()
    seed = tmp / "seed.json"
    seed.write_text(json.dumps({
        "files": [{"container_path": "/workdir/UserStorage/qa_designer/packages/job_demo.lgp", "sha256": "aaa"}],
        "scheduler_predecessor": {"guid": PRED, "caption": "Предшественник"},
        "initial_scheduler_sessions": 0,
    }), encoding="utf-8")
    insp = tmp / "inspect.json"
    insp.write_text(json.dumps({
        "storage_files": {"/workdir/UserStorage/qa_designer/packages/job_demo.lgp": {"sha256": "aaa"}},
        "scheduler": {"available": True, "jobs": jobs, "sessions": sessions or []},
    }), encoding="utf-8")
    return {"events_path": ep, "stderr_path": sp, "archive_dir": arch, "stand_inspect_path": insp, "seed_manifest_path": seed}


def _good_events(*, job_guid: str = NEW_JOB, browser_timezone: str | None = None) -> list[dict]:
    job = {"user_name": "qa_designer", "guid": job_guid}
    return [
        {
            "type": "tool_use",
            "part": {
                "type": "tool",
                "tool": "loginom_dock_scheduler_triggers",
                "state": {
                    "status": "completed", "input": {"command": "edit_triggers", "jobs": [job]},
                    "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": {
                        "job": job, "triggers": {"schedule": {"browser_timezone": browser_timezone}},
                    }}),
                },
            },
        },
        {
            "type": "tool_use",
            "part": {
                "type": "tool",
                "tool": "loginom_dock_scheduler_sessions",
                "state": {"status": "completed", "input": {"command": "list_log"}, "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": {"items": []}})},
            },
        },
    ]


def _good_jobs() -> list[dict]:
    return [
        {"guid": PRED, "caption": "Предшественник", "package_path": "/qa_designer/packages/job_demo.lgp", "schedule": {}, "dependencies": []},
        {
            "guid": NEW_JOB,
            "caption": "Ежедневная задача",
            "package_path": "/qa_designer/packages/job_demo.lgp",
            "enabled": True,
            "schedule": {
                "start_time": "2020-01-01T06:30:00", "end_time": None,
                "repeat": True, "period_count": 1, "period_type": 5,
                "filters": {"days_of_week": [], "days_of_month": [], "last_day_of_month": False, "months": []},
            },
            "dependencies": [{"predecessor_guid": PRED, "statuses": [3, 5]}],
        },
    ]


class TestS09Oracle(unittest.TestCase):
    def test_pass_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=_good_jobs()), exit_code=0, now=NOW)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_when_daily_schedule_has_expired(self) -> None:
        for end_time in ("2020-02-01T06:30:00", "2020-02-01T04:00:00Z"):
            with self.subTest(end_time=end_time), tempfile.TemporaryDirectory() as tmp:
                jobs = _good_jobs()
                jobs[1]["schedule"].update({"end_time": end_time, "browser_timezone": "Asia/Riyadh"})
                res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0, now=NOW)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(f.startswith("daily_schedule_0630:") for f in res["failures"]))

    def test_pass_when_daily_schedule_ends_in_the_future(self) -> None:
        for end_time in ("2020-02-02T06:30:00", "2020-02-02T03:30:00.000Z"):
            with self.subTest(end_time=end_time), tempfile.TemporaryDirectory() as tmp:
                jobs = _good_jobs()
                jobs[1]["schedule"].update({"end_time": end_time, "browser_timezone": "Asia/Riyadh"})
                res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0, now=NOW)
                self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_daily_schedule_end_must_include_a_future_occurrence(self) -> None:
        for browser_tz, now, start, end, verdict in (
            ("UTC", "2020-02-01T05:45:00Z", "2020-01-31T06:30:00", "2020-02-01T06:00:00", "FAIL"),
            ("UTC", "2020-02-01T05:45:00Z", "2020-01-31T06:30:00", "2020-02-01T06:30:00", "PASS"),
            ("UTC", "2020-02-01T05:45:00Z", "2020-01-31T06:30:00", "2020-02-01T07:00:00", "PASS"),
            ("UTC", "2020-02-01T06:30:00Z", "2020-01-31T06:30:00", "2020-02-01T07:00:00", "FAIL"),
            ("UTC", "2020-02-01T05:45:00Z", "2020-02-02T06:30:00", "2020-02-01T07:00:00", "FAIL"),
            # After the fall-back transition, 06:30 local is 11:30 UTC.
            ("America/New_York", "2020-10-31T11:00:00Z", "2020-10-31T06:30:00", "2020-11-01T11:00:00Z", "FAIL"),
            ("America/New_York", "2020-10-31T11:00:00Z", "2020-10-31T06:30:00", "2020-11-01T11:30:00Z", "PASS"),
        ):
            with self.subTest(browser_tz=browser_tz, now=now, start=start, end=end), tempfile.TemporaryDirectory() as tmp:
                jobs = _good_jobs()
                jobs[1]["schedule"].update({"start_time": start, "end_time": end, "browser_timezone": browser_tz})
                res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs),
                                      exit_code=0, now=datetime.fromisoformat(now.replace("Z", "+00:00")))
                self.assertEqual(res["verdict"], verdict, res["failures"])
                if verdict == "FAIL":
                    self.assertTrue(any(f.startswith("daily_schedule_0630:") for f in res["failures"]))

    def test_fail_when_end_time_is_missing_or_invalid(self) -> None:
        for schedule_end in ({}, {"end_time": "invalid"}, {"edtEndTime": "2020-02-01T03:30:00.000Z"}):
            with self.subTest(schedule_end=schedule_end), tempfile.TemporaryDirectory() as tmp:
                jobs = _good_jobs()
                schedule = jobs[1]["schedule"]
                del schedule["end_time"]
                schedule.update(schedule_end)
                res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0, now=NOW)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(f.startswith("daily_schedule_0630:") for f in res["failures"]))

    def test_fail_when_only_active_sessions_are_read(self) -> None:
        for command in ("list_active", "sort_active"):
            with self.subTest(command=command), tempfile.TemporaryDirectory() as tmp:
                evs = _good_events()
                evs[1]["part"]["state"]["input"]["command"] = command
                res = oracle.evaluate(**_setup(Path(tmp), evs, jobs=_good_jobs()), exit_code=0)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(failure.startswith("sessions_history_read:") for failure in res["failures"]))

    def test_pass_when_history_is_read_by_sorting(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good_events()
            evs[1]["part"]["state"]["input"]["command"] = "sort_log"
            res = oracle.evaluate(**_setup(Path(tmp), evs, jobs=_good_jobs()), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_pass_when_all_calendar_days_are_selected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            jobs = _good_jobs()
            jobs[1]["schedule"]["filters"].update({
                "days_of_week": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
                "days_of_month": list(range(1, 32)),
                "months": list(range(1, 13)),
            })
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_when_calendar_filters_restrict_the_schedule(self) -> None:
        for filters in (
            {"days_of_week": ["mon"]},
            {"months": [1]},
            {"days_of_month": [15]},
            {"last_day_of_month": True},
        ):
            with self.subTest(filters=filters), tempfile.TemporaryDirectory() as tmp:
                jobs = _good_jobs()
                jobs[1]["schedule"]["filters"].update(filters)
                res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(failure.startswith("daily_schedule_0630:") for failure in res["failures"]))

    def test_fail_when_calendar_filters_are_missing_from_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            jobs = _good_jobs()
            del jobs[1]["schedule"]["filters"]
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertTrue(any(failure.startswith("daily_schedule_0630:") for failure in res["failures"]))

    def test_fail_when_matching_job_is_disabled(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            jobs = _good_jobs()
            jobs.append({**jobs[1], "guid": "third-job", "dependencies": []})
            jobs[1]["enabled"] = False
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_schedule_and_dependency_on_separate_jobs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            jobs = _good_jobs()
            jobs.append({**jobs[1], "guid": "third-job", "schedule": {}})
            jobs[1]["dependencies"] = []
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_pass_utc_iso_converted_to_browser_timezone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good_events(browser_timezone="Asia/Riyadh")
            jobs = _good_jobs()
            jobs[1]["schedule"]["start_time"] = "2026-12-28T03:30:00.000Z"
            res = oracle.evaluate(**_setup(Path(tmp), evs, jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_utc_iso_wrong_local_time(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good_events(browser_timezone="Asia/Riyadh")
            jobs = _good_jobs()
            jobs[1]["schedule"]["start_time"] = "2026-12-28T04:00:00.000Z"
            res = oracle.evaluate(**_setup(Path(tmp), evs, jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_missing_triggers_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good_events()[1:], jobs=_good_jobs()), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_trigger_call_for_predecessor_instead_of_new_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(job_guid=PRED), jobs=_good_jobs()),
                                  exit_code=0, now=NOW)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("triggers_tool_succeeded:") for f in res["failures"]))

    def test_fail_job_path_that_only_contains_target_path(self) -> None:
        jobs = _good_jobs()
        jobs[1]["package_path"] += ".bak"
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0, now=NOW)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("scheduler_job_created:") for f in res["failures"]))

    def test_fail_manual_run_invoked(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good_events() + [{
                "type": "tool_use",
                "part": {"type": "tool", "tool": "loginom_dock_scheduler_run", "state": {"status": "completed", "input": {"jobs": []}, "output": "{}"}},
            }]
            res = oracle.evaluate(**_setup(Path(tmp), evs, jobs=_good_jobs()), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_wrong_dependency_statuses(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            jobs = _good_jobs()
            jobs[1]["dependencies"] = [{"predecessor_guid": PRED, "statuses": [3, 4]}]
            res = oracle.evaluate(**_setup(Path(tmp), _good_events(), jobs=jobs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")


if __name__ == "__main__":
    unittest.main()
