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
import posixpath
import re
import subprocess
import sys
from urllib.parse import quote, unquote, urlsplit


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
CORE_RESERVED = STUDIO_OPS + "core-reserved-identities.json"
DOMAIN_REGISTRY_EXPORTS = {
    STUDIO_OPS + "registry-storage.mjs": "STORAGE_STUDIO_OPS",
    STUDIO_OPS + "registry-packages-modules.mjs": "PACKAGES_MODULES_STUDIO_OPS",
    STUDIO_OPS + "registry-scenario.mjs": "SCENARIO_STUDIO_OPS",
    STUDIO_OPS + "registry-preview.mjs": "PREVIEW_STUDIO_OPS",
    STUDIO_OPS + "registry-visualizers-table-cube.mjs": "VISUALIZERS_TABLE_CUBE_STUDIO_OPS",
    STUDIO_OPS + "registry-visualizers-charts-ml.mjs": "VISUALIZERS_CHARTS_ML_STUDIO_OPS",
    STUDIO_OPS + "registry-variables.mjs": "VARIABLES_STUDIO_OPS",
    STUDIO_OPS + "registry-connections-db.mjs": "CONNECTIONS_DB_STUDIO_OPS",
    STUDIO_OPS + "registry-connections-services.mjs": "CONNECTIONS_SERVICES_STUDIO_OPS",
    STUDIO_OPS + "registry-scheduler.mjs": "SCHEDULER_STUDIO_OPS",
    STUDIO_OPS + "registry-collaboration.mjs": "COLLABORATION_STUDIO_OPS",
    STUDIO_OPS + "registry-admin-workspace.mjs": "ADMIN_WORKSPACE_STUDIO_OPS",
}
DOMAIN_MANIFEST_PATHS = {
    path.removesuffix(".mjs") + ".manifest.json": path
    for path in DOMAIN_REGISTRY_EXPORTS
}
REGISTRY_TO_MANIFEST = {reg: man for man, reg in DOMAIN_MANIFEST_PATHS.items()}
DOMAIN_REG_FILES = frozenset(DOMAIN_REGISTRY_EXPORTS) | frozenset(DOMAIN_MANIFEST_PATHS)
CLOSURE_HARD_BARRIERS = frozenset({REGISTRY, CLIENT_LIB + "bridge.mjs", CLIENT_LIB + "executor.mjs"})
CLOSURE_TRAVERSAL_BARRIERS = CLOSURE_HARD_BARRIERS | DOMAIN_REG_FILES
CLOSURE_ONE_HOP_BARRIERS = frozenset({CLIENT_LIB + "bridge.mjs", CLIENT_LIB + "executor.mjs"})
NON_TOOL_DOCK_IDENTIFIERS = frozenset({"dock_bottom", "dock_saved_package_state"})
MANIFEST_KEYS = frozenset({"module", "symbol", "tool", "action_key"})
JS_MEMBER_OPS_TOKS = frozenset({("PUNCT", "."), ("PUNCT", "?.")})
JS_CERTAIN_REGEX_PUNCT = frozenset("([{,;:=!?&|^~+-*%<>/") | frozenset({"...", "=>", "??"})
JS_CERTAIN_REGEX_KEYWORDS = frozenset({
    "return", "typeof", "case", "in", "throw", "new", "void",
    "delete", "yield", "await", "else", "do", "instanceof", "export", "default",
    "break", "continue", "debugger", "extends",
})
JS_CERTAIN_DIV_KEYWORDS = frozenset({"this", "super", "true", "false", "null"})
JS_MAX_SCANNER_FORKS = 4096
WHATWG_URL_STRIP = "".join(chr(c) for c in range(0x21))
MARKDOWN_LINK = re.compile(r'\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)')
EXTERNAL_SCHEME = re.compile(r"^(?:https?:|viking:|mailto:|#)", re.I)
DOCK_TOKEN = re.compile(r"(?:loginom_)?(dock_[a-z0-9_]+)(\*(?!\*))?")
SKILL = "packages/product/skills/loginom-automation/"
IDENTIFIER = r"[A-Za-z_$][\w$]*"
ACTIONS_APP_ID = 15368
SECRET_SCAN = "Secret scan"
PENDING = {"QUEUED", "IN_PROGRESS", "PENDING", "REQUESTED", "WAITING"}
TEST_WORKFLOW_NAMES = frozenset({"test", "loginom-checks"})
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
PRE_SESSION_FAILURE_CLASSES = frozenset({"BROWSER_START_FAILED", "LOAD_SPACING_BUDGET"})
PRE_SESSION_PHASES = frozenset({
    "build", "dependencies", "generate", "fixture-oracle", "fs-expected", "server-inputs",
})
MAIN_CONFIRMED_CLEANUP = frozenset({"main PASS", "main PASS (reopened binding)", "both PASS"})
ZERO_QA_METRICS = frozenset({
    "save", "save_as", "saveas", "save_count", "save_as_count",
    "wizard", "wizard_count", "defect_data_loss",
})
FALSE_QA_METRICS = frozenset({"package_saved"})
TRUE_QA_METRICS = frozenset({"package_closed", "logged_out"})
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
        workflow = row["workflow"]
        if workflow in TEST_WORKFLOW_NAMES:
            workflow = "test"
        checks[workflow, row["event"], row["name"]].append(row)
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


def registry_parts(commit, path=REGISTRY):
    expected_export = DOMAIN_REGISTRY_EXPORTS.get(path, "STUDIO_OPS")
    source = run("git", "show", f"{commit}:{path}", binary=True)
    decl_bytes = f"export const {expected_export} = Object.freeze([".encode("ascii")
    imports, declaration, rest = source.partition(decl_bytes)
    entries, end, suffix = rest.partition(b"]);")
    if not declaration or not end:
        raise ValueError("unrecognized Studio registry")
    if path == REGISTRY and b"..." in entries:
        raise ValueError("Studio root registry aggregator is not additive")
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
    entries = [item.strip() for item in entries.rstrip().removesuffix(",").split(",") if item.strip()]
    if len(entries) != len(bindings) or set(entries) != bindings.keys():
        raise ValueError("unrecognized Studio registry entries")
    return bindings, entries, suffix


def parse_aggregator_spreads(source):
    text = source.decode("utf-8")
    imports, declaration, rest = text.partition("export const STUDIO_OPS = Object.freeze([")
    entries, end, _ = rest.partition("]);")
    if not declaration or not end:
        raise ValueError("unrecognized Studio root aggregator")
    imported = {}
    for line in imports.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(
            rf"""import\s+\{{\s*({IDENTIFIER})\s*\}}\s+from\s+(['"])\./([A-Za-z0-9_-]+\.mjs)\2;""",
            line,
        )
        if not match:
            raise ValueError("unrecognized Studio root aggregator import")
        sym, mod_path = match[1], STUDIO_OPS + match[3]
        if sym in imported:
            raise ValueError("duplicate Studio root aggregator import")
        imported[sym] = mod_path
    spreads = []
    for raw in entries.rstrip().removesuffix(",").split(","):
        item = raw.strip()
        if not item:
            continue
        if not item.startswith("..."):
            raise ValueError("Studio root aggregator must spread domain arrays")
        spreads.append(item[3:].strip())
    return imported, spreads


def parse_manifest_bytes(raw):
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, list):
        raise ValueError("Studio domain manifest must be a JSON array")
    entries = []
    seen_symbols = set()
    seen_tools = set()
    seen_keys = set()
    for item in data:
        if not isinstance(item, dict) or set(item.keys()) != MANIFEST_KEYS:
            raise ValueError("invalid Studio domain manifest entry keys")
        if any(not isinstance(item[k], str) or not item[k] for k in MANIFEST_KEYS):
            raise ValueError("invalid Studio domain manifest entry values")
        if not re.fullmatch(r"\./[A-Za-z0-9_-]+\.mjs", item["module"]):
            raise ValueError("invalid Studio domain manifest module path")
        if not re.fullmatch(IDENTIFIER, item["symbol"]):
            raise ValueError("invalid Studio domain manifest symbol")
        if not item["tool"].startswith("dock_"):
            raise ValueError("Studio tool name must start with dock_")
        if item["symbol"] in seen_symbols or item["tool"] in seen_tools or item["action_key"] in seen_keys:
            raise ValueError("duplicate identity in Studio domain manifest")
        seen_symbols.add(item["symbol"])
        seen_tools.add(item["tool"])
        seen_keys.add(item["action_key"])
        entries.append(item)
    return entries


def manifest_entries(commit, path):
    return parse_manifest_bytes(run("git", "show", f"{commit}:{path}", binary=True))


def manifest_additions(base_entries, head_entries):
    before = {entry["symbol"]: entry for entry in base_entries}
    after = {entry["symbol"]: entry for entry in head_entries}
    if [e["symbol"] for e in head_entries if e["symbol"] in before] != [e["symbol"] for e in base_entries]:
        return None
    if any(after[sym] != entry for sym, entry in before.items()):
        return None
    return [entry for entry in head_entries if entry["symbol"] not in before]


def same_manifest_additions(previous_base, previous, base, head, path):
    try:
        reviewed = manifest_additions(manifest_entries(previous_base, path), manifest_entries(previous, path))
        rebased = manifest_additions(manifest_entries(base, path), manifest_entries(head, path))
    except (RuntimeError, ValueError):
        return False
    return reviewed is not None and rebased is not None and reviewed == rebased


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
    if REGISTRY in paths or CORE_RESERVED in paths:
        return False
    reg_paths = paths & set(DOMAIN_REGISTRY_EXPORTS)
    manifest_paths = paths & set(DOMAIN_MANIFEST_PATHS)
    new_paths = paths - reg_paths - manifest_paths
    for mpath in manifest_paths:
        if DOMAIN_MANIFEST_PATHS[mpath] not in reg_paths:
            return False
    head = obligations["head"]
    for base in {obligations["base"], obligations["merge_base"]}:
        changes = file_changes(base, head)
        added = {path for path, (_, mode, _, _, state) in changes.items()
                 if state == "A" and mode in ("100644", "100755")}
        if not new_paths <= added:
            return False
        base_tree = set(run("git", "ls-tree", "--name-only", base, STUDIO_OPS).splitlines())
        registered_pairs = set()
        for rpath in sorted(reg_paths):
            old_mode, new_mode, _, _, state = changes.get(rpath, ("", "", "", "", ""))
            if state != "M" or not same_regular_mode(old_mode, new_mode):
                return False
            try:
                registrations = registry_additions(registry_parts(base, rpath), registry_parts(head, rpath))
            except ValueError:
                return False
            if not registrations or not {path for path, _ in registrations.values()} <= new_paths:
                return False
            registered_pairs.update((path, sym) for sym, (path, _) in registrations.items())
            paired_manifest = REGISTRY_TO_MANIFEST[rpath]
            if paired_manifest in base_tree and paired_manifest not in manifest_paths:
                return False
        manifest_pairs = set()
        for mpath in sorted(manifest_paths):
            old_mode, new_mode, _, _, state = changes.get(mpath, ("", "", "", "", ""))
            if state != "M" or not same_regular_mode(old_mode, new_mode):
                return False
            try:
                m_adds = manifest_additions(manifest_entries(base, mpath), manifest_entries(head, mpath))
            except (RuntimeError, ValueError):
                return False
            if not m_adds:
                return False
            manifest_pairs.update((STUDIO_OPS + entry["module"][2:], entry["symbol"]) for entry in m_adds)
        if manifest_paths and manifest_pairs != registered_pairs:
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


def same_registry_additions(previous_base, previous, base, head, path=REGISTRY):
    try:
        previous_parts = registry_parts(previous, path)
        head_parts = registry_parts(head, path)
        reviewed = registry_additions(registry_parts(previous_base, path), previous_parts)
        rebased = registry_additions(registry_parts(base, path), head_parts)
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
        is_doc = path == SKILL + "SKILL.md" or re.fullmatch(SKILL + r"references/studio/(?!index-)[^/]+\.md", path)
        if path in (REGISTRY, CORE_RESERVED):
            raise RuntimeError(f"REVIEW_REQUIRED: non-trivial rebase delta at {path!r}")
        if path in DOMAIN_REGISTRY_EXPORTS:
            deltas = [changes[path] for changes in (reviewed, rebased) if path in changes]
            if (all(state == "M" and same_regular_mode(old, new) for old, new, _, _, state in deltas)
                    and same_registry_additions(previous_base, previous, base, head, path)):
                continue
        elif path in DOMAIN_MANIFEST_PATHS:
            deltas = [changes[path] for changes in (reviewed, rebased) if path in changes]
            if (all(state == "M" and same_regular_mode(old, new) for old, new, _, _, state in deltas)
                    and same_manifest_additions(previous_base, previous, base, head, path)):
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


def _merged_paths(target_base, prefix, pr_changes):
    paths = set(run("git", "ls-tree", "-r", "--name-only", target_base, prefix).splitlines())
    for path, (_, _, _, _, state) in pr_changes.items():
        if not path.startswith(prefix):
            continue
        if state == "D":
            paths.discard(path)
        elif state in ("A", "M", "R", "C"):
            paths.add(path)
    return paths


def _merged_blob(path, target_base, head, pr_changes, upstream_changes):
    if pr_changes.get(path, ("", "", "", "", ""))[4] == "D":
        return None
    if upstream_changes.get(path, ("", "", "", "", ""))[4] == "D":
        return None
    commit = head if path in pr_changes else target_base
    return run("git", "show", f"{commit}:{path}", binary=True)


def _registry_parts_from_bytes(source, path):
    expected_export = DOMAIN_REGISTRY_EXPORTS.get(path, "STUDIO_OPS")
    decl_bytes = f"export const {expected_export} = Object.freeze([".encode("ascii")
    imports, declaration, rest = source.partition(decl_bytes)
    entries, end, suffix = rest.partition(b"]);")
    if not declaration or not end:
        raise ValueError(f"unrecognized Studio registry {path}")
    imports = imports.decode("utf-8")
    entries = entries.decode("utf-8")
    if any(re.search(r"[\x1c-\x1f\x85]", block) for block in (imports, entries)):
        raise ValueError(f"invalid control character in {path}")
    bindings = {}
    for line in imports.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(
            rf"""import\s+\{{\s*({IDENTIFIER}(?:\s*,\s*{IDENTIFIER})*)(?:\s*,)?\s*\}}\s+from\s+(['"])\./([A-Za-z0-9_-]+\.mjs)\2;""",
            line,
        )
        if not match:
            raise ValueError(f"unrecognized Studio registry import in {path}")
        for name in [name.strip() for name in match[1].split(",")]:
            if name in bindings:
                raise ValueError(f"duplicate binding {name} in {path}")
            bindings[name] = "./" + match[3]
    entry_names = [item.strip() for item in entries.rstrip().removesuffix(",").split(",") if item.strip()]
    if len(entry_names) != len(bindings) or set(entry_names) != bindings.keys():
        raise ValueError(f"unrecognized Studio registry entries in {path}")
    return bindings, entry_names, suffix


def _load_core_reserved(raw):
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict) or set(data.keys()) != {"tools", "action_key_prefixes", "action_keys"}:
        raise ValueError("invalid core-reserved-identities.json schema")
    return {k: set(data[k]) for k in ("tools", "action_key_prefixes", "action_keys")}


def verify_merged_registry_structure(target_base, head, pr_changes, upstream_changes):
    trigger = {REGISTRY, CORE_RESERVED} | DOMAIN_REG_FILES
    if not (set(pr_changes.keys()) & trigger):
        return None
    ops_paths = _merged_paths(target_base, STUDIO_OPS, pr_changes)
    present_domain = ops_paths & DOMAIN_REG_FILES
    if not present_domain:
        raw = _merged_blob(REGISTRY, target_base, head, pr_changes, upstream_changes)
        if raw is None:
            raise RuntimeError("REGISTRY_CONFLICT: monolithic registry.mjs is missing")
        try:
            _registry_parts_from_bytes(raw, REGISTRY)
        except ValueError as error:
            raise RuntimeError(f"REGISTRY_CONFLICT: {error}") from error
        return set()

    expected_all = set(DOMAIN_REG_FILES) | {REGISTRY, CORE_RESERVED}
    missing = sorted(p for p in expected_all if p not in ops_paths)
    if missing:
        raise RuntimeError(f"REGISTRY_CONFLICT: missing domain registry files: {', '.join(missing)}")

    agg_raw = _merged_blob(REGISTRY, target_base, head, pr_changes, upstream_changes)
    core_raw = _merged_blob(CORE_RESERVED, target_base, head, pr_changes, upstream_changes)
    if agg_raw is None or core_raw is None:
        raise RuntimeError("REGISTRY_CONFLICT: missing root aggregator or core-reserved-identities.json")
    try:
        imported, spreads = parse_aggregator_spreads(agg_raw)
        core = _load_core_reserved(core_raw)
    except (ValueError, UnicodeDecodeError) as error:
        raise RuntimeError(f"REGISTRY_CONFLICT: {error}") from error

    expected_map = {exp: path for path, exp in DOMAIN_REGISTRY_EXPORTS.items()}
    if imported != expected_map or set(spreads) != set(expected_map) or len(spreads) != len(expected_map):
        raise RuntimeError("REGISTRY_CONFLICT: root registry.mjs does not import and spread all 12 domain exports")

    module_owner = {}
    seen_symbols = {}
    seen_tools = {}
    seen_keys = {}
    all_tools = set()
    for mpath, rpath in sorted(DOMAIN_MANIFEST_PATHS.items()):
        mraw = _merged_blob(mpath, target_base, head, pr_changes, upstream_changes)
        rraw = _merged_blob(rpath, target_base, head, pr_changes, upstream_changes)
        if mraw is None or rraw is None:
            raise RuntimeError(f"REGISTRY_CONFLICT: missing {mpath} or {rpath}")
        try:
            entries = parse_manifest_bytes(mraw)
            bindings, _, _ = _registry_parts_from_bytes(rraw, rpath)
        except (ValueError, UnicodeDecodeError) as error:
            raise RuntimeError(f"REGISTRY_CONFLICT: {error}") from error
        reg_pairs = {(mod, sym) for sym, mod in bindings.items()}
        man_pairs = {(e["module"], e["symbol"]) for e in entries}
        if man_pairs != reg_pairs:
            raise RuntimeError(f"REGISTRY_CONFLICT: manifest/registry mismatch in {mpath}")
        for entry in entries:
            mod, sym, tool, key = entry["module"], entry["symbol"], entry["tool"], entry["action_key"]
            if mod in module_owner and module_owner[mod] != rpath:
                raise RuntimeError(f"REGISTRY_CONFLICT: module {mod} registered in both {module_owner[mod]} and {rpath}")
            module_owner[mod] = rpath
            if sym in seen_symbols:
                raise RuntimeError(f"REGISTRY_CONFLICT: duplicate symbol {sym} in {seen_symbols[sym]} and {rpath}")
            seen_symbols[sym] = rpath
            if tool in seen_tools:
                raise RuntimeError(f"REGISTRY_CONFLICT: duplicate tool {tool} in {seen_tools[tool]} and {rpath}")
            seen_tools[tool] = rpath
            if key in seen_keys:
                raise RuntimeError(f"REGISTRY_CONFLICT: duplicate action_key {key} in {seen_keys[key]} and {rpath}")
            seen_keys[key] = rpath
            if tool in core["tools"]:
                raise RuntimeError(f"REGISTRY_CONFLICT: tool {tool} collides with core-reserved-identities.json")
            if key in core["action_keys"] or any(key.startswith(pfx) for pfx in core["action_key_prefixes"]):
                raise RuntimeError(f"REGISTRY_CONFLICT: action_key {key} collides with core-reserved-identities.json")
            all_tools.add(tool)
    return all_tools


def _decode_js_escape(text, n, pos):
    nxt = text[pos]
    if nxt == "\r":
        return (pos + 2 if pos + 1 < n and text[pos + 1] == "\n" else pos + 1), ""
    if nxt in ("\n", "\u2028", "\u2029"):
        return pos + 1, ""
    if nxt == "x" and pos + 3 <= n and re.fullmatch(r"[0-9a-fA-F]{2}", text[pos + 1:pos + 3]):
        return pos + 3, chr(int(text[pos + 1:pos + 3], 16))
    if nxt == "u" and pos + 1 < n and text[pos + 1] == "{":
        close = text.find("}", pos + 2)
        hex_val = text[pos + 2:close] if close > pos + 2 else ""
        if hex_val and re.fullmatch(r"[0-9a-fA-F]+", hex_val):
            codepoint = int(hex_val, 16)
            if codepoint <= 0x10FFFF:
                return close + 1, chr(codepoint)
            return close + 1, ""
    if nxt == "u" and pos + 5 <= n and re.fullmatch(r"[0-9a-fA-F]{4}", text[pos + 1:pos + 5]):
        return pos + 5, chr(int(text[pos + 1:pos + 5], 16))
    if nxt == "0" and not (pos + 1 < n and "0" <= text[pos + 1] <= "9"):
        return pos + 1, "\0"
    return pos + 1, {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v"}.get(nxt, nxt)


def _match_js_regex(text, n, start):
    j = start + 1
    in_class = False
    while j < n:
        c = text[j]
        if c == "\\":
            if j + 1 >= n or text[j + 1] in ("\n", "\r", "\u2028", "\u2029"):
                return None
            j += 2
            continue
        if c in ("\n", "\r", "\u2028", "\u2029"):
            return None
        if c == "[":
            in_class = True
        elif c == "]":
            in_class = False
        elif c == "/" and not in_class:
            end = j + 1
            while end < n and text[end].isalpha():
                end += 1
            return end
        j += 1
    return None


def _extract_imports_from_tokens(tokens):
    n = len(tokens)
    imports = []

    def add(spec):
        if spec.startswith(("./", "../")):
            imports.append(spec)

    for i, (kind, value) in enumerate(tokens):
        if kind != "IDENT":
            continue
        prev = tokens[i - 1] if i > 0 else None
        if prev in JS_MEMBER_OPS_TOKS or prev == ("PUNCT", "#"):
            continue
        if value == "import" and i + 1 < n:
            nxt_kind, nxt_val = tokens[i + 1]
            if (nxt_kind, nxt_val) in JS_MEMBER_OPS_TOKS:
                continue
            if (nxt_kind, nxt_val) == ("PUNCT", "("):
                arg_tokens = []
                depth = 0
                k = i + 2
                while k < n:
                    tk = tokens[k]
                    if tk in (("PUNCT", "("), ("PUNCT", "["), ("PUNCT", "{")) or tk[0] == "TEMPLATE_HEAD":
                        depth += 1
                    elif tk in (("PUNCT", ")"), ("PUNCT", "]"), ("PUNCT", "}")) or tk[0] == "TEMPLATE_TAIL":
                        if depth == 0 and tk == ("PUNCT", ")"):
                            break
                        depth = max(0, depth - 1)
                    elif depth == 0 and tk == ("PUNCT", ","):
                        break
                    arg_tokens.append(tk)
                    k += 1
                while len(arg_tokens) >= 2 and arg_tokens[0] == ("PUNCT", "(") and arg_tokens[-1] == ("PUNCT", ")"):
                    d = 0
                    wraps_all = True
                    last_comma = -1
                    for idx, tk in enumerate(arg_tokens):
                        if tk in (("PUNCT", "("), ("PUNCT", "["), ("PUNCT", "{")) or tk[0] == "TEMPLATE_HEAD":
                            d += 1
                        elif tk in (("PUNCT", ")"), ("PUNCT", "]"), ("PUNCT", "}")) or tk[0] == "TEMPLATE_TAIL":
                            d -= 1
                            if d == 0 and idx < len(arg_tokens) - 1:
                                wraps_all = False
                                break
                        elif d == 1 and tk == ("PUNCT", ","):
                            last_comma = idx
                    if not wraps_all or d != 0:
                        break
                    arg_tokens = arg_tokens[last_comma + 1:-1] if last_comma >= 0 else arg_tokens[1:-1]
                tpl_skip = 0
                for tk_kind, tk_val in arg_tokens:
                    if tk_kind == "TEMPLATE_HEAD":
                        if tpl_skip == 0 and tk_val.startswith(("./", "../")) and ("?" in tk_val or "#" in tk_val):
                            add(tk_val)
                        tpl_skip += 1
                    elif tk_kind == "TEMPLATE_TAIL":
                        tpl_skip = max(0, tpl_skip - 1)
                    elif tpl_skip == 0 and tk_kind == "STRING":
                        add(tk_val)
                continue
            if nxt_kind == "STRING":
                add(nxt_val)
                continue
            j = i + 1
            clause_depth = 0
            while j < n and tokens[j] not in (("PUNCT", ";"), ("PUNCT", "="), ("PUNCT", "("), ("PUNCT", ")")):
                if tokens[j] == ("PUNCT", "{"):
                    clause_depth += 1
                elif tokens[j] == ("PUNCT", "}"):
                    clause_depth = max(0, clause_depth - 1)
                elif (
                    clause_depth == 0
                    and tokens[j] == ("IDENT", "from")
                    and j + 1 < n
                    and tokens[j + 1][0] == "STRING"
                ):
                    add(tokens[j + 1][1])
                    break
                j += 1
        elif value == "export" and i + 1 < n:
            nxt = tokens[i + 1]
            if nxt == ("PUNCT", "*"):
                j = i + 2
                if j + 1 < n and tokens[j] == ("IDENT", "as") and tokens[j + 1][0] in ("IDENT", "STRING"):
                    j += 2
                if j + 1 < n and tokens[j] == ("IDENT", "from") and tokens[j + 1][0] == "STRING":
                    add(tokens[j + 1][1])
            elif nxt == ("PUNCT", "{"):
                j = i + 2
                while j < n and tokens[j] not in (("PUNCT", "}"), ("PUNCT", ";"), ("PUNCT", "=")):
                    j += 1
                if j + 2 < n and tokens[j] == ("PUNCT", "}") and tokens[j + 1] == ("IDENT", "from") and tokens[j + 2][0] == "STRING":
                    add(tokens[j + 2][1])
    return imports


# Grammatically ambiguous `/` explores both regex and division fail-closed,
# memoized on (i, brace_depth, tpl_braces) so pure Python needs no full JS parser.
def _direct_client_imports(source_bytes):
    text = source_bytes.decode("utf-8", errors="ignore")
    n = len(text)
    seen_imports = []
    seen_set = set()
    visited = set()
    forks = 0

    def record(specs):
        for spec in specs:
            if spec not in seen_set:
                seen_set.add(spec)
                seen_imports.append(spec)

    def read_template_chunk(pos, brace_depth, tpl_braces):
        buf = []
        while pos < n:
            ch = text[pos]
            if ch == "\\" and pos + 1 < n:
                pos, decoded = _decode_js_escape(text, n, pos + 1)
                buf.append(decoded)
                continue
            if ch == "`":
                return pos + 1, "".join(buf), "END", brace_depth, tpl_braces
            if ch == "$" and pos + 1 < n and text[pos + 1] == "{":
                brace_depth += 1
                tpl_braces = tpl_braces + (brace_depth,)
                return pos + 2, "".join(buf), "EXPR", brace_depth, tpl_braces
            buf.append(ch)
            pos += 1
        return pos, "".join(buf), "END", brace_depth, tpl_braces

    work = [(0, 0, (), None, None, False, [], None)]
    while work:
        i, brace_depth, tpl_braces, prev_tok, prev_prev_tok, crossed_nl, tokens, force_mode = work.pop()
        while i < n:
            ch = text[i]
            if ch.isspace():
                if ch in ("\n", "\r", "\u2028", "\u2029"):
                    crossed_nl = True
                i += 1
                continue
            if ch == "/" and i + 1 < n and text[i + 1] == "/":
                i += 2
                while i < n and text[i] not in ("\n", "\r", "\u2028", "\u2029"):
                    i += 1
                continue
            if ch == "/" and i + 1 < n and text[i + 1] == "*":
                end = text.find("*/", i + 2)
                if end >= 0 and any(c in text[i + 2:end] for c in ("\n", "\r", "\u2028", "\u2029")):
                    crossed_nl = True
                i = n if end < 0 else end + 2
                continue
            if ch in ("'", '"'):
                quote_ch = ch
                i += 1
                buf = []
                while i < n:
                    c = text[i]
                    if c == "\\" and i + 1 < n:
                        i, decoded = _decode_js_escape(text, n, i + 1)
                        buf.append(decoded)
                        continue
                    if c == quote_ch or c in ("\n", "\r"):
                        if c == quote_ch:
                            i += 1
                        break
                    buf.append(c)
                    i += 1
                tok = ("STRING", "".join(buf))
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                continue
            if ch == "`":
                i, chunk, end_kind, brace_depth, tpl_braces = read_template_chunk(i + 1, brace_depth, tpl_braces)
                tok = ("STRING", chunk) if end_kind == "END" else ("TEMPLATE_HEAD", chunk)
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                continue
            if ch == "/":
                mode = force_mode
                force_mode = None
                if mode is None:
                    if (
                        prev_tok is None
                        or prev_tok[0] in ("TEMPLATE_HEAD", "TEMPLATE_MIDDLE")
                        or (prev_tok[0] == "PUNCT" and prev_tok[1] in JS_CERTAIN_REGEX_PUNCT)
                        or (
                            prev_tok[0] == "IDENT"
                            and prev_tok[1] in JS_CERTAIN_REGEX_KEYWORDS
                            and prev_prev_tok not in JS_MEMBER_OPS_TOKS
                            and prev_prev_tok != ("PUNCT", "#")
                        )
                    ):
                        mode = "REGEX"
                    elif (
                        prev_tok[0] in ("NUM", "REGEX", "TEMPLATE_TAIL")
                        or prev_tok == ("PUNCT", "]")
                        or (prev_tok[0] == "IDENT" and prev_tok[1] in JS_CERTAIN_DIV_KEYWORDS and prev_prev_tok not in JS_MEMBER_OPS_TOKS)
                        or (prev_tok[0] == "IDENT" and (prev_prev_tok in JS_MEMBER_OPS_TOKS or prev_prev_tok == ("PUNCT", "#")))
                        or (prev_tok[0] == "IDENT" and prev_tok[1] != "of" and not crossed_nl)
                    ):
                        mode = "DIV"
                    else:
                        end = _match_js_regex(text, n, i)
                        if end is None:
                            mode = "DIV"
                        else:
                            state_key = (i, brace_depth if tpl_braces else 0, tpl_braces)
                            if state_key in visited:
                                break
                            visited.add(state_key)
                            if forks >= JS_MAX_SCANNER_FORKS:
                                raise RuntimeError("REBASE_REQUIRED: CLOSURE_DEP JS scanner fork budget exceeded")
                            forks += 1
                            work.append((i, brace_depth, tpl_braces, prev_tok, prev_prev_tok, crossed_nl, list(tokens[-16:]), "DIV"))
                            mode = "REGEX"
                if mode == "REGEX":
                    end = _match_js_regex(text, n, i)
                    if end is not None:
                        i = end
                        prev_prev_tok, prev_tok, crossed_nl = prev_tok, ("REGEX", ""), False
                        continue
                tok = ("PUNCT", "/")
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 1
                continue
            if ch.isalpha() or ch in ("_", "$"):
                j = i + 1
                while j < n and (text[j].isalnum() or text[j] in ("_", "$")):
                    j += 1
                tok = ("IDENT", text[i:j])
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i = j
                continue
            if "0" <= ch <= "9":
                j = i + 1
                while j < n and (text[j].isalnum() or text[j] in ("_", ".")):
                    j += 1
                tok = ("NUM", text[i:j])
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i = j
                continue
            if text[i:i + 3] == "...":
                tok = ("PUNCT", "...")
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 3
                continue
            if text[i:i + 2] in ("=>", "??"):
                tok = ("PUNCT", text[i:i + 2])
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 2
                continue
            if text[i:i + 2] == "?." and not (i + 2 < n and "0" <= text[i + 2] <= "9"):
                tok = ("PUNCT", "?.")
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 2
                continue
            if ch in ("+", "-") and i + 1 < n and text[i + 1] == ch:
                tok = ("PUNCT", ch + ch)
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 2
                continue
            if ch == "{":
                brace_depth += 1
                tok = ("PUNCT", "{")
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 1
                continue
            if ch == "}":
                if tpl_braces and brace_depth == tpl_braces[-1]:
                    tpl_braces = tpl_braces[:-1]
                    brace_depth -= 1
                    i, chunk, end_kind, brace_depth, tpl_braces = read_template_chunk(i + 1, brace_depth, tpl_braces)
                    tok = ("TEMPLATE_TAIL", chunk) if end_kind == "END" else ("TEMPLATE_MIDDLE", chunk)
                    tokens.append(tok)
                    prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                    continue
                brace_depth = max(0, brace_depth - 1)
                tok = ("PUNCT", "}")
                tokens.append(tok)
                prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
                i += 1
                continue
            tok = ("PUNCT", ch)
            tokens.append(tok)
            prev_prev_tok, prev_tok, crossed_nl = prev_tok, tok, False
            i += 1
        record(_extract_imports_from_tokens(tokens))
    return seen_imports


def _client_closure(seeds, commit, alt_commit=None, alt_paths=frozenset()):
    seen = set(seeds)
    expanded = set()
    queue = list(seeds)
    cache = {}
    while queue:
        path = queue.pop()
        if path in expanded:
            continue
        expanded.add(path)
        expand_barrier_one_hop = path in CLOSURE_ONE_HOP_BARRIERS and path in seeds
        if path in CLOSURE_TRAVERSAL_BARRIERS and not expand_barrier_one_hop:
            continue
        if path not in cache:
            blob_commit = alt_commit if (alt_commit is not None and path in alt_paths) else commit
            try:
                raw = run("git", "show", f"{blob_commit}:{path}", binary=True)
            except RuntimeError:
                raw = b""
            cache[path] = raw
        for rel in _direct_client_imports(cache[path]):
            cleaned = rel.strip(WHATWG_URL_STRIP).translate({9: None, 10: None, 13: None}).replace("\\", "/")
            raw_path = urlsplit(cleaned).path
            if not raw_path or raw_path.startswith("/"):
                continue
            base_segments = path.split("/")[:-1]
            spec_segments = []
            for seg in raw_path.split("/"):
                low = seg.lower()
                if low in (".", "%2e"):
                    continue
                if low in ("..", ".%2e", "%2e.", "%2e%2e"):
                    if spec_segments:
                        spec_segments.pop()
                    elif base_segments:
                        base_segments.pop()
                    continue
                spec_segments.append(seg)
            if any(re.search(r"%2[fF]|%5[cC]", s) for s in spec_segments):
                continue
            decoded_spec = [unquote(s) for s in spec_segments]
            if any("\x00" in s or "/" in s or "\\" in s for s in decoded_spec):
                continue
            target = "/".join(s for s in (*base_segments, *decoded_spec) if s)
            if not target.startswith(CLIENT_LIB):
                continue
            seen.add(target)
            if not expand_barrier_one_hop and target not in expanded:
                queue.append(target)
    return seen


def verify_client_import_closure(target_base, head, pr_changes, upstream_changes):
    pr_client = [p for p in pr_changes if p.startswith(CLIENT_LIB)]
    up_client = [p for p in upstream_changes if p.startswith(CLIENT_LIB)]
    if not pr_client or not up_client:
        return
    upstream_mod = {
        p for p, (*_, st) in upstream_changes.items()
        if p.startswith(CLIENT_LIB) and p not in DOMAIN_REG_FILES and st in ("M", "R", "D")
    }
    pr_mod = {
        p for p, (*_, st) in pr_changes.items()
        if p.startswith(CLIENT_LIB) and p not in DOMAIN_REG_FILES and st in ("M", "R", "D")
    }
    if not upstream_mod and not pr_mod:
        return
    head_seeds = {
        p for p, (*_, st) in pr_changes.items()
        if p.startswith(CLIENT_LIB) and p not in DOMAIN_REG_FILES and st in ("A", "M") and p.endswith((".mjs", ".js"))
    }
    target_seeds = {
        p for p, (*_, st) in upstream_changes.items()
        if p.startswith(CLIENT_LIB) and p not in DOMAIN_REG_FILES and st in ("A", "M") and p.endswith((".mjs", ".js"))
    }
    pr_paths = set(pr_changes.keys())
    if upstream_mod and head_seeds:
        head_hits = sorted(_client_closure(head_seeds, target_base, head, pr_paths) & upstream_mod)
        if head_hits:
            raise RuntimeError(f"REBASE_REQUIRED: CLOSURE_DEP head depends on upstream-modified {', '.join(head_hits)}")
    if pr_mod and target_seeds:
        target_hits = sorted(_client_closure(target_seeds, target_base) & pr_mod)
        if target_hits:
            raise RuntimeError(f"REBASE_REQUIRED: CLOSURE_DEP upstream depends on PR-modified {', '.join(target_hits)}")


def _skill_link_target(source_md, raw_target):
    target = unquote(raw_target.split("#", 1)[0].split("?", 1)[0])
    if not target:
        return None
    if target.startswith(("/", "\\")) or re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I):
        raise RuntimeError(f"SKILL_LINK_CONFLICT: absolute/external path {raw_target!r} in {source_md}")
    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(source_md), target))
    if not resolved.startswith(SKILL) or resolved == SKILL.rstrip("/"):
        raise RuntimeError(f"SKILL_LINK_CONFLICT: resource escape {raw_target!r} in {source_md}")
    return resolved


def verify_merged_skill_links(target_base, head, pr_changes, upstream_changes):
    trigger = set(DOMAIN_MANIFEST_PATHS) | {CORE_RESERVED}
    if not (any(p.startswith(SKILL) for p in pr_changes) or (set(pr_changes) & trigger)):
        return
    all_paths = _merged_paths(target_base, SKILL, pr_changes)
    for path in list(all_paths):
        if upstream_changes.get(path, ("", "", "", "", ""))[4] == "D":
            all_paths.discard(path)
    md_paths = sorted(p for p in all_paths if p.endswith(".md"))
    contents = {}
    for md in md_paths:
        raw = _merged_blob(md, target_base, head, pr_changes, upstream_changes)
        if raw is None:
            continue
        text = raw.decode("utf-8")
        contents[md] = text
        for match in MARKDOWN_LINK.finditer(text):
            target = match.group(1) or match.group(2)
            if EXTERNAL_SCHEME.match(target):
                continue
            resolved = _skill_link_target(md, target)
            if resolved is not None and resolved not in all_paths:
                raise RuntimeError(f"SKILL_LINK_CONFLICT: missing {resolved} referenced by {md}")

    has_index = any(re.fullmatch(SKILL + r"references/studio/index-[^/]+\.md", p) for p in md_paths)
    if not has_index:
        return
    entry = SKILL + "SKILL.md"
    if entry not in contents:
        raise RuntimeError("SKILL_LINK_CONFLICT: missing SKILL.md")
    visited = set()
    queue = [entry]
    while queue:
        current = queue.pop()
        if current in visited:
            continue
        visited.add(current)
        for match in MARKDOWN_LINK.finditer(contents.get(current, "")):
            target = match.group(1) or match.group(2)
            if EXTERNAL_SCHEME.match(target):
                continue
            resolved = _skill_link_target(current, target)
            if resolved is not None and resolved.endswith(".md") and resolved not in visited:
                queue.append(resolved)
    studio_mds = sorted(p for p in md_paths if re.fullmatch(SKILL + r"references/studio/[^/]+\.md", p))
    orphans = [p for p in studio_mds if p not in visited]
    if orphans:
        raise RuntimeError(f"SKILL_LINK_CONFLICT: unreachable studio references: {', '.join(orphans)}")

    ops_paths = _merged_paths(target_base, STUDIO_OPS, pr_changes)
    if not (ops_paths & set(DOMAIN_MANIFEST_PATHS)) or CORE_RESERVED not in ops_paths:
        return
    manifest_tools = set()
    for mpath in sorted(DOMAIN_MANIFEST_PATHS):
        mraw = _merged_blob(mpath, target_base, head, pr_changes, upstream_changes)
        if mraw is None:
            raise RuntimeError(f"SKILL_LINK_CONFLICT: missing manifest {mpath}")
        try:
            manifest_tools.update(e["tool"] for e in parse_manifest_bytes(mraw))
        except (ValueError, UnicodeDecodeError) as error:
            raise RuntimeError(f"SKILL_LINK_CONFLICT: {error}") from error
    core_raw = _merged_blob(CORE_RESERVED, target_base, head, pr_changes, upstream_changes)
    if core_raw is None:
        raise RuntimeError("SKILL_LINK_CONFLICT: missing core-reserved-identities.json")
    try:
        core_tools = _load_core_reserved(core_raw)["tools"]
    except (ValueError, UnicodeDecodeError) as error:
        raise RuntimeError(f"SKILL_LINK_CONFLICT: {error}") from error
    known_tools = manifest_tools | core_tools
    mentioned = set()
    for md in visited:
        for match in DOCK_TOKEN.finditer(contents.get(md, "")):
            if match.group(2) != "*":
                mentioned.add(match.group(1))
    missing_tools = sorted(manifest_tools - mentioned)
    if missing_tools:
        raise RuntimeError(f"SKILL_LINK_CONFLICT: unmentioned studio tools: {', '.join(missing_tools)}")
    for md, text in contents.items():
        for match in DOCK_TOKEN.finditer(text):
            token, wildcard = match.group(1), match.group(2)
            if token in NON_TOOL_DOCK_IDENTIFIERS:
                continue
            if wildcard == "*":
                if not any(t.startswith(token) for t in known_tools):
                    raise RuntimeError(f"SKILL_LINK_CONFLICT: unknown wildcard {token}* in {md}")
            elif token not in known_tools:
                raise RuntimeError(f"SKILL_LINK_CONFLICT: unknown tool {token} in {md}")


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


def resolve_commit_tree(commit_sha):
    try:
        tree = run("git", "rev-parse", "--verify", f"{commit_sha}^{{tree}}").strip()
    except RuntimeError as error:
        raise RuntimeError(f"NODE_QA_REQUIRED: cannot resolve tree SHA for {commit_sha}") from error
    if not SHA.fullmatch(tree):
        raise RuntimeError(f"NODE_QA_REQUIRED: invalid resolved tree SHA for {commit_sha}")
    return tree


def verify_transient_failure_cleanup(row, expected_role, scenario, failure_class):
    cleanup = row.get("cleanup")
    if (
        row.get("cleanup_complete") is False
        or row.get("cleanup_confirmed") is False
        or row.get("dataset_cleanup_error")
        or cleanup is False
        or (isinstance(cleanup, str) and "fail" in cleanup.casefold())
        or (cleanup is not None and not isinstance(cleanup, str))
    ):
        raise RuntimeError(
            f"NODE_QA_FAILED: transient failure {failure_class} in {expected_role} scenario {scenario} has failed cleanup"
        )
    failed_phase = row.get("failed_phase")
    cold_started = failed_phase in ("cold", "gate:cold") or row.get("cold") == "FAIL"
    pre_session_phase = isinstance(failed_phase, str) and (
        failed_phase.startswith("gate:") or failed_phase in PRE_SESSION_PHASES
    )
    is_pre_session = row.get("session_opened") is False or (
        (failure_class in PRE_SESSION_FAILURE_CLASSES or pre_session_phase)
        and row.get("session_opened") is not True
    )
    if is_pre_session:
        if cold_started and cleanup not in MAIN_CONFIRMED_CLEANUP:
            raise RuntimeError(
                f"NODE_QA_FAILED: transient failure {failure_class} in {expected_role} scenario {scenario} missing main cleanup confirmation"
            )
        return
    expected_ok = {"both PASS"} if cold_started else MAIN_CONFIRMED_CLEANUP
    if cleanup not in expected_ok:
        raise RuntimeError(
            f"NODE_QA_FAILED: transient failure {failure_class} in {expected_role} scenario {scenario} has unconfirmed post-login cleanup ({cleanup!r})"
        )


def verify_node_evidence(evidence_file, reviewed_sha, pr_changed, obligations=None, expected_tree=None):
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
    if expected_tree is None:
        expected_tree = resolve_commit_tree(reviewed_sha)
    elif not isinstance(expected_tree, str) or not SHA.fullmatch(expected_tree):
        raise RuntimeError(f"NODE_QA_REQUIRED: invalid expected tree SHA for {reviewed_sha}")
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
            if tree != expected_tree:
                raise RuntimeError(
                    f"NODE_QA_REQUIRED: {expected_role} tree {tree} does not match {reviewed_sha}^{{tree}} ({expected_tree})"
                )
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
                    verify_transient_failure_cleanup(row, expected_role, scenario, failure_class)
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
    raw_lines = [line for line in evidence_file.read_text(encoding="utf-8").split("\n") if line != ""]
    expected_passes = {f"{key}=PASS:{reviewed_sha}" for key in QA_KEYS}
    recognized_lines = set()
    before_hashes = {}
    after_hashes = {}
    # Pass 1: FAIL verdicts, invalid metrics, and hash conflicts always beat NA/missing/extra errors.
    for line in raw_lines:
        key, sep, value = line.partition("=")
        if not sep:
            continue
        if key in QA_KEYS and (value == f"FAIL:{reviewed_sha}" or value.startswith(f"FAIL:{reviewed_sha}:")):
            raise RuntimeError(f"QA_FAILED: {line}")
        norm = re.sub(r"[\s-]+", "_", key.strip()).casefold()
        if norm in ZERO_QA_METRICS:
            if value != "0":
                raise RuntimeError(f"QA_FAILED: {line}")
            recognized_lines.add(line)
            continue
        if norm in FALSE_QA_METRICS:
            if value != "false":
                raise RuntimeError(f"QA_FAILED: {line}")
            recognized_lines.add(line)
            continue
        if norm in TRUE_QA_METRICS:
            if value != "true":
                raise RuntimeError(f"QA_FAILED: {line}")
            recognized_lines.add(line)
            continue
        for prefix, store in (("LGP_SHA256_BEFORE", before_hashes), ("LGP_SHA256_AFTER", after_hashes)):
            if key == prefix or key.startswith(prefix + ":"):
                label = key[len(prefix) + 1:] if ":" in key else ""
                if ":" in key and not label.strip():
                    raise RuntimeError(f"QA_FAILED: {line}")
                if not SHA256_RE.fullmatch(value):
                    raise RuntimeError(f"QA_FAILED: {line}")
                if label in store and store[label] != value:
                    raise RuntimeError(f"QA_FAILED: {line}")
                store[label] = value
                recognized_lines.add(line)
                break
    for label in sorted(before_hashes.keys() & after_hashes.keys()):
        if before_hashes[label] != after_hashes[label]:
            raise RuntimeError(f"QA_FAILED: LGP_SHA256 mismatch for {label or 'default'}")
    # Pass 2: explicit NA verdicts are rejected before completeness checks.
    for line in raw_lines:
        key, sep, value = line.partition("=")
        if sep and key in QA_KEYS and (value == f"NA:{reviewed_sha}" or value.startswith(f"NA:{reviewed_sha}:")):
            raise RuntimeError(f"QA_REQUIRED: {line} is not allowed")
    # Pass 3: strict allowlist of canonical PASS lines and validated Contour B lines.
    for line in raw_lines:
        if line not in expected_passes and line not in recognized_lines:
            raise RuntimeError(f"QA_REQUIRED: unrecognized QA evidence line: {line}")
    for label in sorted(before_hashes.keys() ^ after_hashes.keys()):
        raise RuntimeError(f"QA_REQUIRED: incomplete LGP_SHA256 pair for {label or 'default'}")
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
    pr_changes = file_changes(obligations["merge_base"], args.reviewed_sha)
    upstream_changes = file_changes(obligations["merge_base"], target_base)
    verify_merged_registry_structure(target_base, args.reviewed_sha, pr_changes, upstream_changes)
    verify_client_import_closure(target_base, args.reviewed_sha, pr_changes, upstream_changes)
    verify_merged_skill_links(target_base, args.reviewed_sha, pr_changes, upstream_changes)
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
