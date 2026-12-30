#!/usr/bin/env python3
"""Inspect, reply to, resolve, and gate GitHub PR review discussions and Codex reviews."""

import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[2]
REPO = "gooddaytoday/loginom-ai-agent"
OWNER, REPO_NAME = REPO.split("/", 1)
SHA = re.compile(r"[0-9a-f]{40}")
CODEX_BOT_LOGIN = "chatgpt-codex-connector[bot]"
CODEX_BOT_GRAPHQL_LOGIN = CODEX_BOT_LOGIN.removesuffix("[bot]")
CODEX_STATE_RE = re.compile(r"<!--\s*codex-review-state:v1\s+(\{(?:(?!-->).)*\})\s*-->", re.DOTALL)
CODEX_QUOTA_SECTIONS = {
    "code_review": ("📝 **Code Review**", "You have reached your Codex usage limits for code reviews"),
    "security_review": (
        "🔒 **Security Review**",
        "The account paying for this security review has reached its Codex usage limits",
    ),
}
UTC_TIMESTAMP_RE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)"
)
FAILED_TIME_RE = re.compile(r'\*\*Failed\*\*\s+<relative-time datetime="([^"]+)"[^>]*>')
PENDING_STATUSES = frozenset({"running", "queued", "pending", "in_progress"})
OK_SECURITY_STATUSES = frozenset({"completed", "skipped", "neutral"})
COMPACT_LIMIT = 280

THREADS_QUERY = """
query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      state
      isDraft
      headRefOid
      baseRefName
      reviewThreads(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          firstComments: comments(first: 1) {
            totalCount
            nodes {
              databaseId
              author {
                __typename
                login
              }
              body
              createdAt
              originalCommit {
                oid
              }
            }
          }
          lastComments: comments(last: 20) {
            nodes {
              databaseId
              author {
                __typename
                login
              }
              body
              createdAt
            }
          }
        }
      }
    }
  }
}
""".strip()

PR_HEAD_QUERY = """
query($owner: String!, $repo: String!, $pr: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      state
      isDraft
      headRefOid
      baseRefName
    }
  }
}
""".strip()

THREAD_QUERY = """
query($threadId: ID!) {
  node(id: $threadId) {
    __typename
    ... on PullRequestReviewThread {
      id
      isResolved
      pullRequest {
        number
      }
      repository {
        nameWithOwner
      }
      comments(first: 1) {
        nodes {
          databaseId
          author {
            __typename
            login
          }
        }
      }
    }
  }
}
""".strip()

RESOLVE_MUTATION = """
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
    }
  }
}
""".strip()


class ReviewPending(RuntimeError):
    pass


class ReviewBlocked(RuntimeError):
    pass


def run(*args):
    env = {**os.environ, "GH_REPO": REPO} if args[0] == "gh" else None
    result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True, timeout=90)
    if result.returncode:
        raise RuntimeError(f"{' '.join(args[:3])}: {result.stderr.strip() or 'command failed'}")
    return result.stdout


def graphql(query, variables, runner=run):
    cmd = ["gh", "api", "graphql", "-f", f"query={query}"]
    for key, value in variables.items():
        if value is None:
            continue
        if isinstance(value, (bool, int)):
            cmd.extend(["-F", f"{key}={json.dumps(value)}"])
        else:
            cmd.extend(["-f", f"{key}={value}"])
    payload = json.loads(runner(*cmd))
    if not isinstance(payload, dict):
        raise RuntimeError("GraphQL returned an unexpected payload")
    errors = payload.get("errors")
    if errors:
        messages = [str(err.get("message", err)) if isinstance(err, dict) else str(err) for err in errors]
        raise RuntimeError("GraphQL error: " + "; ".join(messages))
    data = payload.get("data")
    if not isinstance(data, dict):
        raise RuntimeError("GraphQL response missing data")
    return data


def is_bot_author(author):
    if not isinstance(author, dict):
        return False
    if "__typename" in author:
        return author.get("__typename") == "Bot"
    return author.get("type") == "Bot" or str(author.get("login") or "").endswith("[bot]")


def is_codex_bot_author(author):
    return is_bot_author(author) and author.get("login") in (CODEX_BOT_LOGIN, CODEX_BOT_GRAPHQL_LOGIN)


def is_non_bot_author(author):
    return (
        isinstance(author, dict)
        and not is_bot_author(author)
        and bool(str(author.get("login") or "").strip())
    )


def thread_has_non_bot_reply(node, first):
    first_conn = node.get("firstComments") or {}
    total_count = first_conn.get("totalCount")
    if not isinstance(total_count, int) or total_count < 2:
        return False
    first_id = first.get("databaseId")
    last_nodes = [item for item in ((node.get("lastComments") or {}).get("nodes") or []) if isinstance(item, dict)]
    for comment in last_nodes:
        if first_id is not None and comment.get("databaseId") == first_id:
            continue
        if first_id is None and comment is first:
            continue
        body = comment.get("body")
        if is_non_bot_author(comment.get("author")) and isinstance(body, str) and bool(body.strip()):
            return True
    return False


def codex_findings_resolved_in_threads(code_review, head_sha, resolved_codex_threads):
    threads = [item for item in (resolved_codex_threads or ()) if isinstance(item, dict)]
    if not threads or not all(item.get("has_non_bot_reply") is True for item in threads):
        return False
    if any(item.get("original_commit") == head_sha for item in threads):
        return True
    return code_review.get("has_any_findings") is False


def compact_text(text, limit=COMPACT_LIMIT):
    collapsed = " ".join(str(text or "").split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 3].rstrip() + "..."


def status_of(section):
    if not isinstance(section, dict):
        return ""
    return str(section.get("status") or "").strip().lower()


def require_pr(pr):
    if pr < 1:
        raise RuntimeError("Provide a positive PR number")


def require_sha(value, flag):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise RuntimeError(f"Provide a 40-character lowercase SHA for {flag}")


def extract_pull_request(data, pr):
    pull = ((data.get("repository") or {}).get("pullRequest"))
    if not isinstance(pull, dict):
        raise RuntimeError(f"PR #{pr} not found in {REPO}")
    head_sha = pull.get("headRefOid")
    if not isinstance(head_sha, str) or not SHA.fullmatch(head_sha):
        raise RuntimeError(f"PR #{pr} has no valid head SHA")
    return pull


def build_open_thread(node):
    first_conn = node.get("firstComments") or {}
    last_conn = node.get("lastComments") or {}
    first_nodes = [item for item in (first_conn.get("nodes") or []) if isinstance(item, dict)]
    last_nodes = [item for item in (last_conn.get("nodes") or []) if isinstance(item, dict)]
    first = first_nodes[0] if first_nodes else {}
    last = last_nodes[-1] if last_nodes else first
    author = first.get("author") or {}
    last_author = last.get("author") or {}
    return {
        "thread_id": node.get("id") or "",
        "comment_id": first.get("databaseId"),
        "path": node.get("path") or "",
        "line": node.get("line"),
        "original_line": node.get("originalLine"),
        "is_outdated": bool(node.get("isOutdated")),
        "author_login": author.get("login") or "",
        "author_type": author.get("__typename") or "",
        "author_is_bot": is_bot_author(author),
        "comment_count": first_conn.get("totalCount", len(first_nodes)),
        "first_body": compact_text(first.get("body", "")),
        "last_body": compact_text(last.get("body", "")),
        "last_author_login": last_author.get("login") or "",
    }


def fetch_pr_threads(pr, runner=run):
    require_pr(pr)
    cursor = None
    seen_cursors = set()
    pr_info = None
    open_threads = []
    resolved_codex_threads = []
    while True:
        data = graphql(
            THREADS_QUERY,
            {"owner": OWNER, "repo": REPO_NAME, "pr": pr, "after": cursor},
            runner=runner,
        )
        pull = extract_pull_request(data, pr)
        if pr_info is None:
            pr_info = {
                "state": pull.get("state") or "",
                "isDraft": bool(pull.get("isDraft")),
                "headRefOid": pull["headRefOid"],
                "baseRefName": pull.get("baseRefName") or "",
            }
        elif pull["headRefOid"] != pr_info["headRefOid"]:
            raise ReviewBlocked(
                f"HEAD_CHANGED: PR #{pr} moved from {pr_info['headRefOid']} to {pull['headRefOid']} during inspection"
            )
        conn = pull.get("reviewThreads") or {}
        for node in conn.get("nodes") or []:
            if not isinstance(node, dict):
                continue
            if node.get("isResolved") is True:
                first_nodes = [item for item in ((node.get("firstComments") or {}).get("nodes") or []) if isinstance(item, dict)]
                first = first_nodes[0] if first_nodes else {}
                if is_codex_bot_author(first.get("author")):
                    orig = first.get("originalCommit")
                    oid = orig.get("oid") if isinstance(orig, dict) else ""
                    resolved_codex_threads.append({
                        "thread_id": node.get("id") or "",
                        "original_commit": oid if isinstance(oid, str) else "",
                        "has_non_bot_reply": thread_has_non_bot_reply(node, first),
                    })
                continue
            open_threads.append(build_open_thread(node))
        page_info = conn.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        next_cursor = page_info.get("endCursor")
        if not next_cursor or next_cursor in seen_cursors:
            raise RuntimeError("GraphQL reviewThreads pagination stalled (missing or repeated cursor)")
        seen_cursors.add(next_cursor)
        cursor = next_cursor
    pr_info["resolved_codex_threads"] = resolved_codex_threads
    return pr_info, open_threads


def fetch_pr_head(pr, runner=run):
    require_pr(pr)
    data = graphql(PR_HEAD_QUERY, {"owner": OWNER, "repo": REPO_NAME, "pr": pr}, runner=runner)
    pull = extract_pull_request(data, pr)
    return {
        "state": pull.get("state") or "",
        "isDraft": bool(pull.get("isDraft")),
        "headRefOid": pull["headRefOid"],
        "baseRefName": pull.get("baseRefName") or "",
    }


def is_codex_issue_comment(comment):
    user = comment.get("user") if isinstance(comment, dict) else None
    return isinstance(user, dict) and user.get("login") == CODEX_BOT_LOGIN and user.get("type") == "Bot"


def latest_codex_summary(comments):
    latest_state = None
    latest_comment = {}
    for comment in comments:
        if not is_codex_issue_comment(comment):
            continue
        body = comment.get("body")
        if not isinstance(body, str):
            continue
        for match in CODEX_STATE_RE.finditer(body):
            try:
                parsed = json.loads(match.group(1))
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                latest_state = parsed
                latest_comment = comment
    return latest_state, latest_comment


def parse_codex_state(comments):
    state, summary = latest_codex_summary(comments)
    return state, summary.get("id")


def parse_utc_timestamp(value):
    if not isinstance(value, str) or not UTC_TIMESTAMP_RE.fullmatch(value):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def section_failed_at(body, label, sha):
    rows = []
    for line in body.splitlines():
        cells = line.strip().split("|", 4)
        if len(cells) >= 4 and cells[0] == "" and cells[1].strip() == label:
            rows.append(cells)
    if len(rows) != 1:
        return None
    status, commit = (cell.strip() for cell in rows[0][2:4])
    failure = FAILED_TIME_RE.search(status)
    if not failure:
        return None
    prefix = re.fullmatch(r"`([0-9a-f]{7,40})`", commit)
    if not prefix or not isinstance(sha, str) or not sha.startswith(prefix.group(1)):
        return None
    return parse_utc_timestamp(failure.group(1))


def confirmed_quota_failures(state, summary, comments):
    if state is None:
        return []
    confirmed = []
    for name, (label, message) in CODEX_QUOTA_SECTIONS.items():
        section = state.get(name)
        if not isinstance(section, dict) or section.get("status") != "failed":
            continue
        failed_at = section_failed_at(summary["body"], label, section.get("commit_sha"))
        if failed_at is None:
            continue
        for comment in comments:
            if comment is summary or not is_codex_issue_comment(comment):
                continue
            body = comment.get("body")
            if not isinstance(body, str) or message not in body:
                continue
            created_at = parse_utc_timestamp(comment.get("created_at"))
            if created_at is not None and timedelta(seconds=-5) <= created_at - failed_at <= timedelta(seconds=300):
                confirmed.append(name)
                break
    return confirmed


def fetch_issue_comments(pr, runner=run):
    require_pr(pr)
    raw = runner(
        "gh", "api", f"repos/{{owner}}/{{repo}}/issues/{pr}/comments?per_page=100", "--paginate", "--slurp",
    )
    pages = json.loads(raw)
    if not isinstance(pages, list):
        raise RuntimeError("Unexpected issue comments payload")
    return [row for page in pages for row in (page if isinstance(page, list) else [page])]


def fetch_codex_state(pr, runner=run):
    return parse_codex_state(fetch_issue_comments(pr, runner=runner))


def trigger_marker(section_name, head_sha):
    return f"<!-- pr-reviews-trigger:v1 {section_name} {head_sha} -->"


def has_trigger_request(comments, section_name, head_sha):
    marker = trigger_marker(section_name, head_sha)
    for comment in comments:
        if not isinstance(comment, dict):
            continue
        user = comment.get("user") or {}
        if user.get("type") == "Bot":
            continue
        if marker in (comment.get("body") or ""):
            return True
    return False


def evaluate_reviews(
    pr_info, open_threads, codex_state, *, allow_bot_review_skip=False, resolved_codex_threads=None, quota_failures=None,
):
    head_sha = pr_info["headRefOid"]
    if open_threads:
        return "ACTION_REQUIRED", 3, f"{len(open_threads)} open review thread(s)"
    if allow_bot_review_skip:
        return "CLEAN", 0, "no open review threads (bot review check skipped)"

    code_review = codex_state.get("code_review") if isinstance(codex_state, dict) else None
    security_review = codex_state.get("security_review") if isinstance(codex_state, dict) else None
    code_review = code_review if isinstance(code_review, dict) else None
    security_review = security_review if isinstance(security_review, dict) else None

    code_status = status_of(code_review)
    sec_status = status_of(security_review)
    if code_status in PENDING_STATUSES:
        return "PENDING", 2, f"Codex code_review is {code_status}"
    if sec_status in PENDING_STATUSES:
        return "PENDING", 2, f"Codex security_review is {sec_status}"
    if code_review is None:
        return "PENDING", 2, "Codex code_review state not found yet (wait or run trigger-codex)"

    code_sha = code_review.get("commit_sha")
    if code_sha != head_sha:
        return (
            "PENDING",
            2,
            f"Codex code_review is on {code_sha or 'unknown'}, expected HEAD {head_sha} (run trigger-codex)",
        )
    quota_failures = quota_failures or ()
    code_quota = code_review.get("status") == "failed" and "code_review" in quota_failures
    security_quota = (
        security_review is not None and security_review.get("status") == "failed" and "security_review" in quota_failures
    )
    if code_status != "completed" and not code_quota:
        return "ACTION_REQUIRED", 3, f"Codex code_review has status {code_status or 'unknown'} on HEAD {head_sha}"
    resolved = pr_info.get("resolved_codex_threads", ()) if resolved_codex_threads is None else resolved_codex_threads
    resolved_stale_flag = False
    if not code_quota and code_review.get("has_unresolved_findings") is True:
        if not codex_findings_resolved_in_threads(code_review, head_sha, resolved):
            return "ACTION_REQUIRED", 3, f"Codex code_review reports unresolved findings on HEAD {head_sha}"
        resolved_stale_flag = True
    if security_review is not None and not security_quota:
        if security_review.get("has_unresolved_findings") is True:
            return "ACTION_REQUIRED", 3, "Codex security_review reports unresolved findings"
        security_sha = security_review.get("commit_sha")
        if sec_status == "failed" or (security_sha == head_sha and sec_status not in OK_SECURITY_STATUSES):
            commit = f"HEAD {head_sha}" if security_sha == head_sha else security_sha or "unknown commit"
            return "ACTION_REQUIRED", 3, f"Codex security_review has status {sec_status or 'unknown'} on {commit}"
    suffix = " (resolved Codex review thread(s))" if resolved_stale_flag else ""
    if code_quota or security_quota:
        sections = [name for name, confirmed in (("code_review", code_quota), ("security_review", security_quota)) if confirmed]
        suffix += f" (confirmed quota-fail: {', '.join(sections)})"
    return "CLEAN", 0, f"no open review threads and Codex code_review {code_status} on HEAD {head_sha}{suffix}"


def inspect_pr(pr, *, expected_head=None, allow_bot_review_skip=False, runner=run):
    require_pr(pr)
    if expected_head is not None:
        require_sha(expected_head, "--head")
    pr_info, open_threads = fetch_pr_threads(pr, runner=runner)
    head_sha = pr_info["headRefOid"]
    if expected_head is not None and head_sha != expected_head:
        raise ReviewBlocked(
            f"HEAD_CHANGED: PR #{pr} is at {head_sha}, expected {expected_head}"
        )
    comments = fetch_issue_comments(pr, runner=runner)
    codex_state, summary = latest_codex_summary(comments)
    quota_failures = confirmed_quota_failures(codex_state, summary, comments)
    verdict, exit_code, reason = evaluate_reviews(
        pr_info, open_threads, codex_state, allow_bot_review_skip=allow_bot_review_skip, quota_failures=quota_failures,
    )
    code_review = codex_state.get("code_review") if isinstance(codex_state, dict) else None
    if (
        verdict == "CLEAN"
        and not allow_bot_review_skip
        and (quota_failures or (isinstance(code_review, dict) and code_review.get("has_unresolved_findings") is True))
    ):
        # Threads can reopen on the same commit while we read the Codex summary.
        pr_info, open_threads = fetch_pr_threads(pr, runner=runner)
        if pr_info["headRefOid"] != head_sha:
            raise ReviewBlocked(
                f"HEAD_CHANGED: PR #{pr} moved from {head_sha} to {pr_info['headRefOid']} during inspection"
            )
        verdict, exit_code, reason = evaluate_reviews(pr_info, open_threads, codex_state, quota_failures=quota_failures)
    latest_head = fetch_pr_head(pr, runner=runner)["headRefOid"]
    if latest_head != head_sha:
        raise ReviewBlocked(
            f"HEAD_CHANGED: PR #{pr} moved from {head_sha} to {latest_head} during inspection"
        )
    security_review = codex_state.get("security_review") if isinstance(codex_state, dict) else None
    report = {
        "pr": pr,
        "state": pr_info["state"],
        "is_draft": pr_info["isDraft"],
        "base_ref": pr_info["baseRefName"],
        "head_sha": pr_info["headRefOid"],
        "verdict": verdict,
        "reason": reason,
        "allow_bot_review_skip": allow_bot_review_skip,
        "open_thread_count": len(open_threads),
        "open_threads": open_threads,
        "codex": {
            "found": codex_state is not None,
            "comment_id": summary.get("id"),
            "code_review": code_review if isinstance(code_review, dict) else None,
            "security_review": security_review if isinstance(security_review, dict) else None,
            "quota_failures": quota_failures,
        },
    }
    return report, exit_code


def verify_pr_reviews(pr, reviewed_sha, *, allow_bot_review_skip=False, runner=run):
    require_pr(pr)
    require_sha(reviewed_sha, "--reviewed-sha")
    report, _ = inspect_pr(
        pr,
        expected_head=reviewed_sha,
        allow_bot_review_skip=allow_bot_review_skip,
        runner=runner,
    )
    if report["verdict"] == "CLEAN":
        return report
    if report["verdict"] == "PENDING":
        raise ReviewPending(f"BOT_REVIEW_PENDING: {report['reason']}")
    threads = report["open_threads"]
    if threads:
        locations = ", ".join(
            f"{item['path'] or '<file>'}:{line_label(item)} "
            f"({item['author_login'] or 'unknown'}, {item['thread_id']})"
            for item in threads
        )
        raise ReviewBlocked(f"REVIEW_THREADS_OPEN: {len(threads)} open review thread(s): {locations}")
    raise ReviewBlocked(f"REVIEW_ACTION_REQUIRED: {report['reason']}")


def line_label(item):
    line_no = item["line"] if item["line"] is not None else item["original_line"]
    return "?" if line_no is None else str(line_no)


def reply_to_thread(pr, comment_id, body, *, resolve=False, thread_id=None, runner=run):
    require_pr(pr)
    if comment_id < 1:
        raise RuntimeError("Provide a positive --comment-id")
    if not isinstance(body, str) or not body.strip():
        raise RuntimeError("Provide a non-empty --body")
    if resolve and not (isinstance(thread_id, str) and thread_id.strip()):
        raise RuntimeError("--resolve requires --thread-id")
    if thread_id and not resolve:
        raise RuntimeError("--thread-id requires --resolve")

    already_resolved = False
    if resolve:
        thread_id = thread_id.strip()
        data = graphql(THREAD_QUERY, {"threadId": thread_id}, runner=runner)
        node = data.get("node")
        if not isinstance(node, dict) or node.get("__typename") != "PullRequestReviewThread":
            raise RuntimeError(f"Review thread {thread_id} not found")
        repo_name = (node.get("repository") or {}).get("nameWithOwner") or ""
        pr_number = (node.get("pullRequest") or {}).get("number")
        if repo_name.lower() != REPO.lower() or pr_number != pr:
            raise RuntimeError(f"Review thread {thread_id} does not belong to {REPO} PR #{pr}")
        comments = [item for item in ((node.get("comments") or {}).get("nodes") or []) if isinstance(item, dict)]
        if not comments:
            raise RuntimeError(f"Review thread {thread_id} has no root comment")
        first = comments[0]
        if first.get("databaseId") != comment_id:
            raise RuntimeError(
                f"Comment {comment_id} does not match root comment {first.get('databaseId')} of thread {thread_id}"
            )
        author = first.get("author") or {}
        if author.get("__typename") != "Bot":
            raise RuntimeError(
                f"RESOLVE_FORBIDDEN: thread {thread_id} belongs to non-bot author "
                f"{author.get('login') or 'unknown'!r} (type={author.get('__typename') or 'unknown'}); "
                "leave Resolve to the owner and re-run reply without --resolve"
            )
        already_resolved = node.get("isResolved") is True

    reply_raw = runner(
        "gh", "api", "--method", "POST",
        f"repos/{{owner}}/{{repo}}/pulls/{pr}/comments/{comment_id}/replies",
        "-f", f"body={body}",
    )
    reply_payload = json.loads(reply_raw) if reply_raw.strip() else {}
    if resolve and not already_resolved:
        resolved_data = graphql(RESOLVE_MUTATION, {"threadId": thread_id}, runner=runner)
        resolved_thread = (resolved_data.get("resolveReviewThread") or {}).get("thread") or {}
        if resolved_thread.get("isResolved") is not True:
            raise RuntimeError(f"Failed to resolve review thread {thread_id}")

    return {
        "pr": pr,
        "comment_id": comment_id,
        "reply_id": reply_payload.get("id") if isinstance(reply_payload, dict) else None,
        "thread_id": thread_id,
        "resolved": resolve,
        "already_resolved": already_resolved,
    }


def trigger_codex(pr, *, security=False, runner=run):
    require_pr(pr)
    pr_info = fetch_pr_head(pr, runner=runner)
    if pr_info["state"] != "OPEN":
        raise RuntimeError(f"PR #{pr} must be OPEN to trigger Codex (got {pr_info['state']})")
    head_sha = pr_info["headRefOid"]
    comments = fetch_issue_comments(pr, runner=runner)
    codex_state, _ = parse_codex_state(comments)
    section_name = "security_review" if security else "code_review"
    command_text = "@codex security review" if security else "@codex review"
    section = codex_state.get(section_name) if isinstance(codex_state, dict) else None
    section = section if isinstance(section, dict) else None
    sec_status = status_of(section)
    sec_sha = section.get("commit_sha") if section else None

    if sec_status in PENDING_STATUSES and sec_sha == head_sha:
        return {
            "pr": pr,
            "head_sha": head_sha,
            "section": section_name,
            "triggered": False,
            "reason": f"{section_name} already {sec_status} on HEAD {head_sha}",
        }
    if sec_status == "completed" and sec_sha == head_sha:
        return {
            "pr": pr,
            "head_sha": head_sha,
            "section": section_name,
            "triggered": False,
            "reason": f"{section_name} already completed on HEAD {head_sha}",
        }
    if sec_sha != head_sha and has_trigger_request(comments, section_name, head_sha):
        return {
            "pr": pr,
            "head_sha": head_sha,
            "section": section_name,
            "triggered": False,
            "reason": f"{section_name} already requested for HEAD {head_sha}",
        }

    comment_body = f"{command_text}\n{trigger_marker(section_name, head_sha)}"
    posted_raw = runner(
        "gh", "api", "--method", "POST",
        f"repos/{{owner}}/{{repo}}/issues/{pr}/comments",
        "-f", f"body={comment_body}",
    )
    posted = json.loads(posted_raw) if posted_raw.strip() else {}
    return {
        "pr": pr,
        "head_sha": head_sha,
        "section": section_name,
        "triggered": True,
        "command": command_text,
        "comment_id": posted.get("id") if isinstance(posted, dict) else None,
    }


def format_inspect_text(report):
    code = report["codex"]["code_review"]
    if isinstance(code, dict):
        code_sha = (code.get("commit_sha") or "unknown")[:10]
        codex_summary = f"{status_of(code) or 'unknown'}@{code_sha}"
    else:
        codex_summary = "missing"
    lines = [
        f"{report['verdict']}: PR #{report['pr']} at {report['head_sha'][:10]} "
        f"(open_threads={report['open_thread_count']}, codex={codex_summary}; {report['reason']})"
    ]
    for item in report["open_threads"]:
        kind = "BOT" if item["author_is_bot"] else "HUMAN"
        loc = f"{item['path'] or '<file>'}:{line_label(item)}"
        outdated = "yes" if item["is_outdated"] else "no"
        lines.append(
            f"  - [{kind}] thread={item['thread_id']} comment={item['comment_id']} "
            f"{loc} author={item['author_login'] or 'unknown'} (outdated={outdated}, comments={item['comment_count']})"
        )
        lines.append(f"    first: {item['first_body']}")
        if item["comment_count"] > 1:
            lines.append(f"    last ({item['last_author_login'] or 'unknown'}): {item['last_body']}")
    return "\n".join(lines)


def main(argv=None, runner=run):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    inspect_cmd = commands.add_parser("inspect")
    inspect_cmd.add_argument("--pr", required=True, type=int)
    inspect_cmd.add_argument("--head", help="expected 40-character lowercase PR HEAD SHA")
    inspect_cmd.add_argument("--allow-bot-review-skip", action="store_true")
    inspect_cmd.add_argument("--json", action="store_true", dest="as_json")

    reply_cmd = commands.add_parser("reply")
    reply_cmd.add_argument("--pr", required=True, type=int)
    reply_cmd.add_argument("--comment-id", required=True, type=int)
    reply_cmd.add_argument("--body", required=True)
    reply_cmd.add_argument("--resolve", action="store_true")
    reply_cmd.add_argument("--thread-id")

    trigger_cmd = commands.add_parser("trigger-codex")
    trigger_cmd.add_argument("--pr", required=True, type=int)
    trigger_cmd.add_argument("--security", action="store_true")

    gate_cmd = commands.add_parser("gate")
    gate_cmd.add_argument("--pr", required=True, type=int)
    gate_cmd.add_argument("--reviewed-sha", required=True)
    gate_cmd.add_argument("--allow-bot-review-skip", action="store_true")

    try:
        args = parser.parse_args(argv)
    except SystemExit as error:
        return 1 if error.code == 2 else error.code

    try:
        if args.command == "inspect":
            report, code = inspect_pr(
                args.pr,
                expected_head=args.head,
                allow_bot_review_skip=args.allow_bot_review_skip,
                runner=runner,
            )
            print(json.dumps(report, ensure_ascii=False, indent=2) if args.as_json else format_inspect_text(report))
            return code
        if args.command == "reply":
            result = reply_to_thread(
                args.pr,
                args.comment_id,
                args.body,
                resolve=args.resolve,
                thread_id=args.thread_id,
                runner=runner,
            )
            print(
                f"REPLIED: PR #{result['pr']} comment={result['comment_id']} "
                f"reply={result['reply_id']} resolved={str(result['resolved']).lower()}"
            )
            return 0
        if args.command == "trigger-codex":
            result = trigger_codex(args.pr, security=args.security, runner=runner)
            if result["triggered"]:
                print(
                    f"TRIGGERED: PR #{result['pr']} at {result['head_sha'][:10]} "
                    f"posted {result['command']!r} (comment={result['comment_id']})"
                )
            else:
                print(f"SKIPPED: PR #{result['pr']} at {result['head_sha'][:10]} ({result['reason']})")
            return 0
        verify_pr_reviews(
            args.pr,
            args.reviewed_sha,
            allow_bot_review_skip=args.allow_bot_review_skip,
            runner=runner,
        )
        print(f"REVIEWS_OK: PR #{args.pr} at {args.reviewed_sha}")
        return 0
    except ReviewPending as error:
        print(error, file=sys.stderr)
        return 2
    except (ReviewBlocked, RuntimeError, ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
