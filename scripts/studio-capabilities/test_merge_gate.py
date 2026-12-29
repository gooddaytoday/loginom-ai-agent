import contextlib
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import json
from pathlib import Path
from runpy import run_path
import subprocess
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
WAVE = "00000000-0000-4000-8000-000000000003"
PROTECTED = "packages/schema/file, name.ts"
APPROVAL = f"https://studio.example.invalid/lab/issues/{ISSUE}#comment-{COMMENT}"
WAVE_APPROVAL = APPROVAL.replace(ISSUE, WAVE)
MERGE_SHA = "d" * 40
LIVE_BASE_API = "repos/{owner}/{repo}/git/ref/heads/studio-capabilities"
MERGE_COMMIT_API = f"repos/{{owner}}/{{repo}}/commits/{MERGE_SHA}"
STUDIO_OPS = "packages/loginom-runtime/client/lib/studio-ops/"
CLIENT_LIB = "packages/loginom-runtime/client/lib/"
REGISTRY = STUDIO_OPS + "registry.mjs"
SKILL = "packages/product/skills/loginom-automation/SKILL.md"
NODE_REFERENCES = "packages/product/skills/loginom-automation/references/nodes/"
WAREHOUSE_EXPORT = CLIENT_LIB + "exports-warehouse-node.mjs"
EXPORT_PATHS_WITHOUT_CONTRACT = (
    CLIENT_LIB + "exports-database-node.mjs",
    CLIENT_LIB + "database-export.mjs",
    CLIENT_LIB + "export-warehouse-database.mjs",
    NODE_REFERENCES + "exports.database.md",
    CLIENT_LIB + "exports-odbc-node.mjs",
    CLIENT_LIB + "exports-odbc/warehouse-export.mjs",
    CLIENT_LIB + "node-exports-odbc.mjs",
)
DEFAULT_CODEX = object()
OMIT_KEY = object()


def review_thread(
    *,
    thread_id="PRRT_1",
    is_resolved=False,
    path="scripts/studio-capabilities/merge-gate.py",
    line=10,
    author_typename="Bot",
    author_login="chatgpt-codex-connector",
    body="P2 finding",
    original_commit=None,
    last_body=None,
    last_author_login="owner",
):
    first_comment = {
        "databaseId": 1001,
        "author": {"__typename": author_typename, "login": author_login},
        "body": body,
        "createdAt": "2026-12-17T10:00:00Z",
    }
    if original_commit is not None:
        first_comment["originalCommit"] = {"oid": original_commit}
    if last_body is None:
        total_count = 1
        last_nodes = [{
            "databaseId": 1001,
            "author": {"__typename": author_typename, "login": author_login},
            "body": body,
            "createdAt": "2026-12-17T10:00:00Z",
        }]
    else:
        total_count = 2
        last_nodes = [{
            "databaseId": 1002,
            "author": {"__typename": "User", "login": last_author_login},
            "body": last_body,
            "createdAt": "2026-12-17T10:15:00Z",
        }]
    return {
        "id": thread_id,
        "isResolved": is_resolved,
        "isOutdated": False,
        "path": path,
        "line": line,
        "originalLine": line,
        "firstComments": {
            "totalCount": total_count,
            "nodes": [first_comment],
        },
        "lastComments": {
            "nodes": last_nodes,
        },
    }


SAMPLE_REGISTRY = """import {storageCopyOp} from './storage-copy.mjs';
import {moduleScenarioOp} from './module-scenario.mjs';
import {scenarioLinkOp} from './scenario-link.mjs';
import {packageVariableOp} from './package-variable.mjs';
import {scenarioLinkRemoveOp} from './scenario-link-remove.mjs';
import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';
import {scenarioRenameOp} from './scenario-rename.mjs';

export const STUDIO_OPS = Object.freeze([storageCopyOp, moduleScenarioOp, scenarioLinkOp, packageVariableOp, scenarioLinkRemoveOp, scenarioCloneNodeOp, scenarioRenameOp]);
const byTool = new Map(STUDIO_OPS.map(op => [op.tool.name, op]));
export const findStudioOp = name => byTool.get(name) ?? null;

export function withConnectedStudio(code,binding) {
  return `async page=>({code,binding})`;
}
"""


class MergeGateTest(unittest.TestCase):
    def pr_status(self, **changes):
        return {
            "state": "OPEN", "isDraft": False, "baseRefName": "studio-capabilities",
            "headRefOid": SHA, "baseRefOid": BASE_SHA, "mergeable": "MERGEABLE", **changes,
        }

    def check_pr(self, command, *args, head=SHA, owner_env="", server_env=""):
        output = StringIO()
        with (
            patch.object(gate, "run", side_effect=command),
            patch.dict("os.environ", {"STUDIO_OWNER_ID": owner_env, "MULTICA_SERVER_URL": server_env}),
            contextlib.redirect_stderr(output),
            contextlib.redirect_stdout(output),
        ):
            status = gate.main(["check-pr", "--pr", "42", "--reviewed-sha", head, *args])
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

    def test_requires_mergeable_pr_at_both_checks(self):
        for state, expected, marker in (
            ("CONFLICTING", 1, "MERGE_CONFLICT"),
            ("UNKNOWN", 2, "CI_PENDING"),
            ("UNRECOGNIZED", 2, "CI_PENDING"),
            (None, 2, "CI_PENDING"),
        ):
            for after_checks in (False, True):
                with self.subTest(state=state, after_checks=after_checks):
                    command, calls = self.services()

                    def state_response(*args, **kwargs):
                        has_checked_ci = any(call[:3] == ("gh", "pr", "checks") for call in calls)
                        response = command(*args, **kwargs)
                        if args[:3] == ("gh", "pr", "view") and has_checked_ci == after_checks:
                            status = json.loads(response)
                            if state is None:
                                status.pop("mergeable")
                            else:
                                status["mergeable"] = state
                            return json.dumps(status)
                        return response

                    code, message = self.check_pr(state_response, "--merge")
                    self.assertEqual(code, expected, message)
                    self.assertIn(marker, message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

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

    def test_accepts_required_test_jobs_under_both_workflow_names(self):
        for workflow in ("loginom-checks", "test"):
            with self.subTest(workflow=workflow):
                command, _ = self.services(test_workflow=workflow)
                code, message = self.check_pr(command)
                self.assertEqual(code, 0, message)
                self.assertIn(f"CI_OK: PR #42 at {SHA}", message)

    def test_does_not_count_test_jobs_from_unrelated_workflow(self):
        command, _ = self.services(test_workflow="other-workflow")
        code, message = self.check_pr(command)
        self.assertEqual(code, 2, message)
        self.assertIn("CI_PENDING:", message)
        self.assertIn("unit (missing)", message)

    def test_loginom_checks_requires_actions_results_on_reviewed_commit(self):
        for evidence in ({"check_head": "c" * 40}, {"check_app": 1}):
            with self.subTest(evidence=evidence):
                command, _ = self.services(test_workflow="loginom-checks", **evidence)
                code, message = self.check_pr(command)
                self.assertEqual(code, 1, message)
                self.assertIn("CI_HEAD_MISMATCH: required checks are missing on the reviewed SHA", message)

    def services(
        self, *, pr_changes=None, checks=None, check_head=None, check_conclusions=None, paths=None,
        new_files=("docs/studio-capabilities/map.md",),
        comment_author="owner", comment_type="member", content="Разрешаю изменение из карточки.",
        merged=True, git=None, head=SHA, base=BASE_SHA, merge_base=None, server_url="https://studio.example.invalid",
        review_threads=(), codex_state=DEFAULT_CODEX, pr_base=None, explicit_cases=(),
        test_workflow="test", check_app=15368, tree="c" * 40,
    ):
        calls = []
        rows = checks if checks is not None else [
            {"workflow": test_workflow if workflow == "test" else workflow,
             "event": event, "name": name, "state": "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
        ]
        effective_codex = (
            {
                "code_review": {
                    "commit_sha": head,
                    "has_any_findings": False,
                    "has_unresolved_findings": False,
                    "status": "completed",
                },
                "security_review": {
                    "commit_sha": base,
                    "has_any_findings": None,
                    "has_unresolved_findings": None,
                    "status": "completed",
                },
            }
            if codex_state is DEFAULT_CODEX
            else codex_state
        )

        def command(*args, **kwargs):
            calls.append(args)
            if args[:3] == ("gh", "pr", "view"):
                if "mergeCommit" in args[-1]:
                    return json.dumps(self.pr_status(
                        state="MERGED" if merged else "OPEN", mergeCommit={"oid": MERGE_SHA} if merged else None,
                        headRefOid=head,
                    ))
                return json.dumps(self.pr_status(**{
                    "headRefOid": head, "baseRefOid": pr_base or base, **(pr_changes or {}),
                }))
            if args[:3] == ("gh", "pr", "checks"):
                return json.dumps(rows)
            if args[:3] == ("gh", "api", "graphql"):
                query = next(arg.removeprefix("query=") for arg in args if arg.startswith("query="))
                pr_payload = {
                    "state": (pr_changes or {}).get("state", "OPEN"),
                    "isDraft": (pr_changes or {}).get("isDraft", False),
                    "headRefOid": (pr_changes or {}).get("headRefOid", head),
                    "baseRefName": (pr_changes or {}).get("baseRefName", "studio-capabilities"),
                }
                if "reviewThreads(" in query:
                    pr_payload["reviewThreads"] = {
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                        "nodes": list(review_threads),
                    }
                return json.dumps({"data": {"repository": {"pullRequest": pr_payload}}})
            if args[:2] == ("gh", "api") and "/issues/" in args[2]:
                if effective_codex is None:
                    return json.dumps([[]])
                return json.dumps([[{
                    "id": 7001,
                    "user": {"login": "chatgpt-codex-connector[bot]", "type": "Bot"},
                    "body": f"<!-- codex-review-state:v1 {json.dumps(effective_codex)} -->",
                }]])
            if args == ("gh", "api", LIVE_BASE_API):
                return json.dumps({"object": {"sha": base}})
            if args == ("gh", "api", MERGE_COMMIT_API):
                return json.dumps({"parents": [{"sha": base}, {"sha": head}]})
            if args[:2] == ("gh", "api"):
                self.assertIn(f"/commits/{head}/check-runs?", args[2])
                return json.dumps([{"check_runs": [
                    {"head_sha": check_head or head, "name": row["name"], "details_url": row["link"],
                     "status": "completed", "app": {"id": check_app},
                     "conclusion": (check_conclusions or {}).get(row["name"], row["state"].lower())}
                    for row in rows
                ]}])
            if args[:2] == ("git", "fetch") or args[:3] == ("gh", "pr", "merge"):
                return ""
            if args[0] == "git" and git:
                return git(*args[1:], **kwargs)
            if args == ("git", "rev-parse", "--verify", f"{head}^{{tree}}"):
                return f"{tree}\n"
            if args == ("git", "merge-base", "--is-ancestor", pr_base or base, base):
                return ""
            if args[:2] == ("git", "ls-tree"):
                return ""
            if args[:2] == ("git", "show") and args[2].endswith(".md"):
                return b"# stub\n"
            if args[:2] == ("git", "diff"):
                if "--name-only" in args:
                    return "".join(path + "\0" for path in new_files)
                return "".join(f":000000 100644 0000000 1111111 A\0{path}\0" for path in new_files).encode()
            if args[0] == "python3":
                return json.dumps({
                    "head": head, "base": base, "merge_base": merge_base or base, "paths": paths or {},
                    "explicit_cases": list(explicit_cases),
                })
            if args[:len(gate.MULTICA)] == gate.MULTICA:
                args = args[len(gate.MULTICA):]
                if args[:2] == ("config", "show"):
                    return f"server_url: {server_url}\n"
                if args[:2] == ("issue", "get"):
                    root = args[2] in ("LAB-3108", ISSUE)
                    return json.dumps({
                        "id": ISSUE if root else WAVE, "creator_type": "member",
                        "creator_id": "owner" if root else "wave-author",
                    })
                if args[:3] == ("issue", "comment", "list"):
                    return json.dumps([{
                        "id": COMMENT, "issue_id": ISSUE if args[3] in ("LAB-3108", ISSUE) else WAVE,
                        "author_type": comment_type, "author_id": comment_author, "content": content,
                    }])
            self.fail(f"Unexpected command: {args}")
        return command, calls

    def test_merges_with_the_reviewed_sha_only_after_binding_checks_to_it(self):
        command, calls = self.services()
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 0)
        self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
        live_ref = ("gh", "api", LIVE_BASE_API)
        self.assertEqual(calls.count(live_ref), 2)
        self.assertLess(calls.index(live_ref), next(i for i, args in enumerate(calls) if args[:2] == ("git", "fetch")))
        self.assertEqual(calls[-5][:3], ("gh", "pr", "view"))
        self.assertEqual(calls[-4:-2], [live_ref, ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA)])
        self.assertEqual(calls[-1], ("gh", "api", MERGE_COMMIT_API))

        command, _ = self.services(merged=False)
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("MERGE_UNCONFIRMED", message)

        command, calls = self.services(check_head="c" * 40)
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1)
        self.assertIn("CI_HEAD_MISMATCH", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_to_report_merge_sha_for_unexpected_parents(self):
        for parents in ((BASE_SHA, "c" * 40), ("c" * 40, SHA), (SHA, BASE_SHA), (BASE_SHA, SHA, "c" * 40)):
            with self.subTest(parents=parents):
                command, calls = self.services()

                def wrong_parents(*args, **kwargs):
                    if args == ("gh", "api", MERGE_COMMIT_API):
                        return json.dumps({"parents": [{"sha": parent} for parent in parents]})
                    return command(*args, **kwargs)

                code, message = self.check_pr(wrong_parents, "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("MERGE_RACE", message)
                self.assertNotIn("MERGE_SHA=", message)
                self.assertIn(("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA), calls)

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
        self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

    def test_refuses_a_fail_even_with_both_exact_review_passes(self):
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            for reviewer in ("CURSOR_REVIEW", "CODEX_REVIEW", "GEMINI_REVIEW"):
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
                    self.assertIn(f"REVIEW_FAILED: {reviewer}=FAIL:{SHA}", message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_missing_or_invalid_review_evidence(self):
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            cursor_pass = f"CURSOR_REVIEW=PASS:{SHA}\n".encode()
            codex_pass = f"CODEX_REVIEW=PASS:{SHA}\n".encode()
            gemini_pass = f"GEMINI_REVIEW=PASS:{SHA}\n".encode()
            quota_exhausted = f"CURSOR_QUOTA_EXHAUSTED=grok-4.7-xhigh:{SHA}\n".encode()
            fallback_passes = codex_pass + gemini_pass + quota_exhausted
            cases = (
                ("no option", None, None, "REVIEW_REQUIRED"),
                ("missing file", evidence, None, ""),
                ("cannot read directory as file", Path(directory), None, ""),
                ("invalid UTF-8", evidence, b"\xff", ""),
                ("one reviewer", evidence, cursor_pass, "REVIEW_REQUIRED"),
                ("wrong SHA", evidence, cursor_pass + f"CODEX_REVIEW=PASS:{BASE_SHA}\n".encode(), "REVIEW_REQUIRED"),
                ("embedded marker", evidence, cursor_pass + f"quoted CODEX_REVIEW=PASS:{SHA}\n".encode(), "REVIEW_REQUIRED"),
                ("gemini with stale gemini SHA", evidence,
                 codex_pass + f"GEMINI_REVIEW=PASS:{BASE_SHA}\n".encode(), "REVIEW_REQUIRED"),
                ("gemini without codex pass", evidence, gemini_pass, "REVIEW_REQUIRED"),
                ("gemini without codex pass with quota marker", evidence, gemini_pass + quota_exhausted, "REVIEW_REQUIRED"),
                ("codex pass + gemini fail", evidence,
                 codex_pass + f"GEMINI_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: GEMINI_REVIEW=FAIL:{SHA}"),
                ("codex + gemini pass with codex fail", evidence,
                 codex_pass + gemini_pass + f"CODEX_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: CODEX_REVIEW=FAIL:{SHA}"),
                ("codex + gemini pass with cursor fail", evidence,
                 codex_pass + gemini_pass + f"CURSOR_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: CURSOR_REVIEW=FAIL:{SHA}"),
                ("codex + gemini pass with gemini fail", evidence,
                 codex_pass + gemini_pass + f"GEMINI_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: GEMINI_REVIEW=FAIL:{SHA}"),
                ("gemini fallback with codex fail", evidence,
                 fallback_passes + f"CODEX_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: CODEX_REVIEW=FAIL:{SHA}"),
                ("gemini fallback with cursor fail", evidence,
                 fallback_passes + f"CURSOR_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: CURSOR_REVIEW=FAIL:{SHA}"),
                ("gemini fallback with gemini fail", evidence,
                 fallback_passes + f"GEMINI_REVIEW=FAIL:{SHA}\n".encode(), f"REVIEW_FAILED: GEMINI_REVIEW=FAIL:{SHA}"),
            )
            for name, path, content, expected_error in cases:
                with self.subTest(case=name):
                    if content is not None:
                        evidence.write_bytes(content)
                    command, calls = self.services()
                    options = ("--review-evidence-file", str(path)) if path is not None else ()
                    code, message = self.check_pr(command, "--require-code-review", *options, "--merge")
                    self.assertEqual(code, 1, message)
                    if expected_error:
                        self.assertIn(expected_error, message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_merges_with_gemini_fallback_on_cursor_quota_exhaustion(self):
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            with self.subTest(case="direct gemini without quota marker"):
                evidence.write_text(
                    f"CODEX_REVIEW=PASS:{SHA}\n"
                    f"GEMINI_REVIEW=PASS:{SHA}\n",
                    encoding="utf-8",
                )
                command, calls = self.services()
                code, message = self.check_pr(
                    command, "--require-code-review", "--review-evidence-file", str(evidence), "--merge",
                )
                self.assertEqual(code, 0, message)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
                self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

            with self.subTest(case="legacy quota marker still accepted"):
                evidence.write_text(
                    f"CODEX_REVIEW=PASS:{SHA}\n"
                    f"GEMINI_REVIEW=PASS:{SHA}\n"
                    f"CURSOR_QUOTA_EXHAUSTED=grok-4.7-xhigh:{SHA}\n",
                    encoding="utf-8",
                )
                command, calls = self.services()
                code, message = self.check_pr(
                    command, "--require-code-review", "--review-evidence-file", str(evidence), "--merge",
                )
                self.assertEqual(code, 0, message)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
                self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

            for reviewer in ("CODEX_REVIEW", "CURSOR_REVIEW", "GEMINI_REVIEW"):
                with self.subTest(bypass_without_flag=reviewer):
                    evidence.write_text(
                        f"CURSOR_REVIEW=PASS:{SHA}\nCODEX_REVIEW=PASS:{SHA}\n{reviewer}=FAIL:{SHA}\n",
                        encoding="utf-8",
                    )
                    command, calls = self.services()
                    code, message = self.check_pr(
                        command, "--review-evidence-file", str(evidence), "--merge",
                    )
                    self.assertEqual(code, 1, message)
                    self.assertIn(f"REVIEW_FAILED: {reviewer}=FAIL:{SHA}", message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        _, git, commit = self.git_fixture()
        before = SAMPLE_REGISTRY
        after = self.append_studio_op(before)
        original_base = commit({REGISTRY: before, STUDIO_OPS + "foo.mjs": "export const fooOp = {};"})
        previous = commit({"reviewed.txt": "reviewed"})
        git("checkout", "-q", "--detach", original_base)
        base = commit({REGISTRY: after})
        head = commit({"reviewed.txt": "reviewed", SKILL: "Updated index"})
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            passes = (
                f"CODEX_REVIEW=PASS:{previous}\n"
                f"GEMINI_REVIEW=PASS:{previous}\n"
            )
            evidence.write_text(passes, encoding="utf-8")
            review_args = ("--require-code-review", "--review-evidence-file", str(evidence))
            qa_file = self.write_qa_evidence(head)
            rebase_args = (*review_args, "--allow-trivial-rebase-from", previous, "--qa-evidence-file", str(qa_file))

            with self.subTest(case="rebase happy path"):
                command, calls = self.services(git=git, head=head, base=base)
                self.assertEqual(self.check_pr(command, *review_args, head=head)[0], 1)
                code, message = self.check_pr(command, *rebase_args, "--merge", head=head)
                self.assertEqual(code, 0, message)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
                self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", head))

            for reviewer in ("CODEX_REVIEW", "CURSOR_REVIEW", "GEMINI_REVIEW"):
                for fail_sha in (head, previous):
                    with self.subTest(rebase_fail=reviewer, fail_sha=fail_sha):
                        evidence.write_text(passes + f"{reviewer}=FAIL:{fail_sha}\n", encoding="utf-8")
                        command, calls = self.services(git=git, head=head, base=base)
                        code, message = self.check_pr(command, *rebase_args, "--merge", head=head)
                        self.assertEqual(code, 1, message)
                        self.assertIn(f"REVIEW_FAILED: {reviewer}=FAIL:{fail_sha}", message)
                        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_a_head_or_base_that_moves_after_the_checks(self):
        for field, failure in (("headRefOid", "HEAD_CHANGED"), ("baseRefOid", "BASE_CHANGED")):
            with self.subTest(field=field):
                command, calls = self.services()

                def moved(*args, **kwargs):
                    if args[:3] == ("gh", "pr", "view") and any(
                        call[:3] == ("gh", "pr", "view") for call in calls
                    ):
                        return json.dumps(self.pr_status(**{field: "c" * 40}))
                    return command(*args, **kwargs)

                code, message = self.check_pr(moved, "--merge")
                self.assertEqual(code, 1)
                self.assertIn(failure, message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_obligations_computed_on_different_refs(self):
        for field in ("base", "head"):
            with self.subTest(field=field):
                command, calls = self.services()

                def stale_obligations(*args, **kwargs):
                    response = command(*args, **kwargs)
                    if args[:3] == ("python3", "scripts/node-acceptance/required-checks.py", "list"):
                        return json.dumps({**json.loads(response), field: "c" * 40})
                    return response

                code, message = self.check_pr(stale_obligations, "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("BASE_CHANGED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_pr_base_outside_live_branch_history(self):
        _, git, commit = self.git_fixture()
        original = commit({"README.md": "common"})
        pr_base = commit({"old-base.txt": "old base"})
        head = commit({"docs/feature.md": "PR"})
        git("checkout", "-q", "--detach", original)
        live_base = commit({"live-base.txt": "rewritten base"})
        command, calls = self.services(git=git, head=head, base=live_base, pr_base=pr_base, merge_base=original)
        code, message = self.check_pr(command, "--merge", head=head)
        self.assertEqual(code, 1, message)
        self.assertIn("BASE_CHANGED", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_refuses_live_branch_movement_with_unchanged_pr_base(self):
        live_ref = ("gh", "api", LIVE_BASE_API)
        for flags in ((), ("--merge",)):
            with self.subTest(flags=flags):
                command, calls = self.services()

                def moved(*args, **kwargs):
                    already_read = live_ref in calls
                    response = command(*args, **kwargs)
                    if args == live_ref and already_read:
                        return json.dumps({"object": {"sha": "c" * 40}})
                    return response

                code, message = self.check_pr(moved, *flags)
                self.assertEqual(code, 1, message)
                self.assertIn("BASE_CHANGED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_github_api_errors_block_merge_or_its_confirmation(self):
        for endpoint, merge_attempted in ((LIVE_BASE_API, False), (MERGE_COMMIT_API, True)):
            with self.subTest(endpoint=endpoint):
                command, calls = self.services()

                def failed_api(*args, **kwargs):
                    if args == ("gh", "api", endpoint):
                        raise RuntimeError(f"GitHub API unavailable for {endpoint}")
                    return command(*args, **kwargs)

                code, message = self.check_pr(failed_api, "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn(f"GitHub API unavailable for {endpoint}", message)
                self.assertNotIn("MERGE_SHA=", message)
                self.assertEqual(any(args[:3] == ("gh", "pr", "merge") for args in calls), merge_attempted)

    def test_refuses_invalid_live_branch_sha(self):
        for sha in (None, "invalid"):
            with self.subTest(sha=sha):
                command, calls = self.services()

                def invalid_ref(*args, **kwargs):
                    if args == ("gh", "api", LIVE_BASE_API):
                        return json.dumps({"object": {"sha": sha}})
                    return command(*args, **kwargs)

                code, message = self.check_pr(invalid_ref, "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("no valid live branch SHA", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_requires_rebase_for_overlapping_paths(self):
        for flags in ((), ("--merge",)):
            with self.subTest(flags=flags):
                command, calls = self.services(paths={"head-retest": ["shared.txt"]})
                code, message = self.check_pr(command, *flags)
                self.assertEqual(code, 1, message)
                self.assertIn("REBASE_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_public_protected_paths_require_an_owner_comment_even_for_additions(self):
        obligation = {"main-chat-approval": [PROTECTED]}
        command, calls = self.services(paths=obligation, new_files=[PROTECTED])
        code, message = self.check_pr(command)
        self.assertEqual(code, 1, message)
        self.assertIn("APPROVAL_REQUIRED", message)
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

    def test_accepts_owner_approval_on_the_multica_environment_server(self):
        obligation = {"owner-approval-always": ["scripts/studio-capabilities/merge-gate.py"]}
        server = "https://env.example.invalid"
        approval = APPROVAL.replace("https://studio.example.invalid", server)
        for configured in ("(not set)", "https://studio.example.invalid"):
            with self.subTest(configured=configured):
                command, _ = self.services(
                    paths=obligation, server_url=configured, content="APPROVED; решение PR #42",
                )
                code, message = self.check_pr(command, "--approval-url", approval, server_env=server)
                self.assertEqual(code, 0, message)
                code, message = self.check_pr(command, "--approval-url", APPROVAL, server_env=server)
                self.assertEqual(code, 1, message)
                self.assertIn("APPROVAL_REQUIRED", message)

    def test_wave_approval_requires_the_trusted_owner(self):
        obligation = {"main-chat-approval": [STUDIO_OPS + "scenario-link.mjs"]}
        for author, author_type, expected in (("wave-author", "member", 1), ("owner", "agent", 1), ("owner", "member", 0)):
            with self.subTest(author=author, author_type=author_type):
                command, _ = self.services(paths=obligation, comment_author=author, comment_type=author_type)
                code, message = self.check_pr(command, "--approval-url", WAVE_APPROVAL, "--approval-issue", "LAB-42")
                self.assertEqual(code, expected, message)
                if expected:
                    self.assertIn("APPROVAL_REQUIRED", message)

        command, _ = self.services(paths=obligation, comment_author="configured-owner")
        self.assertEqual(self.check_pr(command, "--approval-url", WAVE_APPROVAL, owner_env="configured-owner")[0], 0)
        self.assertEqual(self.check_pr(command, "--approval-url", WAVE_APPROVAL, "--owner-id", "configured-owner")[0], 0)
        self.assertEqual(self.check_pr(command, "--approval-url", WAVE_APPROVAL, "--approval-issue", "LAB-3108")[0], 1)

    def test_owner_only_paths_require_an_explicit_pr_decision_even_for_additions(self):
        qa_file = self.write_qa_evidence(SHA)
        node_file = self.write_node_evidence(SHA)
        for path in (STUDIO_OPS + "connection-card.mjs", "scripts/node-acceptance/required-checks.py",
                     "scripts/studio-capabilities/merge-gate.py"):
            with self.subTest(path=path):
                obligation = {"main-chat-approval": [path], "owner-approval-always": [path]}
                if path.startswith(gate.NON_PRODUCT_PREFIXES):
                    qa_args = ()
                elif path.startswith(gate.NODE_ONLY_PREFIXES):
                    qa_args = ("--node-evidence-file", str(node_file))
                else:
                    qa_args = ("--qa-evidence-file", str(qa_file))
                for content, expected in (("", 1), ("Одобряю пакет волны.", 1),
                                          ("APPROVED; решение PR #43", 1), ("APPROVED; решение PR #42", 0)):
                    command, _ = self.services(paths=obligation, new_files=[path], content=content)
                    args = ("--approval-url", WAVE_APPROVAL) if content else ()
                    code, message = self.check_pr(command, *args, *qa_args)
                    self.assertEqual(code, expected, message)
                    if expected:
                        self.assertIn("APPROVAL_REQUIRED", message)

    def git_fixture(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        run = gate.run

        def git(*args, **kwargs):
            with patch.object(gate, "ROOT", root):
                return run("git", *args, **kwargs)

        def commit(files):
            for name, content in files.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8")
            git("add", "--all")
            git("commit", "-qm", "fixture")
            return git("rev-parse", "HEAD").strip()

        git("init", "-q")
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.invalid")
        return root, git, commit

    def append_studio_op(self, before, symbol="fooOp", module_path="./foo.mjs"):
        prefix, sep, rest = before.partition("export const STUDIO_OPS = Object.freeze([")
        entries, end, suffix = rest.partition("]);")
        self.assertTrue(sep and end, "STUDIO_OPS array not found in registry.mjs")
        trimmed = entries.rstrip()
        updated = f"{trimmed} {symbol}," if trimmed.endswith(",") else f"{trimmed}, {symbol}"
        return f"import {{{symbol}}} from '{module_path}';\n{prefix}{sep}{updated}{end}{suffix}"

    def test_registry_parts_parses_the_checkout_registry(self):
        var_reg = STUDIO_OPS + "registry-variables.mjs"
        bindings, entries, _ = gate.registry_parts("HEAD", var_reg)
        for name in ("packageVariableOp", "packageVariableUpdateOp", "packageVariableDeleteOp"):
            with self.subTest(name=name):
                self.assertEqual(bindings[name][0], STUDIO_OPS + "package-variable.mjs")
                self.assertIn(name, entries)

    def test_registry_parts_rejects_non_js_control_characters(self):
        root, _, commit = self.git_fixture()
        for char in "\x1c\x1d\x1e\x1f\x85":
            for block, marker in (("imports", "\nimport"), ("entries", "[storageCopyOp")):
                with self.subTest(block=block, codepoint=ord(char)):
                    registry = SAMPLE_REGISTRY.replace(marker, marker[0] + char + marker[1:], 1)
                    head = commit({REGISTRY: registry})
                    with patch.object(gate, "ROOT", root), self.assertRaises(ValueError):
                        gate.registry_parts(head)

    def test_registry_parts_rejects_unsupported_imports(self):
        root, _, commit = self.git_fixture()
        registry = self.append_studio_op(SAMPLE_REGISTRY, "a, b")
        valid = "import {a, b} from './foo.mjs';"
        cases = {
            "alias": "import {a as b} from './foo.mjs';",
            "duplicate in one import": "import {a, a} from './foo.mjs';",
            "duplicate across imports": f"{valid}\nimport {{a}} from './other.mjs';",
            "empty": "import {} from './foo.mjs';",
            "leading comma": "import {,a} from './foo.mjs';",
            "double comma": "import {a,,b} from './foo.mjs';",
            "mixed quotes": "import {a, b} from './foo.mjs\";",
            "missing semicolon": valid.removesuffix(";"),
            "line comment": f"{valid} // comment",
            "block comment": "import {a, /* comment */ b} from './foo.mjs';",
            "multiline import": "import {a,\n b} from './foo.mjs';",
            "default import": "import a from './foo.mjs';",
            "star import": "import * as a from './foo.mjs';",
            "side-effect import": "import './foo.mjs';",
            "re-export": "export {a, b} from './foo.mjs';",
        }
        for case, invalid in cases.items():
            with self.subTest(case=case):
                head = commit({REGISTRY: registry.replace(valid, invalid, 1)})
                with patch.object(gate, "ROOT", root), self.assertRaisesRegex(
                    ValueError, "unrecognized Studio registry import"
                ):
                    gate.registry_parts(head)

    def test_studio_additive_accepts_single_and_multiple_new_bindings(self):
        root, git, commit = self.git_fixture()
        dom_reg = STUDIO_OPS + "registry-storage.mjs"
        dom_man = STUDIO_OPS + "registry-storage.manifest.json"
        dom_sample = (
            "import {storageCopyOp} from './storage-copy.mjs';\n\n"
            "export const STORAGE_STUDIO_OPS = Object.freeze([\n  storageCopyOp,\n]);\n"
        )
        base_manifest = json.dumps([
            {"module": "./storage-copy.mjs", "symbol": "storageCopyOp", "tool": "dock_storage_copy", "action_key": "storage.copy"},
        ], indent=2) + "\n"
        before = dom_sample.replace(
            "export const STORAGE_STUDIO_OPS",
            "import {baseOp, siblingOp} from './existing.mjs';\nexport const STORAGE_STUDIO_OPS",
        ).replace("storageCopyOp,", "storageCopyOp, baseOp, siblingOp,")
        before_man = json.dumps([
            {"module": "./existing.mjs", "symbol": "baseOp", "tool": "dock_storage_base", "action_key": "storage.base"},
            {"module": "./existing.mjs", "symbol": "siblingOp", "tool": "dock_storage_sib", "action_key": "storage.sib"},
            {"module": "./storage-copy.mjs", "symbol": "storageCopyOp", "tool": "dock_storage_copy", "action_key": "storage.copy"},
        ], indent=2) + "\n"
        base = commit({dom_reg: before, dom_man: before_man})
        module = STUDIO_OPS + "foo.mjs"
        for symbols in ("asOp", "asOp, assetOp, aliasOp,"):
            with self.subTest(symbols=symbols):
                names = symbols.rstrip(",").split(", ")
                git("checkout", "-q", "--detach", base)
                after = before.replace(
                    "export const STORAGE_STUDIO_OPS",
                    f"import {{{symbols}}} from './foo.mjs';\nexport const STORAGE_STUDIO_OPS",
                ).replace("siblingOp,", "siblingOp, " + ", ".join(names) + ",")
                after_man = json.dumps(sorted(
                    json.loads(before_man) + [
                        {"module": "./foo.mjs", "symbol": n, "tool": f"dock_storage_{n.lower()}", "action_key": f"storage.{n.lower()}"}
                        for n in names
                    ],
                    key=lambda e: (e["module"], e["symbol"]),
                ), indent=2) + "\n"
                head = commit({dom_reg: after, dom_man: after_man, module: "\n".join(f"export const {name} = {{}};" for name in names)})
                with patch.object(gate, "ROOT", root):
                    bindings, entries, _ = gate.registry_parts(head, dom_reg)
                    self.assertEqual(entries[-len(names):], names)
                    for name in names:
                        self.assertEqual(bindings[name], (module, f"import {{{symbols}}} from './foo.mjs';"))
                    self.assertTrue(gate.studio_additive({dom_reg, dom_man, module}, {
                        "base": base, "merge_base": base, "head": head,
                    }))
                    self.assertFalse(gate.studio_additive({REGISTRY, module}, {
                        "base": base, "merge_base": base, "head": head,
                    }))
                    self.assertFalse(gate.studio_additive({gate.CORE_RESERVED, module}, {
                        "base": base, "merge_base": base, "head": head,
                    }))

    def test_studio_additive_rejects_changes_to_existing_multi_imports(self):
        root, git, commit = self.git_fixture()
        before = self.append_studio_op(SAMPLE_REGISTRY, "a, b")
        before = self.append_studio_op(before, "c")
        base = commit({REGISTRY: before})
        after = self.append_studio_op(before, "newOp", "./new.mjs")
        module = STUDIO_OPS + "new.mjs"
        grouped = "import {a, b} from './foo.mjs';"
        cases = {
            "reordered": after.replace(grouped, "import {b, a} from './foo.mjs';"),
            "split": after.replace(grouped, "import {a} from './foo.mjs';\nimport {b} from './foo.mjs';"),
            "merged": after.replace(f"import {{c}} from './foo.mjs';\n{grouped}",
                                    "import {c, a, b} from './foo.mjs';"),
            "added within existing import": after.replace("a, b", "a, b, extraOp"),
            "added from existing module": self.append_studio_op(after, "extraOp"),
        }
        for case, registry in cases.items():
            with self.subTest(case=case):
                git("checkout", "-q", "--detach", base)
                head = commit({REGISTRY: registry, module: "export const newOp = {};"})
                with patch.object(gate, "ROOT", root):
                    gate.registry_parts(head)
                    self.assertFalse(gate.studio_additive({REGISTRY, module}, {
                        "base": base, "merge_base": base, "head": head,
                    }))

    def test_trivial_rebase_preserves_multi_imports_after_an_upstream_binding(self):
        root, git, commit = self.git_fixture()
        dom_reg = STUDIO_OPS + "registry-storage.mjs"
        dom_man = STUDIO_OPS + "registry-storage.manifest.json"
        existing = STUDIO_OPS + "existing.mjs"
        new = STUDIO_OPS + "foo.mjs"
        old_registry = "import {baseOp, siblingOp} from './existing.mjs';\nexport const STORAGE_STUDIO_OPS = Object.freeze([baseOp, siblingOp]);\n"
        old_man = [
            {"module": "./existing.mjs", "symbol": "baseOp", "tool": "dock_base", "action_key": "storage.base"},
            {"module": "./existing.mjs", "symbol": "siblingOp", "tool": "dock_sib", "action_key": "storage.sib"},
        ]
        new_man_adds = [
            {"module": "./foo.mjs", "symbol": "fooOp", "tool": "dock_foo", "action_key": "storage.foo"},
            {"module": "./foo.mjs", "symbol": "barOp", "tool": "dock_bar", "action_key": "storage.bar"},
        ]
        old_module = "export const baseOp = {}, siblingOp = {};"
        previous_base = commit({dom_reg: old_registry, dom_man: json.dumps(old_man), existing: old_module})
        new_module = "export const fooOp = {}, barOp = {};"
        prev_reg = "import {fooOp, barOp} from './foo.mjs';\n" + old_registry.replace("siblingOp]);", "siblingOp, fooOp, barOp]);")
        previous = commit({dom_reg: prev_reg, dom_man: json.dumps(old_man + new_man_adds), new: new_module})

        git("checkout", "-q", "--detach", previous_base)
        base_registry = old_registry.replace("baseOp, siblingOp", "baseOp, siblingOp, upstreamOp")
        base_man = old_man + [{"module": "./existing.mjs", "symbol": "upstreamOp", "tool": "dock_up", "action_key": "storage.up"}]
        base = commit({dom_reg: base_registry, dom_man: json.dumps(base_man), existing: old_module + "\nexport const upstreamOp = {};"})
        head_reg = "import {fooOp, barOp} from './foo.mjs';\n" + base_registry.replace("upstreamOp]);", "upstreamOp, fooOp, barOp]);")
        head = commit({dom_reg: head_reg, dom_man: json.dumps(base_man + new_man_adds), new: new_module})
        with patch.object(gate, "ROOT", root):
            self.assertTrue(gate.same_registry_additions(previous_base, previous, base, head, dom_reg))
            self.assertTrue(gate.same_manifest_additions(previous_base, previous, base, head, dom_man))
            gate.verify_trivial_rebase(previous, head, base)

    def domain_repo_files(self, overrides=None):
        files = {}
        agg_imports = []
        agg_spreads = []
        for rpath, exp in sorted(gate.DOMAIN_REGISTRY_EXPORTS.items()):
            stem = rpath.removeprefix(STUDIO_OPS)
            dom = stem.removeprefix("registry-").removesuffix(".mjs")
            sym = f"{dom.replace('-', '')}Op"
            mod = f"./{dom}-op.mjs"
            files[rpath] = f"import {{{sym}}} from '{mod}';\nexport const {exp} = Object.freeze([\n  {sym},\n]);\n"
            files[gate.REGISTRY_TO_MANIFEST[rpath]] = json.dumps([
                {"module": mod, "symbol": sym, "tool": f"dock_{dom.replace('-', '_')}_op", "action_key": f"{dom.replace('-', '_')}.op"},
            ], indent=2) + "\n"
            files[STUDIO_OPS + mod[2:]] = f"export const {sym} = {{}};\n"
            agg_imports.append(f"import {{{exp}}} from './{stem}';")
            agg_spreads.append(f"  ...{exp},")
        files[REGISTRY] = "\n".join(agg_imports) + "\n\nexport const STUDIO_OPS = Object.freeze([\n" + "\n".join(agg_spreads) + "\n]);\n"
        files[gate.CORE_RESERVED] = json.dumps({
            "tools": ["dock_diagnostics", "dock_storage_list", "find"],
            "action_key_prefixes": ["artifact.", "operation.", "node."],
            "action_keys": ["connection.timeline", "storage.download", "workspace.observe", "workspace.reload_graph", "workspace.step"],
        }, indent=2) + "\n"
        if overrides:
            files.update(overrides)
        return files

    def test_new_studio_operation_with_only_additive_registration(self):
        _, git, commit = self.git_fixture()
        dom_reg = STUDIO_OPS + "registry-storage.mjs"
        dom_man = STUDIO_OPS + "registry-storage.manifest.json"
        base_files = self.domain_repo_files()
        before = base_files[dom_reg]
        before_man = json.loads(base_files[dom_man])
        after = "import {fooOp} from './foo.mjs';\n" + before.replace("storageOp,", "storageOp,\n  fooOp,")
        after_man = json.dumps(before_man + [{"module": "./foo.mjs", "symbol": "fooOp", "tool": "dock_storage_foo", "action_key": "storage.foo"}], indent=2) + "\n"
        base = commit(base_files)
        module = STUDIO_OPS + "foo.mjs"
        head = commit({dom_reg: after, dom_man: after_man, module: "export const fooOp = {};"})
        paths = {"main-chat-approval": [dom_reg, dom_man, module]}
        command, _ = self.services(paths=paths, git=git, head=head, base=base)
        qa_file = self.write_qa_evidence(head)
        self.assertEqual(self.check_pr(command, "--qa-evidence-file", str(qa_file), head=head)[0], 0)

        for bad_reg in (after.replace("storageOp,", ""), after.replace("from './foo.mjs'", "from './storage-op.mjs'")):
            with self.subTest(bad_reg=bad_reg.splitlines()[0]):
                bad_head = commit({dom_reg: bad_reg})
                command, _ = self.services(paths=paths, git=git, head=bad_head, base=base)
                code, message = self.check_pr(command, head=bad_head)
                self.assertEqual(code, 1, message)
                self.assertTrue("APPROVAL_REQUIRED" in message or "REGISTRY_CONFLICT" in message, message)

    def test_trivial_rebase_only_reuses_two_passes_for_the_previous_head(self):
        _, git, commit = self.git_fixture()
        before = SAMPLE_REGISTRY
        after = self.append_studio_op(before)
        module = STUDIO_OPS + "foo.mjs"
        original_base = commit({REGISTRY: before, module: "export const fooOp = {};"})
        previous = commit({"reviewed.txt": "reviewed"})
        git("checkout", "-q", "--detach", original_base)
        base = commit({REGISTRY: after})
        ref = SKILL.replace("SKILL.md", "references/studio/example.md")
        head = commit({"reviewed.txt": "reviewed", SKILL: "Updated index", ref: "Updated reference"})
        evidence_dir = TemporaryDirectory()
        self.addCleanup(evidence_dir.cleanup)
        evidence = Path(evidence_dir.name) / "reviews.txt"
        passes = f"CURSOR_REVIEW=PASS:{previous}\nCODEX_REVIEW=PASS:{previous}\n"
        evidence.write_text(passes, encoding="utf-8")
        review_args = ("--require-code-review", "--review-evidence-file", str(evidence))
        qa_file = self.write_qa_evidence(head)
        rebase_args = (*review_args, "--allow-trivial-rebase-from", previous, "--qa-evidence-file", str(qa_file))

        command, _ = self.services(git=git, head=head, base=base)
        self.assertEqual(self.check_pr(command, *review_args, head=head)[0], 1)
        code, message = self.check_pr(command, *rebase_args, head=head)
        self.assertEqual(code, 0, message)

        git("checkout", "-q", "--detach", base)
        advanced_base = commit({"unrelated.txt": "new upstream change"})
        command, _ = self.services(
            git=git, head=head, base=advanced_base, merge_base=base, pr_base=base,
        )
        code, message = self.check_pr(command, *rebase_args, "--merge", head=head)
        self.assertEqual(code, 0, message)
        self.assertIn("MERGE_SHA=" + MERGE_SHA, message)

        evidence.write_text(passes + f"CODEX_REVIEW=FAIL:{head}\n", encoding="utf-8")
        code, message = self.check_pr(command, *rebase_args, head=head)
        self.assertEqual(code, 1, message)
        self.assertIn("REVIEW_FAILED", message)
        evidence.write_text(passes, encoding="utf-8")
        for path, content in ((REGISTRY, after.replace("return `async", "return `async /* changed */")),
                              (module, "export const fooOp = { changed: true };"),
                              (ref.replace("/studio/", "/nodes/"), "Unrelated reference")):
            with self.subTest(path=path):
                git("checkout", "-q", "--detach", head)
                updated = commit({path: content})
                command, _ = self.services(git=git, head=updated, base=base)
                code, message = self.check_pr(command, *rebase_args, head=updated)
                self.assertEqual(code, 1, message)
                self.assertIn("REVIEW_REQUIRED", message)

        command, _ = self.services(git=git, head=head, base=original_base)
        code, message = self.check_pr(command, *rebase_args, head=head)
        self.assertEqual(code, 1, message)
        self.assertIn("REVIEW_REQUIRED", message)

    def test_trivial_rebase_preserves_the_current_base_and_reviewed_changes(self):
        _, git, commit = self.git_fixture()
        dom_reg = STUDIO_OPS + "registry-storage.mjs"
        dom_man = STUDIO_OPS + "registry-storage.manifest.json"
        base_files = self.domain_repo_files()
        original = base_files[dom_reg]
        original_man = json.loads(base_files[dom_man])

        def add_op(registry, man, name):
            r = f"import {{{name}Op}} from './{name}.mjs';\n" + registry.replace("]);", f"  {name}Op,\n]);")
            m = man + [{"module": f"./{name}.mjs", "symbol": f"{name}Op", "tool": f"dock_storage_{name}", "action_key": f"storage.{name}"}]
            return r, m

        original_base = commit({**base_files, SKILL: "original", "shared.txt": "original"})
        reviewed, reviewed_man = add_op(original, original_man, "foo")
        previous = commit({dom_reg: reviewed, dom_man: json.dumps(reviewed_man), "reviewed.txt": "reviewed"})
        base_mid, base_mid_man = add_op(original, original_man, "bar")
        base_entries, base_entries_man = add_op(base_mid, base_mid_man, "baz")
        rebased, rebased_man = add_op(base_entries, base_entries_man, "foo")
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            evidence.write_text(f"CURSOR_REVIEW=PASS:{previous}\nCODEX_REVIEW=PASS:{previous}\n", encoding="utf-8")
            args = ("--review-evidence-file", str(evidence), "--allow-trivial-rebase-from", previous)

            dropped_reg, dropped_man = add_op(base_mid, base_mid_man, "foo")
            cases = (
                ("preserved base and reviewed additions",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man), "shared.txt": "updated"},
                 {dom_reg: rebased, dom_man: json.dumps(rebased_man)}, 0),
                ("dropped one base registration",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)},
                 {dom_reg: dropped_reg, dom_man: json.dumps(dropped_man)}, 1),
                ("reordered base registrations",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)},
                 {dom_reg: rebased.replace("barOp,\n  bazOp,", "bazOp,\n  barOp,"), dom_man: json.dumps(rebased_man)}, 1),
                ("lost base tail",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)},
                 {dom_reg: rebased + "\n// extra", dom_man: json.dumps(rebased_man)}, 1),
                ("reverted another base file", {"shared.txt": "updated"},
                 {dom_reg: reviewed, dom_man: json.dumps(reviewed_man), "shared.txt": "original"}, 1),
                ("reverted an updated Studio skill", {SKILL: "updated"},
                 {dom_reg: reviewed, dom_man: json.dumps(reviewed_man), SKILL: "original"}, 1),
                ("both sides changed a non-trivial file", {"reviewed.txt": "updated"},
                 {dom_reg: reviewed, dom_man: json.dumps(reviewed_man)}, 1),
                ("changed a reviewed new file", {"shared.txt": "updated"},
                 {dom_reg: reviewed, dom_man: json.dumps(reviewed_man), "reviewed.txt": "unreviewed"}, 1),
                ("dropped reviewed registry addition",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)}, {}, 1),
                ("same tree as previous",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)},
                 {dom_reg: reviewed, dom_man: json.dumps(reviewed_man)}, 1),
                ("base is not an ancestor",
                 {dom_reg: base_entries, dom_man: json.dumps(base_entries_man)}, None, 1),
            )
            for name, upstream, changes, expected in cases:
                with self.subTest(case=name):
                    git("checkout", "-q", "--detach", original_base)
                    base = commit(upstream)
                    head = previous if changes is None else commit({"reviewed.txt": "reviewed", **changes})
                    command, _ = self.services(git=git, head=head, base=base)
                    qa_args = ("--qa-evidence-file", str(self.write_qa_evidence(head))) if expected == 0 else ()
                    code, message = self.check_pr(command, *args, *qa_args, head=head)
                    self.assertEqual(code, expected, message)
                    self.assertIn("REVIEW_REQUIRED" if expected else "CI_OK", message)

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

    def unexpanded_matrix_checks(self, test_workflow="test"):
        expanded_names = {
            "probe-cleanup (ubuntu-24.04)",
            "dashboard-template (ubuntu-24.04)",
            "dashboard-template (windows-2022)",
        }
        rows = [
            {"workflow": test_workflow if workflow == "test" else workflow,
             "event": event, "name": name, "state": "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
            if workflow != "test" or name not in expanded_names
        ]
        for job, job_id in (("probe-cleanup", 1), ("dashboard-template", 2)):
            rows.append({
                "workflow": test_workflow, "event": "pull_request", "name": job + " (${{ matrix.os }})",
                "state": "SKIPPED", "link": f"https://github.com/example/example/actions/runs/42/job/{job_id}",
            })
        return rows

    def test_accepts_unexpanded_skipped_matrices_for_studio_scoped_pr(self):
        for workflow in ("test", "loginom-checks"):
            with self.subTest(workflow=workflow):
                command, _ = self.services(checks=self.unexpanded_matrix_checks(workflow),
                                           new_files=[STUDIO_OPS + "shared-browser.mjs"])
                code, message = self.check_pr(command, "--qa-evidence-file", str(self.write_qa_evidence(SHA)))
                self.assertEqual(code, 0, message)
                self.assertIn(f"CI_OK: PR #42 at {SHA}", message)

    def test_rejects_unexpanded_skipped_matrices_outside_studio_scope(self):
        command, _ = self.services(checks=self.unexpanded_matrix_checks(),
                                   new_files=["packages/desktop/src/main/app.ts"])
        code, message = self.check_pr(command)
        self.assertEqual(code, 1, message)
        self.assertIn("CI_FAILED:", message)
        self.assertIn("probe-cleanup (${{ matrix.os }}) (SKIPPED)", message)
        self.assertEqual(message.count("dashboard-template (${{ matrix.os }}) (SKIPPED)"), 1)

    def test_rejects_unexpanded_matrices_with_mixed_states(self):
        for state, expected, diagnostic in (
            ("FAILURE", 1, "CI_FAILED"), ("IN_PROGRESS", 2, "CI_PENDING"), ("SUCCESS", 1, "CI_FAILED"),
        ):
            with self.subTest(state=state):
                rows = self.unexpanded_matrix_checks()
                matrix = next(row for row in rows if row["name"] == "dashboard-template (${{ matrix.os }})")
                rows.append({**matrix, "state": state, "link": matrix["link"] + "0"})
                command, _ = self.services(checks=rows, new_files=[STUDIO_OPS + "shared-browser.mjs"])
                code, message = self.check_pr(command)
                self.assertEqual(code, expected, message)
                self.assertIn(f"{diagnostic}: dashboard-template (ubuntu-24.04) ({state})", message)

    def test_requires_unexpanded_skipped_matrices_to_match_the_reviewed_sha(self):
        command, _ = self.services(
            checks=self.unexpanded_matrix_checks(), new_files=[STUDIO_OPS + "shared-browser.mjs"],
            check_conclusions={"dashboard-template (${{ matrix.os }})": "success"},
        )
        code, message = self.check_pr(command)
        self.assertEqual(code, 1, message)
        self.assertIn("CI_HEAD_MISMATCH: skipped checks do not match the reviewed SHA", message)

    def test_accepts_skipped_non_studio_jobs_for_studio_scoped_pr(self):
        for test_workflow in ("test", "loginom-checks"):
            with self.subTest(workflow=test_workflow):
                rows = [
                    {"workflow": test_workflow if workflow == "test" else workflow,
                     "event": event, "name": name,
                     "state": "SKIPPED" if workflow == "test" and name in gate.STUDIO_SCOPED_SKIPPABLE else "SUCCESS",
                     "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
                    for (workflow, event), names in gate.PR_CHECKS.items() for name in names
                ]
                command, _ = self.services(checks=rows, new_files=[STUDIO_OPS + "shared-browser.mjs"])
                code, message = self.check_pr(command, "--qa-evidence-file", str(self.write_qa_evidence(SHA)))
                self.assertEqual(code, 0, message)
                self.assertIn(f"CI_OK: PR #42 at {SHA}", message)

    def test_studio_scoped_skips_use_pr_diff_after_base_advances(self):
        _, git, commit = self.git_fixture()
        gate_path = "scripts/studio-capabilities/merge-gate.py"
        pr_base = commit({gate_path: "# original gate\n"})
        studio_head = commit({STUDIO_OPS + "feature.mjs": "export {};\n"})
        mixed_head = commit({"packages/desktop/src/main/app.ts": "export {};\n"})
        git("checkout", "-q", "--detach", pr_base)
        live_base = commit({gate_path: "# revised gate\n"})
        fixture = {
            "git": git, "pr_base": pr_base, "base": live_base, "merge_base": pr_base,
            "paths": {"head-retest": []}, "checks": self.unexpanded_matrix_checks(),
        }

        qa_args = ("--qa-evidence-file", str(self.write_qa_evidence(studio_head)))
        for flags, result in (((), f"CI_OK: PR #42 at {studio_head}"), (("--merge",), "MERGE_SHA=" + MERGE_SHA)):
            with self.subTest(flags=flags):
                command, _ = self.services(head=studio_head, **fixture)
                code, message = self.check_pr(command, *qa_args, *flags, head=studio_head)
                self.assertEqual(code, 0, message)
                self.assertIn(result, message)

        command, calls = self.services(head=mixed_head, **fixture)
        qa_file = self.write_qa_evidence(mixed_head)
        code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge", head=mixed_head)
        self.assertEqual(code, 1, message)
        self.assertIn("CI_FAILED:", message)
        self.assertIn("(SKIPPED)", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_rejects_skipped_jobs_when_pr_touches_non_studio_paths(self):
        rows = [
            {"workflow": workflow, "event": event, "name": name,
             "state": "SKIPPED" if workflow == "test" and name in gate.STUDIO_SCOPED_SKIPPABLE else "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
        ]
        command, _ = self.services(checks=rows, new_files=["packages/desktop/src/main/app.ts"])
        code, message = self.check_pr(command)
        self.assertEqual(code, 1, message)
        self.assertIn("CI_FAILED:", message)
        self.assertIn("(SKIPPED)", message)

    def test_rejects_skipped_unit_job_even_for_studio_scoped_pr(self):
        rows = [
            {"workflow": workflow, "event": event, "name": name,
             "state": "SKIPPED" if workflow == "test" and name == "unit" else "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
        ]
        command, _ = self.services(checks=rows, new_files=[STUDIO_OPS + "shared-browser.mjs"])
        code, message = self.check_pr(command)
        self.assertEqual(code, 1, message)
        self.assertIn("CI_FAILED: unit (SKIPPED)", message)

    def test_blocks_ci_ok_and_merge_when_review_threads_are_open(self):
        cases = (
            ("bot thread", review_thread(thread_id="PRRT_bot", author_typename="Bot", author_login="chatgpt-codex-connector")),
            ("owner human thread", review_thread(thread_id="PRRT_owner", author_typename="User", author_login="owner")),
        )
        for label, thread in cases:
            for extra_args in ((), ("--merge",), ("--allow-bot-review-skip",), ("--allow-bot-review-skip", "--merge")):
                with self.subTest(case=label, extra_args=extra_args):
                    command, calls = self.services(review_threads=[thread])
                    code, message = self.check_pr(command, *extra_args)
                    self.assertEqual(code, 1, message)
                    self.assertIn("REVIEW_THREADS_OPEN", message)
                    self.assertNotIn("CI_OK", message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_waits_with_code_2_when_codex_bot_review_is_pending_or_stale(self):
        cases = (
            ("missing Codex comment", None),
            ("code_review running", {
                "code_review": {"commit_sha": SHA, "status": "running", "has_unresolved_findings": None},
            }),
            ("code_review on old SHA", {
                "code_review": {"commit_sha": BASE_SHA, "status": "completed", "has_unresolved_findings": False},
            }),
            ("security_review running", {
                "code_review": {"commit_sha": SHA, "status": "completed", "has_unresolved_findings": False},
                "security_review": {"commit_sha": SHA, "status": "running", "has_unresolved_findings": None},
            }),
        )
        for label, state in cases:
            with self.subTest(case=label):
                command, calls = self.services(codex_state=state)
                code, message = self.check_pr(command, "--merge")
                self.assertEqual(code, 2, message)
                self.assertIn("BOT_REVIEW_PENDING", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

                command_skip, calls_skip = self.services(codex_state=state)
                code_skip, message_skip = self.check_pr(command_skip, "--allow-bot-review-skip", "--merge")
                self.assertEqual(code_skip, 0, message_skip)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message_skip)
                self.assertEqual(calls_skip[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

    def test_blocks_on_codex_unresolved_findings_or_failed_security_review_on_head(self):
        cases = (
            ("unresolved code_review findings", {
                "code_review": {"commit_sha": SHA, "status": "completed", "has_unresolved_findings": True},
            }),
            ("failed security_review on HEAD", {
                "code_review": {"commit_sha": SHA, "status": "completed", "has_unresolved_findings": False},
                "security_review": {"commit_sha": SHA, "status": "failed", "has_unresolved_findings": None},
            }),
        )
        for label, state in cases:
            with self.subTest(case=label):
                command, calls = self.services(codex_state=state)
                code, message = self.check_pr(command, "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("REVIEW_ACTION_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_allows_merge_when_codex_unresolved_flag_is_stale_and_threads_resolved(self):
        resolved_thread = review_thread(
            thread_id="PRRT_codex_resolved",
            is_resolved=True,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            original_commit=SHA,
            last_body="DISMISS: verified false positive",
        )
        command, calls = self.services(
            review_threads=[resolved_thread],
            codex_state={
                "code_review": {
                    "commit_sha": SHA,
                    "status": "completed",
                    "has_any_findings": True,
                    "has_unresolved_findings": True,
                },
            },
        )
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 0, message)
        self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
        self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

    def test_blocks_merge_when_codex_thread_resolved_without_reply(self):
        unreplied_thread = review_thread(
            thread_id="PRRT_codex_unreplied",
            is_resolved=True,
            author_typename="Bot",
            author_login="chatgpt-codex-connector",
            original_commit=SHA,
        )
        command, calls = self.services(
            review_threads=[unreplied_thread],
            codex_state={
                "code_review": {
                    "commit_sha": SHA,
                    "status": "completed",
                    "has_any_findings": True,
                    "has_unresolved_findings": True,
                },
            },
        )
        code, message = self.check_pr(command, "--merge")
        self.assertEqual(code, 1, message)
        self.assertIn("REVIEW_ACTION_REQUIRED", message)
        self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def write_qa_evidence(self, sha=SHA, lines=None):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "qa-evidence.txt"
        content = lines if lines is not None else [
            f"CLI_BUILD=PASS:{sha}",
            f"QA_CONTOUR_A=PASS:{sha}",
            f"QA_CONTOUR_B=PASS:{sha}",
            f"LGP_UNCHANGED=PASS:{sha}",
        ]
        path.write_text("\n".join(content) + "\n", encoding="utf-8")
        return path

    def test_product_pr_requires_valid_qa_evidence_with_and_without_merge(self):
        product_files = [STUDIO_OPS + "feature.mjs"]
        for extra_args in ((), ("--merge",)):
            with self.subTest(mode="missing_qa", extra_args=extra_args):
                command, calls = self.services(new_files=product_files)
                code, message = self.check_pr(command, *extra_args)
                self.assertEqual(code, 1, message)
                self.assertIn("QA_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(mode="empty_diff"):
            command, calls = self.services(new_files=())
            code, message = self.check_pr(command)
            self.assertEqual(code, 1, message)
            self.assertIn("QA_REQUIRED: empty PR diff", message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        qa_file = self.write_qa_evidence(SHA)
        for extra_args, expected in (((), f"CI_OK: PR #42 at {SHA}"), (("--merge",), "MERGE_SHA=" + MERGE_SHA)):
            with self.subTest(mode="valid_qa", extra_args=extra_args):
                command, calls = self.services(new_files=product_files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), *extra_args)
                self.assertEqual(code, 0, message)
                self.assertIn(expected, message)
                if "--merge" in extra_args:
                    self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

    def test_non_product_pr_with_advanced_base_passes_without_qa_and_validates_explicit_qa(self):
        _, git, commit = self.git_fixture()
        original_base = commit({"README.md": "init\n", "packages/app/index.ts": "export {};\n"})
        head = commit({
            "docs/intent/studio-orchestrator.md": "updated\n",
            ".agents/skills/studio-orchestrator/SKILL.md": "updated\n",
            "scripts/studio-capabilities/merge-gate.py": "# gate\n",
            "AGENTS.md": "rules\n",
            "README.md": "readme\n",
        })
        git("checkout", "-q", "--detach", original_base)
        advanced_base = commit({STUDIO_OPS + "unrelated.mjs": "export const unrelatedOp = {};\n"})

        with self.subTest(case="non_product_pr_2102_regression_with_advanced_base"):
            command, calls = self.services(
                git=git, head=head, base=advanced_base, merge_base=original_base, pr_base=original_base,
                paths={"head-retest": []},
            )
            code, message = self.check_pr(command, "--merge", head=head)
            self.assertEqual(code, 0, message)
            self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
            self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", head))

        with self.subTest(case="explicit_qa_file_still_validated_on_non_product_pr"):
            bad_qa = self.write_qa_evidence(head, lines=[f"CLI_BUILD=PASS:{head}"])
            command, calls = self.services(git=git, head=head, base=advanced_base, merge_base=original_base)
            code, message = self.check_pr(command, "--qa-evidence-file", str(bad_qa), "--merge", head=head)
            self.assertEqual(code, 1, message)
            self.assertIn("QA_REQUIRED", message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="mixed_pr_requires_qa"):
            git("checkout", "-q", "--detach", head)
            mixed_head = commit({"docs-extra/note.md": "not under docs/\n"})
            command, calls = self.services(git=git, head=mixed_head, base=advanced_base, merge_base=original_base)
            code, message = self.check_pr(command, "--merge", head=mixed_head)
            self.assertEqual(code, 1, message)
            self.assertIn("QA_REQUIRED", message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_qa_gate_rejects_rebase_carryover_na_and_fail_beats_pass(self):
        _, git, commit = self.git_fixture()
        before = SAMPLE_REGISTRY
        after = self.append_studio_op(before)
        original_base = commit({REGISTRY: before, STUDIO_OPS + "foo.mjs": "export const fooOp = {};"})
        previous = commit({"reviewed.txt": "reviewed"})
        git("checkout", "-q", "--detach", original_base)
        base = commit({REGISTRY: after})
        head = commit({"reviewed.txt": "reviewed", SKILL: "Updated index"})

        with TemporaryDirectory() as directory:
            review_file = Path(directory) / "reviews.txt"
            review_file.write_text(
                f"CURSOR_REVIEW=PASS:{previous}\nCODEX_REVIEW=PASS:{previous}\n", encoding="utf-8",
            )
            qa_old = self.write_qa_evidence(previous)
            qa_head = self.write_qa_evidence(head)
            rebase_args = (
                "--require-code-review", "--review-evidence-file", str(review_file),
                "--allow-trivial-rebase-from", previous,
            )

            with self.subTest(case="trivial_rebase_does_not_transfer_qa"):
                command, calls = self.services(git=git, head=head, base=base)
                code, message = self.check_pr(
                    command, *rebase_args, "--qa-evidence-file", str(qa_old), "--merge", head=head,
                )
                self.assertEqual(code, 1, message)
                self.assertIn("QA_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

            with self.subTest(case="trivial_rebase_passes_with_qa_on_new_head"):
                command, calls = self.services(git=git, head=head, base=base)
                code, message = self.check_pr(
                    command, *rebase_args, "--qa-evidence-file", str(qa_head), "--merge", head=head,
                )
                self.assertEqual(code, 0, message)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message)

        product_files = [STUDIO_OPS + "feature.mjs"]
        all_passes = [f"{key}=PASS:{SHA}" for key in gate.QA_KEYS]

        for label, lines in (
            ("na_instead_of_pass", [
                f"CLI_BUILD=PASS:{SHA}",
                f"QA_CONTOUR_A=NA:{SHA}",
                f"QA_CONTOUR_B=PASS:{SHA}",
                f"LGP_UNCHANGED=PASS:{SHA}",
            ]),
            ("na_alongside_pass", [*all_passes, f"QA_CONTOUR_A=NA:{SHA}:skipped"]),
            ("embedded_pass_marker", [f"quoted {all_passes[0]}", *all_passes[1:]]),
            ("pass_with_trailing_detail", [f"{all_passes[0]}:extra", *all_passes[1:]]),
        ):
            with self.subTest(case=label):
                qa_file = self.write_qa_evidence(SHA, lines=lines)
                command, calls = self.services(new_files=product_files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("QA_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        for key in gate.QA_KEYS:
            for suffix in ("", ":regression-details"):
                with self.subTest(fail_beats_pass=key, suffix=suffix):
                    qa_file = self.write_qa_evidence(SHA, lines=[*all_passes, f"{key}=FAIL:{SHA}{suffix}"])
                    command, calls = self.services(new_files=product_files)
                    code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge")
                    self.assertEqual(code, 1, message)
                    self.assertIn(f"QA_FAILED: {key}=FAIL:{SHA}{suffix}", message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with TemporaryDirectory() as directory:
            missing_file = Path(directory) / "missing.txt"
            invalid_utf8 = Path(directory) / "bad-utf8.txt"
            invalid_utf8.write_bytes(b"\xff")
            for label, bad_path in (
                ("missing_file", missing_file),
                ("directory", Path(directory)),
                ("invalid_utf8", invalid_utf8),
            ):
                with self.subTest(case=label):
                    command, calls = self.services(new_files=product_files)
                    code, message = self.check_pr(command, "--qa-evidence-file", str(bad_path), "--merge")
                    self.assertEqual(code, 1, message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_qa_evidence_validates_contour_b_counters_hashes_and_rejects_extra_lines(self):
        product_files = [STUDIO_OPS + "feature.mjs"]
        all_passes = [f"{key}=PASS:{SHA}" for key in gate.QA_KEYS]
        digest_a = "1" * 64
        digest_b = "2" * 64

        for label, extra in (
            ("canonical_four_lines_only", []),
            ("valid_contour_b_counters_and_hashes", [
                "Save=0",
                "Save As=0",
                "Wizard=0",
                "DEFECT_DATA_LOSS=0",
                "package_saved=false",
                "package_closed=true",
                "logged_out=true",
                f"LGP_SHA256_BEFORE={digest_a}",
                f"LGP_SHA256_AFTER={digest_a}",
                f"LGP_SHA256_BEFORE:copy={digest_b}",
                f"LGP_SHA256_AFTER:copy={digest_b}",
            ]),
        ):
            with self.subTest(valid=label):
                qa_file = self.write_qa_evidence(SHA, lines=[*all_passes, *extra])
                command, _ = self.services(new_files=product_files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge")
                self.assertEqual(code, 0, message)

        fail_cases = (
            ("audit_12_save_1_and_package_closed_false", ["Save=1", "package_closed=false"]),
            ("save_without_byte_change", [f"LGP_SHA256_BEFORE={digest_a}", f"LGP_SHA256_AFTER={digest_a}", "Save=1"]),
            ("save_as_nonzero", ["Save As=1"]),
            ("package_saved_true", ["package_saved=true"]),
            ("hash_mismatch_even_with_save_0", ["Save=0", f"LGP_SHA256_BEFORE={digest_a}", f"LGP_SHA256_AFTER={digest_b}"]),
            ("logged_out_false", ["logged_out=false"]),
            ("wizard_nonzero", ["Wizard=1"]),
            ("defect_data_loss_nonzero", ["DEFECT_DATA_LOSS=1"]),
            ("malformed_save_value", ["Save=0 extra"]),
            ("bad_hash_format", ["LGP_SHA256_BEFORE=not-a-sha256"]),
        )
        for label, extra in fail_cases:
            with self.subTest(qa_failed=label):
                qa_file = self.write_qa_evidence(SHA, lines=[*all_passes, *extra])
                command, calls = self.services(new_files=product_files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("QA_FAILED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        required_cases = (
            ("incomplete_hash_pair", [f"LGP_SHA256_BEFORE={digest_a}"]),
            ("unrecognized_extra_note", ["extra_note=ok"]),
            ("unrecognized_save_count_alias", ["SaveCount=1"]),
            ("other_sha_pass_line", [f"CLI_BUILD=PASS:{BASE_SHA}"]),
        )
        for label, extra in required_cases:
            with self.subTest(qa_required=label):
                qa_file = self.write_qa_evidence(SHA, lines=[*all_passes, *extra])
                command, calls = self.services(new_files=product_files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_file), "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("QA_REQUIRED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_detached_worktree_fallback_push_against_bare_repo(self):
        skill_text = (gate.ROOT / ".agents/skills/studio-orchestrator/SKILL.md").read_text(encoding="utf-8")
        for required in (
            "CLI_BUILD=PASS:",
            "QA_CONTOUR_A=PASS:",
            "QA_CONTOUR_B=PASS:",
            "LGP_UNCHANGED=PASS:",
            "--qa-evidence-file",
            "git worktree add --detach",
            "git hash-object scripts/studio-capabilities/merge-gate.py",
            "origin/studio-capabilities:scripts/studio-capabilities/merge-gate.py",
            "git push origin HEAD:refs/heads/studio-capabilities",
        ):
            self.assertIn(required, skill_text)
        self.assertNotIn("git push origin studio-capabilities", skill_text)

        def git_in(cwd, *args, check=True):
            return subprocess.run(
                ("git", *args), cwd=cwd, capture_output=True, text=True, check=check, timeout=30,
            )

        with TemporaryDirectory() as directory:
            root = Path(directory)
            bare = root / "origin.git"
            work = root / "work"
            other = root / "other"
            wt1 = root / "wt-merge-1"
            wt2 = root / "wt-merge-2"

            git_in(root, "init", "--bare", "-q", "-b", "studio-capabilities", str(bare))
            git_in(root, "clone", "-q", str(bare), str(work))
            git_in(work, "config", "user.name", "Test")
            git_in(work, "config", "user.email", "test@example.invalid")
            git_in(work, "checkout", "-q", "-b", "studio-capabilities")
            (work / "README.md").write_text("base\n", encoding="utf-8")
            git_in(work, "add", "README.md")
            git_in(work, "commit", "-qm", "base")
            git_in(work, "push", "-q", "-u", "origin", "studio-capabilities")

            git_in(work, "checkout", "-q", "-b", "pr-1", "origin/studio-capabilities")
            (work / "pr1.txt").write_text("pr1\n", encoding="utf-8")
            git_in(work, "add", "pr1.txt")
            git_in(work, "commit", "-qm", "pr1")
            pr1_sha = git_in(work, "rev-parse", "HEAD").stdout.strip()

            git_in(work, "checkout", "-q", "-b", "pr-2", "origin/studio-capabilities")
            (work / "pr2.txt").write_text("pr2\n", encoding="utf-8")
            git_in(work, "add", "pr2.txt")
            git_in(work, "commit", "-qm", "pr2")
            pr2_sha = git_in(work, "rev-parse", "HEAD").stdout.strip()

            git_in(work, "worktree", "add", "--detach", "-q", str(wt1), "origin/studio-capabilities")
            git_in(wt1, "merge", "--no-ff", "-qm", "Merge PR 1", pr1_sha)
            merge1_sha = git_in(wt1, "rev-parse", "HEAD").stdout.strip()
            push_ok = git_in(wt1, "push", "origin", "HEAD:refs/heads/studio-capabilities", check=False)
            self.assertEqual(push_ok.returncode, 0, push_ok.stderr)
            remote_after_ok = git_in(bare, "rev-parse", "refs/heads/studio-capabilities").stdout.strip()
            self.assertEqual(remote_after_ok, merge1_sha)

            git_in(work, "fetch", "-q", "origin", "studio-capabilities")
            git_in(work, "worktree", "add", "--detach", "-q", str(wt2), "origin/studio-capabilities")

            git_in(root, "clone", "-q", "-b", "studio-capabilities", str(bare), str(other))
            git_in(other, "config", "user.name", "Other")
            git_in(other, "config", "user.email", "other@example.invalid")
            (other / "concurrent.txt").write_text("concurrent\n", encoding="utf-8")
            git_in(other, "add", "concurrent.txt")
            git_in(other, "commit", "-qm", "concurrent")
            git_in(other, "push", "-q", "origin", "studio-capabilities")
            concurrent_sha = git_in(other, "rev-parse", "HEAD").stdout.strip()

            git_in(wt2, "merge", "--no-ff", "-qm", "Merge PR 2", pr2_sha)
            push_rejected = git_in(wt2, "push", "origin", "HEAD:refs/heads/studio-capabilities", check=False)
            self.assertNotEqual(push_rejected.returncode, 0, "diverged remote push must be rejected without --force")
            remote_after_reject = git_in(bare, "rev-parse", "refs/heads/studio-capabilities").stdout.strip()
            self.assertEqual(remote_after_reject, concurrent_sha)

    def write_node_evidence(self, sha=SHA, *, build_sha256="1" * 64, external_write=False,
                            worker_overrides=None, reviewer_overrides=None, same_file=False,
                            copy_bytes=False, worker_runs=None, reviewer_runs=None,
                            worker_multi=None, reviewer_multi=None, evidence_overrides=None,
                            relative_paths=False, scenario="dw-case-1",
                            per_run_dirs=False, write_requests=False,
                            worker_request_overrides=None, reviewer_request_overrides=None):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)

        def write_request(report_path, role, report_runs, idx, request_overrides):
            if not write_requests:
                return
            req = {
                "command": "start",
                "head": sha,
                "scenarios": ",".join(row["scenario"] for row in report_runs if isinstance(row.get("scenario"), str)),
                "pair": "/remote/qa-runner/pair",
                "build": "/remote/qa-runner/build",
                "prepare_only": False,
                "cases": None,
                "cold": True,
                "viewport": "1280x800",
                "case_root": None,
                "host_load_max": 10.0,
                "spacing": 60.0,
                "role": role,
                "model": "openai/gpt-6.1-terra",
                "variant": "high",
                "build_sha256": build_sha256,
                "expected_url": None,
                "batch_budget_seconds": 5100,
                "model_timeout": None,
                "out": f"/remote/qa-runner/runs/{role}-{idx + 1}",
            }
            override = None
            if isinstance(request_overrides, list):
                override = request_overrides[idx] if idx < len(request_overrides) else None
            elif isinstance(request_overrides, dict):
                override = request_overrides
            if override:
                for key, value in override.items():
                    if value is OMIT_KEY:
                        req.pop(key, None)
                    else:
                        req[key] = value
            (report_path.parent / "request.json").write_text(json.dumps(req), encoding="utf-8")

        def make_run(scenario="dw-case-1", status="PASS", overrides=None):
            run = {
                "scenario": scenario,
                "status": status,
                "model": "openai/gpt-6.1-terra/high",
                "save": "PASS",
                "cold": "PASS",
                "cleanup": "both PASS",
            }
            if status == "FAIL":
                run["failure_class"] = "UI_TIMEOUT"
            if external_write and status == "PASS":
                run["external_write_audit"] = "PASS"
                run["cold_exports_executed"] = 0
                run["external_audit_source"] = "automated"
            if overrides:
                run.update(overrides)
            return run

        def make_report(role, account, runs, started=1700000000.0, overrides=None):
            timings = []
            if external_write:
                for row in runs:
                    if row.get("status") != "PASS" or row.get("external_write_audit") != "PASS":
                        continue
                    for phase_name in (
                        "setup", "source-package", "dw-reset", "dw-snapshot-before", "dw-count-before",
                        "fixture-oracle", "model", "fs-expected", "oracle-1", "dw-snapshot-after",
                        "dw-count-after", "cold", "cold-inputs-audit", "dw-snapshot-after-cold",
                        "dw-count-after-cold",
                    ):
                        phase_started = started + 2 * len(timings)
                        timings.append({
                            "name": phase_name, "scenario": row.get("scenario"),
                            "started": phase_started, "finished": phase_started + 1,
                        })
            report = {
                "head": sha,
                "tree": "c" * 40,
                "phase": "complete",
                "started": started,
                "finished": started + 100.0,
                "metadata": {"sourceCommit": sha, "sourceDirty": False},
                "build_sha256": build_sha256,
                "role": role,
                "account": account,
                "runs": runs,
                "phase_timings": timings,
            }
            if overrides:
                report.update(overrides)
            return report

        def report_file_path(role, idx=None):
            if per_run_dirs:
                folder = root / (f"{role}-attempt-{idx + 1}" if idx is not None else f"{role}-run")
                folder.mkdir(parents=True, exist_ok=True)
                return folder / "results.json"
            if idx is not None:
                return root / f"{role}-attempt-{idx + 1}.json"
            return root / f"{role}-results.json"

        def write_role(role, account, default_runs, multi, overrides, request_overrides):
            base_ts = 1700000000.0 if role == "worker" else 1700001000.0
            if multi is not None:
                paths = []
                for idx, item in enumerate(multi):
                    p = report_file_path(role, idx)
                    p.write_text(json.dumps(make_report(role, account, item, started=base_ts + idx * 10.0, overrides=overrides)), encoding="utf-8")
                    write_request(p, role, item, idx, request_overrides)
                    paths.append(p)
                return paths
            runs = default_runs if default_runs is not None else [make_run(scenario) for _ in range(3)]
            # Default fixture splits repeated runs for one scenario into 3 distinct attempt files.
            seen = set()
            has_dup = any((r.get("scenario") in seen) or (seen.add(r.get("scenario")) and False) for r in runs)
            if has_dup and not (evidence_overrides or {}).get("keep_single_file"):
                paths = []
                for idx, item in enumerate(runs):
                    p = report_file_path(role, idx)
                    p.write_text(json.dumps(make_report(role, account, [item], started=base_ts + idx * 10.0, overrides=overrides)), encoding="utf-8")
                    write_request(p, role, [item], idx, request_overrides)
                    paths.append(p)
                return paths
            p = report_file_path(role)
            p.write_text(json.dumps(make_report(role, account, runs, started=base_ts, overrides=overrides)), encoding="utf-8")
            write_request(p, role, runs, 0, request_overrides)
            return [p]

        worker_paths = write_role(
            "worker", "worker-acc", worker_runs, worker_multi, worker_overrides, worker_request_overrides,
        )
        if (evidence_overrides or {}).get("duplicate_within_role"):
            c2 = root / "worker-copy-2.json"
            c3 = root / "worker-copy-3.json"
            c2.write_bytes(worker_paths[0].read_bytes())
            c3.write_bytes(worker_paths[0].read_bytes())
            worker_paths = [worker_paths[0], c2, c3]
        if same_file:
            reviewer_paths = list(worker_paths)
        elif copy_bytes:
            rev_p = root / "reviewer-copy.json"
            rev_p.write_bytes(worker_paths[0].read_bytes())
            reviewer_paths = [rev_p]
        else:
            reviewer_paths = write_role(
                "reviewer", "reviewer-acc", reviewer_runs, reviewer_multi, reviewer_overrides, reviewer_request_overrides,
            )

        def encode(paths):
            if relative_paths:
                return [str(p.relative_to(root)) for p in paths]
            return [str(p) for p in paths]

        evidence = {
            "reviewed_sha": sha,
            "cli_build_sha256": build_sha256,
            "external_write": external_write,
            "required_scenarios": [scenario],
            "worker_results": encode(worker_paths),
            "reviewer_results": encode(reviewer_paths),
        }
        if evidence_overrides:
            for key, value in evidence_overrides.items():
                if key in ("keep_single_file", "duplicate_within_role"):
                    continue
                evidence[key] = value
        evidence_path = root / "node-evidence.json"
        evidence_path.write_text(json.dumps(evidence), encoding="utf-8")
        return evidence_path

    def test_diff_path_qa_routing_for_studio_node_mixed_and_skill_md(self):
        node_files = [
            "packages/loginom-runtime/client/lib/imports-warehouse-node.mjs",
            "packages/product/skills/loginom-automation/references/nodes/imports.warehouse.md",
        ]
        node_ev = self.write_node_evidence(SHA, relative_paths=True)
        qa_ev = self.write_qa_evidence(SHA)

        with self.subTest(case="node_only_passes_with_node_evidence_only"):
            command, calls = self.services(new_files=node_files)
            code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
            self.assertEqual(code, 0, message)
            self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
            self.assertEqual(calls[-3], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

        with self.subTest(case="node_only_fails_without_node_evidence"):
            command, calls = self.services(new_files=node_files)
            code, message = self.check_pr(command, "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="studio_support_and_test_files_route_to_studio_only"):
            studio_paths = [
                "packages/loginom-runtime/client/test/support/studio-live-sqlite-manage.mjs",
                "packages/loginom-runtime/client/test/support/package-cleanup-bridge.mjs",
                "packages/loginom-runtime/client/test/scheduler-jobs.test.mjs",
                "packages/loginom-runtime/client/test/scenario-preview.test.mjs",
                "packages/loginom-runtime/client/test/no-package-autosave.test.mjs",
            ]
            command, _ = self.services(new_files=studio_paths)
            code, message = self.check_pr(command, "--qa-evidence-file", str(qa_ev), "--merge")
            self.assertEqual(code, 0, message)

        with self.subTest(case="exports_warehouse_docs_and_test_do_not_trigger_external_write"):
            for non_handler_files in (
                ["packages/loginom-runtime/client/test/exports-warehouse-guards.test.mjs"],
                ["scripts/node-acceptance/dw-firebird-audit.mjs"],
            ):
                command, _ = self.services(new_files=non_handler_files)
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 0, f"{non_handler_files}: {message}")

        with self.subTest(case="control_condition_and_supernode_client_tests_route_to_node_only"):
            for node_only_files in (
                [
                    "packages/loginom-runtime/client/lib/control-condition-node.mjs",
                    "packages/loginom-runtime/client/test/control-condition.test.mjs",
                ],
                [
                    "packages/loginom-runtime/client/lib/supernode-node.mjs",
                    "packages/loginom-runtime/client/test/supernode.test.mjs",
                    "packages/loginom-runtime/client/test/supernode-input-context.test.mjs",
                    "packages/loginom-runtime/client/test/supernode-leave-context.test.mjs",
                ],
            ):
                command, _ = self.services(new_files=node_only_files)
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 0, f"{node_only_files}: {message}")

        with self.subTest(case="node_client_tests_mixed_with_studio_or_skill_require_both"):
            for mixed_node_files in (
                [
                    "packages/loginom-runtime/client/lib/supernode-node.mjs",
                    "packages/loginom-runtime/client/test/supernode.test.mjs",
                    STUDIO_OPS + "feature.mjs",
                ],
                [
                    "packages/loginom-runtime/client/lib/control-condition-node.mjs",
                    "packages/loginom-runtime/client/test/control-condition.test.mjs",
                    SKILL,
                ],
            ):
                command, _ = self.services(new_files=mixed_node_files)
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 1, f"{mixed_node_files}: {message}")
                self.assertIn("QA_REQUIRED", message)

                command, _ = self.services(new_files=mixed_node_files)
                code, message = self.check_pr(
                    command, "--qa-evidence-file", str(qa_ev), "--node-evidence-file", str(node_ev), "--merge",
                )
                self.assertEqual(code, 0, f"{mixed_node_files}: {message}")

        with self.subTest(case="unknown_client_tests_still_fail_closed_to_studio"):
            for unknown_test in (
                "packages/loginom-runtime/client/test/unknown-feature.test.mjs",
                "packages/loginom-runtime/client/test/supernode-helper.mjs",
                "packages/loginom-runtime/client/test/support/supernode.mjs",
                "packages/loginom-runtime/client/test/node-output-context.test.mjs",
            ):
                command, _ = self.services(new_files=[unknown_test])
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 1, f"{unknown_test}: {message}")
                self.assertIn("QA_REQUIRED", message)

        with self.subTest(case="mixed_pr_requires_both_studio_and_node_evidence"):
            mixed_files = [STUDIO_OPS + "connection-dw.mjs", node_files[0]]
            for label, args, expected_err in (
                ("missing_studio", ("--node-evidence-file", str(node_ev)), "QA_REQUIRED"),
                ("missing_node", ("--qa-evidence-file", str(qa_ev)), "NODE_QA_REQUIRED"),
            ):
                command, calls = self.services(new_files=mixed_files)
                code, message = self.check_pr(command, *args, "--merge")
                self.assertEqual(code, 1, f"{label}: {message}")
                self.assertIn(expected_err, message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

            command, _ = self.services(new_files=mixed_files)
            code, message = self.check_pr(
                command, "--qa-evidence-file", str(qa_ev), "--node-evidence-file", str(node_ev), "--merge",
            )
            self.assertEqual(code, 0, message)

        with self.subTest(case="unknown_product_path_and_skill_alone_require_studio_qa"):
            for files in (
                ["packages/app/index.ts"],
                [SKILL],
                ["packages/loginom-runtime/client/lib/workspace-ui.mjs"],
                ["packages/loginom-runtime/client/lib/package-persistence.mjs"],
            ):
                command, _ = self.services(new_files=files)
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("QA_REQUIRED", message)

            for files in (
                ["packages/loginom-runtime/client/lib/workspace-ui.mjs"],
                ["packages/loginom-runtime/client/lib/package-persistence.mjs"],
            ):
                command, _ = self.services(new_files=files)
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_ev), "--merge")
                self.assertEqual(code, 0, f"{files}: {message}")

        with self.subTest(case="skill_always_requires_studio_qa_even_with_node_changes"):
            for companion in (node_files[0], "packages/loginom-runtime/client/test/exports-warehouse-guards.test.mjs"):
                command, _ = self.services(new_files=[SKILL, companion])
                code, message = self.check_pr(command, "--node-evidence-file", str(node_ev), "--merge")
                self.assertEqual(code, 1, f"{companion}: {message}")
                self.assertIn("QA_REQUIRED", message)

                command, _ = self.services(new_files=[SKILL, companion])
                code, message = self.check_pr(
                    command, "--qa-evidence-file", str(qa_ev), "--node-evidence-file", str(node_ev), "--merge",
                )
                self.assertEqual(code, 0, f"{companion}: {message}")

            command, _ = self.services(new_files=[SKILL, STUDIO_OPS + "feature.mjs"])
            code, message = self.check_pr(command, "--qa-evidence-file", str(qa_ev), "--merge")
            self.assertEqual(code, 0, message)

        with self.subTest(case="acceptance_harness_tests_only_skip_live_qa"):
            command, _ = self.services(new_files=["scripts/node-acceptance/tests/dw-write-audit.test.mjs"])
            code, message = self.check_pr(command, "--merge")
            self.assertEqual(code, 0, message)

            command, _ = self.services(new_files=[
                "scripts/node-acceptance/tests/dw-write-audit.test.mjs",
                "scripts/node-acceptance/run-check.py",
            ])
            code, message = self.check_pr(command, "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message)

            command, _ = self.services(new_files=["scripts/node-acceptance/tests/helper.py"])
            code, message = self.check_pr(command, "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message)

    def test_external_write_paths_require_node_evidence_even_with_studio_evidence(self):
        qa_ev = self.write_qa_evidence(SHA)
        for path in (
            "node-warehouse-export.mjs", "dw-warehouse-export.mjs", "database-export.mjs",
            "exports-odbc/handler.mjs", "node-exports-odbc.mjs",
        ):
            with self.subTest(path=path):
                command, calls = self.services(new_files=[CLIENT_LIB + path])
                code, message = self.check_pr(command, "--qa-evidence-file", str(qa_ev), "--merge")
                self.assertEqual(code, 1, message)
                self.assertIn("NODE_QA_REQUIRED: provide --node-evidence-file", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_warehouse_export_paths_match_real_explicit_case_selection(self):
        select = run_path(str(gate.ROOT / "scripts/node-acceptance/required-checks.py"))["select_with_explicit"]
        for path in (
            WAREHOUSE_EXPORT,
            CLIENT_LIB + "node-warehouse-export.mjs",
            CLIENT_LIB + "dw-warehouse-export.mjs",
            CLIENT_LIB + "warehouse-report-export.mjs",
            CLIENT_LIB + "export-to-warehouse.mjs",
            NODE_REFERENCES + "exports.warehouse.md",
            NODE_REFERENCES + "exports.warehouse.audit.md",
        ):
            with self.subTest(path=path):
                self.assertEqual(gate.external_write_scenario_for_path(path), "exports-warehouse")
                self.assertIn("exports-warehouse", select([path])[2])

        studio_path = STUDIO_OPS + "warehouse-export.mjs"
        self.assertFalse(gate.is_external_write_path(studio_path))
        self.assertIsNone(gate.external_write_scenario_for_path(studio_path))
        self.assertEqual(select([studio_path])[2], ["s1"])
        self.assertFalse(gate.is_external_write_path(CLIENT_LIB + "warehouse/archive-export.mjs"))

    def test_node_evidence_accepts_verified_non_cold_negative_scenarios(self):
        import_files = [CLIENT_LIB + "imports-warehouse-node.mjs"]
        for scenario_name, (expected_cold, expected_csv) in sorted(gate.NON_COLD_NEGATIVE_SCENARIOS.items()):
            with self.subTest(scenario=scenario_name):
                row = {
                    "scenario": scenario_name,
                    "status": "PASS",
                    "model": gate.NODE_MODEL_ID,
                    "save": "PASS",
                    "cold": expected_cold,
                    "csv": expected_csv,
                    "cleanup": "main PASS",
                }
                ev = self.write_node_evidence(
                    SHA,
                    scenario=scenario_name,
                    worker_runs=[dict(row) for _ in range(3)],
                    reviewer_runs=[dict(row) for _ in range(3)],
                    per_run_dirs=True,
                    write_requests=True,
                )
                command, calls = self.services(new_files=import_files, explicit_cases=[scenario_name])
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 0, f"{scenario_name}: {message}")
                self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="mixed_executor_bundle_with_s1_linreg_short_throw1"):
            qa_ev = self.write_qa_evidence(SHA)
            attempt_rows = [
                {
                    "scenario": "s1",
                    "status": "PASS",
                    "model": gate.NODE_MODEL_ID,
                    "save": "PASS",
                    "cold": "PASS",
                    "cleanup": "both PASS",
                },
                {
                    "scenario": "linreg-short",
                    "status": "PASS",
                    "model": gate.NODE_MODEL_ID,
                    "save": "PASS",
                    "cold": "— (expected execution error)",
                    "csv": "— (expected execution error)",
                    "cleanup": "main PASS",
                },
                {
                    "scenario": "throw1",
                    "status": "PASS",
                    "model": gate.NODE_MODEL_ID,
                    "save": "PASS",
                    "cold": "— (expected execution error)",
                    "csv": "— (expected execution error)",
                    "cleanup": "main PASS",
                },
            ]
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[dict(row) for row in attempt_rows] for _ in range(3)],
                reviewer_multi=[[dict(row) for row in attempt_rows] for _ in range(3)],
                evidence_overrides={"required_scenarios": ["s1", "linreg-short", "throw1"]},
                per_run_dirs=True,
                write_requests=True,
            )
            command, calls = self.services(
                new_files=[CLIENT_LIB + "executor.mjs"],
                explicit_cases=["s1", "linreg-short", "throw1"],
            )
            code, message = self.check_pr(
                command,
                "--qa-evidence-file", str(qa_ev),
                "--node-evidence-file", str(ev),
                "--merge",
            )
            self.assertEqual(code, 0, message)
            self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        neg_pair = [
            {
                "scenario": "linreg-short",
                "status": "PASS",
                "model": gate.NODE_MODEL_ID,
                "save": "PASS",
                "cold": "— (expected execution error)",
                "csv": "— (expected execution error)",
                "cleanup": "main PASS",
            },
            {
                "scenario": "throw1",
                "status": "PASS",
                "model": gate.NODE_MODEL_ID,
                "save": "PASS",
                "cold": "— (expected execution error)",
                "csv": "— (expected execution error)",
                "cleanup": "main PASS",
            },
        ]

        with self.subTest(case="explicit_linreg_short_and_throw1_with_clean_per_run_requests"):
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                reviewer_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                evidence_overrides={"required_scenarios": ["linreg-short", "throw1"]},
                per_run_dirs=True,
                write_requests=True,
                relative_paths=True,
            )
            command, calls = self.services(
                new_files=import_files,
                explicit_cases=["linreg-short", "throw1"],
            )
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)
            self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="short_hex_head_and_null_build_sha256_in_request_json"):
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                reviewer_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                evidence_overrides={"required_scenarios": ["linreg-short", "throw1"]},
                per_run_dirs=True,
                write_requests=True,
                worker_request_overrides={"head": SHA[:7], "build_sha256": None},
                reviewer_request_overrides={"head": SHA[:10], "build_sha256": None},
            )
            command, calls = self.services(
                new_files=import_files,
                explicit_cases=["linreg-short", "throw1"],
            )
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)
            self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="literal_head_in_request_json_passes_with_resolved_results_head"):
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                reviewer_multi=[[dict(row) for row in neg_pair] for _ in range(3)],
                evidence_overrides={"required_scenarios": ["linreg-short", "throw1"]},
                per_run_dirs=True,
                write_requests=True,
                worker_request_overrides={"head": "HEAD"},
                reviewer_request_overrides={"head": "HEAD"},
            )
            command, calls = self.services(
                new_files=import_files,
                explicit_cases=["linreg-short", "throw1"],
            )
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)
            self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="two_of_three_pass_with_transient_fail_and_clean_requests"):
            linreg_pass = dict(neg_pair[0])
            linreg_fail = {
                "scenario": "linreg-short",
                "status": "FAIL",
                "model": gate.NODE_MODEL_ID,
                "failure_class": "UI_TIMEOUT",
                "cleanup": "main PASS",
            }
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[dict(linreg_pass), dict(linreg_pass), dict(linreg_fail)],
                reviewer_runs=[dict(linreg_pass) for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)
            self.assertTrue(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_node_evidence_rejects_invalid_or_spoofed_non_cold_negative_runs(self):
        import_files = [CLIENT_LIB + "imports-warehouse-node.mjs"]

        def neg_row(scenario, **extra):
            row = {
                "scenario": scenario,
                "status": "PASS",
                "model": gate.NODE_MODEL_ID,
                "save": "PASS",
                "cold": "— (expected execution error)",
                "csv": "— (expected execution error)",
                "cleanup": "main PASS",
            }
            row.update(extra)
            return row

        def assert_rejected(label, row, *, files=import_files, explicit_cases=None,
                            external_write=False, evidence_overrides=None,
                            per_run_dirs=True, write_requests=True,
                            worker_request_overrides=None, reviewer_request_overrides=None):
            scenario = row["scenario"]
            cases = [scenario] if explicit_cases is None else explicit_cases
            overrides = dict(evidence_overrides or {})
            overrides.setdefault("required_scenarios", [scenario])
            with self.subTest(case=label):
                ev = self.write_node_evidence(
                    SHA,
                    scenario=scenario,
                    external_write=external_write,
                    worker_runs=[dict(row) for _ in range(3)],
                    reviewer_runs=[dict(row) for _ in range(3)],
                    evidence_overrides=overrides,
                    per_run_dirs=per_run_dirs,
                    write_requests=write_requests,
                    worker_request_overrides=worker_request_overrides,
                    reviewer_request_overrides=reviewer_request_overrides,
                )
                command, calls = self.services(new_files=files, explicit_cases=cases)
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 1, f"{label}: {message}")
                self.assertIn("NODE_QA_REQUIRED", message, f"{label}: {message}")
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        for scenario in ("s1", "s3", "s5", "n18", "n19", "n20", "unknown-negative-case", "Linreg-Short"):
            assert_rejected(f"non_negative_{scenario}", neg_row(scenario))

        for label, cold, csv in (
            ("s1_refusal_markers", "— (expected refusal)", "— (expected refusal)"),
            ("s1_lgd_corrupt_markers", "— (negative case)", "— (checksum refusal)"),
            ("s1_rejection_markers", "— (expected rejection)", "— (expected rejection)"),
        ):
            assert_rejected(label, neg_row("s1", cold=cold, csv=csv))

        for bad_cold in (
            "PASS", "— (expected refusal)", "— (negative case)",
            "— (expected rejection)", "—", "", None,
        ):
            assert_rejected(f"linreg_short_bad_cold_{bad_cold!r}", neg_row("linreg-short", cold=bad_cold))

        for bad_csv in (
            "PASS", "— (expected refusal)", "— (checksum refusal)",
            "— (expected rejection)", "—", "", None,
        ):
            assert_rejected(f"linreg_short_bad_csv_{bad_csv!r}", neg_row("linreg-short", csv=bad_csv))

        missing_csv = neg_row("linreg-short")
        del missing_csv["csv"]
        assert_rejected("linreg_short_missing_csv", missing_csv)

        for bad_save in ("—", "0", "FAIL", None):
            assert_rejected(f"linreg_short_bad_save_{bad_save!r}", neg_row("linreg-short", save=bad_save))

        for bad_cleanup in ("both PASS", "main PASS (reopened binding)", "—", "FAIL", "", None):
            assert_rejected(f"linreg_short_bad_cleanup_{bad_cleanup!r}", neg_row("linreg-short", cleanup=bad_cleanup))

        assert_rejected(
            "linreg_short_spoofed_cold_pass",
            neg_row("linreg-short", cold="PASS", csv="PASS", cleanup="both PASS"),
        )
        assert_rejected(
            "lgd_corrupt_swapped_markers",
            neg_row("lgd-corrupt", cold="— (checksum refusal)", csv="— (negative case)"),
        )
        assert_rejected(
            "lgd_corrupt_wrong_category",
            neg_row("lgd-corrupt", cold="— (expected execution error)", csv="— (expected execution error)"),
        )
        assert_rejected(
            "excel_export_xls_wrong_category",
            neg_row("excel-export-xls", cold="— (expected execution error)", csv="— (expected execution error)"),
        )
        assert_rejected(
            "exports_warehouse_never_skips_cold",
            neg_row(
                "exports-warehouse",
                external_write_audit="PASS",
                cold_exports_executed=0,
                external_audit_source="automated",
            ),
            files=[WAREHOUSE_EXPORT],
            explicit_cases=["exports-warehouse"],
            external_write=True,
        )
        assert_rejected(
            "forced_external_linreg_short_never_skips_cold",
            neg_row(
                "linreg-short",
                external_write_audit="PASS",
                cold_exports_executed=0,
                external_audit_source="automated",
            ),
            external_write=True,
            evidence_overrides={"external_write_scenarios": ["linreg-short"]},
        )

        # (a) Non-cold negative exceptions require explicit_cases from required-checks.py.
        assert_rejected(
            "empty_explicit_cases_imports_database_rejects_non_cold_linreg_short",
            neg_row("linreg-short"),
            files=[CLIENT_LIB + "imports-database-node.mjs"],
            explicit_cases=[],
        )

        with self.subTest(case="non_matching_explicit_cases_rejects_extra_non_cold_linreg_short"):
            mixed_rows = [
                {
                    "scenario": "s1",
                    "status": "PASS",
                    "model": gate.NODE_MODEL_ID,
                    "save": "PASS",
                    "cold": "PASS",
                    "cleanup": "both PASS",
                },
                neg_row("linreg-short"),
            ]
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[dict(row) for row in mixed_rows] for _ in range(3)],
                reviewer_multi=[[dict(row) for row in mixed_rows] for _ in range(3)],
                evidence_overrides={"required_scenarios": ["s1", "linreg-short"]},
                per_run_dirs=True,
                write_requests=True,
            )
            command, calls = self.services(new_files=import_files, explicit_cases=["s1"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="missing_obligations_direct_call_rejects_non_cold_linreg_short"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            with self.assertRaisesRegex(RuntimeError, "NODE_QA_REQUIRED"):
                gate.verify_node_evidence(
                    ev, SHA, {CLIENT_LIB + "imports-database-node.mjs"}, obligations=None,
                )

        # (b) Every non-cold negative PASS run requires a validated, unshared sibling request.json.
        assert_rejected("missing_request_json", neg_row("linreg-short"), write_requests=False)

        with self.subTest(case="single_reviewer_attempt_missing_request_json"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            (ev.parent / "reviewer-attempt-3" / "request.json").unlink()
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        for label, raw_content in (
            ("invalid_request_json_syntax", "{not-json"),
            ("non_object_request_json", "[]"),
        ):
            with self.subTest(case=label):
                ev = self.write_node_evidence(
                    SHA,
                    scenario="linreg-short",
                    worker_runs=[neg_row("linreg-short") for _ in range(3)],
                    reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                    per_run_dirs=True,
                    write_requests=True,
                )
                (ev.parent / "worker-attempt-1" / "request.json").write_text(raw_content, encoding="utf-8")
                command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 1, f"{label}: {message}")
                self.assertIn("NODE_QA_REQUIRED", message, f"{label}: {message}")
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        for label, override in (
            ("request_cases_override", {"cases": "/tmp/operator"}),
            ("request_cases_empty_string", {"cases": ""}),
            ("request_missing_cases_key", {"cases": OMIT_KEY}),
            ("request_case_root_override", {"case_root": "/tmp/root"}),
            ("request_case_root_empty_string", {"case_root": ""}),
            ("request_missing_case_root_key", {"case_root": OMIT_KEY}),
            ("request_wrong_command", {"command": "wait"}),
            ("request_cold_false", {"cold": False}),
            ("request_cold_int_one", {"cold": 1}),
            ("request_prepare_only_true", {"prepare_only": True}),
            ("request_prepare_only_int_zero", {"prepare_only": 0}),
            ("request_wrong_build_sha256", {"build_sha256": "2" * 64}),
            ("request_empty_build_sha256", {"build_sha256": ""}),
            ("request_missing_head_key", {"head": OMIT_KEY}),
        ):
            assert_rejected(label, neg_row("linreg-short"), worker_request_overrides=override)

        assert_rejected(
            "request_wrong_role_worker",
            neg_row("linreg-short"),
            worker_request_overrides={"role": "reviewer"},
        )
        assert_rejected(
            "request_wrong_role_reviewer",
            neg_row("linreg-short"),
            reviewer_request_overrides={"role": "worker"},
        )

        for bad_head in (
            "b" * 40, "bbbbbbb", "merge-gate-noncold", "studio-capabilities",
            "head", "HEAD~1", "HEAD^", "HEAD ",
            SHA[:6], SHA + "a", SHA[:10].upper(), "", None, 123, True,
        ):
            assert_rejected(
                f"request_bad_head_{bad_head!r}",
                neg_row("linreg-short"),
                worker_request_overrides={"head": bad_head},
            )

        with self.subTest(case="literal_head_with_mismatched_results_head_rejected"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
                worker_overrides={"head": "b" * 40},
                worker_request_overrides={"head": "HEAD"},
                reviewer_request_overrides={"head": "HEAD"},
            )
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        for bad_scenarios in ("", "   ", None, ["linreg-short"], "s1", "linreg-short,"):
            assert_rejected(
                f"request_bad_scenarios_{bad_scenarios!r}",
                neg_row("linreg-short"),
                worker_request_overrides={"scenarios": bad_scenarios},
            )

        with self.subTest(case="shared_dir_two_worker_reports_one_request_json"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            evidence = json.loads(ev.read_text(encoding="utf-8"))
            shared_path = ev.parent / "worker-attempt-1" / "results-2.json"
            old_path = Path(evidence["worker_results"][1])
            shared_path.write_bytes(old_path.read_bytes())
            evidence["worker_results"][1] = str(shared_path)
            ev.write_text(json.dumps(evidence), encoding="utf-8")
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="shared_dir_worker_and_reviewer_reports_one_request_json"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            evidence = json.loads(ev.read_text(encoding="utf-8"))
            shared_path = ev.parent / "worker-attempt-1" / "reviewer-results-1.json"
            old_path = Path(evidence["reviewer_results"][0])
            shared_path.write_bytes(old_path.read_bytes())
            evidence["reviewer_results"][0] = str(shared_path)
            ev.write_text(json.dumps(evidence), encoding="utf-8")
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="shared_symlinked_request_json_across_two_dirs"):
            ev = self.write_node_evidence(
                SHA,
                scenario="linreg-short",
                worker_runs=[neg_row("linreg-short") for _ in range(3)],
                reviewer_runs=[neg_row("linreg-short") for _ in range(3)],
                per_run_dirs=True,
                write_requests=True,
            )
            req2 = ev.parent / "worker-attempt-2" / "request.json"
            req2.unlink()
            req2.symlink_to(ev.parent / "worker-attempt-1" / "request.json")
            command, calls = self.services(new_files=import_files, explicit_cases=["linreg-short"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message, message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_non_cold_negative_scenarios_match_run_check_and_required_checks(self):
        run_check_path = gate.ROOT / "scripts/node-acceptance/run-check.py"
        run_check = run_path(str(run_check_path))
        required_checks = run_path(str(gate.ROOT / "scripts/node-acceptance/required-checks.py"))
        self.assertTrue(gate.NON_COLD_NEGATIVE_SCENARIOS)
        self.assertTrue(set(gate.NON_COLD_NEGATIVE_SCENARIOS).isdisjoint(gate.EXTERNAL_WRITE_SCENARIOS))

        run_check_source = run_check_path.read_text(encoding="utf-8")
        for snippet in (
            "csv='— (expected refusal)', cold='— (expected refusal)'",
            "csv='— (checksum refusal)', cold='— (negative case)'",
            "csv='— (expected execution error)', cold='— (expected execution error)'",
        ):
            self.assertIn(snippet, run_check_source)

        for name, expected_pair in sorted(gate.NON_COLD_NEGATIVE_SCENARIOS.items()):
            with self.subTest(forward=name):
                spec = run_check["scenario"](name)
                self.assertFalse(spec.get("upload_only"))
                self.assertFalse(spec.get("reopened_cleanup"))
                expected = run_check["expected_for"](spec, "/test/package.lgp")
                if expected.get("refusal"):
                    actual_pair = ("— (expected refusal)", "— (expected refusal)")
                elif spec.get("lgd") == "corrupt":
                    actual_pair = ("— (negative case)", "— (checksum refusal)")
                elif expected.get("execution_error"):
                    actual_pair = ("— (expected execution error)", "— (expected execution error)")
                elif expected.get("rejection"):
                    actual_pair = ("— (expected rejection)", "— (expected rejection)")
                else:
                    actual_pair = None
                self.assertEqual(actual_pair, expected_pair, name)

        executor_cases = set(required_checks["select_with_explicit"]([CLIENT_LIB + "executor.mjs"])[2])
        self.assertTrue({"linreg-short", "throw1"} <= executor_cases)
        self.assertTrue({"linreg-short", "throw1"} <= set(gate.NON_COLD_NEGATIVE_SCENARIOS))

        rule_scenarios = sorted({
            name for _, _, scenarios in required_checks["RULES"] for name in scenarios
        })
        for name in rule_scenarios:
            with self.subTest(reverse=name):
                spec = run_check["scenario"](name)
                derived = None
                if spec.get("lgd") == "corrupt":
                    derived = ("— (negative case)", "— (checksum refusal)")
                elif spec.get("excel_xls_refusal"):
                    derived = ("— (expected refusal)", "— (expected refusal)")
                elif spec.get("autocorrelation_edge") in ("empty", "null"):
                    derived = ("— (expected execution error)", "— (expected execution error)")
                else:
                    candidate = (
                        spec["source"] / spec["expected_name"]
                        if spec.get("expected_name")
                        else spec["source"] / "expected.json"
                    )
                    if candidate.is_file():
                        data = json.loads(candidate.read_text(encoding="utf-8"))
                        if isinstance(data, dict):
                            if data.get("refusal"):
                                derived = ("— (expected refusal)", "— (expected refusal)")
                            elif data.get("execution_error"):
                                derived = ("— (expected execution error)", "— (expected execution error)")
                            elif data.get("rejection"):
                                derived = ("— (expected rejection)", "— (expected rejection)")
                if derived is not None:
                    self.assertEqual(gate.NON_COLD_NEGATIVE_SCENARIOS.get(name), derived, name)

    def test_external_write_paths_without_contract_fail_closed(self):
        qa_ev = self.write_qa_evidence(SHA)
        warehouse_ev = self.write_node_evidence(external_write=True, scenario="exports-warehouse")
        database_ev = self.write_node_evidence(external_write=True, scenario="exports-database")
        for path in EXPORT_PATHS_WITHOUT_CONTRACT:
            for other_paths, scenario, evidence in (
                ([], "exports-warehouse", warehouse_ev),
                ([], "exports-database", database_ev),
                ([WAREHOUSE_EXPORT], "exports-warehouse", warehouse_ev),
            ):
                with self.subTest(path=path, other_paths=other_paths, scenario=scenario):
                    command, calls = self.services(new_files=[path, *other_paths], explicit_cases=[scenario])
                    code, message = self.check_pr(
                        command, "--qa-evidence-file", str(qa_ev), "--node-evidence-file", str(evidence), "--merge",
                    )
                    self.assertEqual(code, 1, message)
                    self.assertIn("NODE_QA_REQUIRED: no external-write audit contract", message)
                    self.assertIn(path, message)
                    self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

    def test_mixed_pr_only_requires_external_write_audit_for_warehouse(self):
        pass_warehouse = {
            "scenario": "exports-warehouse", "status": "PASS", "model": "openai/gpt-6.1-terra/high",
            "save": "PASS", "cold": "PASS", "cleanup": "both PASS",
            "external_write_audit": "PASS", "cold_exports_executed": 0, "external_audit_source": "automated",
        }
        pass_s1 = {
            "scenario": "s1", "status": "PASS", "model": "openai/gpt-6.1-terra/high",
            "save": "PASS", "cold": "PASS", "cleanup": "both PASS",
        }
        fail_s1 = dict(pass_s1, status="FAIL", failure_class="UI_TIMEOUT")
        attempts = [[pass_warehouse, pass_s1], [pass_warehouse, pass_s1], [pass_warehouse, fail_s1]]
        node_ev = self.write_node_evidence(
            external_write=True, worker_multi=attempts, reviewer_multi=attempts,
            evidence_overrides={"required_scenarios": ["exports-warehouse", "s1"]},
        )
        command, _ = self.services(
            new_files=[WAREHOUSE_EXPORT, STUDIO_OPS + "connection-postgres.mjs"],
            explicit_cases=["exports-warehouse", "s1"],
        )
        code, message = self.check_pr(
            command, "--qa-evidence-file", str(self.write_qa_evidence(SHA)),
            "--node-evidence-file", str(node_ev), "--merge",
        )
        self.assertEqual(code, 0, message)

    def test_external_write_scenarios_must_agree_with_paths_and_obligations(self):
        for required, external, obligations, error in (
            (["exports-warehouse"], ["exports-warehouse", "s1"], {"explicit_cases": ["exports-warehouse"]},
             "external_write_scenarios must be included in required_scenarios"),
            (["exports-warehouse", "s1"], ["s1"], {"explicit_cases": ["exports-warehouse"]},
             "external_write_scenarios missing: exports-warehouse"),
            (["exports-warehouse"], ["exports-warehouse"], {"explicit_cases": []},
             "explicit_cases must cover"),
            (["exports-warehouse"], ["exports-warehouse"], {"explicit_cases": [["exports-warehouse"]]},
             "explicit_cases must cover"),
            (["exports-warehouse"], ["exports-warehouse"], None,
             "explicit_cases must cover"),
            (["exports-warehouse"], ["exports-warehouse"], ["exports-warehouse"],
             "explicit_cases must cover"),
            (["s1"], ["s1"], {"explicit_cases": ["exports-warehouse"]},
             "required_scenarios missing base-branch scenarios: exports-warehouse"),
        ):
            with self.subTest(required=required, external=external, obligations=obligations):
                node_ev = self.write_node_evidence(
                    external_write=True, scenario="exports-warehouse",
                    evidence_overrides={"required_scenarios": required, "external_write_scenarios": external},
                )
                with patch.object(gate, "resolve_commit_tree", return_value="c" * 40), self.assertRaisesRegex(RuntimeError, f"NODE_QA_REQUIRED: {error}"):
                    gate.verify_node_evidence(node_ev, SHA, {WAREHOUSE_EXPORT}, obligations=obligations)

    def test_external_write_audit_validates_ordered_timings_for_each_pass_report(self):
        scenario = "exports-warehouse"

        def verify(change):
            node_ev = self.write_node_evidence(external_write=True, scenario=scenario)
            evidence = json.loads(node_ev.read_text(encoding="utf-8"))
            worker_path = Path(evidence["worker_results"][0])
            report = json.loads(worker_path.read_text(encoding="utf-8"))
            phases = report["phase_timings"]
            change(report, phases, {phase["name"]: phase for phase in phases})
            worker_path.write_text(json.dumps(report), encoding="utf-8")
            with patch.object(gate, "resolve_commit_tree", return_value="c" * 40):
                gate.verify_node_evidence(node_ev, SHA, {WAREHOUSE_EXPORT}, obligations={"explicit_cases": [scenario]})

        def insert_after_model(phases, by_name, name):
            model = by_name["model"]
            phases.insert(phases.index(model) + 1, {
                "name": name, "scenario": scenario,
                "started": model["finished"], "finished": by_name["fs-expected"]["started"],
            })

        def add_model_continuation(report, phases, by_name):
            insert_after_model(phases, by_name, "model-new-month")
            phases.extend([
                {"name": "dw-reset", "scenario": None},
                {"name": "dw-snapshot-post-failure", "scenario": "s1"},
            ])

        def add_third_model(report, phases, by_name):
            insert_after_model(phases, by_name, "model-new-month")
            by_name["fs-expected"]["name"] = "model-sidecar"

        verify(add_model_continuation)
        bad_timings = {
            "report missing finished": lambda r, p, n: r.pop("finished"),
            "report finished equals started": lambda r, p, n: r.update(finished=r["started"]),
            "unassigned scenario": lambda r, p, n: n["dw-count-after"].update(scenario=None),
            "other scenario": lambda r, p, n: n["dw-count-after"].update(scenario="s1"),
            "model continuation alone": lambda r, p, n: n["model"].update(name="model-new-month"),
            "no model": lambda r, p, n: p.remove(n["model"]),
            "three model phases": add_third_model,
            "empty model suffix": lambda r, p, n: insert_after_model(p, n, "model-"),
            "missing finished": lambda r, p, n: n["cold"].pop("finished"),
            "finished equals started": lambda r, p, n: n["cold"].update(finished=n["cold"]["started"]),
            "finished before started": lambda r, p, n: n["cold"].update(finished=n["cold"]["started"] - 1),
            "equal starts": lambda r, p, n: n["cold"].update(started=n["dw-count-after"]["started"]),
            "list out of order": lambda r, p, n: p.reverse(),
            "overlap": lambda r, p, n: n["cold"].update(started=n["dw-count-after"]["finished"] - 0.5),
            "before report": lambda r, p, n: n["setup"].update(started=r["started"] - 1),
            "after report": lambda r, p, n: n["dw-count-after-cold"].update(finished=r["finished"] + 1),
            "invalid intermediate phase name": lambda r, p, n: n["fs-expected"].update(name=""),
            "non-string phase name": lambda r, p, n: n["fs-expected"].update(name=1),
        }
        for name in ("dw-count-before", "dw-count-after", "dw-count-after-cold"):
            bad_timings[f"missing {name}"] = lambda r, p, n, name=name: p.remove(n[name])
        for name in ("dw-snapshot-post-failure", "dw-count-post-failure"):
            bad_timings[name] = lambda r, p, n, name=name: n["oracle-1"].update(name=name)

        def swap_audit_names(report, phases, by_name):
            by_name["dw-count-before"]["name"] = "dw-count-after"
            by_name["dw-count-after"]["name"] = "dw-count-before"

        bad_timings["chronological but incorrect audit sequence"] = swap_audit_names
        for field in ("started", "finished"):
            for value in (float("nan"), float("inf"), True):
                bad_timings[f"report {field}={value!r}"] = (
                    lambda r, p, n, field=field, value=value: r.update({field: value})
                )
                bad_timings[f"phase {field}={value!r}"] = (
                    lambda r, p, n, field=field, value=value: n["cold"].update({field: value})
                )
        bad_timings["cold exports false"] = lambda r, p, n: r["runs"][0].update(cold_exports_executed=False)
        bad_timings["cold exports float"] = lambda r, p, n: r["runs"][0].update(cold_exports_executed=0.0)
        for label, change in bad_timings.items():
            with self.subTest(case=label):
                with self.assertRaisesRegex(RuntimeError, "NODE_QA_REQUIRED"):
                    verify(change)

    def test_node_evidence_rejects_bad_roles_builds_models_thresholds_and_corruption(self):
        import_files = ["packages/loginom-runtime/client/lib/imports-warehouse-node.mjs"]
        export_files = [WAREHOUSE_EXPORT]

        def pass_row(scenario="dw-case-1", **extra):
            row = {
                "scenario": scenario, "status": "PASS", "model": "openai/gpt-6.1-terra/high",
                "save": "PASS", "cold": "PASS", "cleanup": "both PASS",
            }
            row.update(extra)
            return row

        warehouse_pass = pass_row(
            "exports-warehouse", external_write_audit="PASS", cold_exports_executed=0,
            external_audit_source="automated",
        )
        warehouse_fail = dict(warehouse_pass, status="FAIL", failure_class="UI_TIMEOUT")
        bad_cases = (
            ("same_results_file", import_files, {"same_file": True}, "NODE_QA_REQUIRED"),
            ("copied_bytes", import_files, {"copy_bytes": True}, "NODE_QA_REQUIRED"),
            ("same_account_case_insensitive", import_files, {"reviewer_overrides": {"account": "Worker-Acc"}}, "NODE_QA_REQUIRED"),
            ("unfinished_report", import_files, {"worker_overrides": {"phase": "running", "finished": None}}, "NODE_QA_REQUIRED"),
            ("mismatched_build_sha256", import_files, {"reviewer_overrides": {"build_sha256": "2" * 64}}, "NODE_QA_REQUIRED"),
            ("dirty_build", import_files, {"worker_overrides": {"metadata": {"sourceCommit": SHA, "sourceDirty": True}}}, "NODE_QA_REQUIRED"),
            ("wrong_model", import_files, {"worker_runs": [pass_row(model="openai/gpt-6.1-sol/medium") for _ in range(3)]}, "NODE_QA_REQUIRED"),
            ("missing_save_pass", import_files, {"worker_runs": [pass_row(save="—") for _ in range(3)]}, "NODE_QA_REQUIRED"),
            ("three_distinct_scenarios_rejected", import_files, {"worker_runs": [pass_row(f"s-{i}") for i in range(3)], "reviewer_runs": [pass_row(f"s-{i}") for i in range(3)]}, "NODE_QA_REQUIRED"),
            ("mismatched_scenario_sets", import_files, {"reviewer_runs": [pass_row("other-case") for _ in range(3)]}, "NODE_QA_REQUIRED"),
            ("required_scenario_missing", import_files, {"evidence_overrides": {"required_scenarios": ["dw-missing"]}}, "NODE_QA_REQUIRED"),
            ("non_final_status_pending", import_files, {"worker_runs": [pass_row(), pass_row(), {"scenario": "dw-case-1", "status": "PENDING"}]}, "NODE_QA_REQUIRED"),
            ("two_of_ten_ratio_rejected", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                *[{"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "TRANSIENT_UI", "cleanup": "main PASS"} for _ in range(8)],
            ]}, "NODE_QA_REQUIRED"),
            ("import_one_of_three", import_files, {"worker_runs": [
                pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "UI_TIMEOUT", "cleanup": "main PASS"},
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "UI_TIMEOUT", "cleanup": "main PASS"},
            ]}, "NODE_QA_REQUIRED"),
            ("export_two_of_three_rejected", export_files, {
                "external_write": True, "worker_runs": [warehouse_pass, warehouse_pass, warehouse_fail],
            }, "external write node requires 3/3 PASS"),
            ("explicit_external_write_without_path_match_requires_3_of_3", import_files, {
                "external_write": True,
                "worker_runs": [
                    dict(warehouse_pass, scenario="dw-case-1"),
                    dict(warehouse_pass, scenario="dw-case-1"),
                    dict(warehouse_fail, scenario="dw-case-1"),
                ],
            }, "external write node requires 3/3 PASS"),
            ("known_external_scenario_enforced_on_shared_code_path", ["scripts/node-acceptance/run-check.py"], {
                "external_write": False,
                "evidence_overrides": {"required_scenarios": ["exports-warehouse"]},
                "worker_runs": [
                    pass_row("exports-warehouse"), pass_row("exports-warehouse"),
                    {"scenario": "exports-warehouse", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "UI_TIMEOUT", "cleanup": "both PASS"},
                ],
                "reviewer_runs": [pass_row("exports-warehouse") for _ in range(3)],
            }, "NODE_QA_REQUIRED"),
            ("warehouse_export_name_and_ref_reject_external_false", ["packages/loginom-runtime/client/lib/warehouse-export.mjs"], {"external_write": False}, "NODE_QA_REQUIRED"),
            ("exports_warehouse_ref_rejects_external_false", ["packages/product/skills/loginom-automation/references/nodes/exports.warehouse.md"], {"external_write": False}, "NODE_QA_REQUIRED"),
            ("same_scenario_repeated_in_single_file", import_files, {"evidence_overrides": {"keep_single_file": True}}, "NODE_QA_REQUIRED"),
            ("missing_required_scenarios_field", import_files, {"evidence_overrides": {"required_scenarios": None}}, "NODE_QA_REQUIRED"),
            ("csv_row_count_rejected_under_allowlist", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "CSV_ROW_COUNT"},
            ]}, "NODE_QA_FAILED"),
            ("pass_row_with_failure_class_rejected", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                pass_row(failure_class="SECRET_IN_RESULT"),
            ]}, "NODE_QA_FAILED"),
            ("fail_row_wrong_model_rejected", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-sol/medium", "failure_class": "UI_TIMEOUT"},
            ]}, "NODE_QA_REQUIRED"),
            ("missing_audit_phases_rejected", export_files, {"external_write": True, "worker_overrides": {"phase_timings": []}}, "NODE_QA_REQUIRED"),
            ("duplicate_report_bytes_within_role", import_files, {"evidence_overrides": {"duplicate_within_role": True}}, "NODE_QA_REQUIRED"),
            ("export_missing_audit_pass", export_files, {"external_write": True, "worker_runs": [
                dict(warehouse_pass, external_write_audit="FAIL") for _ in range(3)
            ]}, "NODE_QA_REQUIRED"),
            ("export_missing_automated_source", export_files, {"external_write": True, "worker_runs": [
                pass_row("exports-warehouse", external_write_audit="PASS", cold_exports_executed=0) for _ in range(3)
            ]}, "NODE_QA_REQUIRED"),
            ("export_manual_audit_source_rejected", export_files, {"external_write": True, "worker_runs": [
                dict(warehouse_pass, external_audit_source="manual") for _ in range(3)
            ]}, "NODE_QA_REQUIRED"),
            ("export_cold_reexecuted", export_files, {"external_write": True, "reviewer_runs": [
                dict(warehouse_pass, cold_exports_executed=1) for _ in range(3)
            ]}, "NODE_QA_REQUIRED"),
            ("data_corruption_stops_immediately", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "EXTERNAL_WRITE_COUNT_MISMATCH"},
            ]}, "NODE_QA_FAILED"),
            ("csv_values_defect_stops_immediately", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "CSV_VALUES_OR_ORDER"},
            ]}, "NODE_QA_FAILED"),
            ("cold_reexecution_forbidden_stops_immediately", import_files, {"worker_runs": [
                pass_row(), pass_row(),
                {"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "COLD_EXPORT_REEXECUTION_FORBIDDEN"},
            ]}, "NODE_QA_FAILED"),
        )
        for label, files, kwargs, err in bad_cases:
            with self.subTest(case=label):
                cases = ["exports-warehouse"] if files == export_files else []
                ev = self.write_node_evidence(SHA, scenario=cases[0] if cases else "dw-case-1", **kwargs)
                command, calls = self.services(new_files=files, explicit_cases=cases)
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 1, f"{label}: {message}")
                self.assertIn(err, message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="base_branch_explicit_cases_enforced"):
            ev = self.write_node_evidence(SHA, evidence_overrides={"required_scenarios": ["dw-case-1"]})
            with TemporaryDirectory() as directory:
                p = Path(directory) / "node-evidence.json"
                p.write_text(ev.read_text(encoding="utf-8"), encoding="utf-8")
                with patch.object(gate, "resolve_commit_tree", return_value="c" * 40), self.assertRaisesRegex(RuntimeError, "base-branch scenarios"):
                    gate.verify_node_evidence(
                        p, SHA, set(import_files),
                        obligations={"explicit_cases": ["imports-warehouse"]},
                    )

        with self.subTest(case="import_multi_report_three_attempts_passes"):
            ev = self.write_node_evidence(
                SHA,
                worker_multi=[[pass_row()], [pass_row()], [{"scenario": "dw-case-1", "status": "FAIL", "model": "openai/gpt-6.1-terra/high", "failure_class": "TRANSIENT_UI", "cleanup": "main PASS"}]],
                reviewer_multi=[[pass_row()], [pass_row()], [pass_row()]],
                evidence_overrides={"required_scenarios": ["dw-case-1"]},
            )
            command, _ = self.services(new_files=import_files)
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)

        with self.subTest(case="export_three_of_three_passes"):
            ev = self.write_node_evidence(SHA, external_write=True, scenario="exports-warehouse")
            command, _ = self.services(new_files=export_files, explicit_cases=["exports-warehouse"])
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
            self.assertEqual(code, 0, message)

        with self.subTest(case="trivial_rebase_never_transfers_node_evidence"):
            _, git, commit = self.git_fixture()
            original_base = commit({REGISTRY: SAMPLE_REGISTRY, STUDIO_OPS + "foo.mjs": "export const fooOp = {};"})
            previous = commit({"packages/loginom-runtime/client/lib/imports-warehouse-node.mjs": "export {};"})
            git("checkout", "-q", "--detach", original_base)
            base = commit({REGISTRY: self.append_studio_op(SAMPLE_REGISTRY)})
            head = commit({"packages/loginom-runtime/client/lib/imports-warehouse-node.mjs": "export {};", SKILL: "Updated"})
            with TemporaryDirectory() as directory:
                review_file = Path(directory) / "reviews.txt"
                review_file.write_text(
                    f"CURSOR_REVIEW=PASS:{previous}\nCODEX_REVIEW=PASS:{previous}\n", encoding="utf-8",
                )
                old_node_ev = self.write_node_evidence(previous)
                qa_ev_head = self.write_qa_evidence(head)
                command, _ = self.services(git=git, head=head, base=base)
                code, message = self.check_pr(
                    command, "--require-code-review", "--review-evidence-file", str(review_file),
                    "--allow-trivial-rebase-from", previous,
                    "--qa-evidence-file", str(qa_ev_head),
                    "--node-evidence-file", str(old_node_ev),
                    "--merge", head=head,
                )
                self.assertEqual(code, 1, message)
                self.assertIn("NODE_QA_REQUIRED", message)

    def test_domain_registry_conflict_checks_core_reserved_and_both_merge_orders(self):
        root, git, commit = self.git_fixture()
        dom_a_reg = STUDIO_OPS + "registry-storage.mjs"
        dom_a_man = STUDIO_OPS + "registry-storage.manifest.json"
        dom_b_reg = STUDIO_OPS + "registry-scheduler.mjs"
        dom_b_man = STUDIO_OPS + "registry-scheduler.manifest.json"
        base_files = self.domain_repo_files()
        merge_base = commit(base_files)

        def add_entry(files, rpath, sym, mod, tool, key):
            mpath = gate.REGISTRY_TO_MANIFEST[rpath]
            reg = f"import {{{sym}}} from '{mod}';\n" + files[rpath].replace("]);", f"  {sym},\n]);")
            man = json.loads(files[mpath]) + [{"module": mod, "symbol": sym, "tool": tool, "action_key": key}]
            return {rpath: reg, mpath: json.dumps(man, indent=2) + "\n"}

        def check_pair(up_delta, pr_delta):
            git("checkout", "-q", "--detach", merge_base)
            target = commit(up_delta) if up_delta else merge_base
            git("checkout", "-q", "--detach", merge_base)
            head = commit(pr_delta) if pr_delta else merge_base
            with patch.object(gate, "ROOT", root):
                pr_ch = gate.file_changes(merge_base, head)
                up_ch = gate.file_changes(merge_base, target)
                return gate.verify_merged_registry_structure(target, head, pr_ch, up_ch)

        # Positive: multi-symbol module inside same domain + #2262 workspace.tabs allowed.
        git("checkout", "-q", "--detach", merge_base)
        multi_mod = "./storage-op.mjs"
        multi_reg = base_files[dom_a_reg].replace("{storageOp}", "{storageOp, storageExtraOp}").replace("  storageOp,\n", "  storageOp,\n  storageExtraOp,\n")
        multi_man = json.loads(base_files[dom_a_man]) + [
            {"module": multi_mod, "symbol": "storageExtraOp", "tool": "dock_storage_extra", "action_key": "workspace.tabs"},
        ]
        self.assertIsNotNone(check_pair({}, {dom_a_reg: multi_reg, dom_a_man: json.dumps(multi_man)}))

        # Negative cases in BOTH merge orders: duplicate module/symbol/tool/action_key & core-reserved.
        conflict_pairs = (
            ("cross_domain_module",
             add_entry(base_files, dom_a_reg, "sharedAOp", "./shared-mod.mjs", "dock_shared_a", "storage.shared_a"),
             add_entry(base_files, dom_b_reg, "sharedBOp", "./shared-mod.mjs", "dock_shared_b", "scheduler.shared_b")),
            ("cross_domain_symbol",
             add_entry(base_files, dom_a_reg, "dupSymOp", "./dup-a.mjs", "dock_dup_a", "storage.dup_a"),
             add_entry(base_files, dom_b_reg, "dupSymOp", "./dup-b.mjs", "dock_dup_b", "scheduler.dup_b")),
            ("cross_domain_tool",
             add_entry(base_files, dom_a_reg, "toolAOp", "./tool-a.mjs", "dock_same_tool", "storage.tool_a"),
             add_entry(base_files, dom_b_reg, "toolBOp", "./tool-b.mjs", "dock_same_tool", "scheduler.tool_b")),
            ("cross_domain_action_key",
             add_entry(base_files, dom_a_reg, "keyAOp", "./key-a.mjs", "dock_key_a", "shared.same_key"),
             add_entry(base_files, dom_b_reg, "keyBOp", "./key-b.mjs", "dock_key_b", "shared.same_key")),
            ("core_tool_collision", {}, add_entry(base_files, dom_a_reg, "badCoreOp", "./bad-core.mjs", "dock_storage_list", "storage.bad_core")),
            ("core_remote_collision", {}, add_entry(base_files, dom_a_reg, "badRemOp", "./bad-rem.mjs", "find", "storage.bad_rem")),
            ("non_dock_prefix", {}, add_entry(base_files, dom_a_reg, "badPfxOp", "./bad-pfx.mjs", "custom_tool", "storage.bad_pfx")),
            ("core_action_key_workspace_step", {}, add_entry(base_files, dom_a_reg, "badWsOp", "./bad-ws.mjs", "dock_bad_ws", "workspace.step")),
            ("core_action_key_timeline", {}, add_entry(base_files, dom_a_reg, "badTlOp", "./bad-tl.mjs", "dock_bad_tl", "connection.timeline")),
            ("core_action_key_storage_download", {}, add_entry(base_files, dom_a_reg, "badDlOp", "./bad-dl.mjs", "dock_bad_dl", "storage.download")),
            ("core_prefix_operation", {}, add_entry(base_files, dom_a_reg, "badOpPfx", "./bad-op.mjs", "dock_bad_op", "operation.inspect")),
            ("stale_manifest", {}, {dom_a_reg: add_entry(base_files, dom_a_reg, "onlyRegOp", "./only-reg.mjs", "dock_only_reg", "storage.only_reg")[dom_a_reg]}),
            ("aggregator_missing_domain", {}, {REGISTRY: base_files[REGISTRY].replace("  ...STORAGE_STUDIO_OPS,\n", "")}),
        )
        for label, up_delta, pr_delta in conflict_pairs:
            with self.subTest(case=label, order="normal"):
                with self.assertRaisesRegex(RuntimeError, "REGISTRY_CONFLICT"):
                    check_pair(up_delta, pr_delta)
            if up_delta:
                with self.subTest(case=label, order="reversed"):
                    with self.assertRaisesRegex(RuntimeError, "REGISTRY_CONFLICT"):
                        check_pair(pr_delta, up_delta)

        # Monolithic revert PR passes cleanly when no domain files remain.
        with patch.object(gate, "ROOT", root):
            git("checkout", "-q", "--detach", merge_base)
            for p in list(gate.DOMAIN_REG_FILES) + [gate.CORE_RESERVED]:
                git("rm", "-q", p)
            rev_head = commit({REGISTRY: SAMPLE_REGISTRY})
            self.assertEqual(
                gate.verify_merged_registry_structure(merge_base, rev_head, gate.file_changes(merge_base, rev_head), {}),
                set(),
            )

    def test_v3_closure_guard_barriers_and_one_hop_barrier_imports(self):
        root, git, commit = self.git_fixture()
        lib = gate.CLIENT_LIB
        base_files = self.domain_repo_files({
            lib + "bridge.mjs": "import {STUDIO_OPS} from './studio-ops/registry.mjs';\nexport const b = STUDIO_OPS;\n",
            lib + "executor.mjs": "import {STUDIO_OPS} from './studio-ops/registry.mjs';\nexport const e = STUDIO_OPS;\n",
            lib + "storage-policy.mjs": "export const serverDownloadBudget = 1;\n",
            STUDIO_OPS + "canvas-nodes-browser.mjs": "export const helper = () => 1;\n",
            STUDIO_OPS + "op-a.mjs": "import {helper} from './canvas-nodes-browser.mjs';\nexport const a = helper;\n",
            STUDIO_OPS + "op-b.mjs": "import {serverDownloadBudget} from '../storage-policy.mjs';\nexport const b = serverDownloadBudget;\n",
            gate.CLIENT_LIB.replace("lib/", "test/") + "unrelated.test.mjs": "import {STUDIO_OPS} from '../lib/studio-ops/registry.mjs';\n",
        })
        merge_base = commit(base_files)

        def check_pair(up_delta, pr_delta):
            git("checkout", "-q", "--detach", merge_base)
            target = commit(up_delta)
            git("checkout", "-q", "--detach", merge_base)
            head = commit(pr_delta)
            with patch.object(gate, "ROOT", root):
                pr_ch = gate.file_changes(merge_base, head)
                up_ch = gate.file_changes(merge_base, target)
                gate.verify_client_import_closure(target, head, pr_ch, up_ch)

        # Positive: barrier stops leakage through registry.mjs / bridge.mjs / executor.mjs / tests.
        check_pair(
            {STUDIO_OPS + "storage-op.mjs": "export const storageOp = {v: 2};\n"},
            {STUDIO_OPS + "new-sched.mjs": "export const newSched = {};\n", gate.CLIENT_LIB.replace("lib/", "test/") + "unrelated.test.mjs": "import '../lib/bridge.mjs';\n"},
        )

        # Negative in BOTH orders: ../ storage-policy.mjs, ./ canvas-nodes-browser.mjs, and 1-hop modified executor.mjs.
        pairs = (
            ("parent_helper", {lib + "storage-policy.mjs": "export const other = 2;\n"}, {STUDIO_OPS + "new-b.mjs": "import {serverDownloadBudget} from '../storage-policy.mjs';\n"}),
            ("sibling_helper", {STUDIO_OPS + "canvas-nodes-browser.mjs": "export const helper = () => 2;\n"}, {STUDIO_OPS + "new-a.mjs": "import {helper} from './canvas-nodes-browser.mjs';\n"}),
            ("direct_barrier_mod", {lib + "executor.mjs": "export const e = 2;\n"}, {STUDIO_OPS + "new-e.mjs": "import {e} from '../executor.mjs';\n"}),
            ("barrier_one_hop_outgoing",
             {lib + "executor.mjs": "import {serverDownloadBudget} from './storage-policy.mjs';\nexport const e = serverDownloadBudget;\n"},
             {lib + "storage-policy.mjs": "export const renamed = 1;\n"}),
        )
        for label, up_d, pr_d in pairs:
            with self.subTest(case=label, order="normal"):
                with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
                    check_pair(up_d, pr_d)
            with self.subTest(case=label, order="reversed"):
                with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
                    check_pair(pr_d, up_d)

        # Two modified barriers (bridge.mjs imports executor.mjs, executor.mjs imports node-target.mjs)
        # must expand executor.mjs 1-hop regardless of seed pop order (independent of PYTHONHASHSEED).
        two_barrier_base = self.domain_repo_files({
            lib + "bridge.mjs": "import {e} from './executor.mjs';\nexport const b = e;\n",
            lib + "executor.mjs": "import {nt} from './node-target.mjs';\nexport const e = nt;\n",
            lib + "node-target.mjs": "export const nt = 1;\n",
        })
        git("checkout", "-q", "--detach", merge_base)
        tb_base = commit(two_barrier_base)
        tb_head = commit({
            lib + "bridge.mjs": "import {e} from './executor.mjs';\nexport const b = e + 1;\n",
            lib + "executor.mjs": "import {nt} from './node-target.mjs';\nexport const e = nt + 1;\n",
        })
        with patch.object(gate, "ROOT", root):
            for order in (
                [lib + "bridge.mjs", lib + "executor.mjs"],
                [lib + "executor.mjs", lib + "bridge.mjs"],
            ):
                with self.subTest(case="two_barriers_order", order=order[0]):
                    self.assertIn(lib + "node-target.mjs", gate._client_closure(order, tb_head))
            git("checkout", "-q", "--detach", tb_base)
            tb_up = commit({lib + "node-target.mjs": "export const nt = 2;\n"})
            with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
                gate.verify_client_import_closure(
                    tb_up, tb_head, gate.file_changes(tb_base, tb_head), gate.file_changes(tb_base, tb_up),
                )

        # Lexical scanner: ignore comments/strings/raw templates, keep comments between from and specifier,
        # handle ${...} dynamic imports, regex literals, division, and URL query/fragment/percent encoding.
        sample_js = (
            "// import {fake1} from './fake1.mjs';\n"
            "/* export {fake2} from './fake2.mjs'; */\n"
            "const s = \"import {fake3} from './fake3.mjs'\";\n"
            "const t = `import {fake4} from './fake4.mjs' ${import('./dyn-in-tpl.mjs')}`;\n"
            "const re = /'/g;\n"
            "const ratio = a / b;\n"
            "import {real1} from /* note */ './real1.mjs';\n"
            "export {real2} /* note */ from './real2.mjs';\n"
            "export * as ns from './real3.mjs?view=1#frag';\n"
            "import './helper%2dmapping.mjs';\n"
            "const meta = import.meta.url;\n"
            "const obj = { import: 1 };\n"
            "obj.import('./not-import.mjs');\n"
        ).encode("utf-8")
        self.assertEqual(
            gate._direct_client_imports(sample_js),
            [
                "./dyn-in-tpl.mjs",
                "./real1.mjs",
                "./real2.mjs",
                "./real3.mjs?view=1#frag",
                "./helper%2dmapping.mjs",
            ],
        )

        # Codex & Cursor delta regression edge cases.
        edge_cases = (
            ("if_regex", "if (ok) /'/.test(text);\nimport './helper.mjs';\n", ["./helper.mjs"]),
            ("while_regex", "while (flag) /\"/.test(x);\nimport {r} from './helper.mjs';\n", ["./helper.mjs"]),
            ("default_prop_div", "const ratio = config.default / (await import('./helper.mjs')).scale;\n", ["./helper.mjs"]),
            ("from_alias", "import { from as build } from './helper.mjs';\n", ["./helper.mjs"]),
            ("from_binding", "import { from } from './helper.mjs';\n", ["./helper.mjs"]),
            ("as_from_nospace", "import{abc as from}from'./helper.mjs';\n", ["./helper.mjs"]),
            ("default_from", "import from from './helper.mjs';\n", ["./helper.mjs"]),
            ("ns_from", "import * as from from './helper.mjs';\n", ["./helper.mjs"]),
            ("tpl_query_interp", "await import(`./helper.mjs?${'./fake.mjs'}`);\n", ["./helper.mjs?"]),
            ("tpl_literal", "await import(`./helper.mjs`);\n", ["./helper.mjs"]),
            ("spread_import", "load(...import('./helper.mjs').then(() => []));\n", ["./helper.mjs"]),
            ("export_str_ns", "export * as \"helper-lib\" from './helper.mjs';\n", ["./helper.mjs"]),
            ("cr_line_comment", "// hello\rimport './helper.mjs';\n", ["./helper.mjs"]),
            ("line_continuation", "import '.\\\n/helper.mjs';\n", ["./helper.mjs"]),
            ("for_await_regex", "for await (const x of ['a']) /'/.test(x);\nimport './helper.mjs';\n", ["./helper.mjs"]),
            ("if_block_regex", "if (true) {}\n/'/.test('abc');\nimport './helper.mjs';\n", ["./helper.mjs"]),
            ("catch_regex", "try { init(); } catch (e) {}\n/'/.test(String(e));\nimport {x} from './helper.mjs';\n", ["./helper.mjs"]),
            ("of_ident_div", "const of = 10;\nconst n = of / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("dyn_import_concat", "await import('./helper.mjs' + '?v=' + Date.now());\n", ["./helper.mjs"]),
            ("raw_invalid_unicode", "String.raw`\\u{110000}`; import './helper.mjs';\n", ["./helper.mjs"]),
            ("else_block_regex", "const text = \"'\"; if (text) {} else {}\n/['\"]/.test(text) && await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("label_block_regex", "lbl: {}\n/'/.test('x'); await import('./helper.mjs');\n''\n", ["./helper.mjs"]),
            ("do_block_regex", "do {} while (false); /'/.test('x'); await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("for_of_regex", "const text = \"'\"; for (const q of /['\"]/.exec(text) ?? []) await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("tpl_obj_div", "const s = `${{valueOf: () => 6} / (await import('./helper.mjs')).x}`;\n", ["./helper.mjs"]),
            ("ternary_obj_div", "const x = a ? {k: 1} : {valueOf: () => 6} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("u2028_in_string", "const s = 'x\u2028y'; import './helper.mjs';\n", ["./helper.mjs"]),
            ("opt_chain_default_div", "const config = {default: 6}; const n = config?.default / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("opt_chain_import_prop", "loader?.import('./helper.mjs');\n", []),
            ("opt_chain_catch_div", "const n = promise?.catch(fn) / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("classic_for_init_of_div", "const of = 6; for (let i = of / (await import('./helper.mjs')).x; i > 0; i--) {}\n", ["./helper.mjs"]),
            ("classic_for_cond_of_div", "const of = 6; for (let i = 0; of / (await import('./helper.mjs')).x; i--) {}\n", ["./helper.mjs"]),
            ("classic_for_bare_of_div", "const of = 6; for (of / (await import('./helper.mjs')).x; ; ) {}\n", ["./helper.mjs"]),
            ("for_of_rhs_of_div", "const of = 6; for (const x of of / (await import('./helper.mjs')).x) {}\n", ["./helper.mjs"]),
            ("for_of_destruct_default_regex", "for (const {a = 1} of /['\"]/.exec(text) ?? []) await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("for_let_of_of_regex", "for (let of of /['\"]/.exec(text) ?? []) await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("obj_ternary_then_switch_case_block", "const cfg = {n: true ? 1 : 2}; switch (cfg.n) { case 1: {} /'/.test('x'); await import('./helper.mjs'); }\n", ["./helper.mjs"]),
            ("obj_ternary_then_label_block", "const o = { k: true ? 1 : 2 }; lbl: {}\n/'/.test('x'); await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("switch_case_ternary_then_block", "switch (x) { case a ? b : c: {} /'/.test('x'); await import('./helper.mjs'); }\n", ["./helper.mjs"]),
            ("switch_case_obj_div", "switch (3) { case {valueOf: () => 6} / (await import('./helper.mjs')).x: break; }\n", ["./helper.mjs"]),
            ("for_obj_await_of_regex", "const obj = {}; const text = \"'\"; for (obj.await of /['\"]/.exec(text) ?? []) await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("for_typeof_of_div", "const of = 6; for (typeof of / (await import('./helper.mjs')).x; ; ) break;\n", ["./helper.mjs"]),
            ("for_of_obj_div", "for (const x of {valueOf: () => 6} / (await import('./helper.mjs')).x > 1 ? [1] : []) {}\n", ["./helper.mjs"]),
            ("fn_expr_div", "const f = function() {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("async_gen_expr_div", "const f = async function*() {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("arrow_fn_expr_div", "const g = async () => function() {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("class_expr_div", "const C = class extends Base {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("new_class_expr_div", "const c = new class {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("fn_expr_inner_label_block", "const f = async function() { lbl: {} /'/.test('x'); await import('./helper.mjs'); };\n", ["./helper.mjs"]),
            ("export_def_fn_regex", "export default function() {}\n/'/.test('x'); await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("import_asi_regex", "import './a.mjs'\n/'/.test('x'); import './helper.mjs';\n", ["./a.mjs", "./helper.mjs"]),
            ("break_lbl_asi_regex", "lbl: while (false) { break lbl\n/'/.test('x'); await import('./helper.mjs'); }\n", ["./helper.mjs"]),
            ("arrow_asi_regex", "const f = () => {}\n/'/.test('x'); await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("r6_continue_nl_diveq", "for (let n of [6]) {\n  if (!n) continue\n  n /= (await import('./helper.mjs')).x\n}\n", ["./helper.mjs"]),
            ("r6_return_nl_fn_decl", "async function f(skip) {\n  if (skip) return\n  function g() {}\n  /'/.test(\"'\"); await import('./helper.mjs')\n}\nawait f(false)\n", ["./helper.mjs"]),
            ("r6_private_field_for_of", "class C {\n  #default\n  async run() {\n    for (this.#default of /['\"]/.exec(\"'\") ?? [])\n      await import('./helper.mjs')\n  }\n}\nawait new C().run()\n", ["./helper.mjs"]),
            ("r6_let_from_nl_str_div", "let from\n'6' / (await import('./helper.mjs')).x\n", ["./helper.mjs"]),
            ("r6_nested_class_expr", "const x = new class extends class {} {} / (await import('./helper.mjs')).x\n", ["./helper.mjs"]),
            ("slash_in_charclass_regex", "lbl: {}\n/[/]/.test(\"'\"); await import('./helper.mjs');\n", ["./helper.mjs"]),
            ("brace_in_regex_inside_tpl", "const s = `${(() => { if (ok) /}/g.test('}'); return import('./helper.mjs'); })()}`;\n", ["./helper.mjs"]),
            ("private_import_method_ignored", "class C { #import(x) {} m() { this.#import('./fake.mjs'); } }\n", []),
            ("regex_containing_import_ignored", "const r = /import('.\\/fake.mjs')/;\n", []),
            ("many_ambiguous_slashes_linear", ("lbl: {}\n/'/.test('x');\n" * 100) + "const x = {} / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("prefix_inc_regex", "++/'/.lastIndex; import './helper.mjs';\n", ["./helper.mjs"]),
            ("prefix_dec_regex", "--/'/.lastIndex; import './helper.mjs';\n", ["./helper.mjs"]),
            ("postfix_inc_div", "let x = 1; x++ / (await import('./helper.mjs')).x;\n", ["./helper.mjs"]),
            ("class_extends_regex", "class R extends /'/.constructor {} import './helper.mjs';\n", ["./helper.mjs"]),
            ("paren_dynamic_import", "await import(('./helper.mjs'));\n", ["./helper.mjs"]),
            ("paren_comma_dynamic_import", "await import(('./decoy.mjs', './helper.mjs'));\n", ["./helper.mjs"]),
            ("nested_paren_comma_dynamic_import", "await import((('./a.mjs', './b.mjs'), './helper.mjs'));\n", ["./helper.mjs"]),
            ("paren_comma_nested_import", "await import((await import('./a.mjs'), './helper.mjs'));\n", ["./helper.mjs", "./a.mjs"]),
            ("dynamic_import_with_options", "await import('./helper.mjs', { with: { type: 'json' } });\n", ["./helper.mjs"]),
            ("paren_tpl_comma_interp", "await import((`./helper.mjs?${0,1}`));\n", ["./helper.mjs?"]),
            ("tpl_comma_interp", "await import(`./helper.mjs?${0,1}`);\n", ["./helper.mjs?"]),
            ("paren_comma_two_tpls", "await import((`./decoy.mjs?${0,1}`, `./helper.mjs?${2,3}`));\n", ["./helper.mjs?"]),
            ("nul_escape_before_superscript", "import './helper.mjs\\0\u00b2';\n", ["./helper.mjs\x00\u00b2"]),
            ("tpl_and_dynamic_import", "await import((`./decoy.mjs?${0,1}` && './helper.mjs'));\n", ["./decoy.mjs?", "./helper.mjs"]),
            ("str_concat_and_dynamic_import", "await import(('./decoy.mjs' + '' && './helper.mjs'));\n", ["./decoy.mjs", "./helper.mjs"]),
        )
        for label, src, expected in edge_cases:
            with self.subTest(edge=label):
                self.assertEqual(gate._direct_client_imports(src.encode("utf-8")), expected)

        fork_overflow_src = (
            "const s = `${(() => {\n"
            + "  ({x:(6)/2}).x / 3;\n" * 91
            + "})()}`;\nimport './helper.mjs';\n"
        ).encode("utf-8")
        with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
            gate._direct_client_imports(fork_overflow_src)

        # Comments do not trigger false CLOSURE_DEP; query/percent-encoded and ./sub//../ or ./sub// imports DO trigger CLOSURE_DEP.
        check_pair(
            {STUDIO_OPS + "op-a.mjs": "export const a = 2;\n"},
            {STUDIO_OPS + "comment-only.mjs": "// import {a} from './op-a.mjs';\nexport const c = 1;\n"},
        )
        git("checkout", "-q", "--detach", merge_base)
        url_base = commit(self.domain_repo_files({
            STUDIO_OPS + "helper-mapping.mjs": "export const h = 1;\n",
            STUDIO_OPS + "helper.mjs": "export const x = 1;\n",
            STUDIO_OPS + "sub/helper.mjs": "export const s = 1;\n",
        }))
        for label, imp_expr, target_rel in (
            ("query_spec", "import {x} from './helper.mjs?view=1';\n", "helper.mjs"),
            ("fragment_spec", "import {x} from './helper.mjs#part';\n", "helper.mjs"),
            ("percent_spec", "import {h} from './helper%2dmapping.mjs';\n", "helper-mapping.mjs"),
            ("double_slash_dotdot", "import {s} from './sub//../helper.mjs';\n", "sub/helper.mjs"),
            ("double_slash", "import {s} from './sub//helper.mjs';\n", "sub/helper.mjs"),
            ("backslash_dotdot", "import './sub\\\\..\\\\helper.mjs';\n", "helper.mjs"),
            ("trailing_space", "import './helper.mjs ';\n", "helper.mjs"),
            ("embedded_tab", "import './hel\\tper.mjs';\n", "helper.mjs"),
            ("percent_dotdot", "import './sub/%2e%2e/helper.mjs';\n", "helper.mjs"),
            ("popped_percent_2f", "import './bad%2f/../helper.mjs';\n", "helper.mjs"),
            ("popped_percent_5c", "import './bad%5C/../helper.mjs';\n", "helper.mjs"),
            ("popped_percent_00", "import './bad%00/../helper.mjs';\n", "helper.mjs"),
            ("trailing_vtab_escape", "import './helper.mjs\\v';\n", "helper.mjs"),
            ("trailing_nul_escape", "import './helper.mjs\\0';\n", "helper.mjs"),
            ("trailing_bs_escape", "import './helper.mjs\\b';\n", "helper.mjs"),
            ("trailing_ff_escape", "import './helper.mjs\\f';\n", "helper.mjs"),
        ):
            target_file = STUDIO_OPS + target_rel
            git("checkout", "-q", "--detach", url_base)
            u_up = commit({target_file: "export const changed = 2;\n"})
            git("checkout", "-q", "--detach", url_base)
            u_head = commit({STUDIO_OPS + "url-consumer.mjs": imp_expr})
            with self.subTest(case=label):
                with patch.object(gate, "ROOT", root):
                    with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
                        gate.verify_client_import_closure(
                            u_up, u_head, gate.file_changes(url_base, u_head), gate.file_changes(url_base, u_up),
                        )

        git("checkout", "-q", "--detach", merge_base)
        pct_dir_base = commit(self.domain_repo_files({
            STUDIO_OPS + "test%20data/helper.mjs": "export const h = 1;\n",
            STUDIO_OPS + "test%20data/mid.mjs": "import './helper.mjs';\n",
            STUDIO_OPS + "dir%2ename/helper.mjs": "export const d = 1;\n",
            STUDIO_OPS + "dir%2ename/a.mjs": "import './helper.mjs';\n",
            STUDIO_OPS + "sub%2f/helper.mjs": "export const s = 1;\n",
            STUDIO_OPS + "sub%2f/a.mjs": "import './helper.mjs';\n",
        }))
        for label, target_file, head_files in (
            ("pct20_dir_not_redecoded", STUDIO_OPS + "test%20data/helper.mjs", {STUDIO_OPS + "consumer.mjs": "import './test%2520data/mid.mjs';\n"}),
            ("pct2e_dir_not_redecoded", STUDIO_OPS + "dir%2ename/helper.mjs", {STUDIO_OPS + "dir%2ename/a.mjs": "import './helper.mjs';\nexport const v = 2;\n"}),
            ("pct2f_dir_not_rejected", STUDIO_OPS + "sub%2f/helper.mjs", {STUDIO_OPS + "sub%2f/a.mjs": "import './helper.mjs';\nexport const v = 2;\n"}),
        ):
            git("checkout", "-q", "--detach", pct_dir_base)
            p_up = commit({target_file: "export const changed = 2;\n"})
            git("checkout", "-q", "--detach", pct_dir_base)
            p_head = commit(head_files)
            with self.subTest(case=label):
                with patch.object(gate, "ROOT", root):
                    with self.assertRaisesRegex(RuntimeError, "REBASE_REQUIRED: CLOSURE_DEP"):
                        gate.verify_client_import_closure(
                            p_up, p_head, gate.file_changes(pct_dir_base, p_head), gate.file_changes(pct_dir_base, p_up),
                        )

    def test_merged_skill_links_reachability_and_dock_tool_contracts(self):
        root, git, commit = self.git_fixture()
        base_files = self.domain_repo_files()
        s = gate.SKILL
        base_files[s + "SKILL.md"] = "# Skill\n[idx](references/studio/index-storage.md)\n"
        base_files[s + "references/studio/index-storage.md"] = (
            "# Storage\n[soap](connections-soap.md)\n"
            + "\n".join(
                f"dock_{rpath.removeprefix(STUDIO_OPS + 'registry-').removesuffix('.mjs').replace('-', '_')}_op"
                for rpath in sorted(gate.DOMAIN_REGISTRY_EXPORTS)
            )
            + "\n"
        )
        base_files[s + "references/studio/connections-soap.md"] = "# SOAP\n"
        merge_base = commit(base_files)

        def check_pair(up_del, up_add, pr_del, pr_add):
            git("checkout", "-q", "--detach", merge_base)
            for p in up_del:
                git("rm", "-q", p)
            for p, content in up_add.items():
                fp = root / p
                fp.parent.mkdir(parents=True, exist_ok=True)
                fp.write_text(content, encoding="utf-8")
                git("add", p)
            git("commit", "-q", "--allow-empty", "-m", "up")
            target = git("rev-parse", "HEAD").strip()

            git("checkout", "-q", "--detach", merge_base)
            for p in pr_del:
                git("rm", "-q", p)
            for p, content in pr_add.items():
                fp = root / p
                fp.parent.mkdir(parents=True, exist_ok=True)
                fp.write_text(content, encoding="utf-8")
                git("add", p)
            git("commit", "-q", "--allow-empty", "-m", "pr")
            head = git("rev-parse", "HEAD").strip()

            with patch.object(gate, "ROOT", root):
                gate.verify_merged_skill_links(target, head, gate.file_changes(merge_base, head), gate.file_changes(merge_base, target))

        # Cross-domain rename breaking reachable connections-soap.md link in both orders.
        up_add = {s + "references/studio/connections-soap-v2.md": "# SOAP v2\n", s + "references/studio/index-storage.md": base_files[s + "references/studio/index-storage.md"].replace("connections-soap.md", "connections-soap-v2.md")}
        pr_add = {s + "references/studio/other-note.md": "[soap](connections-soap.md)\n"}
        with self.subTest(case="rename_normal"):
            with self.assertRaisesRegex(RuntimeError, "SKILL_LINK_CONFLICT: missing"):
                check_pair([s + "references/studio/connections-soap.md"], up_add, [], pr_add)
        with self.subTest(case="rename_reversed"):
            with self.assertRaisesRegex(RuntimeError, "SKILL_LINK_CONFLICT: missing"):
                check_pair([], pr_add, [s + "references/studio/connections-soap.md"], up_add)

        # Unmentioned studio tool and unknown dock_* token fail.
        with self.subTest(case="unmentioned_tool"):
            with self.assertRaisesRegex(RuntimeError, "SKILL_LINK_CONFLICT: unmentioned"):
                check_pair([], {}, [], {s + "references/studio/index-storage.md": "# Storage\n[soap](connections-soap.md)\n"})
        with self.subTest(case="unknown_dock_token"):
            with self.assertRaisesRegex(RuntimeError, "SKILL_LINK_CONFLICT: unknown tool"):
                check_pair([], {}, [], {s + "references/studio/connections-soap.md": "# SOAP\nUse `dock_does_not_exist`.\n"})
        with self.subTest(case="index_not_trivial_rebase"):
            git("checkout", "-q", "--detach", merge_base)
            idx_path = s + "references/studio/index-storage.md"
            prev = commit({idx_path: base_files[idx_path] + "rev1\n"})
            git("checkout", "-q", "--detach", merge_base)
            new_base = commit({"unrelated.txt": "u\n"})
            rebased = commit({idx_path: base_files[idx_path] + "rev2\n"})
            with patch.object(gate, "ROOT", root), self.assertRaisesRegex(RuntimeError, "REVIEW_REQUIRED"):
                gate.verify_trivial_rebase(prev, rebased, new_base)
        with self.subTest(case="root_registry_and_core_reserved_never_trivial_rebase"):
            git("checkout", "-q", "--detach", merge_base)
            prev = commit({gate.CORE_RESERVED: base_files[gate.CORE_RESERVED] + "\n"})
            git("checkout", "-q", "--detach", merge_base)
            new_base = commit({"unrelated.txt": "u2\n"})
            rebased = commit({gate.CORE_RESERVED: base_files[gate.CORE_RESERVED] + "\n"})
            with patch.object(gate, "ROOT", root), self.assertRaisesRegex(RuntimeError, "REVIEW_REQUIRED"):
                gate.verify_trivial_rebase(prev, rebased, new_base)

    def test_transient_failure_cleanup_blocks_failed_or_unconfirmed_post_login_cleanup(self):
        node_files = ["packages/loginom-runtime/client/lib/control-condition-node.mjs"]

        def pass_row():
            return {
                "scenario": "condition-variable", "status": "PASS", "model": "openai/gpt-6.1-terra/high",
                "save": "PASS", "cold": "PASS", "cleanup": "both PASS",
            }

        def fail_row(failure_class="UI_TIMEOUT", **extra):
            return {
                "scenario": "condition-variable", "status": "FAIL", "model": "openai/gpt-6.1-terra/high",
                "failure_class": failure_class, **extra,
            }

        rejected_cases = (
            ("audit_13_ui_timeout_cleanup_fail", fail_row(cleanup="FAIL")),
            ("main_cleanup_fail", fail_row(cleanup="main FAIL")),
            ("cold_cleanup_fail", fail_row(cleanup="cold FAIL")),
            ("cleanup_bool_false", fail_row(cleanup=False)),
            ("cleanup_complete_false", fail_row(cleanup_complete=False, cleanup="main PASS")),
            ("cleanup_confirmed_false", fail_row(cleanup_confirmed=False, cleanup="main PASS")),
            ("dataset_cleanup_error", fail_row(dataset_cleanup_error="cleanup broke", cleanup="main PASS")),
            ("missing_cleanup_ui_timeout", fail_row("UI_TIMEOUT")),
            ("missing_cleanup_model_timeout", fail_row("MODEL_TIMEOUT")),
            ("dash_cleanup_transient_ui", fail_row("TRANSIENT_UI", cleanup="—")),
            ("cold_phase_with_only_main_pass", fail_row("UI_TIMEOUT", failed_phase="cold", cleanup="main PASS")),
            ("cold_fail_with_only_main_pass", fail_row("UI_TIMEOUT", cold="FAIL", cleanup="main PASS")),
            ("cold_browser_start_failed_main_pass", fail_row("BROWSER_START_FAILED", failed_phase="cold", cleanup="main PASS")),
            ("browser_start_failed_explicit_cleanup_fail", fail_row("BROWSER_START_FAILED", cleanup="FAIL")),
            ("browser_start_failed_without_phase", fail_row("BROWSER_START_FAILED")),
            ("explicit_session_opened", fail_row(failed_phase="gate:setup", session_opened=True)),
            ("missing_phase_session_false", fail_row(session_opened=False)),
            ("cold_fail_in_pre_session_phase", fail_row(failed_phase="build", cold="FAIL", cleanup="main PASS")),
            ("post_login_load_spacing_budget", fail_row("LOAD_SPACING_BUDGET", failed_phase="gate:model")),
            *((f"{phase}_session_{session.get('session_opened')}", fail_row(failed_phase=phase, **session))
              for phase in ("gate:model", "fixture-oracle", "fs-expected", "server-inputs", "setup", "model",
                            "gate:unknown", "unknown")
              for session in ({}, {"session_opened": False})),
        )
        for label, bad_row in rejected_cases:
            with self.subTest(rejected=label):
                ev = self.write_node_evidence(
                    SHA, scenario="condition-variable",
                    worker_runs=[pass_row(), pass_row(), bad_row],
                    reviewer_runs=[pass_row(), pass_row(), pass_row()],
                )
                command, calls = self.services(new_files=node_files)
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 1, f"{label}: {message}")
                self.assertIn("NODE_QA_FAILED", message)
                self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        accepted_cases = (
            *((f"pre_session_{phase}", fail_row(failed_phase=phase))
              for phase in ("build", "dependencies", "generate", "gate:build", "gate:dependencies", "gate:generate")),
            ("pre_session_ui_timeout_gate_phase", fail_row(failed_phase="gate:setup", session_opened=False)),
            ("pre_session_load_spacing_budget", fail_row("LOAD_SPACING_BUDGET", failed_phase="gate:setup")),
            ("post_login_model_ui_timeout_main_pass", fail_row(failed_phase="model", cleanup="main PASS")),
            ("post_login_model_gate_both_pass", fail_row(failed_phase="gate:model", cleanup="both PASS")),
            ("cold_browser_start_failed_both_pass", fail_row("BROWSER_START_FAILED", failed_phase="cold", cleanup="both PASS")),
        )
        for label, ok_row in accepted_cases:
            with self.subTest(accepted=label):
                ev = self.write_node_evidence(
                    SHA, scenario="condition-variable",
                    worker_runs=[pass_row(), pass_row(), ok_row],
                    reviewer_runs=[pass_row(), pass_row(), pass_row()],
                )
                command, _ = self.services(new_files=node_files)
                code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge")
                self.assertEqual(code, 0, f"{label}: {message}")

    def test_node_evidence_verifies_tree_against_git_rev_parse(self):
        _, git, commit = self.git_fixture()
        base = commit({"README.md": "init\n"})
        head = commit({"packages/loginom-runtime/client/lib/control-condition-node.mjs": "export {};\n"})
        actual_tree = git("rev-parse", f"{head}^{{tree}}").strip()
        wrong_tree = ("0" if actual_tree[0] != "0" else "1") + actual_tree[1:]

        with self.subTest(case="matching_actual_tree_passes"):
            ev = self.write_node_evidence(
                head,
                worker_overrides={"tree": actual_tree},
                reviewer_overrides={"tree": actual_tree},
            )
            command, _ = self.services(git=git, head=head, base=base)
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge", head=head)
            self.assertEqual(code, 0, message)

        with self.subTest(case="diverging_trees_between_roles_rejected"):
            ev = self.write_node_evidence(
                head,
                worker_overrides={"tree": actual_tree},
                reviewer_overrides={"tree": wrong_tree},
            )
            command, calls = self.services(git=git, head=head, base=base)
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge", head=head)
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message)
            self.assertFalse(any(args[:3] == ("gh", "pr", "merge") for args in calls))

        with self.subTest(case="both_roles_same_wrong_tree_rejected"):
            ev = self.write_node_evidence(
                head,
                worker_overrides={"tree": wrong_tree},
                reviewer_overrides={"tree": wrong_tree},
            )
            command, _ = self.services(git=git, head=head, base=base)
            code, message = self.check_pr(command, "--node-evidence-file", str(ev), "--merge", head=head)
            self.assertEqual(code, 1, message)
            self.assertIn("NODE_QA_REQUIRED", message)

        with self.subTest(case="unresolvable_head_without_override_rejected"):
            ev = self.write_node_evidence("f" * 40)
            with self.assertRaisesRegex(RuntimeError, "NODE_QA_REQUIRED: cannot resolve tree SHA"):
                gate.verify_node_evidence(ev, "f" * 40, {"packages/loginom-runtime/client/lib/imports-warehouse-node.mjs"})
