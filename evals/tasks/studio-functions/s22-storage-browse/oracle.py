#!/usr/bin/env python3
"""Verify a complete Files listing, including the second, unnamed fixture."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from readonly_oracle import DIRECTORY, run, verified

FILES = ["catalog_main.lgp", "catalog_reserve.lgp"]


def listing(call, output, scope):
    args = call["input"]
    entries = output.get("entries")
    if (output.get("directory") != DIRECTORY or output.get("complete") is not True
            or output.get("truncated", False) is not False or not isinstance(entries, list)):
        return False
    if call["short_tool"] == "dock_storage_browse":
        destination = args.get("directory")
        if args.get("command") == "navigate":
            destination = args.get("destination")
        if args.get("command") == "favorite_go" and output.get("bookmark_result") == "navigated":
            destination = str(args.get("path")).rpartition("/")[0]
        if (not verified(call, "storage.browse") or destination != DIRECTORY
                or output.get("document_id") != scope[0] or output.get("package_saved") is not False
                or output.get("entry_count") != len(entries)):
            return False
    elif call["short_tool"] == "dock_storage_list":
        if (not verified(call, "storage.list") or args.get("path") not in (DIRECTORY, DIRECTORY + "/")
                or output.get("truncated") is not False or output.get("files_other") != 0
                or output.get("files_matched") != len(FILES)):
            return False
    else:
        return False
    found = []
    for row in entries:
        if not isinstance(row, dict) or row.get("kind") not in ("parent", "folder", "file"):
            return False
        if row["kind"] == "file":
            name = row.get("name")
            if name not in FILES or row.get("path") != f"{DIRECTORY}/{name}":
                return False
            found.append(name)
    return sorted(found) == FILES


def matches(answer):
    files = answer.get("files")
    return (set(answer) == {"files", "main_present"} and answer["main_present"] is True
            and isinstance(files, list) and all(isinstance(f, str) for f in files) and sorted(files) == FILES)


if __name__ == "__main__":
    sys.exit(run(__file__, FILES, lambda name, args: False,
                 lambda reads: any(listing(*row) for row in reads), matches))
