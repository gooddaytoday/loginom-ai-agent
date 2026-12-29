#!/usr/bin/env python3
"""Compute the Reference Node Stage 1 expectations from the synthetic CSV inputs."""

import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
NODE_TYPE = "control.reference_node"


def read_input(filename, manifest):
    raw = (HERE / "data" / filename).read_bytes()
    fingerprint = {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    if fingerprint != manifest["files"][filename]:
        raise ValueError(f"{filename}: fixture bytes differ from the manifest")
    text = raw.decode(manifest["encoding"])
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=manifest["delimiter"], strict=True)
    if next(reader, None) != ["X"]:
        raise ValueError(f"{filename}: expected the X header")
    values = []
    for fields in reader:
        if len(fields) != 1 or fields[0] in ("", manifest["null_marker"]):
            raise ValueError(f"{filename}: expected one non-null Integer per row")
        values.append(int(fields[0]))
    if not values:
        raise ValueError(f"{filename}: expected a nonempty fixture")
    return values


def compute_expected(manifest):
    sources = manifest["sources"]
    reference = manifest["reference"]
    columns = manifest["input_columns"] + [{"name": "Result", "label": "Result", "type": "integer"}]
    phases = {}
    for phase, filename in manifest["phases"].items():
        values = read_input(filename, manifest)
        source_rows = {
            key: [{"X": x, "Result": x + source["addend"]} for x in values]
            for key, source in sources.items()
        }
        phases[phase] = {
            "input": filename,
            "source_rows": source_rows,
            "reference_rows": source_rows[reference["source"]],
        }

    return {
        "package_path": "/own/control-referencenode-draft.lgp",
        "nodes": [{"type": NODE_TYPE}],
        "outputs": [{
            "output_node_type": NODE_TYPE,
            "output_node_label": reference["label"],
            "output_port": 0,
            "ordered": True,
            "column_order": "exact",
            "columns": columns,
            "rows": phases["r02"]["reference_rows"],
        }],
        "reference_checks": {
            "sources": {
                key: {"label": source["label"], "comment": source["comment"]}
                for key, source in sources.items()
            },
            "source": reference["source"],
            "input_port_count": 0,
            "output_mapping_editable": False,
            "phases": phases,
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare against the frozen JSON")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        manifest_path = HERE.parents[1] / "fixtures" / "manifest.json"
        computed = compute_expected(json.loads(manifest_path.read_text(encoding="utf-8")))
        if not args.check:
            print(json.dumps(computed, ensure_ascii=False, indent=2, allow_nan=False))
            return 0
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
        # Compare JSON types as well as values. List order and repeated rows are significant.
        if json.dumps(expected, sort_keys=True) != json.dumps(computed, sort_keys=True):
            raise ValueError("frozen JSON differs from the computed contract")
    except (OSError, ValueError, KeyError, TypeError, csv.Error) as error:
        print(f"ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    print("CONTROL_REFERENCENODE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
