#!/usr/bin/env python3
"""Summarize cumulative Codex tokens in Studio task workspaces."""

import argparse
import json
from itertools import chain
from pathlib import Path
import sys
import time


COUNTERS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens")
YEAR = "[0-9][0-9][0-9][0-9]"
MONTH_OR_DAY = "[0-9][0-9]"


def directories(parent, pattern):
    return (path for path in parent.glob(pattern) if not path.is_symlink() and path.is_dir())


def rollouts(root):
    for workspace in directories(root, "lab-*"):
        for parent in chain((workspace,), directories(workspace, "*")):
            home = parent / "codex-home"
            sessions = home / "sessions"
            if home.is_symlink() or sessions.is_symlink():
                continue
            for year in directories(sessions, YEAR):
                for month in directories(year, MONTH_OR_DAY):
                    for day in directories(month, MONTH_OR_DAY):
                        yield from (path for path in day.glob("*.jsonl") if not path.is_symlink() and path.is_file())


def last_usage(path):
    usage = None
    with path.open("rb") as rollout:
        for line in rollout:
            try:
                event = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if not isinstance(event, dict) or event.get("type") != "event_msg":
                continue
            payload = event.get("payload")
            if not isinstance(payload, dict) or payload.get("type") != "token_count":
                continue
            info = payload.get("info")
            total = info.get("total_token_usage") if isinstance(info, dict) else None
            if not isinstance(total, dict):
                continue
            counters = tuple(total.get(key) for key in COUNTERS)
            if all(type(value) is int and value >= 0 for value in counters):
                input_tokens, cached, output, reasoning = counters
                if cached <= input_tokens and reasoning <= output:
                    usage = counters
    return usage


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspaces_root", type=Path)
    parser.add_argument("--since-hours", type=int, default=24, help="rollout mtime window (0 for all)")
    options = parser.parse_args()
    if options.since_hours < 0:
        parser.error("--since-hours must be nonnegative")
    if options.workspaces_root.is_symlink():
        parser.error("workspaces root must not be a symlink")
    if not options.workspaces_root.is_dir():
        parser.error("workspaces root must be a directory")
    cutoff = time.time() - options.since_hours * 3600 if options.since_hours else None
    input_tokens = cached = output = reasoning = sessions = 0
    try:
        for path in rollouts(options.workspaces_root):
            try:
                if cutoff is not None and path.stat().st_mtime < cutoff:
                    continue
                usage = last_usage(path)
            except FileNotFoundError:
                continue
            if usage is None:
                continue
            input_tokens += usage[0]
            cached += usage[1]
            output += usage[2]
            reasoning += usage[3]
            sessions += 1
    except OSError:
        print("token-report: unable to read the workspace rollouts", file=sys.stderr)
        return 2
    print(f"input={input_tokens} cached={cached} uncached={input_tokens - cached} "
          f"output={output} reasoning={reasoning} sessions={sessions}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
