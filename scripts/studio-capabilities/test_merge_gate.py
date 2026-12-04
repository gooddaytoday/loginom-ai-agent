import contextlib
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


SPEC = spec_from_file_location("merge_gate", Path(__file__).with_name("merge-gate.py"))
gate = module_from_spec(SPEC)
SPEC.loader.exec_module(gate)
SHA = "a" * 40
BASE_SHA = "b" * 40
ISSUE = "00000000-0000-4000-8000-000000000001"
COMMENT = "00000000-0000-4000-8000-000000000002"
PROTECTED = "packages/schema/file, name.ts"
APPROVAL = f"https://studio.example.invalid/lab/issues/{ISSUE}#comment-{COMMENT}"
MERGE_SHA = "d" * 40


class MergeGateTest(unittest.TestCase):
    def pr_status(self, **changes):
        return {
            "state": "OPEN", "isDraft": False, "baseRefName": "studio-capabilities",
            "headRefOid": SHA, "baseRefOid": BASE_SHA, **changes,
        }

    def check_pr(self, command, *args):
        output = StringIO()
        with (
            patch.object(gate, "run", side_effect=command),
            contextlib.redirect_stderr(output),
            contextlib.redirect_stdout(output),
        ):
            status = gate.main(["check-pr", "--pr", "42", "--reviewed-sha", SHA, *args])
        return status, output.getvalue()

    def test_refuses_a_pr_into_the_wrong_branch_before_reading_checks(self):
        command, calls = self.services(pr_changes={"baseRefName": "loginom"})
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("studio-capabilities", message)
        self.assertEqual([args[:3] for args in calls], [("gh", "pr", "view")])

    def test_waits_for_missing_or_running_required_checks(self):
        for rows in ([], [{"workflow": "test", "event": "pull_request",
                            "name": "evals-unit", "state": "IN_PROGRESS"}]):
            with self.subTest(rows=rows):
                command, calls = self.services(checks=rows)
                code, message = self.check_pr(command, "--merge")
                self.assertEqual(code, 2)
                self.assertIn("CI_PENDING", message)
                self.assertIn("evals-unit", message)
                self.assertEqual(calls[-1][:3], ("gh", "pr", "checks"))

    def test_refuses_a_different_head_before_reading_checks(self):
        command, calls = self.services(pr_changes={"headRefOid": "c" * 40})
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", message)
        self.assertEqual([args[:3] for args in calls], [("gh", "pr", "view")])

    def test_reports_failed_checks_even_if_other_checks_are_pending(self):
        for state in ("FAILURE", "CANCELLED", "TIMED_OUT"):
            with self.subTest(state=state):
                command, calls = self.services(checks=[{
                    "workflow": "test", "event": "pull_request",
                    "name": "evals-unit", "state": state,
                }])
                code, message = self.check_pr(command, "--merge")
                self.assertEqual(code, 1)
                self.assertIn(f"CI_FAILED: evals-unit ({state})", message)
                self.assertEqual(calls[-1][:3], ("gh", "pr", "checks"))

    def services(
        self, *, pr_changes=None, checks=None, check_head=SHA, paths=None, new_files=(),
        comment_author="owner", merged=True,
    ):
        calls = []
        rows = checks if checks is not None else [
            {"workflow": workflow, "event": event, "name": name, "state": "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
        ]

        def command(*args):
            calls.append(args)
            if args[:3] == ("gh", "pr", "view"):
                if "mergeCommit" in args[-1]:
                    return json.dumps(self.pr_status(
                        state="MERGED" if merged else "OPEN", mergeCommit={"oid": MERGE_SHA} if merged else None,
                    ))
                return json.dumps(self.pr_status(**(pr_changes or {})))
            if args[:3] == ("gh", "pr", "checks"):
                return json.dumps(rows)
            if args[:2] == ("gh", "api"):
                self.assertIn(f"/commits/{SHA}/check-runs?", args[2])
                return json.dumps([{"check_runs": [
                    {"head_sha": check_head, "name": row["name"], "details_url": row["link"],
                     "status": "completed", "conclusion": "success", "app": {"id": 15368}}
                    for row in rows
                ]}])
            if args[:2] == ("git", "fetch") or args[:3] == ("gh", "pr", "merge"):
                return ""
            if args[:2] == ("git", "diff"):
                return "".join(path + "\0" for path in new_files)
            if args[0] == "python3":
                return json.dumps({"head": SHA, "base": BASE_SHA, "merge_base": BASE_SHA, "paths": paths or {}})
            if args[:3] == ("multica", "--profile", "studio-local"):
                if args[3:5] == ("config", "show"):
                    return "server_url: https://studio.example.invalid\n"
                if args[3:5] == ("issue", "get"):
                    return json.dumps({"id": ISSUE, "creator_type": "member", "creator_id": "owner"})
                if args[3:6] == ("issue", "comment", "list"):
                    return json.dumps([{
                        "id": COMMENT, "issue_id": ISSUE, "author_type": "member",
                        "author_id": comment_author, "content": "Разрешаю изменение из карточки.",
                    }])
            self.fail(f"Unexpected command: {args}")
        return command, calls

    def test_merges_with_the_reviewed_sha_only_after_binding_checks_to_it(self):
        command, calls = self.services()
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 0)
        self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
        self.assertEqual(calls[-2], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

        command, _ = self.services(merged=False)
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("MERGE_UNCONFIRMED", message)

        command, calls = self.services(check_head="c" * 40)
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("CI_HEAD_MISMATCH", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_merges_with_both_exact_review_passes(self):
        command, calls = self.services()
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            evidence.write_text(f"Ревью\nCURSOR_REVIEW=PASS:{SHA}\nCODEX_REVIEW=PASS:{SHA}\n", encoding="utf-8")
            code, message = self.check_pr(
                command, "--require-code-review", "--review-evidence-file", str(evidence), "--merge",
            )
        self.assertEqual(code, 0, message)
        self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
        self.assertEqual(calls[-2], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

    def test_refuses_a_fail_even_with_both_exact_review_passes(self):
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            for reviewer in ("CURSOR_REVIEW", "CODEX_REVIEW"):
                with self.subTest(reviewer=reviewer):
                    evidence.write_text(
                        f"CURSOR_REVIEW=PASS:{SHA}\nCODEX_REVIEW=PASS:{SHA}\n{reviewer}=FAIL:{SHA}\n",
                        encoding="utf-8",
                    )
                    command, calls = self.services()
                    code, message = self.check_pr(
                        command, "--require-code-review", "--review-evidence-file", str(evidence), "--merge",
                    )
                    self.assertEqual(code, 1, message)
                    self.assertIn(f"{reviewer}=FAIL:{SHA}", message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_missing_or_invalid_review_evidence(self):
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            cursor_pass = f"CURSOR_REVIEW=PASS:{SHA}\n".encode()
            cases = (
                ("no option", None, None),
                ("missing file", evidence, None),
                ("cannot read directory as file", Path(directory), None),
                ("invalid UTF-8", evidence, b"\xff"),
                ("one reviewer", evidence, cursor_pass),
                ("wrong SHA", evidence, cursor_pass + f"CODEX_REVIEW=PASS:{BASE_SHA}\n".encode()),
                ("embedded marker", evidence, cursor_pass + f"quoted CODEX_REVIEW=PASS:{SHA}\n".encode()),
            )
            for name, path, content in cases:
                with self.subTest(case=name):
                    if content is not None:
                        evidence.write_bytes(content)
                    command, calls = self.services()
                    options = ("--review-evidence-file", str(path)) if path is not None else ()
                    code, message = self.check_pr(command, "--require-code-review", *options, "--merge")
                    self.assertEqual(code, 1, message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_a_head_or_base_that_moves_after_the_checks(self):
        for field, failure in (("headRefOid", "HEAD_CHANGED"), ("baseRefOid", "BASE_CHANGED")):
            with self.subTest(field=field):
                command, calls = self.services()

                def moved(*args):
                    if args[:3] == ("gh", "pr", "view") and any(
                        call[:3] == ("gh", "pr", "view") for call in calls
                    ):
                        return json.dumps(self.pr_status(**{field: "c" * 40}))
                    return command(*args)

                code, message = self.check_pr(moved, "--merge")
                self.assertEqual(code, 1)
                self.assertIn(failure, message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_existing_protected_paths_require_an_owner_comment_but_new_paths_pass(self):
        obligation = {"main-chat-approval": [PROTECTED]}
        command, calls = self.services(paths=obligation, new_files=[PROTECTED])
        self.assertEqual(self.check_pr(command)[0], 0)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        command, calls = self.services(paths=obligation)
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("APPROVAL_REQUIRED", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        command, _ = self.services(paths=obligation, comment_author="someone-else")
        self.assertEqual(self.check_pr(command, "--approval-url", APPROVAL)[0], 1)

        command, _ = self.services(paths=obligation)
        self.assertEqual(self.check_pr(command, "--approval-url", APPROVAL)[0], 0)

    def test_upstream_requires_success_of_the_latest_push_run_at_the_fetched_sha(self):
        workflow_ids = {"test.yml": 101, "typecheck.yml": 102}
        cases = [
            ("completed", "success", None, "success", 0, "UPSTREAM_SHA=" + SHA),
            ("in_progress", "", None, "success", 2, "CI_PENDING"),
            ("missing", "", None, "success", 2, "CI_PENDING"),
            ("completed", "failure", None, "success", 1, "OWNER_ACTION_REQUIRED"),
            ("completed", "success", "evals-unit", "success", 1, "OWNER_ACTION_REQUIRED"),
            ("completed", "success", None, None, 2, "CI_PENDING"),
            ("completed", "success", None, "failure", 1, "OWNER_ACTION_REQUIRED"),
        ]
        for state, conclusion, missing_job, scan, expected, message in cases:
            with self.subTest(state=state, conclusion=conclusion, missing_job=missing_job, scan=scan):
                def command(*args):
                    if args[:2] == ("git", "fetch"):
                        self.assertIn("refs/heads/loginom:refs/remotes/origin/loginom", args)
                        return ""
                    if args[:2] == ("git", "rev-parse"):
                        self.assertIn("refs/remotes/origin/loginom", args)
                        return SHA + "\n"
                    if args[:2] == ("gh", "api"):
                        self.assertIn(f"/commits/{SHA}/check-runs?", args[2])
                        self.assertIn("check_name=Secret%20scan", args[2])
                        return json.dumps([{"check_runs": [] if scan is None else [{
                            "head_sha": SHA, "name": "Secret scan", "status": "completed",
                            "conclusion": scan, "app": {"id": 15368},
                        }]}])
                    if args[:3] == ("gh", "run", "list"):
                        self.assertEqual(args[args.index("--commit") + 1], SHA)
                        self.assertEqual(args[args.index("--event") + 1], "push")
                        workflow = args[args.index("--workflow") + 1]
                        if workflow == "test.yml" and state == "missing":
                            return "[]"
                        return json.dumps([{
                            "headSha": SHA, "databaseId": workflow_ids[workflow],
                            "status": state if workflow == "test.yml" else "completed",
                            "conclusion": conclusion if workflow == "test.yml" else "success",
                        }])
                    self.assertEqual(args[:3], ("gh", "run", "view"))
                    expected_jobs = {
                        "101": (*gate.TEST_JOBS, "probe-cleanup (macos-15)", "chromium-direct (macos-15)",
                                "dashboard-template (macos-15)"),
                        "102": gate.TYPECHECK_JOBS,
                    }
                    return json.dumps({
                        "headSha": SHA, "status": "completed", "conclusion": "success",
                        "jobs": [{"name": name, "status": "completed", "conclusion": "success"}
                                 for name in expected_jobs[args[3]] if name != missing_job],
                    })

                output = StringIO()
                with (
                    patch.object(gate, "run", side_effect=command),
                    contextlib.redirect_stderr(output),
                    contextlib.redirect_stdout(output),
                ):
                    code = gate.main(["check-upstream", "--branch", "loginom"])
                self.assertEqual(code, expected)
                self.assertIn(message, output.getvalue())
