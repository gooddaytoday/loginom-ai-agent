#!/usr/bin/env python3
"""Verify Studio PRs and upstream CI before updating the team branch."""

import argparse
from collections import defaultdict
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import math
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
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
MULTICA = ((os.environ["MULTICA_CLI_PATH"],) if os.getenv("MULTICA_CLI_PATH")
           else ("multica", "--profile", "studio-local"))
OWNER_ISSUE = "LAB-3108"
CLIENT_LIB = "packages/loginom-runtime/client/lib/"
STUDIO_OPS = CLIENT_LIB + "studio-ops/"
REGISTRY = STUDIO_OPS + "registry.mjs"
SKILL = "packages/product/skills/loginom-automation/"
IDENTIFIER = r"[A-Za-z_$][\w$]*"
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
STUDIO_SCOPED_SKIPPABLE = frozenset({
    "evals-unit",
    "probe-cleanup (ubuntu-24.04)",
    "dashboard-template (ubuntu-24.04)",
    "dashboard-template (windows-2022)",
    "dashboard-browser",
    "desktop",
    "e2e",
})
MATRIX_SKIP_ALIASES = {
    "probe-cleanup (ubuntu-24.04)": "probe-cleanup (${{ matrix.os }})",
    "dashboard-template (ubuntu-24.04)": "dashboard-template (${{ matrix.os }})",
    "dashboard-template (windows-2022)": "dashboard-template (${{ matrix.os }})",
}
STUDIO_SCOPED_PREFIXES = (
    "packages/loginom-runtime/client/",
    "packages/product/skills/",
    "docs/studio-capabilities/",
    ".agents/skills/studio-orchestrator/",
)
NON_PRODUCT_PREFIXES = ("docs/", ".agents/skills/", "scripts/studio-capabilities/")
HARNESS_TEST_ONLY_RE = re.compile(r"^scripts/node-acceptance/tests/(?:test_[^/]+\.py|[^/]+\.test\.mjs)$")
NON_PRODUCT_FILES = ("AGENTS.md", "README.md")
SHARED_QA_FILES = frozenset({SKILL + "SKILL.md"})
STUDIO_ONLY_PREFIXES = (STUDIO_OPS, SKILL + "references/studio/")
STUDIO_ONLY_TEST_PATTERNS = (
    re.compile(r"^packages/loginom-runtime/client/test/studio-[^/]+\.test\.mjs$"),
    re.compile(r"^packages/loginom-runtime/client/test/support/studio-[^/]+\.mjs$"),
    re.compile(r"^packages/loginom-runtime/client/test/support/package-cleanup[^/]*\.mjs$"),
    re.compile(r"^packages/loginom-runtime/client/test/(?:scheduler|scenario|storage|workspace|package-cleanup)-[^/]+\.test\.mjs$"),
    re.compile(r"^packages/loginom-runtime/client/test/(?:no-package-autosave|prepare-continuation-guidance|package-cleanup)\.test\.mjs$"),
)
NODE_ONLY_PREFIXES = (SKILL + "references/nodes/", "scripts/node-acceptance/")
NODE_RUNTIME_LIB_ONLY_RE = re.compile(
    r"^packages/loginom-runtime/client/lib/(?!node-|recovery-|browser-|package-|workspace-|studio-|user-|table-|port-|output-|variable-binding-|variable-port-)(?:"
    r"(?:imports|exports|warehouse)-[^/]+\.mjs"
    r"|[^/]+-(?:node|parameters|procedure|readback|preflight|context|output|schema|mappings|bindings|continuation|palette|encoding|limits|columns|source-policy|moda|removal|additions)\.mjs"
    r")$"
)
NODE_RUNTIME_TEST_ONLY_RE = re.compile(
    r"^packages/loginom-runtime/client/test/(?:"
    r"(?:imports|exports|warehouse)-[^/]+"
    r"|(?:control-condition|supernode)(?:-[^/]+)?"
    r")\.test\.mjs$"
)
EXTERNAL_WRITE_HANDLER_RE = re.compile(
    CLIENT_LIB + r"(?:"
    r"(?:node-)?exports-(?!text\b|excel\b|lgd\b)[^/]*(?:/[^/]+)*"
    r"|[^/]*(?:warehouse[^/]*export|export[^/]*warehouse|database[^/]*export|export[^/]*database)[^/]*"
    r")\.mjs"
)
EXTERNAL_WRITE_REF_RE = re.compile(
    r"^packages/product/skills/loginom-automation/references/nodes/exports\.(?:warehouse|database)[^/]*\.md$"
)
EXTERNAL_AUDIT_PREFIX = ("dw-reset", "dw-snapshot-before", "dw-count-before")
EXTERNAL_AUDIT_SUFFIX = (
    "dw-snapshot-after", "dw-count-after", "cold", "dw-snapshot-after-cold", "dw-count-after-cold",
)
EXTERNAL_AUDIT_PHASES = frozenset((*EXTERNAL_AUDIT_PREFIX, "model", *EXTERNAL_AUDIT_SUFFIX))
EXTERNAL_FAILURE_PHASES = frozenset({"dw-snapshot-post-failure", "dw-count-post-failure"})
ALLOWED_TRANSIENT_FAILURE_CLASSES = frozenset({
    "UI_TIMEOUT", "TRANSIENT_UI", "BROWSER_START_FAILED",
    "LOGINOM_RUNTIME_TIMEOUT", "NETWORK_TIMEOUT",
    "MODEL_TIMEOUT", "LOAD_SPACING_BUDGET",
})
EXTERNAL_WRITE_SCENARIOS = frozenset({"exports-warehouse"})


def is_external_write_path(path):
    return not path.startswith(STUDIO_OPS) and bool(
        EXTERNAL_WRITE_HANDLER_RE.fullmatch(path) or EXTERNAL_WRITE_REF_RE.fullmatch(path)
    )


def external_write_scenario_for_path(path):
    if not is_external_write_path(path):
        return None
    directory, name = path.rsplit("/", 1)
    if "database" in name:
        return None
    if directory == CLIENT_LIB.rstrip("/") and "warehouse" in name and "export" in name:
        return "exports-warehouse"
    if EXTERNAL_WRITE_REF_RE.fullmatch(path) and name.startswith("exports.warehouse"):
        return "exports-warehouse"
    return None


SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SHORT_OR_FULL_SHA = re.compile(r"[0-9a-f]{7,40}")
NODE_MODEL_ID = "openai/gpt-6.1-terra/high"
NON_COLD_EXECUTION_ERROR = ("— (expected execution error)", "— (expected execution error)")
NON_COLD_REFUSAL = ("— (expected refusal)", "— (expected refusal)")
NON_COLD_LGD_CORRUPT = ("— (negative case)", "— (checksum refusal)")
NON_COLD_NEGATIVE_SCENARIOS = {
    "acf-empty": NON_COLD_EXECUTION_ERROR,
    "acf-null": NON_COLD_EXECUTION_ERROR,
    "excel-export-xls": NON_COLD_REFUSAL,
    "lgd-corrupt": NON_COLD_LGD_CORRUPT,
    "linreg-short": NON_COLD_EXECUTION_ERROR,
    "throw1": NON_COLD_EXECUTION_ERROR,
    "tree-parent-cycle": NON_COLD_EXECUTION_ERROR,
    "tree-parent-orphan": NON_COLD_EXECUTION_ERROR,
    "ungroup-seasonal-empty-support": NON_COLD_REFUSAL,
    "ungroup-seasonal-empty-totals": NON_COLD_REFUSAL,
    "variables-union-type-refusal": NON_COLD_REFUSAL,
}
QA_KEYS = ("CLI_BUILD", "QA_CONTOUR_A", "QA_CONTOUR_B", "LGP_UNCHANGED")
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


def load_pr_reviews():
    spec = spec_from_file_location("pr_reviews", Path(__file__).with_name("pr-reviews.py"))
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load scripts/studio-capabilities/pr-reviews.py")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PR_REVIEWS = load_pr_reviews()


def run(*args, binary=False):
    env = {**os.environ, "GH_REPO": REPO} if args[0] == "gh" else None
    result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=not binary, timeout=90)
    if args[:3] == ("gh", "pr", "checks") and result.returncode in (1, 8):
        if result.stdout.lstrip().startswith("["):
            return result.stdout
        if result.stderr.startswith("no checks reported"):
            return "[]"
    if result.returncode:
        stderr = result.stderr.decode(errors="replace") if binary else result.stderr
        raise RuntimeError(f"{' '.join(args[:3])}: {stderr.strip() or 'command failed'}")
    return result.stdout


def verify_pr_state(pr, reviewed_sha):
    status = json.loads(run(
        "gh", "pr", "view", str(pr), "--json", "state,isDraft,baseRefName,headRefOid,baseRefOid,mergeable",
    ))
    if status["state"] != "OPEN" or status["isDraft"] is not False or status["baseRefName"] != BASE:
        raise RuntimeError(f"PR #{pr} must be open, ready for review, and target {BASE}")
    if status["headRefOid"] != reviewed_sha:
        raise RuntimeError(f"HEAD_CHANGED: PR #{pr} is no longer at {reviewed_sha}")
    base = status.get("baseRefOid")
    if not isinstance(base, str) or not SHA.fullmatch(base):
        raise RuntimeError(f"PR #{pr} has no valid base SHA")
    mergeable = status.get("mergeable")
    if mergeable == "CONFLICTING":
        raise RuntimeError(f"MERGE_CONFLICT: PR #{pr} conflicts with {BASE}")
    if mergeable != "MERGEABLE":
        raise CIPending(f"CI_PENDING: mergeability of PR #{pr} is pending ({mergeable})")
    return base


def live_branch_head(branch):
    ref = json.loads(run("gh", "api", f"repos/{{owner}}/{{repo}}/git/ref/heads/{branch}"))
    head = ref["object"]["sha"]
    if not isinstance(head, str) or not SHA.fullmatch(head):
        raise RuntimeError(f"{branch} has no valid live branch SHA")
    return head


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
    failed, pending, passed, skipped = [], [], [], []
    for (workflow, event), names in PR_CHECKS.items():
        for name in names:
            matches = checks[workflow, event, name]
            alias = MATRIX_SKIP_ALIASES.get(name) if workflow == "test" and not matches else None
            if alias:
                matches = checks[workflow, event, alias]
                if matches and all(row["state"] == "SKIPPED" for row in matches):
                    skipped.extend(matches)
                    continue
            if not matches:
                pending.append(f"{name} (missing)")
            for row in matches:
                state = row["state"]
                if alias and state == "SKIPPED":
                    continue
                if state == "SUCCESS" and not alias:
                    passed.append(row)
                elif state == "SKIPPED" and workflow == "test" and name in STUDIO_SCOPED_SKIPPABLE:
                    skipped.append(row)
                elif state in PENDING:
                    pending.append(f"{name} ({state})")
                else:
                    failed.append(f"{name} ({state})")
    if failed:
        raise RuntimeError("CI_FAILED: " + ", ".join(failed))
    if pending:
        raise CIPending("CI_PENDING: " + ", ".join(pending))
    # gh pr checks follows the current PR head. Confirm every outcome on the reviewed commit.
    verified = {
        (row["name"], row["details_url"]): row["conclusion"]
        for row in commit_checks(reviewed_sha)
        if row["status"] == "completed"
    }
    if any(verified.get((row["name"], row["link"])) != "success" for row in passed):
        raise RuntimeError("CI_HEAD_MISMATCH: required checks are missing on the reviewed SHA")
    if any(verified.get((row["name"], row["link"])) != "skipped" for row in skipped):
        raise RuntimeError("CI_HEAD_MISMATCH: skipped checks do not match the reviewed SHA")
    return list({(row["name"], row["link"]): row for row in skipped}.values())


def verify_studio_scoped_skips(skipped, obligations):
    if not skipped:
        return
    changed = file_changes(obligations["merge_base"], obligations["head"])
    if not changed or any(not path.startswith(STUDIO_SCOPED_PREFIXES) for path in changed):
        raise RuntimeError("CI_FAILED: " + ", ".join(f"{row['name']} (SKIPPED)" for row in skipped))


def multica_issue(issue):
    return json.loads(run(*MULTICA, "issue", "get", issue, "--output", "json"))


def verify_owner_comment(approval_url, approval_issue, owner_id, pr_decision):
    url = urlsplit(approval_url)
    comment = re.fullmatch(rf"comment-({UUID})", url.fragment)
    issue_id = re.search(rf"/issues/({UUID})/?$", url.path)
    server_url = os.getenv("MULTICA_SERVER_URL", "").strip()
    if not server_url:
        config = run(*MULTICA, "config", "show")
        server_url = next(
            (line.strip().removeprefix("server_url:").strip()
             for line in config.splitlines() if line.strip().startswith("server_url:")), "",
        )
    server = urlsplit(server_url)
    if not comment or not issue_id or not server.hostname or url.scheme not in ("http", "https") or (
        url.scheme, url.netloc
    ) != (server.scheme, server.netloc):
        raise RuntimeError("APPROVAL_REQUIRED: provide a Multica issue comment URL")
    if approval_issue and multica_issue(approval_issue)["id"] != issue_id[1]:
        raise RuntimeError("APPROVAL_REQUIRED: the comment URL does not match --approval-issue")
    if not owner_id:
        anchor = multica_issue(OWNER_ISSUE)
        if anchor["creator_type"] != "member" or not anchor["creator_id"]:
            raise RuntimeError(f"APPROVAL_REQUIRED: cannot determine the owner from {OWNER_ISSUE}")
        owner_id = anchor["creator_id"]
    comments = json.loads(run(
        *MULTICA, "issue", "comment", "list", issue_id[1], "--thread", comment[1], "--full", "--output", "json",
    ))
    for row in comments:
        if (row["id"] == comment[1] and row["issue_id"] == issue_id[1]
                and row["author_type"] == "member" and row["author_id"] == owner_id
                and row["content"].strip()):
            if pr_decision and pr_decision not in row["content"].splitlines():
                raise RuntimeError(f"APPROVAL_REQUIRED: the owner comment must contain {pr_decision}")
            return
    raise RuntimeError("APPROVAL_REQUIRED: the linked comment is not from the trusted owner")


def file_changes(base, head):
    fields = run(
        "git", "diff", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none",
        "-z", base, head, "--", binary=True,
    ).split(b"\0")[:-1]
    changes = {}
    for record, path in zip(fields[::2], fields[1::2], strict=True):
        old_mode, new_mode, old_blob, new_blob, state = record[1:].decode("ascii").split()
        changes[os.fsdecode(path)] = old_mode, new_mode, old_blob, new_blob, state
    return changes


def registry_parts(commit):
    source = run("git", "show", f"{commit}:{REGISTRY}", binary=True)
    imports, declaration, rest = source.partition(b"export const STUDIO_OPS = Object.freeze([")
    entries, end, suffix = rest.partition(b"]);")
    if not declaration or not end:
        raise ValueError("unrecognized Studio registry")
    imports = imports.decode("utf-8")
    entries = entries.decode("utf-8")
    # Python treats these controls as whitespace, but JavaScript does not.
    if any(re.search(r"[\x1c-\x1f\x85]", block) for block in (imports, entries)):
        raise ValueError("invalid control character in Studio registry")
    bindings = {}
    for line in imports.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(
            rf"""import\s+\{{\s*({IDENTIFIER}(?:\s*,\s*{IDENTIFIER})*)(?:\s*,)?\s*\}}\s+from\s+(['"])\./([A-Za-z0-9_-]+\.mjs)\2;""",
            line,
        )
        if not match:
            raise ValueError("unrecognized Studio registry import")
        for name in [name.strip() for name in match[1].split(",")]:
            if name in bindings:
                raise ValueError("unrecognized Studio registry import")
            bindings[name] = (STUDIO_OPS + match[3], line)
    entries = [item.strip() for item in entries.rstrip().removesuffix(",").split(",")]
    if len(entries) != len(bindings) or set(entries) != bindings.keys():
        raise ValueError("unrecognized Studio registry entries")
    return bindings, entries, suffix


def registry_additions(base_parts, head_parts):
    before, old_entries, old_suffix = base_parts
    after, new_entries, new_suffix = head_parts
    if ([key for key in after if key in before] != list(before)
            or any(after[key] != before[key] for key in before)
            or [key for key in new_entries if key in before] != old_entries
            or old_suffix != new_suffix):
        return None
    additions = {key: binding for key, binding in after.items() if key not in before}
    if {path for path, _ in additions.values()} & {path for path, _ in before.values()}:
        return None
    return additions


def same_regular_mode(old_mode, new_mode):
    return old_mode == new_mode and new_mode in ("100644", "100755")


def studio_additive(paths, obligations):
    if any(not path.startswith(STUDIO_OPS) for path in paths):
        return False
    new_paths = paths - {REGISTRY}
    head = obligations["head"]
    for base in {obligations["base"], obligations["merge_base"]}:
        changes = file_changes(base, head)
        added = {path for path, (_, mode, _, _, state) in changes.items()
                 if state == "A" and mode in ("100644", "100755")}
        if not new_paths <= added:
            return False
        if REGISTRY in paths:
            old_mode, new_mode, _, _, state = changes.get(REGISTRY, ("", "", "", "", ""))
            if state != "M" or not same_regular_mode(old_mode, new_mode):
                return False
            try:
                registrations = registry_additions(registry_parts(base), registry_parts(head))
            except ValueError:
                return False
            if not registrations or not {path for path, _ in registrations.values()} <= new_paths:
                return False
    return True


def verify_approval(obligations, args):
    owner_paths = obligations["paths"].get("owner-approval-always", [])
    main_paths = set(obligations["paths"].get("main-chat-approval", []))
    if not owner_paths and (not main_paths or studio_additive(main_paths, obligations)):
        return
    category = "owner-approval-always" if owner_paths else "main-chat-approval"
    if not args.approval_url:
        raise RuntimeError(f"APPROVAL_REQUIRED: {category} requires --approval-url")
    decision = f"APPROVED; решение PR #{args.pr}" if owner_paths else None
    verify_owner_comment(args.approval_url, args.approval_issue,
                         args.owner_id or os.getenv("STUDIO_OWNER_ID"), decision)


def same_registry_additions(previous_base, previous, base, head):
    try:
        previous_parts = registry_parts(previous)
        head_parts = registry_parts(head)
        reviewed = registry_additions(registry_parts(previous_base), previous_parts)
        rebased = registry_additions(registry_parts(base), head_parts)
    except (RuntimeError, ValueError):
        return False
    return (reviewed is not None and rebased is not None
            and list(reviewed.items()) == list(rebased.items())
            and [key for key in previous_parts[1] if key in reviewed]
            == [key for key in head_parts[1] if key in rebased])


def verify_trivial_rebase(previous, head, base):
    try:
        run("git", "merge-base", "--is-ancestor", base, head)
        previous_base = run("git", "merge-base", base, previous).strip()
    except RuntimeError as error:
        raise RuntimeError("REVIEW_REQUIRED: cannot verify rebase ancestry against the current base") from error

    reviewed = file_changes(previous_base, previous)
    upstream = file_changes(previous_base, base)
    rebased = file_changes(base, head)
    for path in sorted(reviewed.keys() | rebased.keys()):
        is_doc = path == SKILL + "SKILL.md" or re.fullmatch(SKILL + r"references/studio/[^/]+\.md", path)
        if path == REGISTRY:
            deltas = [changes[path] for changes in (reviewed, rebased) if path in changes]
            if (all(state == "M" and same_regular_mode(old, new) for old, new, _, _, state in deltas)
                    and same_registry_additions(previous_base, previous, base, head)):
                continue
        elif is_doc:
            if path not in rebased:
                continue
            old_mode, new_mode, _, _, state = rebased[path]
            if path not in upstream and (same_regular_mode(old_mode, new_mode)
                                         or (state in ("A", "D") and {old_mode, new_mode} == {"000000", "100644"})):
                continue
        elif path not in upstream and reviewed.get(path) == rebased.get(path):
            continue
        raise RuntimeError(f"REVIEW_REQUIRED: non-trivial rebase delta at {path!r}")


def verify_code_review(evidence_file, reviewed_sha, previous_sha):
    if evidence_file is None:
        raise RuntimeError("REVIEW_REQUIRED: provide --review-evidence-file")
    verdict_sha = previous_sha or reviewed_sha
    lines = set(evidence_file.read_text(encoding="utf-8").split("\n"))
    for reviewer in ("CODEX_REVIEW", "CURSOR_REVIEW", "GEMINI_REVIEW"):
        for sha in (reviewed_sha, verdict_sha):
            if f"{reviewer}=FAIL:{sha}" in lines:
                raise RuntimeError(f"REVIEW_FAILED: {reviewer}=FAIL:{sha}")
    if f"CODEX_REVIEW=PASS:{verdict_sha}" not in lines:
        raise RuntimeError(f"REVIEW_REQUIRED: missing CODEX_REVIEW=PASS:{verdict_sha}")
    if f"CURSOR_REVIEW=PASS:{verdict_sha}" in lines or f"GEMINI_REVIEW=PASS:{verdict_sha}" in lines:
        return
    raise RuntimeError(
        f"REVIEW_REQUIRED: missing CURSOR_REVIEW=PASS:{verdict_sha} or GEMINI_REVIEW=PASS:{verdict_sha}"
    )


def classify_pr_qa_modes(obligations, reviewed_sha):
    pr_changed = set(file_changes(obligations["merge_base"], reviewed_sha).keys())
    if not pr_changed:
        raise RuntimeError("QA_REQUIRED: empty PR diff")
    product = [
        path for path in pr_changed
        if not (path.startswith(NON_PRODUCT_PREFIXES) or path in NON_PRODUCT_FILES or HARNESS_TEST_ONLY_RE.fullmatch(path))
    ]
    if not product:
        return frozenset()
    modes = set()
    for path in product:
        if is_external_write_path(path):
            modes.add("node")
        if path in SHARED_QA_FILES:
            modes.add("studio")
        elif path.startswith(STUDIO_ONLY_PREFIXES) or any(pattern.fullmatch(path) for pattern in STUDIO_ONLY_TEST_PATTERNS):
            modes.add("studio")
        elif path.startswith(NODE_ONLY_PREFIXES) or NODE_RUNTIME_LIB_ONLY_RE.fullmatch(path) or NODE_RUNTIME_TEST_ONLY_RE.fullmatch(path):
            modes.add("node")
        else:
            modes.add("studio")
    return frozenset(modes)


def classify_pr_requires_qa(obligations, reviewed_sha):
    return bool(classify_pr_qa_modes(obligations, reviewed_sha))


def load_json_object(path, error_code):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError) as error:
        raise RuntimeError(f"{error_code}: unreadable JSON at {path}") from error
    if not isinstance(data, dict):
        raise RuntimeError(f"{error_code}: expected JSON object at {path}")
    return data


def normalize_result_paths(raw, base_dir, label):
    if isinstance(raw, str) and raw:
        items = [raw]
    elif isinstance(raw, list) and raw and all(isinstance(item, str) and item for item in raw):
        items = raw
    else:
        raise RuntimeError(f"NODE_QA_REQUIRED: provide {label} path or non-empty path list")
    return [
        (Path(item) if Path(item).is_absolute() else (base_dir / item)).resolve()
        for item in items
    ]


def load_result_file(path):
    try:
        raw_bytes = path.read_bytes()
        data = json.loads(raw_bytes.decode("utf-8"))
    except (OSError, UnicodeError, ValueError) as error:
        raise RuntimeError(f"NODE_QA_REQUIRED: unreadable JSON at {path}") from error
    if not isinstance(data, dict):
        raise RuntimeError(f"NODE_QA_REQUIRED: expected JSON object at {path}")
    return hashlib.sha256(raw_bytes).hexdigest(), data


def is_finite_timestamp(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


def verify_external_audit_phases(report, scenario, role):
    timings = report.get("phase_timings")
    if not isinstance(timings, list):
        raise RuntimeError(f"NODE_QA_REQUIRED: {role} {scenario} report requires phase_timings")
    previous_finished = report["started"]
    audit_sequence = []
    for item in timings:
        if not isinstance(item, dict) or item.get("scenario") != scenario:
            continue
        name, started, finished = item.get("name"), item.get("started"), item.get("finished")
        if not isinstance(name, str) or not name.strip():
            raise RuntimeError(f"NODE_QA_REQUIRED: {role} {scenario} has an invalid phase name")
        if name in EXTERNAL_FAILURE_PHASES:
            raise RuntimeError(f"NODE_QA_REQUIRED: {role} {scenario} PASS includes {name}")
        if not (
            is_finite_timestamp(started) and is_finite_timestamp(finished)
            and previous_finished <= started < finished <= report["finished"]
        ):
            raise RuntimeError(f"NODE_QA_REQUIRED: {role} {scenario} has invalid timing for {name}")
        previous_finished = finished
        if name in EXTERNAL_AUDIT_PHASES or name.startswith("model-"):
            audit_sequence.append(name)

    sequence = tuple(audit_sequence)
    models = sequence[len(EXTERNAL_AUDIT_PREFIX):-len(EXTERNAL_AUDIT_SUFFIX)]
    valid_models = models == ("model",) or (
        len(models) == 2 and models[0] == "model"
        and models[1].startswith("model-")
        and models[1][len("model-"):].strip()
    )
    if (
        sequence[:len(EXTERNAL_AUDIT_PREFIX)] != EXTERNAL_AUDIT_PREFIX
        or sequence[-len(EXTERNAL_AUDIT_SUFFIX):] != EXTERNAL_AUDIT_SUFFIX
        or not valid_models
    ):
        raise RuntimeError(f"NODE_QA_REQUIRED: {role} {scenario} has an invalid external audit phase sequence")


def verify_non_cold_request(
    path, scenario, expected_role, reviewed_sha, build_sha256,
    report_count_by_dir, validated_request_files,
):
    if report_count_by_dir[path.parent] > 1:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} non-cold negative run at {path} "
            f"cannot share directory {path.parent} with another report"
        )
    request_path = path.parent / "request.json"
    req = load_json_object(request_path, "NODE_QA_REQUIRED")
    resolved_request = request_path.resolve()
    owner_report = validated_request_files.get(resolved_request)
    if owner_report is not None and owner_report != path:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} non-cold negative run at {path} "
            f"cannot share request.json with {owner_report}"
        )
    validated_request_files[resolved_request] = path
    if "cases" not in req or req["cases"] is not None or "case_root" not in req or req["case_root"] is not None:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} non-cold negative run requires "
            f"cases=null and case_root=null in {request_path}"
        )
    if req.get("command") != "start" or req.get("cold") is not True or req.get("prepare_only") is not False:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} non-cold negative run requires "
            f"command='start', cold=true, and prepare_only=false in {request_path}"
        )
    if req.get("role") != expected_role:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} request.json role mismatch at {request_path}"
        )
    req_head = req.get("head")
    valid_head = isinstance(req_head, str) and (
        req_head == "HEAD"
        or (bool(SHORT_OR_FULL_SHA.fullmatch(req_head)) and reviewed_sha.startswith(req_head))
    )
    if not valid_head:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} request.json head does not match {reviewed_sha} at {request_path}"
        )
    req_build_sha256 = req.get("build_sha256")
    if req_build_sha256 is not None and req_build_sha256 != build_sha256:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} request.json build_sha256 mismatch at {request_path}"
        )
    req_scenarios = req.get("scenarios")
    if not isinstance(req_scenarios, str) or not req_scenarios.strip():
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} request.json missing scenarios at {request_path}"
        )
    requested_scenarios = req_scenarios.split(",")
    if any(not item or item != item.strip() for item in requested_scenarios) or scenario not in requested_scenarios:
        raise RuntimeError(
            f"NODE_QA_REQUIRED: {expected_role} request.json scenarios must include {scenario} at {request_path}"
        )


def verify_node_evidence(evidence_file, reviewed_sha, pr_changed, obligations=None):
    if evidence_file is None:
        raise RuntimeError("NODE_QA_REQUIRED: provide --node-evidence-file")
    evidence = load_json_object(evidence_file, "NODE_QA_REQUIRED")
    if evidence.get("reviewed_sha") != reviewed_sha:
        raise RuntimeError(f"NODE_QA_REQUIRED: reviewed_sha does not match {reviewed_sha}")
    build_sha256 = evidence.get("cli_build_sha256")
    if not isinstance(build_sha256, str) or not SHA256_RE.fullmatch(build_sha256):
        raise RuntimeError("NODE_QA_REQUIRED: missing valid 64-char cli_build_sha256")
    base_dir = evidence_file.resolve().parent
    worker_paths = normalize_result_paths(evidence.get("worker_results"), base_dir, "worker_results")
    reviewer_paths = normalize_result_paths(evidence.get("reviewer_results"), base_dir, "reviewer_results")
    all_paths = worker_paths + reviewer_paths
    if len(set(all_paths)) != len(all_paths):
        raise RuntimeError("NODE_QA_REQUIRED: worker_results and reviewer_results must be distinct files")
    report_count_by_dir = defaultdict(int)
    for report_path in all_paths:
        report_count_by_dir[report_path.parent] += 1
    validated_request_files = {}
    required_scenarios = evidence.get("required_scenarios")
    if (
        not isinstance(required_scenarios, list)
        or not required_scenarios
        or not all(isinstance(name, str) and name.strip() for name in required_scenarios)
    ):
        raise RuntimeError("NODE_QA_REQUIRED: required_scenarios must be a non-empty list of scenario names")
    required_set = {name.strip() for name in required_scenarios}
    mapped_ext_scenarios = set()
    for path in sorted(pr_changed):
        if not is_external_write_path(path):
            continue
        mapped = external_write_scenario_for_path(path)
        if mapped is None:
            raise RuntimeError(f"NODE_QA_REQUIRED: no external-write audit contract for {path}")
        mapped_ext_scenarios.add(mapped)
    path_requires_external = bool(mapped_ext_scenarios)
    if path_requires_external and evidence.get("external_write") is False:
        raise RuntimeError("NODE_QA_REQUIRED: external_write cannot be false for external-write changes")
    explicit_cases = obligations.get("explicit_cases") if isinstance(obligations, dict) else None
    explicit_set = (
        set(explicit_cases)
        if isinstance(explicit_cases, list) and all(isinstance(name, str) for name in explicit_cases)
        else set()
    )
    if not mapped_ext_scenarios <= explicit_set:
        raise RuntimeError("NODE_QA_REQUIRED: explicit_cases must cover changed external-write scenarios")
    missing_base = explicit_set - required_set
    if missing_base:
        raise RuntimeError(
            "NODE_QA_REQUIRED: required_scenarios missing base-branch scenarios: " + ", ".join(sorted(missing_base))
        )
    raw_ext_scenarios = evidence.get("external_write_scenarios")
    if "external_write_scenarios" in evidence:
        if (
            not isinstance(raw_ext_scenarios, list)
            or not raw_ext_scenarios
            or not all(isinstance(name, str) and name.strip() for name in raw_ext_scenarios)
        ):
            raise RuntimeError("NODE_QA_REQUIRED: external_write_scenarios must be a non-empty list")
        external_scenarios = {name.strip() for name in raw_ext_scenarios}
    elif path_requires_external:
        external_scenarios = mapped_ext_scenarios
    elif evidence.get("external_write") is True:
        external_scenarios = required_set
    else:
        external_scenarios = set()
    if not external_scenarios <= required_set:
        raise RuntimeError("NODE_QA_REQUIRED: external_write_scenarios must be included in required_scenarios")
    missing_ext = mapped_ext_scenarios - external_scenarios
    if missing_ext:
        raise RuntimeError(
            "NODE_QA_REQUIRED: external_write_scenarios missing: " + ", ".join(sorted(missing_ext))
        )
    role_hashes = {}
    accounts = {}
    scenarios_by_role = {}
    for expected_role, paths in (("worker", worker_paths), ("reviewer", reviewer_paths)):
        hashes = set()
        by_scenario = defaultdict(list)
        started_by_scenario = defaultdict(set)
        role_account = None
        for path in paths:
            digest, report = load_result_file(path)
            if digest in hashes:
                raise RuntimeError(f"NODE_QA_REQUIRED: duplicate report bytes within {expected_role}")
            hashes.add(digest)
            if report.get("phase") != "complete":
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} report at {path} is not complete")
            tree = report.get("tree")
            if not isinstance(tree, str) or not SHA.fullmatch(tree):
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} report at {path} missing valid tree SHA")
            started, finished = report.get("started"), report.get("finished")
            if not (is_finite_timestamp(started) and is_finite_timestamp(finished) and started < finished):
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} report at {path} has invalid started/finished")
            if report.get("head") != reviewed_sha:
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} head does not match {reviewed_sha}")
            meta = report.get("metadata")
            if not isinstance(meta, dict) or meta.get("sourceCommit") != reviewed_sha or meta.get("sourceDirty") is not False:
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} build metadata must be clean at {reviewed_sha}")
            if report.get("build_sha256") != build_sha256:
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} build_sha256 mismatch")
            if report.get("role") != expected_role:
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} role mismatch")
            account = report.get("account")
            if not isinstance(account, str) or not account.strip():
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} account is missing")
            normalized_account = account.strip()
            if role_account is None:
                role_account = normalized_account
            elif role_account.casefold() != normalized_account.casefold():
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} reports must use one consistent account")
            runs = report.get("runs")
            if not isinstance(runs, list) or not runs or any(not isinstance(row, dict) for row in runs):
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} report has no valid runs")
            seen_in_report = set()
            for row in runs:
                scenario = row.get("scenario")
                if not isinstance(scenario, str) or not scenario.strip():
                    raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} run missing scenario name")
                scenario_name = scenario.strip()
                if scenario_name in seen_in_report:
                    raise RuntimeError(
                        f"NODE_QA_REQUIRED: duplicate scenario {scenario_name} inside single {expected_role} report {path}"
                    )
                seen_in_report.add(scenario_name)
                if started in started_by_scenario[scenario_name]:
                    raise RuntimeError(
                        f"NODE_QA_REQUIRED: duplicate started timestamp for {expected_role} scenario {scenario_name}"
                    )
                started_by_scenario[scenario_name].add(started)
                by_scenario[scenario_name].append((row, report, path))
        if not by_scenario:
            raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} has no scenarios")
        role_hashes[expected_role] = hashes
        accounts[expected_role] = role_account
        scenarios_by_role[expected_role] = by_scenario
        for scenario, attempts in by_scenario.items():
            if len(attempts) < 3:
                raise RuntimeError(
                    f"NODE_QA_REQUIRED: {expected_role} scenario {scenario} requires at least 3 attempts (got {len(attempts)})"
                )
            scenario_is_external = scenario in external_scenarios or scenario in EXTERNAL_WRITE_SCENARIOS
            passes = []
            for row, report, path in attempts:
                status = row.get("status")
                if status not in ("PASS", "FAIL"):
                    raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} scenario {scenario} has non-final status {status!r}")
                if row.get("model") != NODE_MODEL_ID:
                    raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} run must use {NODE_MODEL_ID}")
                if status == "FAIL":
                    failure_class = row.get("failure_class")
                    if not isinstance(failure_class, str) or not failure_class.strip():
                        raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} scenario {scenario} FAIL missing failure_class")
                    if failure_class not in ALLOWED_TRANSIENT_FAILURE_CLASSES:
                        raise RuntimeError(
                            f"NODE_QA_FAILED: non-transient or data defect ({failure_class}) in {expected_role} run"
                        )
                    continue
                if row.get("failure_class"):
                    raise RuntimeError(f"NODE_QA_FAILED: PASS row cannot carry failure_class in {expected_role} run")
                if row.get("save") != "PASS":
                    raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} PASS run requires save=PASS")
                expected_non_cold = (
                    NON_COLD_NEGATIVE_SCENARIOS.get(scenario)
                    if not scenario_is_external and scenario in explicit_set
                    else None
                )
                if expected_non_cold is not None:
                    expected_cold, expected_csv = expected_non_cold
                    if (
                        row.get("cold") != expected_cold
                        or row.get("csv") != expected_csv
                        or row.get("cleanup") != "main PASS"
                    ):
                        raise RuntimeError(
                            f"NODE_QA_REQUIRED: {expected_role} non-cold negative PASS run for {scenario} "
                            f"requires cold={expected_cold!r}, csv={expected_csv!r}, and cleanup='main PASS'"
                        )
                    verify_non_cold_request(
                        path,
                        scenario,
                        expected_role,
                        reviewed_sha,
                        build_sha256,
                        report_count_by_dir,
                        validated_request_files,
                    )
                elif row.get("cold") != "PASS" or row.get("cleanup") != "both PASS":
                    raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} PASS run requires cold PASS and both PASS cleanup")
                if scenario_is_external:
                    cold_exports = row.get("cold_exports_executed")
                    if (
                        row.get("external_write_audit") != "PASS"
                        or type(cold_exports) is not int
                        or cold_exports != 0
                        or row.get("external_audit_source") != "automated"
                    ):
                        raise RuntimeError(
                            f"NODE_QA_REQUIRED: {expected_role} export PASS run requires external_write_audit=PASS, cold_exports_executed=0, and external_audit_source=automated"
                        )
                    verify_external_audit_phases(report, scenario, expected_role)
                passes.append(row)
            if scenario_is_external and len(passes) != len(attempts):
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} scenario {scenario} external write node requires 3/3 PASS")
            if len(passes) * 3 < len(attempts) * 2:
                raise RuntimeError(f"NODE_QA_REQUIRED: {expected_role} scenario {scenario} requires at least 2/3 PASS")
    if role_hashes["worker"] & role_hashes["reviewer"]:
        raise RuntimeError("NODE_QA_REQUIRED: reviewer report bytes match worker report bytes")
    if accounts["worker"].casefold() == accounts["reviewer"].casefold():
        raise RuntimeError("NODE_QA_REQUIRED: worker and reviewer must use distinct Studio accounts")
    if set(scenarios_by_role["worker"]) != set(scenarios_by_role["reviewer"]):
        raise RuntimeError("NODE_QA_REQUIRED: worker and reviewer scenario sets must match")
    if not required_set <= set(scenarios_by_role["worker"]):
        raise RuntimeError("NODE_QA_REQUIRED: required_scenarios are missing from reports")


def verify_qa_evidence(evidence_file, reviewed_sha):
    if evidence_file is None:
        raise RuntimeError("QA_REQUIRED: provide --qa-evidence-file")
    raw_lines = evidence_file.read_text(encoding="utf-8").split("\n")
    for key in QA_KEYS:
        fail_prefix = f"{key}=FAIL:{reviewed_sha}"
        for line in raw_lines:
            if line == fail_prefix or line.startswith(fail_prefix + ":"):
                raise RuntimeError(f"QA_FAILED: {line}")
    for key in QA_KEYS:
        na_prefix = f"{key}=NA:{reviewed_sha}"
        for line in raw_lines:
            if line == na_prefix or line.startswith(na_prefix + ":"):
                raise RuntimeError(f"QA_REQUIRED: {line} is not allowed")
    lines = set(raw_lines)
    missing = [f"{key}=PASS:{reviewed_sha}" for key in QA_KEYS if f"{key}=PASS:{reviewed_sha}" not in lines]
    if missing:
        raise RuntimeError("QA_REQUIRED: missing " + ", ".join(missing))


def verify_pr_reviews(pr, reviewed_sha, allow_bot_review_skip=False):
    try:
        PR_REVIEWS.verify_pr_reviews(
            pr,
            reviewed_sha,
            allow_bot_review_skip=allow_bot_review_skip,
            runner=run,
        )
    except PR_REVIEWS.ReviewPending as error:
        raise CIPending(str(error)) from error


def check_pr(args):
    if args.pr < 1 or not SHA.fullmatch(args.reviewed_sha):
        raise RuntimeError("Provide a positive PR number and a 40-character lowercase reviewed SHA")
    previous_sha = args.allow_trivial_rebase_from
    if previous_sha is not None and not SHA.fullmatch(previous_sha):
        raise RuntimeError("REVIEW_REQUIRED: provide a 40-character lowercase SHA for --allow-trivial-rebase-from")
    pr_base_sha = verify_pr_state(args.pr, args.reviewed_sha)
    target_base = live_branch_head(BASE)
    if args.require_code_review or previous_sha or args.review_evidence_file is not None:
        verify_code_review(args.review_evidence_file, args.reviewed_sha, previous_sha)
    skipped_checks = verify_pr_checks(args.pr, args.reviewed_sha)
    run(
        "git", "fetch", "--no-tags", "origin",
        f"refs/heads/{BASE}:refs/remotes/origin/{BASE}", f"refs/pull/{args.pr}/head",
    )
    obligations = json.loads(run(
        "python3", "scripts/node-acceptance/required-checks.py", "list",
        "--base", f"origin/{BASE}", "--head", args.reviewed_sha, "--json",
    ))
    if obligations["head"] != args.reviewed_sha or obligations["base"] != target_base:
        raise RuntimeError("BASE_CHANGED: acceptance obligations were calculated on different refs")
    try:
        run("git", "merge-base", "--is-ancestor", pr_base_sha, target_base)
    except RuntimeError as error:
        raise RuntimeError("BASE_CHANGED: the PR base is not an ancestor of the live branch") from error
    if obligations.get("paths", {}).get("head-retest"):
        raise RuntimeError("REBASE_REQUIRED: the PR and live base changed overlapping paths")
    verify_studio_scoped_skips(skipped_checks, obligations)
    if previous_sha:
        verify_trivial_rebase(previous_sha, args.reviewed_sha, obligations["merge_base"])
    verify_approval(obligations, args)
    verify_pr_reviews(args.pr, args.reviewed_sha, allow_bot_review_skip=args.allow_bot_review_skip)
    qa_modes = classify_pr_qa_modes(obligations, args.reviewed_sha)
    pr_changed = set(file_changes(obligations["merge_base"], args.reviewed_sha).keys())
    if "studio" in qa_modes or args.qa_evidence_file is not None:
        verify_qa_evidence(args.qa_evidence_file, args.reviewed_sha)
    if "node" in qa_modes or args.node_evidence_file is not None:
        verify_node_evidence(args.node_evidence_file, args.reviewed_sha, pr_changed, obligations=obligations)
    if verify_pr_state(args.pr, args.reviewed_sha) != pr_base_sha:
        raise RuntimeError("BASE_CHANGED: the PR base changed during checks")
    if live_branch_head(BASE) != target_base:
        raise RuntimeError(f"BASE_CHANGED: {BASE} changed during checks")
    if args.merge:
        run("gh", "pr", "merge", str(args.pr), "--merge", "--match-head-commit", args.reviewed_sha)
        merged = json.loads(run(
            "gh", "pr", "view", str(args.pr), "--json", "state,baseRefName,headRefOid,mergeCommit",
        ))
        merge_sha = (merged["mergeCommit"] or {}).get("oid", "")
        if (merged["state"] != "MERGED" or merged["baseRefName"] != BASE
                or merged["headRefOid"] != args.reviewed_sha
                or not isinstance(merge_sha, str) or not SHA.fullmatch(merge_sha)):
            raise RuntimeError(f"MERGE_UNCONFIRMED: check the resulting state of PR #{args.pr}")
        commit = json.loads(run("gh", "api", f"repos/{{owner}}/{{repo}}/commits/{merge_sha}"))
        parents = [parent["sha"] for parent in commit["parents"]]
        if parents != [target_base, args.reviewed_sha]:
            raise RuntimeError(
                f"MERGE_RACE: commit {merge_sha} has parents {parents}, "
                f"expected {[target_base, args.reviewed_sha]}"
            )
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
    pr.add_argument("--approval-issue", help="optional Multica issue key/ID to match against the approval URL")
    pr.add_argument("--owner-id", help=f"trusted member ID (default: STUDIO_OWNER_ID or creator of {OWNER_ISSUE})")
    pr.add_argument("--require-code-review", action="store_true", help="require both reviewers to pass the reviewed SHA")
    pr.add_argument("--review-evidence-file", type=Path, help="UTF-8 file with exact review verdict lines")
    pr.add_argument("--qa-evidence-file", type=Path, default=None, help="UTF-8 file with exact live QA verdict lines")
    pr.add_argument("--node-evidence-file", type=Path, default=None, help="UTF-8 JSON file with worker/reviewer node acceptance results")
    pr.add_argument("--allow-trivial-rebase-from", metavar="SHA", help="reuse both PASS verdicts for a verified rebase delta")
    pr.add_argument("--allow-bot-review-skip", action="store_true",
                    help="skip GitHub Codex bot review check (open review threads still block)")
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
