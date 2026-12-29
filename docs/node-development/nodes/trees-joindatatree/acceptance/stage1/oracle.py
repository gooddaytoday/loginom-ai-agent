#!/usr/bin/env python3
"""Compute Stage 1 tree expectations from the synthetic CSV inputs."""
import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import sys

STAGE = Path(__file__).resolve().parent
MANIFEST = STAGE.parents[1] / "fixtures/manifest.json"


def scalar_value(kind, text):
    if text == "?":
        return None
    if kind == "string":
        return text
    if kind == "boolean" and text in ("true", "false"):
        return text == "true"
    if kind == "integer" and re.fullmatch(r"-?[0-9]+", text):
        value = int(text)
        if -(2**63) <= value < 2**63:
            return value
    raise ValueError(f"invalid {kind} value")


def read_tree(name, manifest):
    record = manifest["files"][name]
    root = record["source"]["root_path"]
    data = (STAGE / "data" / name).read_bytes()
    if len(data) != record["bytes"] or hashlib.sha256(data).hexdigest() != record["sha256"]:
        raise ValueError(f"{name}: fixture bytes differ from the manifest")
    reader = csv.reader(io.StringIO(data.decode("utf-8"), newline=""), strict=True)
    if next(reader, None) != manifest["header"]:
        raise ValueError(f"{name}: unexpected header")

    schema, values = {}, {}
    for path, label, kind, value, present in reader:
        parent = path.rpartition("/")[0]
        if (
            path in schema or kind not in manifest["types"] or present not in ("true", "false")
            or re.fullmatch(r"(?:/[A-Za-z_][A-Za-z_0-9]*)+", path) is None
            or (not schema and (path != root or kind not in ("container", "container[]") or present != "true"))
            or (schema and schema.get(parent, {}).get("type") not in ("container", "container[]"))
            or (present == "true" and parent and schema[parent]["type"] == "container[]")
            or (present == "true" and parent and parent not in values)
            or (value and (present == "false" or kind in ("container", "container[]")))
        ):
            raise ValueError(f"{name}: invalid tree row at {path}")
        schema[path] = {"label": label, "type": kind}
        if present == "true":
            values[path] = {} if kind == "container" else [] if kind == "container[]" else scalar_value(kind, value)
    if not schema:
        raise ValueError(f"{name}: empty schema")
    return schema, values


def json_value(value):
    if type(value) is int and abs(value) >= 2**53:
        return str(value)
    return value


def merge_container(main, attached, receiver, skip_root):
    main_schema, main_values = main
    attached_schema, attached_values = attached
    root = next(iter(attached_schema))

    if main_schema[receiver]["type"] != "container":
        return {"rejection": "receiver-kind"}
    ancestor = receiver.rpartition("/")[0]
    while ancestor:
        if main_schema[ancestor]["type"] == "container[]":
            return {"rejection": "receiver-in-array"}
        ancestor = ancestor.rpartition("/")[0]
    if skip_root and attached_schema[root]["type"] == "container[]":
        return {"rejection": "attached-root-array"}

    occupied = set(main_schema)
    destinations = {root: receiver} if skip_root else {}
    additions = []
    for path in attached_schema:
        if skip_root and path == root:
            continue
        parent, _, name = path.rpartition("/")
        base = f"{destinations.get(parent, receiver)}/{name}"
        dest = base
        suffix = 1
        while dest in occupied:
            dest = f"{base}_{suffix}"
            suffix += 1
        occupied.add(dest)
        destinations[path] = dest
        additions.append((dest, attached_schema[path], attached_values, path))

    insert_after = max(
        index for index, path in enumerate(main_schema)
        if path == receiver or path.startswith(receiver + "/")
    )
    sources = []
    for index, path in enumerate(main_schema):
        sources.append((path, main_schema[path], main_values, path))
        if index == insert_after:
            sources.extend(additions)
    return {"output": {
        "schema": [{"path": dest, **field} for dest, field, _, _ in sources],
        "values": [
            [dest, json_value(values[src])] for dest, _, values, src in sources if src in values
        ],
    }}


def compute_expected():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    main = read_tree("main.csv", manifest)
    attached = {name: read_tree(name, manifest) for name in ("attached.csv", "attached-array.csv")}
    cases = (
        ("r01-keep-root", "/Root/Target", False, "attached.csv"),
        ("r01-skip-root", "/Root/Target", True, "attached.csv"),
        ("r02-collision", "/Root/Backup/Target", True, "attached.csv"),
        ("r02-array-receiver", "/Root/Items", False, "attached.csv"),
        ("r02-receiver-in-array", "/Root/Items/Target", False, "attached.csv"),
        ("r02-skip-array-root", "/Root/Target", True, "attached-array.csv"),
    )
    return {
        "package_path": "{{PACKAGE_PATH}}",
        "component_id": "component.trees.JoindataTree",
        "cases": {
            name: {
                "inputs": {"main": "main.csv", "attached": source},
                "receiver": receiver,
                "skip_root": skip,
                **merge_container(main, attached[source], receiver, skip),
            }
            for name, receiver, skip, source in cases
        },
    }



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the frozen expected.json")
    args = parser.parse_args()
    try:
        generated = (json.dumps(compute_expected(), ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        if not args.check:
            sys.stdout.buffer.write(generated)
        elif (STAGE / "expected.json").read_bytes() != generated:
            raise ValueError("expected.json differs from the computed tree cases")
        else:
            print("TREES_JOINDATATREE_ORACLE_OK")
    except (OSError, ValueError, csv.Error) as error:
        print(f"ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
