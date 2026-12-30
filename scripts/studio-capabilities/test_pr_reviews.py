import contextlib
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import json
from pathlib import Path
import unittest


SPEC = spec_from_file_location("pr_reviews", Path(__file__).with_name("pr-reviews.py"))
reviews = module_from_spec(SPEC)
SPEC.loader.exec_module(reviews)

HEAD = "a" * 40
OLD_SHA = "b" * 40
OTHER_SHA = "c" * 40
CODE_FAILED_AT = "2026-12-30T13:56:51.706100Z"
SECURITY_FAILED_AT = "2026-12-30T12:51:20.685428Z"
CODE_QUOTA = "You have reached your Codex usage limits for code reviews"
SECURITY_QUOTA = "The account paying for this security review has reached its Codex usage limits"


def make_thread(
    *,
    thread_id="PRRT_bot_1",
    is_resolved=False,
    is_outdated=False,
    path="scripts/studio-capabilities/pr-reviews.py",
    line=42,
    original_line=42,
    comment_id=1001,
    author_typename="Bot",
    author_login="chatgpt-codex-connector",
    first_body="P2 finding body",
    last_body=None,
    last_author_login=None,
    last_author_typename="User",
    last_comments=None,
    total_count=None,
    original_commit=None,
):
    author = None if author_typename is None else {"__typename": author_typename, "login": author_login}
    first = {
        "databaseId": comment_id,
        "author": author,
        "body": first_body,
        "createdAt": "2026-12-17T10:00:00Z",
    }
    if original_commit is not None:
        first["originalCommit"] = {"oid": original_commit}
    if last_body is None:
        last = first
        count = 1 if total_count is None else total_count
    else:
        last_author = None if last_author_typename is None else {
            "__typename": last_author_typename,
            "login": last_author_login or "reviewer",
        }
        last = {
            "databaseId": comment_id + 1,
            "author": last_author,
            "body": last_body,
            "createdAt": "2026-12-17T10:15:00Z",
        }
        count = 2 if total_count is None else total_count
    return {
        "id": thread_id,
        "isResolved": is_resolved,
        "isOutdated": is_outdated,
        "path": path,
        "line": line,
        "originalLine": original_line,
        "firstComments": {"totalCount": count, "nodes": [first]},
        "lastComments": {"nodes": [last] if last_comments is None else last_comments},
    }


def codex_comment(state, *, comment_id=7001, login="chatgpt-codex-connector[bot]", user_type="Bot", extra=""):
    body = f"<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {json.dumps(state)} -->\n{extra}"
    return {"id": comment_id, "user": {"login": login, "type": user_type}, "body": body}


def clean_state(head=HEAD, *, sec_sha=OLD_SHA, sec_status="completed", sec_unresolved=None):
    return {
        "code_review": {
            "commit_sha": head,
            "has_any_findings": False,
            "has_unresolved_findings": False,
            "status": "completed",
        },
        "security_review": {
            "commit_sha": sec_sha,
            "has_any_findings": None,
            "has_unresolved_findings": sec_unresolved,
            "status": sec_status,
        },
    }


def failed_review_row(label, timestamp, sha):
    return (
        f'| {label} | ❌ **Failed** <relative-time datetime="{timestamp}">{timestamp}</relative-time>'
        f'<br/>We couldn’t complete this review. | `{sha[:7]}` | Manual request |'
    )


def quota_comment(message, created_at, *, login="chatgpt-codex-connector[bot]", user_type="Bot"):
    return {"user": {"login": login, "type": user_type}, "body": message, "created_at": created_at}


class PrReviewsTest(unittest.TestCase):
    def run_cli(self, runner, *argv):
        stdout = StringIO()
        stderr = StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = reviews.main(list(argv), runner=runner)
        return code, stdout.getvalue(), stderr.getvalue()

    def make_runner(
        self,
        *,
        head=HEAD,
        state="OPEN",
        is_draft=False,
        base_ref="studio-capabilities",
        thread_pages=None,
        comment_pages=None,
        thread_node=None,
        resolve_ok=True,
        page_heads=None,
    ):
        calls = []
        pages = thread_pages if thread_pages is not None else [([], False, None)]
        issue_pages = comment_pages if comment_pages is not None else [[codex_comment(clean_state(head))]]

        def runner(*args):
            calls.append(args)
            if args[:3] == ("gh", "api", "graphql"):
                query = next(arg.removeprefix("query=") for arg in args if arg.startswith("query="))
                if "resolveReviewThread" in query:
                    thread_id = next(arg.removeprefix("threadId=") for arg in args if arg.startswith("threadId="))
                    return json.dumps({
                        "data": {"resolveReviewThread": {"thread": {"id": thread_id, "isResolved": resolve_ok}}}
                    })
                if "node(id:" in query:
                    return json.dumps({"data": {"node": thread_node}})
                if "reviewThreads(" in query:
                    after = next((arg.removeprefix("after=") for arg in args if arg.startswith("after=")), None)
                    page_idx = 0
                    if after is not None:
                        for idx, (_, _, end_cursor) in enumerate(pages):
                            if end_cursor == after:
                                page_idx = idx + 1
                                break
                    nodes, has_next, end_cursor = pages[page_idx]
                    page_head = page_heads[page_idx] if page_heads else head
                    return json.dumps({
                        "data": {
                            "repository": {
                                "pullRequest": {
                                    "state": state,
                                    "isDraft": is_draft,
                                    "headRefOid": page_head,
                                    "baseRefName": base_ref,
                                    "reviewThreads": {
                                        "pageInfo": {"hasNextPage": has_next, "endCursor": end_cursor},
                                        "nodes": nodes,
                                    },
                                }
                            }
                        }
                    })
                return json.dumps({
                    "data": {
                        "repository": {
                            "pullRequest": {
                                "state": state,
                                "isDraft": is_draft,
                                "headRefOid": head,
                                "baseRefName": base_ref,
                            }
                        }
                    }
                })
            if args[:2] == ("gh", "api") and "--method" not in args:
                self.assertIn("/issues/", args[2])
                return json.dumps(issue_pages)
            if args[:4] == ("gh", "api", "--method", "POST"):
                return json.dumps({"id": 9001})
            self.fail(f"Unexpected command: {args}")

        return runner, calls

    def test_inspect_clean_with_completed_code_review_and_older_security_review(self):
        runner, _ = self.make_runner(
            thread_pages=[([make_thread(is_resolved=True)], False, None)],
            comment_pages=[[codex_comment(clean_state(HEAD, sec_sha=OLD_SHA, sec_unresolved=None))]],
        )
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--head", HEAD, "--json")
        self.assertEqual(code, 0, err)
        payload = json.loads(out)
        self.assertEqual(payload["verdict"], "CLEAN")
        self.assertEqual(payload["open_thread_count"], 0)
        self.assertEqual(payload["codex"]["code_review"]["commit_sha"], HEAD)
        self.assertEqual(payload["codex"]["security_review"]["commit_sha"], OLD_SHA)

    def test_inspect_pending_when_codex_running_missing_or_stale(self):
        cases = (
            ("code_review running", [codex_comment({
                "code_review": {"commit_sha": HEAD, "status": "running", "has_unresolved_findings": None},
            })]),
            ("security_review running", [codex_comment(clean_state(HEAD, sec_status="running"))]),
            ("codex comment missing", []),
            ("code_review stale SHA with old unresolved findings", [codex_comment({
                "code_review": {"commit_sha": OLD_SHA, "status": "completed", "has_unresolved_findings": True},
            })]),
        )
        for label, comments in cases:
            with self.subTest(case=label):
                runner, _ = self.make_runner(comment_pages=[comments])
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
                self.assertEqual(code, 2, out + err)
                self.assertTrue(out.startswith("PENDING:"), out)

    def test_inspect_accepts_confirmed_code_quota_failure_on_head_after_thread_refresh(self):
        state = clean_state()
        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
        summary = codex_comment(state, extra=failed_review_row("📝 **Code Review**", CODE_FAILED_AT, HEAD))
        quota = quota_comment(CODE_QUOTA, "2026-12-30T13:56:52Z")
        runner, calls = self.make_runner(comment_pages=[[summary], [quota]])
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--head", HEAD, "--json")
        self.assertEqual(code, 0, out + err)
        report = json.loads(out)
        self.assertEqual(report["verdict"], "CLEAN")
        self.assertIn("confirmed quota-fail: code_review", report["reason"])
        self.assertEqual(report["codex"]["quota_failures"], ["code_review"])
        self.assertEqual(report["codex"]["code_review"], state["code_review"])
        self.assertEqual(sum("reviewThreads(" in " ".join(call) for call in calls), 2)

    def test_inspect_accepts_security_quota_failure_on_head_or_older_sha(self):
        for sec_sha in (HEAD, OLD_SHA):
            for code_failed in (False, True):
                with self.subTest(sec_sha=sec_sha, code_failed=code_failed):
                    state = clean_state(sec_sha=sec_sha, sec_status="failed", sec_unresolved=True)
                    state["security_review"]["has_any_findings"] = True
                    rows = [failed_review_row("🔒 **Security Review**", SECURITY_FAILED_AT, sec_sha)]
                    comments = [quota_comment(SECURITY_QUOTA, "2026-12-30T12:51:26Z")]
                    sections = ["security_review"]
                    if code_failed:
                        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
                        rows.insert(0, failed_review_row("📝 **Code Review**", CODE_FAILED_AT, HEAD))
                        comments.append(quota_comment(CODE_QUOTA, "2026-12-30T13:56:55Z"))
                        sections.insert(0, "code_review")
                    summary = codex_comment(state, extra="\n".join(rows))
                    runner, _ = self.make_runner(comment_pages=[[summary, *comments]])
                    code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
                    self.assertEqual(code, 0, out + err)
                    report = json.loads(out)
                    self.assertEqual(report["verdict"], "CLEAN")
                    self.assertIn(f"confirmed quota-fail: {', '.join(sections)}", report["reason"])
                    self.assertEqual(report["codex"]["quota_failures"], sections)
                    self.assertEqual(report["codex"]["security_review"], state["security_review"])
                    gate_code, gate_out, gate_err = self.run_cli(runner, "gate", "--pr", "42", "--reviewed-sha", HEAD)
                    self.assertEqual(gate_code, 0, gate_out + gate_err)

    def test_inspect_blocks_unconfirmed_code_quota_failures(self):
        state = clean_state()
        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
        row = failed_review_row("📝 **Code Review**", CODE_FAILED_AT, HEAD)
        now = "2026-12-30T13:56:55Z"
        quota = quota_comment(CODE_QUOTA, now)
        cases = (
            ("missing comment", row, []),
            ("wrong bot type", row, [quota_comment(CODE_QUOTA, now, user_type="User")]),
            ("wrong bot login", row, [quota_comment(CODE_QUOTA, now, login="some-other-app[bot]")]),
            ("wrong section", row, [quota_comment(SECURITY_QUOTA, now)]),
            ("too old", row, [quota_comment(CODE_QUOTA, "2026-12-30T13:56:46.706099Z")]),
            ("too late", row, [quota_comment(CODE_QUOTA, "2026-12-30T14:01:51.706101Z")]),
            ("missing created_at", row, [quota_comment(CODE_QUOTA, None)]),
            ("non-UTC created_at", row, [quota_comment(CODE_QUOTA, "2026-12-30T14:56:55+01:00")]),
            ("missing failure time", row.replace("<relative-time", "<time"), [quota]),
            ("invalid failure time", row.replace(CODE_FAILED_AT, "2026-12-32T13:56:51.706100Z"), [quota]),
            ("non-ISO failure time", row.replace("T13:56", " 13:56"), [quota]),
            ("wrong row status", row.replace("**Failed**", "**Completed**"), [quota]),
            ("wrong row commit", failed_review_row("📝 **Code Review**", CODE_FAILED_AT, OLD_SHA), [quota]),
            ("missing code row", failed_review_row("🔒 **Security Review**", CODE_FAILED_AT, HEAD), [quota]),
            ("superseded summary", "", [codex_comment(state, comment_id=7000, extra=row), quota]),
        )
        for label, summary_rows, comments in cases:
            with self.subTest(case=label):
                summary = codex_comment(state, extra=summary_rows)
                runner, _ = self.make_runner(comment_pages=[[*comments, summary]])
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
                self.assertEqual(code, 3, out + err)
                report = json.loads(out)
                self.assertEqual(report["verdict"], "ACTION_REQUIRED")
                self.assertEqual(report["codex"]["quota_failures"], [])

    def test_inspect_accepts_code_quota_failure_at_either_window_boundary(self):
        state = clean_state()
        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
        row = failed_review_row("📝 **Code Review**", CODE_FAILED_AT, HEAD)
        for timestamp in ("2026-12-30T13:56:46.706100Z", "2026-12-30T14:01:51.706100+00:00"):
            with self.subTest(created_at=timestamp):
                comments = [codex_comment(state, extra=row), quota_comment(CODE_QUOTA, timestamp)]
                runner, _ = self.make_runner(comment_pages=[comments])
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
                self.assertEqual(code, 0, out + err)
                self.assertIn("confirmed quota-fail: code_review", out)

    def test_inspect_requires_matching_summary_commit_for_quota_failure(self):
        for section_name, label, sha, failed_at, message in (
            ("code_review", "📝 **Code Review**", HEAD, CODE_FAILED_AT, CODE_QUOTA),
            ("security_review", "🔒 **Security Review**", OLD_SHA, SECURITY_FAILED_AT, SECURITY_QUOTA),
        ):
            state = clean_state()
            state[section_name].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
            row = failed_review_row(label, failed_at, sha)
            quota = quota_comment(message, failed_at)
            for commit in ("", "—", "-", f"`{OTHER_SHA[:7]}`"):
                with self.subTest(section=section_name, commit=commit):
                    summary = codex_comment(state, extra=row.replace(f"`{sha[:7]}`", commit))
                    runner, _ = self.make_runner(comment_pages=[[summary, quota]])
                    code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
                    self.assertEqual(code, 3, out + err)
                    report = json.loads(out)
                    self.assertEqual(report["verdict"], "ACTION_REQUIRED")
                    self.assertEqual(report["codex"]["quota_failures"], [])

    def test_inspect_requires_quota_message_for_each_failed_section(self):
        state = clean_state(sec_status="failed", sec_unresolved=True)
        row = failed_review_row("🔒 **Security Review**", SECURITY_FAILED_AT, OLD_SHA)
        comments = [codex_comment(state, extra=row), quota_comment(CODE_QUOTA, "2026-12-30T12:51:26Z")]
        runner, _ = self.make_runner(comment_pages=[comments])
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
        self.assertEqual(code, 3, out + err)
        self.assertIn("security_review reports unresolved findings", out)

    def test_inspect_keeps_findings_and_pending_statuses_with_quota_comments(self):
        for section_name, label, sha, failed_at, message, created_at in (
            ("code_review", "📝 **Code Review**", HEAD, CODE_FAILED_AT, CODE_QUOTA, "2026-12-30T13:56:55Z"),
            ("security_review", "🔒 **Security Review**", OLD_SHA, SECURITY_FAILED_AT, SECURITY_QUOTA,
             "2026-12-30T12:51:26Z"),
        ):
            for status, expected_code in (("completed", 3), ("pending", 2), ("running", 2), ("queued", 2)):
                with self.subTest(section=section_name, status=status):
                    state = clean_state()
                    state[section_name].update(status=status, has_any_findings=True, has_unresolved_findings=True)
                    row = failed_review_row(label, failed_at, sha)
                    comments = [codex_comment(state, extra=row), quota_comment(message, created_at)]
                    runner, _ = self.make_runner(comment_pages=[comments])
                    code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
                    self.assertEqual(code, expected_code, out + err)
                    self.assertEqual(json.loads(out)["codex"]["quota_failures"], [])

    def test_inspect_keeps_old_code_quota_failure_pending(self):
        state = clean_state(OLD_SHA)
        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
        row = failed_review_row("📝 **Code Review**", CODE_FAILED_AT, OLD_SHA)
        comments = [codex_comment(state, extra=row), quota_comment(CODE_QUOTA, "2026-12-30T13:56:55Z")]
        runner, _ = self.make_runner(comment_pages=[comments])
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
        self.assertEqual(code, 2, out + err)
        report = json.loads(out)
        self.assertEqual(report["verdict"], "PENDING")
        self.assertIn("expected HEAD", report["reason"])
        self.assertEqual(report["codex"]["quota_failures"], ["code_review"])

    def test_inspect_blocks_open_threads_before_or_after_confirming_quota(self):
        state = clean_state()
        state["code_review"].update(status="failed", has_any_findings=True, has_unresolved_findings=True)
        row = failed_review_row("📝 **Code Review**", CODE_FAILED_AT, HEAD)
        comments = [codex_comment(state, extra=row), quota_comment(CODE_QUOTA, "2026-12-30T13:56:55Z")]
        thread = make_thread()
        initially_open, _ = self.make_runner(thread_pages=[([thread], False, None)], comment_pages=[comments])
        opened_during_inspection = self.make_thread_refresh_runner([thread], comments=comments)
        state = clean_state(sec_status="failed", sec_unresolved=True)
        row = failed_review_row("🔒 **Security Review**", SECURITY_FAILED_AT, OLD_SHA)
        comments = [codex_comment(state, extra=row), quota_comment(SECURITY_QUOTA, "2026-12-30T12:51:26Z")]
        opened_during_security_review = self.make_thread_refresh_runner([thread], comments=comments)
        for label, runner, section in (
            ("initially open", initially_open, "code_review"),
            ("opened during code quota check", opened_during_inspection, "code_review"),
            ("opened during security quota check", opened_during_security_review, "security_review"),
        ):
            with self.subTest(case=label):
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
                self.assertEqual(code, 3, out + err)
                report = json.loads(out)
                self.assertEqual(report["verdict"], "ACTION_REQUIRED")
                self.assertEqual(report["open_thread_count"], 1)
                self.assertEqual(report["codex"]["quota_failures"], [section])

    def test_inspect_ignores_spoofed_codex_state_from_other_users(self):
        spoofed = [
            codex_comment(clean_state(HEAD), login="someone", user_type="User"),
            codex_comment(clean_state(HEAD), login="coderabbitai[bot]", user_type="Bot"),
            codex_comment(clean_state(HEAD), login="chatgpt-codex-connector[bot]", user_type="User"),
            {
                "id": 7002,
                "user": {"login": "chatgpt-codex-connector[bot]", "type": "Bot"},
                "body": "<!-- codex-review-state:v10 " + json.dumps(clean_state(HEAD)) + " -->\n"
                        "<!-- codex-review-state:v1 {not-json} -->",
            },
        ]
        runner, _ = self.make_runner(comment_pages=[spoofed])
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
        self.assertEqual(code, 2, err)
        payload = json.loads(out)
        self.assertFalse(payload["codex"]["found"])
        self.assertEqual(payload["verdict"], "PENDING")

    def test_inspect_paginates_review_threads_and_classifies_bot_vs_human(self):
        bot_thread = make_thread(
            thread_id="PRRT_bot_1",
            comment_id=101,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            line=None,
            original_line=311,
            is_outdated=True,
            first_body="  P2   finding\nwith   newlines  ",
            last_body="Fixed in abc1234",
            last_author_login="owner",
        )
        human_thread = make_thread(
            thread_id="PRRT_human_2",
            comment_id=202,
            author_typename="User",
            author_login="owner",
            path="docs/note.md",
            line=None,
            original_line=None,
            first_body="Please clarify this line",
        )
        resolved_thread = make_thread(thread_id="PRRT_done_3", is_resolved=True)
        runner, calls = self.make_runner(
            thread_pages=[
                ([bot_thread, resolved_thread], True, "cursor-1"),
                ([human_thread], False, "cursor-2"),
            ],
        )
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
        self.assertEqual(code, 3, err)
        payload = json.loads(out)
        self.assertEqual(payload["verdict"], "ACTION_REQUIRED")
        self.assertEqual(payload["open_thread_count"], 2)
        first, second = payload["open_threads"]
        self.assertEqual(first["thread_id"], "PRRT_bot_1")
        self.assertEqual(first["comment_id"], 101)
        self.assertTrue(first["author_is_bot"])
        self.assertEqual(first["author_login"], "chatgpt-codex-connector")
        self.assertTrue(first["is_outdated"])
        self.assertEqual(first["first_body"], "P2 finding with newlines")
        self.assertEqual(first["last_body"], "Fixed in abc1234")
        self.assertEqual(second["thread_id"], "PRRT_human_2")
        self.assertFalse(second["author_is_bot"])
        self.assertEqual(second["author_login"], "owner")
        thread_queries = [
            call for call in calls
            if call[:3] == ("gh", "api", "graphql") and any("reviewThreads(" in arg for arg in call)
        ]
        self.assertEqual(len(thread_queries), 2)
        self.assertIn("after=cursor-1", thread_queries[1])

        runner_text, _ = self.make_runner(
            thread_pages=[([bot_thread], True, "cursor-1"), ([human_thread], False, "cursor-2")],
        )
        code_text, text_out, _ = self.run_cli(runner_text, "inspect", "--pr", "42")
        self.assertEqual(code_text, 3)
        self.assertIn("[BOT] thread=PRRT_bot_1 comment=101", text_out)
        self.assertIn("last (owner): Fixed in abc1234", text_out)
        self.assertIn("[HUMAN] thread=PRRT_human_2 comment=202 docs/note.md:?", text_out)

    def test_inspect_blocks_on_unresolved_findings_flags_and_unexpected_status(self):
        cases = (
            ("code_review unresolved findings", {
                "code_review": {"commit_sha": HEAD, "status": "completed", "has_unresolved_findings": True},
            }),
            ("security_review unresolved findings on older SHA", clean_state(HEAD, sec_sha=OLD_SHA, sec_unresolved=True)),
            ("code_review failed status on HEAD", {
                "code_review": {"commit_sha": HEAD, "status": "failed", "has_unresolved_findings": False},
            }),
        )
        for label, state in cases:
            with self.subTest(case=label):
                runner, _ = self.make_runner(comment_pages=[[codex_comment(state)]])
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
                self.assertEqual(code, 3, out + err)
                self.assertTrue(out.startswith("ACTION_REQUIRED:"), out)

    def test_inspect_allow_bot_review_skip_still_blocks_open_threads(self):
        runner_clean, _ = self.make_runner(comment_pages=[[]])
        code, out, err = self.run_cli(runner_clean, "inspect", "--pr", "42", "--allow-bot-review-skip")
        self.assertEqual(code, 0, out + err)
        self.assertTrue(out.startswith("CLEAN:"), out)

        runner_open, _ = self.make_runner(
            thread_pages=[([make_thread(author_typename="User", author_login="owner")], False, None)],
            comment_pages=[[]],
        )
        code, out, err = self.run_cli(runner_open, "inspect", "--pr", "42", "--allow-bot-review-skip")
        self.assertEqual(code, 3, out + err)
        self.assertTrue(out.startswith("ACTION_REQUIRED:"), out)

    def test_inspect_head_mismatch_and_mid_pagination_shift_fail_with_code_1(self):
        runner, calls = self.make_runner(head=OTHER_SHA)
        code, _, err = self.run_cli(runner, "inspect", "--pr", "42", "--head", HEAD)
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", err)
        self.assertEqual(len(calls), 1)

        runner_shift, _ = self.make_runner(
            thread_pages=[([], True, "c1"), ([], False, "c2")],
            page_heads=[HEAD, OTHER_SHA],
        )
        code, _, err = self.run_cli(runner_shift, "inspect", "--pr", "42")
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", err)

        runner_loop, _ = self.make_runner(
            thread_pages=[([], True, "same"), ([], True, "same")],
        )
        code, _, err = self.run_cli(runner_loop, "inspect", "--pr", "42")
        self.assertEqual(code, 1)
        self.assertIn("pagination stalled", err)

    def test_is_bot_author_distinguishes_graphql_and_rest(self):
        self.assertTrue(reviews.is_bot_author({"__typename": "Bot", "login": "chatgpt-codex-connector"}))
        self.assertFalse(reviews.is_bot_author({"__typename": "User", "login": "fake[bot]"}))
        self.assertFalse(reviews.is_bot_author(None))
        self.assertTrue(reviews.is_bot_author({"type": "Bot", "login": "chatgpt-codex-connector[bot]"}))
        self.assertTrue(reviews.is_bot_author({"login": "dependabot[bot]"}))
        self.assertFalse(reviews.is_bot_author({"type": "User", "login": "owner"}))

    def test_reply_without_resolve_posts_rest_reply_only(self):
        runner, calls = self.make_runner()
        code, out, err = self.run_cli(
            runner, "reply", "--pr", "42", "--comment-id", "555", "--body", "Fixed in abc1234",
        )
        self.assertEqual(code, 0, err)
        self.assertIn("resolved=false", out)
        self.assertEqual(len(calls), 1)
        self.assertEqual(
            calls[0],
            ("gh", "api", "--method", "POST", "repos/{owner}/{repo}/pulls/42/comments/555/replies", "-f", "body=Fixed in abc1234"),
        )

    def test_reply_resolve_succeeds_for_bot_thread_and_skips_mutation_if_already_resolved(self):
        for already_resolved, expected_calls in ((False, 3), (True, 2)):
            with self.subTest(already_resolved=already_resolved):
                node = {
                    "__typename": "PullRequestReviewThread",
                    "id": "PRRT_bot_1",
                    "isResolved": already_resolved,
                    "pullRequest": {"number": 42},
                    "repository": {"nameWithOwner": reviews.REPO},
                    "comments": {"nodes": [{"databaseId": 555, "author": {"__typename": "Bot", "login": "chatgpt-codex-connector"}}]},
                }
                runner, calls = self.make_runner(thread_node=node)
                code, out, err = self.run_cli(
                    runner,
                    "reply", "--pr", "42", "--comment-id", "555", "--body", "Fixed in abc1234",
                    "--resolve", "--thread-id", "PRRT_bot_1",
                )
                self.assertEqual(code, 0, err)
                self.assertIn("resolved=true", out)
                self.assertEqual(len(calls), expected_calls)

    def test_reply_resolve_refuses_human_or_unknown_threads_before_posting(self):
        cases = (
            ("human User", {"__typename": "User", "login": "owner"}),
            ("User mimicking [bot]", {"__typename": "User", "login": "spoof[bot]"}),
            ("deleted ghost author", None),
        )
        for label, author in cases:
            with self.subTest(case=label):
                node = {
                    "__typename": "PullRequestReviewThread",
                    "id": "PRRT_human_1",
                    "isResolved": False,
                    "pullRequest": {"number": 42},
                    "repository": {"nameWithOwner": reviews.REPO},
                    "comments": {"nodes": [{"databaseId": 777, "author": author}]},
                }
                runner, calls = self.make_runner(thread_node=node)
                code, _, err = self.run_cli(
                    runner,
                    "reply", "--pr", "42", "--comment-id", "777", "--body", "Fixed in abc1234",
                    "--resolve", "--thread-id", "PRRT_human_1",
                )
                self.assertEqual(code, 1)
                self.assertIn("RESOLVE_FORBIDDEN", err)
                self.assertEqual(len(calls), 1)

    def test_reply_resolve_validates_pr_repo_comment_and_flags(self):
        wrong_pr = {
            "__typename": "PullRequestReviewThread",
            "id": "PRRT_bot_1",
            "isResolved": False,
            "pullRequest": {"number": 99},
            "repository": {"nameWithOwner": reviews.REPO},
            "comments": {"nodes": [{"databaseId": 555, "author": {"__typename": "Bot", "login": "bot"}}]},
        }
        runner, calls = self.make_runner(thread_node=wrong_pr)
        code, _, err = self.run_cli(
            runner, "reply", "--pr", "42", "--comment-id", "555", "--body", "hi", "--resolve", "--thread-id", "PRRT_bot_1",
        )
        self.assertEqual(code, 1)
        self.assertIn("does not belong", err)
        self.assertEqual(len(calls), 1)

        wrong_comment = {**wrong_pr, "pullRequest": {"number": 42}}
        runner, calls = self.make_runner(thread_node=wrong_comment)
        code, _, err = self.run_cli(
            runner, "reply", "--pr", "42", "--comment-id", "556", "--body", "hi", "--resolve", "--thread-id", "PRRT_bot_1",
        )
        self.assertEqual(code, 1)
        self.assertIn("does not match root comment", err)
        self.assertEqual(len(calls), 1)

        runner, calls = self.make_runner()
        code, _, err = self.run_cli(runner, "reply", "--pr", "42", "--comment-id", "555", "--body", "hi", "--resolve")
        self.assertEqual(code, 1)
        self.assertIn("--resolve requires --thread-id", err)
        self.assertEqual(calls, [])

        code, _, err = self.run_cli(
            runner, "reply", "--pr", "42", "--comment-id", "555", "--body", "hi", "--thread-id", "PRRT_1",
        )
        self.assertEqual(code, 1)
        self.assertIn("--thread-id requires --resolve", err)

    def test_trigger_codex_posts_only_when_missing_or_stale_and_supports_security(self):
        cases = (
            ("missing state triggers code review", [], (), True, "@codex review"),
            ("stale code review triggers", [codex_comment(clean_state(OLD_SHA))], (), True, "@codex review"),
            ("completed on HEAD skips", [codex_comment(clean_state(HEAD))], (), False, None),
            ("running on HEAD skips", [codex_comment({
                "code_review": {"commit_sha": HEAD, "status": "running"},
            })], (), False, None),
            ("running on old SHA triggers", [codex_comment({
                "code_review": {"commit_sha": OLD_SHA, "status": "running"},
            })], (), True, "@codex review"),
            ("running without SHA triggers", [codex_comment({
                "code_review": {"status": "running"},
            })], (), True, "@codex review"),
            ("security stale triggers security review", [codex_comment(clean_state(HEAD, sec_sha=OLD_SHA))], ("--security",), True, "@codex security review"),
            ("security completed on HEAD skips", [codex_comment(clean_state(HEAD, sec_sha=HEAD))], ("--security",), False, None),
            ("security running on HEAD skips", [codex_comment(clean_state(HEAD, sec_sha=HEAD, sec_status="running"))], ("--security",), False, None),
            ("security running on old SHA triggers", [codex_comment(clean_state(HEAD, sec_sha=OLD_SHA, sec_status="running"))], ("--security",), True, "@codex security review"),
        )
        for label, comments, extra_args, should_post, expected_body in cases:
            with self.subTest(case=label):
                runner, calls = self.make_runner(comment_pages=[comments])
                code, out, err = self.run_cli(runner, "trigger-codex", "--pr", "42", *extra_args)
                self.assertEqual(code, 0, out + err)
                posts = [call for call in calls if "--method" in call]
                if should_post:
                    self.assertEqual(len(posts), 1)
                    body_arg = next(arg.removeprefix("body=") for arg in posts[0] if arg.startswith("body="))
                    self.assertTrue(body_arg.startswith(expected_body + "\n"), body_arg)
                    self.assertIn(HEAD, body_arg)
                    self.assertTrue(out.startswith("TRIGGERED:"), out)
                else:
                    self.assertEqual(posts, [])
                    self.assertTrue(out.startswith("SKIPPED:"), out)

        runner_closed, calls = self.make_runner(state="MERGED")
        code, _, err = self.run_cli(runner_closed, "trigger-codex", "--pr", "42")
        self.assertEqual(code, 1)
        self.assertIn("must be OPEN", err)
        self.assertFalse(any("--method" in call for call in calls))

    def test_gate_exit_codes_and_arg_error_mapping(self):
        runner_ok, _ = self.make_runner()
        code, out, err = self.run_cli(runner_ok, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code, 0, err)
        self.assertIn(f"REVIEWS_OK: PR #42 at {HEAD}", out)

        runner_pending, _ = self.make_runner(comment_pages=[[codex_comment(clean_state(OLD_SHA))]])
        code, _, err = self.run_cli(runner_pending, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code, 2)
        self.assertIn("BOT_REVIEW_PENDING", err)

        code, out, err = self.run_cli(
            runner_pending, "gate", "--pr", "42", "--reviewed-sha", HEAD, "--allow-bot-review-skip",
        )
        self.assertEqual(code, 0, err)
        self.assertIn("REVIEWS_OK", out)

        runner_open, _ = self.make_runner(
            thread_pages=[([make_thread(author_typename="User", author_login="owner")], False, None)],
        )
        code, _, err = self.run_cli(
            runner_open, "gate", "--pr", "42", "--reviewed-sha", HEAD, "--allow-bot-review-skip",
        )
        self.assertEqual(code, 1)
        self.assertIn("REVIEW_THREADS_OPEN", err)

        runner_head, _ = self.make_runner(head=OTHER_SHA)
        code, _, err = self.run_cli(runner_head, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", err)

        code, _, _ = self.run_cli(runner_ok, "gate", "--pr", "42")
        self.assertEqual(code, 1)

    def test_inspect_picks_latest_codex_state_across_pages_and_stops_at_comment_boundary(self):
        broken_then_other = {
            "id": 7010,
            "user": {"login": "chatgpt-codex-connector[bot]", "type": "Bot"},
            "body": "<!-- codex-review-state:v1 {\"broken\": -->\n<!-- other {\"code_review\": {}} -->",
        }
        runner, _ = self.make_runner(
            comment_pages=[
                [codex_comment(clean_state(OLD_SHA), comment_id=7001), broken_then_other],
                [codex_comment(clean_state(HEAD), comment_id=7020)],
            ],
        )
        code, out, err = self.run_cli(runner, "inspect", "--pr", "42", "--json")
        self.assertEqual(code, 0, err)
        payload = json.loads(out)
        self.assertEqual(payload["verdict"], "CLEAN")
        self.assertEqual(payload["codex"]["comment_id"], 7020)

    def test_graphql_errors_fail_cleanly_with_exit_1(self):
        def failing_runner(*args):
            return json.dumps({"errors": [{"message": "API rate limit exceeded"}]})

        code, _, err = self.run_cli(failing_runner, "inspect", "--pr", "42")
        self.assertEqual(code, 1)
        self.assertIn("API rate limit exceeded", err)

    def test_trigger_codex_deduplicates_before_bot_updates_state(self):
        posted_comments = []

        def stateful_runner(*args):
            if args[:3] == ("gh", "api", "graphql"):
                return json.dumps({
                    "data": {
                        "repository": {
                            "pullRequest": {
                                "state": "OPEN",
                                "isDraft": False,
                                "headRefOid": HEAD,
                                "baseRefName": "studio-capabilities",
                            }
                        }
                    }
                })
            if args[:2] == ("gh", "api") and "--method" not in args:
                return json.dumps([[codex_comment(clean_state(OLD_SHA)), *posted_comments]])
            if args[:4] == ("gh", "api", "--method", "POST"):
                body = next(arg.removeprefix("body=") for arg in args if arg.startswith("body="))
                comment = {"id": 9100 + len(posted_comments), "user": {"login": "owner", "type": "User"}, "body": body}
                posted_comments.append(comment)
                return json.dumps(comment)
            self.fail(f"Unexpected command: {args}")

        code1, out1, err1 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42")
        self.assertEqual(code1, 0, out1 + err1)
        self.assertTrue(out1.startswith("TRIGGERED:"), out1)
        self.assertEqual(len(posted_comments), 1)
        self.assertIn("@codex review", posted_comments[0]["body"])

        code2, out2, err2 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42")
        self.assertEqual(code2, 0, out2 + err2)
        self.assertTrue(out2.startswith("SKIPPED:"), out2)
        self.assertEqual(len(posted_comments), 1)

        # Security review has its own trigger marker and is not blocked by code_review request.
        code3, out3, err3 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42", "--security")
        self.assertEqual(code3, 0, out3 + err3)
        self.assertTrue(out3.startswith("TRIGGERED:"), out3)
        self.assertEqual(len(posted_comments), 2)
        self.assertIn("@codex security review", posted_comments[1]["body"])

        code4, out4, err4 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42", "--security")
        self.assertEqual(code4, 0, out4 + err4)
        self.assertTrue(out4.startswith("SKIPPED:"), out4)
        self.assertEqual(len(posted_comments), 2)

    def test_trigger_codex_deduplicates_when_stale_summary_stuck_running(self):
        posted_comments = []
        stuck_state = clean_state(OLD_SHA, sec_sha=OLD_SHA, sec_status="running")
        stuck_state["code_review"]["status"] = "running"

        def stateful_runner(*args):
            if args[:3] == ("gh", "api", "graphql"):
                return json.dumps({
                    "data": {
                        "repository": {
                            "pullRequest": {
                                "state": "OPEN",
                                "isDraft": False,
                                "headRefOid": HEAD,
                                "baseRefName": "studio-capabilities",
                            }
                        }
                    }
                })
            if args[:2] == ("gh", "api") and "--method" not in args:
                return json.dumps([[codex_comment(stuck_state), *posted_comments]])
            if args[:4] == ("gh", "api", "--method", "POST"):
                body = next(arg.removeprefix("body=") for arg in args if arg.startswith("body="))
                comment = {"id": 9200 + len(posted_comments), "user": {"login": "owner", "type": "User"}, "body": body}
                posted_comments.append(comment)
                return json.dumps(comment)
            self.fail(f"Unexpected command: {args}")

        code1, out1, err1 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42")
        self.assertEqual(code1, 0, out1 + err1)
        self.assertTrue(out1.startswith("TRIGGERED:"), out1)
        self.assertEqual(len(posted_comments), 1)
        self.assertIn("@codex review", posted_comments[0]["body"])

        code2, out2, err2 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42")
        self.assertEqual(code2, 0, out2 + err2)
        self.assertTrue(out2.startswith("SKIPPED:"), out2)
        self.assertIn("already requested for HEAD", out2)
        self.assertEqual(len(posted_comments), 1)

        code3, out3, err3 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42", "--security")
        self.assertEqual(code3, 0, out3 + err3)
        self.assertTrue(out3.startswith("TRIGGERED:"), out3)
        self.assertEqual(len(posted_comments), 2)
        self.assertIn("@codex security review", posted_comments[1]["body"])

        code4, out4, err4 = self.run_cli(stateful_runner, "trigger-codex", "--pr", "42", "--security")
        self.assertEqual(code4, 0, out4 + err4)
        self.assertTrue(out4.startswith("SKIPPED:"), out4)
        self.assertIn("already requested for HEAD", out4)
        self.assertEqual(len(posted_comments), 2)

    def test_inspect_and_gate_recheck_head_after_fetching_codex_state(self):
        fetched_comments = False

        def moving_head_runner(*args):
            nonlocal fetched_comments
            if args[:3] == ("gh", "api", "graphql"):
                query = next(arg.removeprefix("query=") for arg in args if arg.startswith("query="))
                current_head = OTHER_SHA if fetched_comments else HEAD
                pr_payload = {
                    "state": "OPEN",
                    "isDraft": False,
                    "headRefOid": current_head,
                    "baseRefName": "studio-capabilities",
                }
                if "reviewThreads(" in query:
                    pr_payload["reviewThreads"] = {
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                        "nodes": [],
                    }
                return json.dumps({"data": {"repository": {"pullRequest": pr_payload}}})
            if args[:2] == ("gh", "api"):
                fetched_comments = True
                return json.dumps([[codex_comment(clean_state(HEAD))]])
            self.fail(f"Unexpected command: {args}")

        code, _, err = self.run_cli(moving_head_runner, "inspect", "--pr", "42", "--head", HEAD)
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", err)

        fetched_comments = False
        code, _, err = self.run_cli(moving_head_runner, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code, 1)
        self.assertIn("HEAD_CHANGED", err)

    def make_thread_refresh_runner(self, fresh_threads, *, thread_head=HEAD, comments=None):
        state = clean_state()
        state["code_review"].update(has_any_findings=True, has_unresolved_findings=True)
        resolved = make_thread(is_resolved=True, original_commit=HEAD, last_body="Verified false positive")
        before, calls = self.make_runner(
            thread_pages=[([resolved], False, None)],
            comment_pages=[comments if comments is not None else [codex_comment(state)]],
        )
        after, _ = self.make_runner(page_heads=[thread_head], thread_pages=[(fresh_threads, False, None)])

        def runner(*args):
            if any("/issues/" in call[2] for call in calls):
                return after(*args)
            return before(*args)

        return runner

    def test_open_thread_after_codex_state_blocks_inspect_and_gate(self):
        resolved = make_thread(is_resolved=True, original_commit=HEAD, last_body="Verified false positive")
        reopened = {**resolved, "isResolved": False}
        new = make_thread(thread_id="PRRT_new", comment_id=2001, original_commit=HEAD)
        for threads in ([reopened], [resolved, new]):
            with self.subTest(thread_id=threads[-1]["id"]):
                runner = self.make_thread_refresh_runner(threads)
                report, code = reviews.inspect_pr(42, expected_head=HEAD, runner=runner)
                self.assertEqual(report["verdict"], "ACTION_REQUIRED")
                self.assertEqual(code, 3)
                self.assertEqual(report["reason"], "1 open review thread(s)")
                self.assertEqual(report["open_thread_count"], 1)
                self.assertEqual(report["open_threads"][0]["thread_id"], threads[-1]["id"])

                with self.assertRaisesRegex(reviews.ReviewBlocked, "REVIEW_THREADS_OPEN"):
                    reviews.verify_pr_reviews(42, HEAD, runner=self.make_thread_refresh_runner(threads))

    def test_inspect_rejects_head_change_during_thread_refresh(self):
        runner = self.make_thread_refresh_runner([], thread_head=OTHER_SHA)
        with self.assertRaisesRegex(reviews.ReviewBlocked, "HEAD_CHANGED"):
            reviews.inspect_pr(42, expected_head=HEAD, runner=runner)

    def test_inspect_rejects_failed_security_review_without_quota_on_any_commit(self):
        for status in ("failed", "error", "cancelled", "timed_out"):
            with self.subTest(head_status=status):
                runner, _ = self.make_runner(
                    comment_pages=[[codex_comment(clean_state(HEAD, sec_sha=HEAD, sec_status=status, sec_unresolved=None))]],
                )
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
                self.assertEqual(code, 3, out + err)
                self.assertTrue(out.startswith("ACTION_REQUIRED:"), out)

                code_gate, _, err_gate = self.run_cli(runner, "gate", "--pr", "42", "--reviewed-sha", HEAD)
                self.assertEqual(code_gate, 1)
                self.assertIn("security_review", err_gate)

                code_skip, out_skip, err_skip = self.run_cli(
                    runner, "gate", "--pr", "42", "--reviewed-sha", HEAD, "--allow-bot-review-skip",
                )
                self.assertEqual(code_skip, 0, out_skip + err_skip)

        for status, expected_code in (("failed", 3), ("error", 0)):
            with self.subTest(old_status=status):
                runner, _ = self.make_runner(
                    comment_pages=[[codex_comment(clean_state(sec_sha=OLD_SHA, sec_status=status))]],
                )
                code, out, err = self.run_cli(runner, "inspect", "--pr", "42")
                self.assertEqual(code, expected_code, out + err)

    def test_inspect_and_gate_ignore_stale_codex_unresolved_flag_when_threads_resolved(self):
        # Positive 1: DISMISS + reasoned non-bot reply + resolve on HEAD clears stale has_unresolved_findings=True.
        resolved_codex_head = make_thread(
            thread_id="PRRT_codex_head",
            is_resolved=True,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            original_commit=HEAD,
            last_body="DISMISS: false positive; fallback is guarded.",
            last_author_login="owner",
        )
        state_head_unresolved = {
            "code_review": {
                "commit_sha": HEAD,
                "status": "completed",
                "has_any_findings": True,
                "has_unresolved_findings": True,
            },
            "security_review": {
                "commit_sha": OLD_SHA,
                "status": "completed",
                "has_any_findings": None,
                "has_unresolved_findings": None,
            },
        }
        runner_dismissed, _ = self.make_runner(
            thread_pages=[([resolved_codex_head], False, None)],
            comment_pages=[[codex_comment(state_head_unresolved)]],
        )
        code, out, err = self.run_cli(runner_dismissed, "inspect", "--pr", "42", "--head", HEAD, "--json")
        self.assertEqual(code, 0, out + err)
        payload = json.loads(out)
        self.assertEqual(payload["verdict"], "CLEAN")
        self.assertEqual(payload["open_thread_count"], 0)
        self.assertIn("resolved Codex review thread(s)", payload["reason"])
        code_gate, out_gate, err_gate = self.run_cli(runner_dismissed, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code_gate, 0, out_gate + err_gate)
        self.assertIn("REVIEWS_OK", out_gate)

        # Positive 2: older resolved Codex thread with reasoned reply clears stale flag when has_any_findings is False.
        resolved_codex_old = make_thread(
            thread_id="PRRT_codex_old",
            is_resolved=True,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            original_commit=OLD_SHA,
            last_body="Fixed in aaaaaaaa and covered by unit test.",
            last_author_login="owner",
        )
        state_no_findings = {
            "code_review": {
                "commit_sha": HEAD,
                "status": "completed",
                "has_any_findings": False,
                "has_unresolved_findings": True,
            },
        }
        runner_no_findings, _ = self.make_runner(
            thread_pages=[([resolved_codex_old], False, None)],
            comment_pages=[[codex_comment(state_no_findings)]],
        )
        code_nf, out_nf, err_nf = self.run_cli(runner_no_findings, "inspect", "--pr", "42")
        self.assertEqual(code_nf, 0, out_nf + err_nf)
        self.assertTrue(out_nf.startswith("CLEAN:"), out_nf)

        # Positive 3: reasoned non-bot reply followed by a later bot comment still counts as replied.
        first_bot = {
            "databaseId": 1001,
            "author": {"__typename": "Bot", "login": "chatgpt-codex-connector"},
            "body": "P2 finding body",
            "createdAt": "2026-12-17T10:00:00Z",
            "originalCommit": {"oid": HEAD},
        }
        user_reply = {
            "databaseId": 1002,
            "author": {"__typename": "User", "login": "owner"},
            "body": "DISMISS: verified false positive.",
            "createdAt": "2026-12-17T10:15:00Z",
        }
        bot_followup = {
            "databaseId": 1003,
            "author": {"__typename": "Bot", "login": "chatgpt-codex-connector"},
            "body": "Thanks for clarifying.",
            "createdAt": "2026-12-17T10:20:00Z",
        }
        resolved_with_bot_followup = make_thread(
            thread_id="PRRT_codex_followup",
            is_resolved=True,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            original_commit=HEAD,
            total_count=3,
            last_comments=[first_bot, user_reply, bot_followup],
        )
        runner_followup, _ = self.make_runner(
            thread_pages=[([resolved_with_bot_followup], False, None)],
            comment_pages=[[codex_comment(state_head_unresolved)]],
        )
        code_fu, out_fu, err_fu = self.run_cli(runner_followup, "inspect", "--pr", "42", "--head", HEAD)
        self.assertEqual(code_fu, 0, out_fu + err_fu)
        self.assertTrue(out_fu.startswith("CLEAN:"), out_fu)
        code_fu_gate, out_fu_gate, err_fu_gate = self.run_cli(runner_followup, "gate", "--pr", "42", "--reviewed-sha", HEAD)
        self.assertEqual(code_fu_gate, 0, out_fu_gate + err_fu_gate)
        self.assertIn("REVIEWS_OK", out_fu_gate)

        # Open thread formatting must still report the newest comment when lastComments.nodes has multiple items.
        open_multi = make_thread(
            thread_id="PRRT_open_multi",
            is_resolved=False,
            total_count=3,
            last_comments=[first_bot, user_reply, bot_followup],
        )
        built_open = reviews.build_open_thread(open_multi)
        self.assertEqual(built_open["last_body"], "Thanks for clarifying.")
        self.assertEqual(built_open["last_author_login"], "chatgpt-codex-connector")

        # Negative fail-closed cases must still return ACTION_REQUIRED (3) on inspect and 1 on gate.
        negative_cases = (
            ("no resolved codex threads", [], state_head_unresolved),
            ("resolved human mimicking codex login", [make_thread(
                thread_id="PRRT_human_spoof",
                is_resolved=True,
                author_typename="User",
                author_login="chatgpt-codex-connector",
                original_commit=HEAD,
                last_body="DISMISS: test",
            )], state_head_unresolved),
            ("resolved non-codex bot", [make_thread(
                thread_id="PRRT_other_bot",
                is_resolved=True,
                author_typename="Bot",
                author_login="coderabbitai",
                original_commit=HEAD,
                last_body="DISMISS: test",
            )], state_head_unresolved),
            ("resolved codex thread on HEAD without any reply", [make_thread(
                thread_id="PRRT_codex_head_unreplied",
                is_resolved=True,
                original_commit=HEAD,
            )], state_head_unresolved),
            ("resolved codex thread on HEAD with whitespace-only reply", [make_thread(
                thread_id="PRRT_codex_head_blank",
                is_resolved=True,
                original_commit=HEAD,
                last_body="   \n\t  ",
            )], state_head_unresolved),
            ("resolved codex thread on HEAD with bot-only reply", [make_thread(
                thread_id="PRRT_codex_head_bot_reply",
                is_resolved=True,
                original_commit=HEAD,
                last_body="auto ack",
                last_author_typename="Bot",
                last_author_login="coderabbitai",
            )], state_head_unresolved),
            ("resolved codex thread on HEAD with missing reply author", [make_thread(
                thread_id="PRRT_codex_head_ghost",
                is_resolved=True,
                original_commit=HEAD,
                last_body="DISMISS: ghost",
                last_author_typename=None,
            )], state_head_unresolved),
            ("two resolved codex threads on HEAD where one lacks a reply", [
                resolved_codex_head,
                make_thread(thread_id="PRRT_codex_head_2", is_resolved=True, original_commit=HEAD),
            ], state_head_unresolved),
            ("resolved codex thread on old SHA without reply when has_any_findings=False", [make_thread(
                thread_id="PRRT_codex_old_unreplied",
                is_resolved=True,
                original_commit=OLD_SHA,
            )], state_no_findings),
            ("resolved codex thread on HEAD with reply plus old unreplied codex thread", [
                resolved_codex_head,
                make_thread(thread_id="PRRT_codex_old_unreplied", is_resolved=True, original_commit=OLD_SHA),
            ], state_head_unresolved),
            ("resolved codex thread only on old SHA with has_any_findings=True", [resolved_codex_old], state_head_unresolved),
            ("one resolved and one open codex thread", [
                resolved_codex_head,
                make_thread(thread_id="PRRT_codex_open", is_resolved=False, original_commit=HEAD),
            ], state_head_unresolved),
            ("security_review unresolved still blocks", [resolved_codex_head], {
                **state_head_unresolved,
                "security_review": {
                    "commit_sha": HEAD,
                    "status": "completed",
                    "has_any_findings": True,
                    "has_unresolved_findings": True,
                },
            }),
        )
        for label, threads, state in negative_cases:
            with self.subTest(case=label):
                runner_bad, _ = self.make_runner(
                    thread_pages=[(threads, False, None)],
                    comment_pages=[[codex_comment(state)]],
                )
                code_bad, out_bad, err_bad = self.run_cli(runner_bad, "inspect", "--pr", "42")
                self.assertEqual(code_bad, 3, out_bad + err_bad)
                self.assertTrue(out_bad.startswith("ACTION_REQUIRED:"), out_bad)
                code_g, _, _ = self.run_cli(runner_bad, "gate", "--pr", "42", "--reviewed-sha", HEAD)
                self.assertEqual(code_g, 1)


if __name__ == "__main__":
    unittest.main()
