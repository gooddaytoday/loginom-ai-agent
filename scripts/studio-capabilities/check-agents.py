#!/usr/bin/env python3
"""Compare the Studio agent manifest with Multica configuration."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


UPDATE_FLAGS = {
    "model": "--model",
    "thinking_level": "--thinking-level",
    "service_tier": "--service-tier",
    "runtime_id": "--runtime-id",
}


def read_rows(raw, label):
    rows = json.loads(raw)
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError(f"{label} must be a JSON array of objects")
    return rows


def call(command, *args):
    try:
        return subprocess.run(
            [command, *args], check=True, capture_output=True, encoding="utf-8"
        ).stdout
    except subprocess.CalledProcessError as error:
        raise ValueError(f"multica {' '.join(args[:2])} exited with status {error.returncode}") from None


def list_rows(command, kind):
    return read_rows(call(command, kind, "list", "--output", "json"), f"{kind} list")


def require_row(rows, kind, name):
    matches = [row for row in rows if row.get("name") == name]
    if len(matches) != 1:
        raise ValueError(f"{kind} {name!r}: expected one match, found {len(matches)}")
    return matches[0]


def row_id(row, kind):
    value = row.get("id")
    if not isinstance(value, str) or not value or value.startswith("-") or "," in value:
        raise ValueError(f"invalid {kind} ID")
    return value


def desired_profiles(roles, runtimes, skills, apply):
    profiles = {}
    for role in roles:
        name = role.get("name")
        if not isinstance(name, str) or not name or name in profiles:
            raise ValueError("manifest role names must be nonempty and unique")
        desired = {field: role[field] for field in UPDATE_FLAGS if field != "runtime_id" and field in role}
        if not all(isinstance(value, str) for value in desired.values()):
            raise ValueError(f"{name}: model, thinking level and service tier must be strings")
        provider = role.get("provider")
        if desired.get("service_tier") and provider != "codex" and (apply or "provider" in role):
            raise ValueError(f"{name}: nonempty service_tier requires provider codex")
        if "runtime_name" in role:
            runtime = require_row(runtimes, "runtime", role["runtime_name"])
            if runtime.get("provider") != provider:
                raise ValueError(f"{name}: unexpected runtime provider")
            if apply and runtime.get("status") != "online":
                raise ValueError(f"{name}: intended runtime is not online")
            desired["runtime_id"] = row_id(runtime, "runtime")
        if "skills" in role:
            skill_names = role["skills"]
            if not isinstance(skill_names, list) or not all(isinstance(skill, str) for skill in skill_names):
                raise ValueError(f"{name}: manifest skills must be a list of names")
            desired["skills"] = sorted({row_id(require_row(skills, "skill", skill), "skill") for skill in skill_names})
        profiles[name] = desired
    return profiles


def compare(profiles, agents):
    changes = {}
    for name, desired in profiles.items():
        matches = [agent for agent in agents if agent.get("name") == name]
        if len(matches) != 1:
            print(f"{name}: expected one agent, found {len(matches)}")
            changes[name] = None
            continue
        agent = matches[0]
        changes[name] = {}
        for field, expected in desired.items():
            actual = agent.get(field)
            if field == "skills":
                if not isinstance(actual, list) or any(
                    not isinstance(skill, dict) or type(skill.get("enabled")) is not bool
                    or not isinstance(skill.get("id"), str) for skill in actual
                ):
                    raise ValueError(f"{name}: invalid agent skills")
                actual = sorted({skill["id"] for skill in actual if skill["enabled"]})
            if actual != expected:
                print(f"{name}: {field}: {json.dumps(actual, ensure_ascii=False)} -> "
                      f"{json.dumps(expected, ensure_ascii=False)}")
                changes[name][field] = expected
    return changes


def target_ids(agents, names, *, require_idle=False):
    ids = {}
    for name in names:
        agent = require_row(agents, "agent", name)
        if require_idle and agent.get("status") != "idle":
            raise ValueError(f"{name}: cannot apply, agent is not confirmed idle")
        ids[name] = row_id(agent, "agent")
    if len(set(ids.values())) != len(ids):
        raise ValueError("multiple target agents share an ID")
    return ids


def apply_changes(command, profiles, agents, changes):
    ids = target_ids(agents, profiles, require_idle=True)
    for name, fields in changes.items():
        update = [arg for field, flag in UPDATE_FLAGS.items() if field in fields for arg in (flag, fields[field])]
        actions = []
        if update:
            actions.append(["agent", "update", ids[name], *update])
        if "skills" in fields:
            actions.append(["agent", "skills", "set", ids[name], "--skill-ids", ",".join(fields["skills"])])
        for action in actions:
            current = list_rows(command, "agent")
            if target_ids(current, profiles, require_idle=True) != ids:
                raise ValueError("target agent IDs changed since preflight")
            call(command, *action)
    current = list_rows(command, "agent")
    if target_ids(current, profiles) != ids:
        raise ValueError("target agent IDs changed before readback")
    if any(compare(profiles, current).values()):
        raise ValueError("configuration still differs after apply")


def check_map_agent(command, name, apply):
    if not name.startswith("studio-coverage-"):
        raise ValueError("expected a studio-coverage-* investigator")
    skill = require_row(list_rows(command, "skill"), "skill", "loginom-automation-map")
    skill_id = row_id(skill, "skill")
    agents = list_rows(command, "agent")
    agent = require_row(agents, "agent", name)

    def assigned(record):
        return any(item["id"] == skill_id and item["enabled"] is True for item in record["skills"])

    if assigned(agent):
        return 0
    if not apply:
        print(f"{name}: missing loginom-automation-map")
        return 1
    agent_id = target_ids(agents, [name], require_idle=True)[name]
    call(command, "agent", "skills", "add", agent_id, "--skill-ids", skill_id)
    current = require_row(list_rows(command, "agent"), "agent", name)
    if row_id(current, "agent") != agent_id or not assigned(current):
        raise ValueError(f"{name}: skill assignment not confirmed")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec", type=Path, default=Path(__file__).with_name("agents.json"))
    parser.add_argument("--live-json", type=Path, help="read only a synthetic agent list")
    parser.add_argument("--multica-cmd", default="multica", help="path to the Multica CLI executable")
    parser.add_argument("--apply", action="store_true", help="update only confirmed idle agents")
    parser.add_argument("--map-agent", help="check only the live skill of one studio-coverage-* investigator")
    options = parser.parse_args()
    if options.live_json and options.apply:
        parser.error("--apply cannot be used with --live-json")
    try:
        if options.map_agent is not None:
            if options.live_json:
                parser.error("--map-agent requires live Multica")
            return check_map_agent(options.multica_cmd, options.map_agent, options.apply)
        roles = read_rows(options.spec.read_text(encoding="utf-8"), "manifest")
        runtimes = skills = []
        if options.live_json:
            agents = read_rows(options.live_json.read_text(encoding="utf-8"), "agent list")
        else:
            agents = list_rows(options.multica_cmd, "agent")
            if any("runtime_name" in role for role in roles):
                runtimes = list_rows(options.multica_cmd, "runtime")
            if any("skills" in role for role in roles):
                skills = list_rows(options.multica_cmd, "skill")
        profiles = desired_profiles(roles, runtimes, skills, options.apply)
        changes = compare(profiles, agents)
        if not options.apply:
            return int(any(fields is None or fields for fields in changes.values()))
        apply_changes(options.multica_cmd, profiles, agents, changes)
        return 0
    except (OSError, ValueError, KeyError) as error:
        print(f"check-agents: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
