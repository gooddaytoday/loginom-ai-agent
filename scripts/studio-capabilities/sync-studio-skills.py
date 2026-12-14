#!/usr/bin/env python3
"""Verify and synchronize Studio automation skills between Git and Multica."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys


SHARED_REFS = (
    "references/selectors.md",
    "references/canvas.md",
    "references/recipes.md",
)

SKILL_FILES = {
    "loginom-automation-studio": (
        "references/connection.md",
        *SHARED_REFS,
        "scripts/studio-mcp.py",
    ),
    "loginom-automation-map": SHARED_REFS,
}

MAP_FORBIDDEN_TOKENS = (
    "detailed-test-cases",
    "packages/product",
    "worker.json",
    "reviewer.json",
    "studio-mcp.py",
    "docs/studio-capabilities/components/",
)

STUDIO_SKILL_AGENTS = (
    "Исследователь Studio",
    "Проверяющий Studio",
    "StudioEvalAuthor",
    "StudioEvalReviewer",
    "Проверяющий Studio (home-notebook)",
    "Исследователь Studio — Gemini Neon",
    "Исследователь Studio · 2",
    "Проверяющий Studio · 2",
)

MAP_SKILL_AGENTS = (
    "studio-coverage-01",
    "studio-coverage-02",
    "studio-coverage-03",
    "studio-coverage-04",
    "studio-coverage-05",
    "studio-coverage-sol-author",
    "studio-coverage-sol-rev",
)


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def parse_description(skill_md, skill_name):
    match = re.match(r"^---\n(.*?)\n---\n", skill_md, re.DOTALL)
    if not match:
        raise ValueError(f"{skill_name}: missing YAML frontmatter in SKILL.md")
    for line in match.group(1).splitlines():
        if line.startswith("description:"):
            value = line.split(":", 1)[1].strip().strip("\"'")
            if value:
                return value
    raise ValueError(f"{skill_name}: missing description in SKILL.md frontmatter")


def skill_dir(repo_root, skill_name):
    return repo_root / ".agents" / "skills" / skill_name


def load_local_skill(repo_root, skill_name):
    root = skill_dir(repo_root, skill_name)
    skill_md_path = root / "SKILL.md"
    if not skill_md_path.is_file():
        raise ValueError(f"{skill_name}: missing SKILL.md")
    content = skill_md_path.read_text(encoding="utf-8")
    description = parse_description(content, skill_name)
    files = {}
    for rel in SKILL_FILES[skill_name]:
        path = root / rel
        if not path.is_file():
            raise ValueError(f"{skill_name}: missing {rel}")
        files[rel] = path.read_text(encoding="utf-8")
    return {"name": skill_name, "description": description, "content": content, "files": files}


def sync_shared(repo_root):
    studio_root = skill_dir(repo_root, "loginom-automation-studio")
    map_root = skill_dir(repo_root, "loginom-automation-map")
    for rel in SHARED_REFS:
        src = studio_root / rel
        if not src.is_file():
            raise ValueError(f"missing shared reference {src}")
        dst = map_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")


def check_git(repo_root):
    loaded = {name: load_local_skill(repo_root, name) for name in SKILL_FILES}
    errors = []
    for rel in SHARED_REFS:
        s_text = loaded["loginom-automation-studio"]["files"][rel]
        m_text = loaded["loginom-automation-map"]["files"][rel]
        if s_text != m_text:
            errors.append(f"shared reference drift: {rel}")
    map_skill = loaded["loginom-automation-map"]
    for label, text in [("SKILL.md", map_skill["content"]), *map_skill["files"].items()]:
        for token in MAP_FORBIDDEN_TOKENS:
            if token in text:
                errors.append(f"loginom-automation-map/{label}: forbidden token {token!r}")
    manifest = {
        name: {
            "skill_md_sha256": digest(data["content"]),
            "files": {rel: digest(text) for rel, text in data["files"].items()},
        }
        for name, data in loaded.items()
    }
    if errors:
        for err in errors:
            print(f"error: {err}", file=sys.stderr)
        return 1, manifest
    return 0, manifest


def multica_call(cmd_argv, *args):
    try:
        out = subprocess.run([*cmd_argv, *args], check=True, capture_output=True, encoding="utf-8").stdout
    except subprocess.CalledProcessError as err:
        detail = (err.stderr or err.stdout or "").strip().splitlines()[:1]
        msg = detail[0] if detail else f"exit {err.returncode}"
        raise ValueError(f"multica {' '.join(args[:3])} failed: {msg}") from None
    return json.loads(out) if out.strip() else None


def find_skill(cmd_argv, name):
    rows = multica_call(cmd_argv, "skill", "list", "--output", "json")
    matches = [row for row in rows if row.get("name") == name]
    if len(matches) > 1:
        raise ValueError(f"skill {name!r}: expected at most one match, found {len(matches)}")
    return matches[0] if matches else None


def verify_remote_skill(cmd_argv, local, target_name):
    row = find_skill(cmd_argv, target_name)
    if not row:
        return [f"{target_name}: missing in Multica"], None
    detail = multica_call(cmd_argv, "skill", "get", row["id"], "--with-content", "--output", "json")
    errors = []
    if (detail.get("content") or "") != local["content"]:
        errors.append(f"{target_name}: SKILL.md content differs from Git")
    remote_files = {item["path"]: item.get("content") or "" for item in (detail.get("files") or [])}
    expected_paths = set(local["files"])
    remote_paths = set(remote_files)
    for extra in sorted(remote_paths - expected_paths):
        errors.append(f"{target_name}: unexpected remote file {extra}")
    for rel, text in local["files"].items():
        if rel not in remote_files:
            errors.append(f"{target_name}: missing remote file {rel}")
        elif remote_files[rel] != text:
            errors.append(f"{target_name}: remote file {rel} differs from Git")
    return errors, detail["id"]


def publish_skill(repo_root, cmd_argv, skill_name, target_name, create_if_missing):
    code, _ = check_git(repo_root)
    if code != 0:
        raise ValueError("git parity check failed; run --sync-shared and fix errors first")
    local = load_local_skill(repo_root, skill_name)
    root = skill_dir(repo_root, skill_name)
    existing = find_skill(cmd_argv, target_name)
    if existing is None:
        if not create_if_missing:
            raise ValueError(f"{target_name}: skill does not exist in Multica (pass --create-if-missing)")
        created = multica_call(
            cmd_argv, "skill", "create",
            "--name", target_name,
            "--description", local["description"],
            "--content-file", str(root / "SKILL.md"),
            "--output", "json",
        )
        skill_id = created["id"]
    else:
        skill_id = existing["id"]
        multica_call(
            cmd_argv, "skill", "update", skill_id,
            "--description", local["description"],
            "--content-file", str(root / "SKILL.md"),
            "--output", "json",
        )
    detail = multica_call(cmd_argv, "skill", "get", skill_id, "--with-content", "--output", "json")
    for rel in local["files"]:
        multica_call(
            cmd_argv, "skill", "files", "upsert", skill_id,
            "--path", rel,
            "--content-file", str(root / rel),
            "--output", "json",
        )
    expected_paths = set(local["files"])
    for item in detail.get("files") or []:
        if item.get("path") not in expected_paths and item.get("id"):
            multica_call(cmd_argv, "skill", "files", "delete", skill_id, item["id"])
    errors, verified_id = verify_remote_skill(cmd_argv, local, target_name)
    if errors or verified_id != skill_id:
        raise ValueError("post-publish verification failed: " + "; ".join(errors or ["skill ID mismatch"]))
    return {"skill": target_name, "id": skill_id, "skill_md_sha256": digest(local["content"]), "files": len(local["files"])}


def check_agent_assignments(cmd_argv):
    agents = multica_call(cmd_argv, "agent", "list", "--output", "json")
    by_name = {a.get("name"): a for a in agents}
    skills = multica_call(cmd_argv, "skill", "list", "--output", "json")
    skill_ids = {s.get("name"): s.get("id") for s in skills}
    errors = []
    summary = []
    expectations = [
        *((name, "loginom-automation-studio") for name in STUDIO_SKILL_AGENTS),
        *((name, "loginom-automation-map") for name in MAP_SKILL_AGENTS),
    ]
    for agent_name, skill_name in expectations:
        agent = by_name.get(agent_name)
        sid = skill_ids.get(skill_name)
        if not agent:
            errors.append(f"agent {agent_name!r}: not found")
            continue
        enabled = any(item.get("id") == sid and item.get("enabled") is True for item in (agent.get("skills") or []))
        summary.append({"agent": agent_name, "skill": skill_name, "status": agent.get("status"), "assigned": enabled})
        if not enabled:
            errors.append(f"agent {agent_name!r}: missing enabled {skill_name}")
    return errors, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--multica-cmd", default="multica", help="Multica CLI command (may include flags)")
    parser.add_argument("--sync-shared", action="store_true", help="Copy shared references into loginom-automation-map")
    parser.add_argument("--check-git", action="store_true", help="Verify Git skill structure, parity, and blind safety")
    parser.add_argument("--publish", choices=tuple(SKILL_FILES), help="Publish one skill from Git to Multica")
    parser.add_argument("--target-name", help="Optional target Multica skill name (e.g. candidate copy)")
    parser.add_argument("--create-if-missing", action="store_true", help="Create target skill if absent")
    parser.add_argument("--verify-multica", action="store_true", help="Verify Git-to-Multica parity for both skills")
    parser.add_argument("--check-agents", action="store_true", help="Verify all 15 Studio/map agent skill assignments")
    options = parser.parse_args()
    cmd_argv = shlex.split(options.multica_cmd)
    try:
        if options.sync_shared:
            sync_shared(options.repo_root)
        if options.check_git:
            code, manifest = check_git(options.repo_root)
            print(json.dumps(manifest, indent=2, ensure_ascii=False))
            return code
        if options.publish:
            target = options.target_name or options.publish
            result = publish_skill(options.repo_root, cmd_argv, options.publish, target, options.create_if_missing)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return 0
        if options.verify_multica or options.check_agents:
            errors = []
            report = {}
            if options.verify_multica:
                code, manifest = check_git(options.repo_root)
                if code != 0:
                    return 1
                report["git"] = manifest
                report["multica_ids"] = {}
                for name in SKILL_FILES:
                    local = load_local_skill(options.repo_root, name)
                    errs, sid = verify_remote_skill(cmd_argv, local, name)
                    errors.extend(errs)
                    report["multica_ids"][name] = sid
            if options.check_agents:
                errs, summary = check_agent_assignments(cmd_argv)
                errors.extend(errs)
                report["agents"] = summary
            print(json.dumps(report, indent=2, ensure_ascii=False))
            for err in errors:
                print(f"error: {err}", file=sys.stderr)
            return 1 if errors else 0
        parser.error("choose --sync-shared, --check-git, --publish, --verify-multica, or --check-agents")
    except (OSError, ValueError, KeyError) as err:
        print(f"sync-studio-skills: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
