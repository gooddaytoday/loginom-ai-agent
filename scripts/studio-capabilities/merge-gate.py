#!/usr/bin/env python3
"""Verify Studio PRs and upstream CI before updating the team branch."""

import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import quote, urlsplit


ROOT = Path(__file__).resolve().parents[2]
REPO = "gooddaytoday/loginom-ai-agent"
BASE = "studio-capabilities"
SHA = re.compile(r"[0-9a-f]{40}")
MULTICA = ("multica", "--profile", "studio-local")
OWNER_ISSUE = "LAB-3108"
ACTIONS_APP_ID = 15368
SECRET_SCAN = "Secret scan"
PENDING = {"QUEUED", "IN_PROGRESS", "PENDING", "REQUESTED", "WAITING"}
TEST_JOBS = (
    "evals-unit", "probe-cleanup (ubuntu-24.04)",
    "chromium-direct (ubuntu-24.04)", "chromium-direct (windows-2022)",
    "windows-runtime (client)", "windows-runtime (runtime)", "windows-runtime (host)",
    "windows-cli-ipc", "dashboard-template (ubuntu-24.04)", "dashboard-template (windows-2022)",
    "dashboard-browser", "unit", "desktop", "e2e",
)
TYPECHECK_JOBS = ("typecheck", "generated-fork")
PR_CHECKS = {
    ("test", "pull_request"): TEST_JOBS,
    ("typecheck", "pull_request"): TYPECHECK_JOBS,
    ("check-bot-scope", "pull_request"): ("bot-scope",),
    ("secrets", "push"): (SECRET_SCAN,),
}
UPSTREAM_CHECKS = {
    "test.yml": (*TEST_JOBS, "probe-cleanup (macos-15)", "chromium-direct (macos-15)",
                 "dashboard-template (macos-15)"),
    "typecheck.yml": TYPECHECK_JOBS,
}


class CIPending(RuntimeError):
    pass


def run(*args):
    env = {**os.environ, "GH_REPO": REPO} if args[0] == "gh" else None
    result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True, timeout=90)
    if args[:3] == ("gh", "pr", "checks") and result.returncode in (1, 8):
        if result.stdout.lstrip().startswith("["):
            return result.stdout
        if result.stderr.startswith("no checks reported"):
            return "[]"
    if result.returncode:
        raise RuntimeError(f"{' '.join(args[:3])}: {result.stderr.strip() or 'command failed'}")
    return result.stdout


def pr_base(pr, reviewed_sha):
    status = json.loads(run(
        "gh", "pr", "view", str(pr), "--json", "state,isDraft,baseRefName,headRefOid,baseRefOid",
    ))
    if status["state"] != "OPEN" or status["isDraft"] is not False or status["baseRefName"] != BASE:
        raise RuntimeError(f"PR #{pr} must be open, ready for review, and target {BASE}")
    if status["headRefOid"] != reviewed_sha:
        raise RuntimeError(f"HEAD_CHANGED: PR #{pr} is no longer at {reviewed_sha}")
    base = status["baseRefOid"]
    if not SHA.fullmatch(base):
        raise RuntimeError(f"PR #{pr} has no valid base SHA")
    return base


def commit_checks(head, name=None):
    query = "per_page=100"
    if name:
        query += "&check_name=" + quote(name)
    pages = json.loads(run(
        "gh", "api", f"repos/{{owner}}/{{repo}}/commits/{head}/check-runs?{query}", "--paginate", "--slurp",
    ))
    return [
        row for page in pages for row in page["check_runs"]
        if row["head_sha"] == head and (row["app"] or {}).get("id") == ACTIONS_APP_ID
        and (name is None or row["name"] == name)
    ]


def verify_pr_checks(pr, reviewed_sha):
    rows = json.loads(run("gh", "pr", "checks", str(pr), "--json", "workflow,event,name,state,link"))
    checks = defaultdict(list)
    for row in rows:
        checks[row["workflow"], row["event"], row["name"]].append(row)
    failed, pending, passed = [], [], []
    for (workflow, event), names in PR_CHECKS.items():
        for name in names:
            matches = checks[workflow, event, name]
            if not matches:
                pending.append(f"{name} (missing)")
            for row in matches:
                state = row["state"]
                if state == "SUCCESS":
                    passed.append(row)
                elif state in PENDING:
                    pending.append(f"{name} ({state})")
                else:
                    failed.append(f"{name} ({state})")
    if failed:
        raise RuntimeError("CI_FAILED: " + ", ".join(failed))
    if pending:
        raise CIPending("CI_PENDING: " + ", ".join(pending))
    # gh pr checks follows the current PR head. Confirm its successes on the reviewed commit.
    verified = {
        (row["name"], row["details_url"])
        for row in commit_checks(reviewed_sha)
        if row["status"] == "completed" and row["conclusion"] == "success"
    }
    if any((row["name"], row["link"]) not in verified for row in passed):
        raise RuntimeError("CI_HEAD_MISMATCH: required checks are missing on the reviewed SHA")


def verify_owner_comment(approval_url):
    url = urlsplit(approval_url)
    comment = re.fullmatch(r"comment-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})", url.fragment)
    config = run(*MULTICA, "config", "show")
    server = urlsplit(next(
        (line.strip().removeprefix("server_url:").strip()
         for line in config.splitlines() if line.strip().startswith("server_url:")), "",
    ))
    if not comment or url.scheme not in ("http", "https") or (
        url.scheme, url.netloc
    ) != (server.scheme, server.netloc):
        raise RuntimeError(f"APPROVAL_REQUIRED: provide an owner comment URL from {OWNER_ISSUE}")
    issue = json.loads(run(*MULTICA, "issue", "get", OWNER_ISSUE, "--output", "json"))
    if issue["creator_type"] != "member" or not url.path.rstrip("/").endswith("/issues/" + issue["id"]):
        raise RuntimeError(f"APPROVAL_REQUIRED: the comment must be on {OWNER_ISSUE}")
    comments = json.loads(run(
        *MULTICA, "issue", "comment", "list", OWNER_ISSUE, "--thread", comment[1], "--full", "--output", "json",
    ))
    if not any(
        row["id"] == comment[1] and row["issue_id"] == issue["id"]
        and row["author_type"] == "member" and row["author_id"] == issue["creator_id"]
        and row["content"].strip()
        for row in comments
    ):
        raise RuntimeError(f"APPROVAL_REQUIRED: the comment is not an owner decision on {OWNER_ISSUE}")


def verify_approval(obligations, approval_url):
    paths = set(obligations["paths"].get("main-chat-approval", []))
    if not paths:
        return
    for base in {obligations["base"], obligations["merge_base"]}:
        added = run(
            "git", "diff", "--no-renames", "--diff-filter=A", "--name-only", "-z",
            base, obligations["head"], "--",
        )
        if not paths.issubset(added.split("\0")):
            if not approval_url:
                raise RuntimeError(f"APPROVAL_REQUIRED: provide the owner comment URL from {OWNER_ISSUE}")
            verify_owner_comment(approval_url)
            return


def verify_code_review(evidence_file, reviewed_sha):
    if evidence_file is None:
        raise RuntimeError("REVIEW_REQUIRED: provide --review-evidence-file")
    lines = set(evidence_file.read_text(encoding="utf-8").split("\n"))
    for reviewer in ("CURSOR_REVIEW", "CODEX_REVIEW"):
        if f"{reviewer}=FAIL:{reviewed_sha}" in lines:
            raise RuntimeError(f"REVIEW_FAILED: {reviewer}=FAIL:{reviewed_sha}")
        if f"{reviewer}=PASS:{reviewed_sha}" not in lines:
            raise RuntimeError(f"REVIEW_REQUIRED: missing {reviewer}=PASS:{reviewed_sha}")


def check_pr(args):
    if args.pr < 1 or not SHA.fullmatch(args.reviewed_sha):
        raise RuntimeError("Provide a positive PR number and a 40-character lowercase reviewed SHA")
    base = pr_base(args.pr, args.reviewed_sha)
    if args.require_code_review:
        verify_code_review(args.review_evidence_file, args.reviewed_sha)
    verify_pr_checks(args.pr, args.reviewed_sha)
    run(
        "git", "fetch", "--no-tags", "origin",
        f"refs/heads/{BASE}:refs/remotes/origin/{BASE}", f"refs/pull/{args.pr}/head",
    )
    obligations = json.loads(run(
        "python3", "scripts/node-acceptance/required-checks.py", "list",
        "--base", f"origin/{BASE}", "--head", args.reviewed_sha, "--json",
    ))
    if obligations["head"] != args.reviewed_sha or obligations["base"] != base:
        raise RuntimeError("BASE_CHANGED: acceptance obligations were calculated on different refs")
    verify_approval(obligations, args.approval_url)
    if pr_base(args.pr, args.reviewed_sha) != base:
        raise RuntimeError("BASE_CHANGED: the PR base advanced during checks")
    if args.merge:
        run("gh", "pr", "merge", str(args.pr), "--merge", "--match-head-commit", args.reviewed_sha)
        merged = json.loads(run(
            "gh", "pr", "view", str(args.pr), "--json", "state,baseRefName,headRefOid,mergeCommit",
        ))
        merge_sha = (merged["mergeCommit"] or {}).get("oid", "")
        if (merged["state"] != "MERGED" or merged["baseRefName"] != BASE
                or merged["headRefOid"] != args.reviewed_sha or not SHA.fullmatch(merge_sha)):
            raise RuntimeError(f"MERGE_UNCONFIRMED: check the resulting state of PR #{args.pr}")
        print(f"MERGE_SHA={merge_sha}")
        return
    print(f"CI_OK: PR #{args.pr} at {args.reviewed_sha}")


def check_upstream(branch):
    ref = f"refs/remotes/origin/{branch}"
    run("git", "fetch", "--no-tags", "origin", f"refs/heads/{branch}:{ref}")
    head = run("git", "rev-parse", "--verify", ref).strip()
    if not SHA.fullmatch(head):
        raise RuntimeError(f"origin/{branch} has no valid SHA")
    failed, pending = [], []
    for workflow, required in UPSTREAM_CHECKS.items():
        runs = json.loads(run(
            "gh", "run", "list", "--workflow", workflow, "--branch", branch, "--event", "push",
            "--commit", head, "--limit", "1", "--json", "databaseId,headSha,status,conclusion",
        ))
        if not runs:
            pending.append(f"{workflow} (no run yet)")
            continue
        latest = runs[0]
        if latest["headSha"] != head:
            raise RuntimeError(f"{workflow} returned a run for a different SHA")
        if latest["status"] == "completed" and latest["conclusion"] == "success":
            latest = json.loads(run(
                "gh", "run", "view", str(latest["databaseId"]), "--json", "headSha,status,conclusion,jobs",
            ))
            if latest["headSha"] != head:
                raise RuntimeError(f"{workflow} returned jobs for a different SHA")
        if latest["status"].upper() in PENDING:
            pending.append(f"{workflow} ({latest['status']})")
            continue
        if latest["status"] != "completed" or latest["conclusion"] != "success":
            failed.append(f"{workflow} ({latest['status']}/{latest['conclusion']})")
            continue
        conclusions = defaultdict(set)
        for job in latest["jobs"]:
            conclusions[job["name"]].add(job["conclusion"])
        failed.extend(f"{workflow}/{name}" for name in required if conclusions[name] != {"success"})
    # This required check may be visible on the commit before Actions indexes its workflow run.
    scans = commit_checks(head, SECRET_SCAN)
    if not scans:
        pending.append(f"{SECRET_SCAN} (missing)")
    for row in scans:
        if row["status"].upper() in PENDING:
            pending.append(f"{SECRET_SCAN} ({row['status']})")
        elif row["status"] != "completed" or row["conclusion"] != "success":
            failed.append(f"{SECRET_SCAN} ({row['status']}/{row['conclusion']})")
    if failed:
        raise RuntimeError(f"CI_FAILED at {head}: " + ", ".join(failed))
    if pending:
        raise CIPending(f"CI_PENDING at {head}: " + ", ".join(pending))
    print(f"UPSTREAM_SHA={head}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    pr = commands.add_parser("check-pr")
    pr.add_argument("--pr", required=True, type=int)
    pr.add_argument("--reviewed-sha", required=True)
    pr.add_argument("--approval-url")
    pr.add_argument("--require-code-review", action="store_true", help="require both reviewers to pass the reviewed SHA")
    pr.add_argument("--review-evidence-file", type=Path, help="UTF-8 file with exact review verdict lines")
    pr.add_argument("--merge", action="store_true")
    upstream = commands.add_parser("check-upstream")
    upstream.add_argument("--branch", required=True, choices=["loginom"])
    try:
        args = parser.parse_args(argv)
    except SystemExit as error:
        return 1 if error.code == 2 else error.code
    try:
        if args.command == "check-pr":
            check_pr(args)
        else:
            check_upstream(args.branch)
    except CIPending as error:
        print(error, file=sys.stderr)
        return 2
    except (RuntimeError, ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as error:
        prefix = "OWNER_ACTION_REQUIRED: " if args.command == "check-upstream" else ""
        print(f"{prefix}{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
