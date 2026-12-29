#!/usr/bin/env python3
"""Check the Files inventory using either native browse or storage list receipts."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s34-connections-postgresql"))
from wave11_oracle import INPUTS, run, verified

# Wave 7 s22-storage-browse fixture, copied byte for byte.
PACKAGE = "catalog_main.lgp"
NAMES = ("w11_inventory.csv", "w11_readme.txt")
FILES = {name: (Path(__file__).parent / "fixtures" / name).stat().st_size for name in NAMES}


def case_allows(name, args):
    # All allowed Files operations are covered by the shared list and browse guards.
    return False


def listing(call, output, scope):
    name, args = call["short_tool"], call["input"]
    if output.get("directory") != INPUTS or output.get("complete") is not True:
        return None
    entries = output.get("entries")
    if not isinstance(entries, list) or not all(isinstance(row, dict) for row in entries):
        return None
    if name == "dock_storage_browse":
        if (not verified(call, "storage.browse") or output.get("document_id") != scope[0]
                or output.get("package_saved") is not False or output.get("entry_count") != len(entries)):
            return None
        byte_key = "size_bytes"
    elif name == "dock_storage_list":
        if (not verified(call, "storage.list", phase=None)
                or args.get("path") not in (INPUTS, INPUTS + "/")
                or output.get("truncated") is not False or output.get("files_other") != 0
                or output.get("files_matched") != len(FILES)):
            return None
        byte_key = "bytes"
    else:
        return None
    found = {}
    for entry in entries:
        if entry.get("kind") in ("parent", "folder"):
            continue
        name, size = entry.get("name"), entry.get(byte_key)
        if (entry.get("kind") != "file" or not isinstance(name, str) or name in found
                or entry.get("path") != f"{INPUTS}/{name}" or type(size) is not int or size < 0):
            return None
        found[name] = size
    return {"directory": INPUTS, "files": found} if found == FILES else None


def observed(reads):
    return [answer for call, output, scope in reads if (answer := listing(call, output, scope)) is not None]


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, case_allows, observed))
