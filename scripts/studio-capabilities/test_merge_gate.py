import contextlib
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import json
from pathlib import Path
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
STUDIO_OPS = "packages/loginom-runtime/client/lib/studio-ops/"
REGISTRY = STUDIO_OPS + "registry.mjs"
SKILL = "packages/product/skills/loginom-automation/SKILL.md"
DEFAULT_CODEX = object()


def review_thread(
    *,
    thread_id="PRRT_1",
    is_resolved=False,
    path="scripts/studio-capabilities/merge-gate.py",
    line=10,
    author_typename="Bot",
    author_login="chatgpt-codex-connector",
    body="P2 finding",
):
    return {
        "id": thread_id,
        "isResolved": is_resolved,
        "isOutdated": False,
        "path": path,
        "line": line,
        "originalLine": line,
        "firstComments": {
            "totalCount": 1,
            "nodes": [{
                "databaseId": 1001,
                "author": {"__typename": author_typename, "login": author_login},
                "body": body,
                "createdAt": "2026-12-17T10:00:00Z",
            }],
        },
        "lastComments": {
            "nodes": [{
                "databaseId": 1001,
                "author": {"__typename": author_typename, "login": author_login},
                "body": body,
                "createdAt": "2026-12-17T10:00:00Z",
            }],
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
            "headRefOid": SHA, "baseRefOid": BASE_SHA, **changes,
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
        self, *, pr_changes=None, checks=None, check_head=None, check_conclusions=None, paths=None, new_files=(),
        comment_author="owner", comment_type="member", content="Разрешаю изменение из карточки.",
        merged=True, git=None, head=SHA, base=BASE_SHA, server_url="https://studio.example.invalid",
        review_threads=(), codex_state=DEFAULT_CODEX,
    ):
        calls = []
        rows = checks if checks is not None else [
            {"workflow": workflow, "event": event, "name": name, "state": "SUCCESS",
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
                    "headRefOid": head, "baseRefOid": base, **(pr_changes or {}),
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
            if args[:2] == ("gh", "api"):
                self.assertIn(f"/commits/{head}/check-runs?", args[2])
                return json.dumps([{"check_runs": [
                    {"head_sha": check_head or head, "name": row["name"], "details_url": row["link"],
                     "status": "completed", "app": {"id": 15368},
                     "conclusion": (check_conclusions or {}).get(row["name"], row["state"].lower())}
                    for row in rows
                ]}])
            if args[:2] == ("git", "fetch") or args[:3] == ("gh", "pr", "merge"):
                return ""
            if args[0] == "git" and git:
                return git(*args[1:], **kwargs)
            if args[:2] == ("git", "diff"):
                if "--name-only" in args:
                    return "".join(path + "\0" for path in new_files)
                return "".join(f":000000 100644 0000000 1111111 A\0{path}\0" for path in new_files).encode()
            if args[0] == "python3":
                return json.dumps({"head": head, "base": base, "merge_base": base, "paths": paths or {}})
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
                ("gemini fallback without quota marker", evidence, codex_pass + gemini_pass, "REVIEW_REQUIRED"),
                ("gemini fallback with wrong model", evidence,
                 codex_pass + gemini_pass + f"CURSOR_QUOTA_EXHAUSTED=other-model:{SHA}\n".encode(), "REVIEW_REQUIRED"),
                ("gemini fallback with stale quota SHA", evidence,
                 codex_pass + gemini_pass + f"CURSOR_QUOTA_EXHAUSTED=grok-4.7-xhigh:{BASE_SHA}\n".encode(), "REVIEW_REQUIRED"),
                ("gemini fallback with stale gemini SHA", evidence,
                 codex_pass + f"GEMINI_REVIEW=PASS:{BASE_SHA}\n".encode() + quota_exhausted, "REVIEW_REQUIRED"),
                ("gemini fallback without codex pass", evidence, gemini_pass + quota_exhausted, "REVIEW_REQUIRED"),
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
            with self.subTest(case="happy path"):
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
                self.assertEqual(calls[-2], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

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
                f"CURSOR_QUOTA_EXHAUSTED=grok-4.7-xhigh:{previous}\n"
            )
            evidence.write_text(passes, encoding="utf-8")
            review_args = ("--require-code-review", "--review-evidence-file", str(evidence))
            rebase_args = (*review_args, "--allow-trivial-rebase-from", previous)

            with self.subTest(case="rebase happy path"):
                command, calls = self.services(git=git, head=head, base=base)
                self.assertEqual(self.check_pr(command, *review_args, head=head)[0], 1)
                code, message = self.check_pr(command, *rebase_args, "--merge", head=head)
                self.assertEqual(code, 0, message)
                self.assertIn("MERGE_SHA=" + MERGE_SHA, message)
                self.assertEqual(calls[-2], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", head))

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
        for path in (STUDIO_OPS + "connection-card.mjs", "scripts/node-acceptance/required-checks.py",
                     "scripts/studio-capabilities/merge-gate.py"):
            with self.subTest(path=path):
                obligation = {"main-chat-approval": [path], "owner-approval-always": [path]}
                for content, expected in (("", 1), ("Одобряю пакет волны.", 1),
                                          ("APPROVED; решение PR #43", 1), ("APPROVED; решение PR #42", 0)):
                    command, _ = self.services(paths=obligation, new_files=[path], content=content)
                    args = ("--approval-url", WAVE_APPROVAL) if content else ()
                    code, message = self.check_pr(command, *args)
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

    def test_new_studio_operation_with_only_additive_registration(self):
        _, git, commit = self.git_fixture()
        before = SAMPLE_REGISTRY
        after = self.append_studio_op(before)
        base = commit({REGISTRY: before})
        module = STUDIO_OPS + "foo.mjs"
        head = commit({REGISTRY: after, module: "export const fooOp = {};"})
        paths = {"main-chat-approval": [REGISTRY, module]}
        command, _ = self.services(paths=paths, git=git, head=head, base=base)
        self.assertEqual(self.check_pr(command, head=head)[0], 0)

        for registry in (after.replace("packageVariableOp,", ""), after.replace("return `async", "return `async /* changed */"),
                         after.replace("from './foo.mjs'", "from './scenario-link.mjs'")):
            with self.subTest(registry=registry.splitlines()[0]):
                head = commit({REGISTRY: registry})
                command, _ = self.services(paths=paths, git=git, head=head, base=base)
                code, message = self.check_pr(command, head=head)
                self.assertEqual(code, 1, message)
                self.assertIn("APPROVAL_REQUIRED", message)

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
        rebase_args = (*review_args, "--allow-trivial-rebase-from", previous)

        command, _ = self.services(git=git, head=head, base=base)
        self.assertEqual(self.check_pr(command, *review_args, head=head)[0], 1)
        code, message = self.check_pr(command, *rebase_args, head=head)
        self.assertEqual(code, 0, message)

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
        original = SAMPLE_REGISTRY

        def add_op(registry, name):
            return self.append_studio_op(registry, f"{name}Op", f"./{name}.mjs")

        original_base = commit({REGISTRY: original, SKILL: "original", "shared.txt": "original"})
        reviewed = add_op(original, "foo")
        previous = commit({REGISTRY: reviewed, "reviewed.txt": "reviewed"})
        base_entries = add_op(add_op(original, "bar"), "baz")
        base_registry = base_entries.replace("return `async", "return `async /* updated in base */")
        rebased = add_op(base_registry, "foo")
        with TemporaryDirectory() as directory:
            evidence = Path(directory) / "reviews.txt"
            evidence.write_text(f"CURSOR_REVIEW=PASS:{previous}\nCODEX_REVIEW=PASS:{previous}\n", encoding="utf-8")
            args = ("--review-evidence-file", str(evidence), "--allow-trivial-rebase-from", previous)

            cases = (
                ("preserved base and reviewed additions",
                 {REGISTRY: base_registry, "shared.txt": "updated"}, {REGISTRY: rebased}, 0),
                ("dropped one base registration",
                 {REGISTRY: base_entries}, {REGISTRY: add_op(add_op(original, "bar"), "foo")}, 1),
                ("reordered base registrations",
                 {REGISTRY: base_registry}, {REGISTRY: rebased.replace("barOp, bazOp", "bazOp, barOp")}, 1),
                ("lost base tail", {REGISTRY: base_registry}, {REGISTRY: add_op(base_entries, "foo")}, 1),
                ("changed only the tail line endings",
                 {REGISTRY: base_entries}, {REGISTRY: add_op(base_entries, "foo")[:-1] + "\r\n"}, 1),
                ("reverted another base file", {"shared.txt": "updated"},
                 {REGISTRY: reviewed, "shared.txt": "original"}, 1),
                ("reverted an updated Studio skill", {SKILL: "updated"}, {REGISTRY: reviewed, SKILL: "original"}, 1),
                ("both sides changed a non-trivial file", {"reviewed.txt": "updated"}, {REGISTRY: reviewed}, 1),
                ("changed a reviewed new file", {"shared.txt": "updated"},
                 {REGISTRY: reviewed, "reviewed.txt": "unreviewed"}, 1),
                ("dropped reviewed registry addition", {REGISTRY: base_entries}, {}, 1),
                ("same tree as previous", {REGISTRY: base_entries}, {REGISTRY: reviewed}, 1),
                ("base is not an ancestor", {REGISTRY: base_entries}, None, 1),
            )
            for name, upstream, changes, expected in cases:
                with self.subTest(case=name):
                    git("checkout", "-q", "--detach", original_base)
                    base = commit(upstream)
                    head = previous if changes is None else commit({"reviewed.txt": "reviewed", **changes})
                    command, _ = self.services(git=git, head=head, base=base)
                    code, message = self.check_pr(command, *args, head=head)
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

    def unexpanded_matrix_checks(self):
        expanded_names = {
            "probe-cleanup (ubuntu-24.04)",
            "dashboard-template (ubuntu-24.04)",
            "dashboard-template (windows-2022)",
        }
        rows = [
            {"workflow": workflow, "event": event, "name": name, "state": "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
            if workflow != "test" or name not in expanded_names
        ]
        for job, job_id in (("probe-cleanup", 1), ("dashboard-template", 2)):
            rows.append({
                "workflow": "test", "event": "pull_request", "name": job + " (${{ matrix.os }})",
                "state": "SKIPPED", "link": f"https://github.com/example/example/actions/runs/42/job/{job_id}",
            })
        return rows

    def test_accepts_unexpanded_skipped_matrices_for_studio_scoped_pr(self):
        command, _ = self.services(checks=self.unexpanded_matrix_checks(),
                                   new_files=[STUDIO_OPS + "shared-browser.mjs"])
        code, message = self.check_pr(command)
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
        rows = [
            {"workflow": workflow, "event": event, "name": name,
             "state": "SKIPPED" if workflow == "test" and name in gate.STUDIO_SCOPED_SKIPPABLE else "SUCCESS",
             "link": f"https://github.com/example/example/actions/{workflow}/{name}"}
            for (workflow, event), names in gate.PR_CHECKS.items() for name in names
        ]
        command, _ = self.services(checks=rows, new_files=[STUDIO_OPS + "shared-browser.mjs"])
        code, message = self.check_pr(command)
        self.assertEqual(code, 0, message)
        self.assertIn(f"CI_OK: PR #42 at {SHA}", message)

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
                self.assertEqual(calls_skip[-2], ("gh", "pr", "merge", "42", "--merge", "--match-head-commit", SHA))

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
