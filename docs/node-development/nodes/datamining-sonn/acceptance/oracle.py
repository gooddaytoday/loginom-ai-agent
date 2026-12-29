#!/usr/bin/env python3
"""Generate the SONN fixture contract and verify independent geometric invariants."""
import argparse
import csv
import hashlib
import io
from itertools import permutations
import json
import math
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
MANIFEST = HERE.parent / "fixtures" / "manifest.json"
SOURCE_COLUMNS = (("RowID", "integer"), ("X", "real"), ("Y", "real"))
FIXTURES = {
    "points.csv": SOURCE_COLUMNS,
    "holdout.csv": SOURCE_COLUMNS,
    "replace.csv": SOURCE_COLUMNS,
    "empty.csv": SOURCE_COLUMNS,
    "null.csv": (*SOURCE_COLUMNS, ("Category", "string")),
    "invalid.csv": (*SOURCE_COLUMNS, ("Category", "string"), ("Malformed", "string")),
}
PHASES = {
    "initial": "points.csv",
    "repeat": "points.csv",
    "holdout": "holdout.csv",
    "replacement": "replace.csv",
}
FINAL_HOLDOUT_PHASE = "final_holdout"
COLD_PHASE = "reopened_holdout"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def columns(fields):
    return [{"name": name, "type": kind} for name, kind in fields]


def render(document):
    return json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n"


def load_fixtures():
    inputs = {}
    manifest = {
        "format": {
            "encoding": "UTF-8", "bom": False, "delimiter": ",", "decimal_separator": ".",
            "header": True, "line_ending": "LF", "null_marker": "?", "empty_string": "",
        },
        "oracle": {"validated_python": "3.14.4", "external_dependencies": []},
        "files": [],
    }
    convert = {"integer": int, "real": float, "string": str}
    require({path.name for path in (HERE / "data").iterdir()} == set(FIXTURES),
            "unexpected fixture inventory")
    for filename, fields in FIXTURES.items():
        raw = (HERE / "data" / filename).read_bytes()
        require(raw.endswith(b"\n") and b"\r" not in raw, f"{filename}: expected LF")
        reader = csv.reader(io.StringIO(raw.decode("utf-8"), newline=""), strict=True)
        require(next(reader, None) == [name for name, _ in fields], f"{filename}: wrong header")
        rows = []
        for record in reader:
            require(len(record) == len(fields), f"{filename}: wrong field count")
            row = [None if cell == "?" else convert[kind](cell)
                   for cell, (_, kind) in zip(record, fields)]
            require(all(type(cell) is not float or math.isfinite(cell) for cell in row),
                    f"{filename}: non-finite fixture value")
            rows.append(row)
        inputs[filename] = {"columns": columns(fields), "rows": rows}
        manifest["files"].append({
            "path": f"../acceptance/data/{filename}",
            "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(),
            "rows": len(rows), "columns": columns(fields),
        })

    filenames = ("points.csv", "holdout.csv", "replace.csv")
    ids = {}
    for filename, count in zip(filenames, (12, 3, 12)):
        rows = inputs[filename]["rows"]
        ids[filename] = [row[0] for row in rows]
        require(len(rows) == len(set(ids[filename])) == count
                and all(None not in row for row in rows), f"{filename}: incomplete input")
    require(ids["points.csv"] == ids["replace.csv"]
            and not set(ids["holdout.csv"]).intersection(ids["points.csv"]),
            "replacement IDs must match training in order and holdout IDs must be independent")
    require(inputs["points.csv"]["rows"] != inputs["replace.csv"]["rows"],
            "replacement must change the training data")
    return inputs, manifest


def expected_contract(inputs):
    return {
        "component_id": "component.dataMining.Sonn",
        "scope": "offline_invariants_native_contract_not_checked",
        "settings": {
            "network": "kohonen", "topology": "1D", "size_x": 3, "seed": 42,
            "used_fields": ["X", "Y"], "normalization": "none",
        },
        "distance_absolute_tolerance": 1e-6,
        "same_model_absolute_tolerance": 1e-8,
        "outputs": {
            "partition": {
                "ordered": True,
                "columns": columns((("ClusterId", "integer"), ("NodeId", "integer"),
                                    ("Distance", "real"), *SOURCE_COLUMNS)),
            },
            "coordinates": {
                "ordered": False,
                "columns": columns((("NodeId", "integer"), ("ClusterId", "integer"),
                                    *SOURCE_COLUMNS[1:])),
            },
        },
        "phases": PHASES,
        "optional_phases": {FINAL_HOLDOUT_PHASE: "holdout.csv", COLD_PHASE: "holdout.csv"},
        "inputs": inputs,
    }


def typed_rows(snapshot, role, contract, count):
    require(snapshot["columns"] == contract["outputs"][role]["columns"], f"{role}: column schema")
    rows = snapshot["rows"]
    require(isinstance(rows, list) and len(rows) == count, f"{role}: row count")
    schema = contract["outputs"][role]["columns"]
    for row in rows:
        require(isinstance(row, list) and len(row) == len(schema), f"{role}: row width")
        for value, field in zip(row, schema):
            valid = (type(value) is int if field["type"] == "integer"
                     else type(value) in (float, int) and math.isfinite(value))
            require(valid, f"{role}: {field['name']} type")
    return rows


def verify_geometry(snapshot, source_rows, contract):
    weights = typed_rows(snapshot["coordinates"], "coordinates", contract,
                         contract["settings"]["size_x"])
    by_node = {node: (cluster, wx, wy) for node, cluster, wx, wy in weights}
    require(len(by_node) == len(weights), "coordinates: duplicate node IDs")
    partition = typed_rows(snapshot["partition"], "partition", contract, len(source_rows))
    require([row[3:] for row in partition] == source_rows, "partition: changed or reordered source rows")
    tolerance = contract["distance_absolute_tolerance"]
    for cluster, node, distance, row_id, x, y in partition:
        require(node in by_node, f"RowID {row_id}: unknown winner")
        require(cluster == by_node[node][0], f"RowID {row_id}: winner cluster disagrees")
        distances = {n: math.hypot(x - wx, y - wy) for n, (_, wx, wy) in by_node.items()}
        require(distance >= 0 and math.isclose(distance, distances[node], rel_tol=0, abs_tol=tolerance),
                f"RowID {row_id}: incorrect distance")
        require(distances[node] <= min(distances.values()) + tolerance,
                f"RowID {row_id}: winner is not a nearest node")
    return by_node, partition


def same_coordinates(first, second, tolerance):
    return all(math.isclose(a, b, rel_tol=0, abs_tol=tolerance) for a, b in zip(first, second))


def check_observed(captures, contract):
    phases = dict(contract["phases"])
    comparisons = [("repeat", "initial"), ("holdout", "repeat")]
    if captures.keys() & contract["optional_phases"].keys():
        phases.update(contract["optional_phases"])
        comparisons.extend([
            (FINAL_HOLDOUT_PHASE, "replacement"),
            (COLD_PHASE, "replacement"),
            (COLD_PHASE, FINAL_HOLDOUT_PHASE),
        ])
    require(captures.keys() == phases.keys(), "observation has missing or unexpected phases")
    initial = captures["initial"]
    for phase, capture in captures.items():
        for key in ("node_id", "import_node_id"):
            require(isinstance(capture[key], str) and capture[key].strip(), f"{phase}: missing {key}")
        require(capture["node_id"] == initial["node_id"], f"{phase}: expected the same network")
    for phase, reference in (
        ("repeat", "initial"), ("replacement", "initial"),
        (FINAL_HOLDOUT_PHASE, "holdout"), (COLD_PHASE, FINAL_HOLDOUT_PHASE),
    ):
        if phase in captures:
            require(captures[phase]["import_node_id"] == captures[reference]["import_node_id"],
                    f"{phase}: expected the same import")

    verified = {}
    for phase, filename in phases.items():
        try:
            verified[phase] = verify_geometry(captures[phase], contract["inputs"][filename]["rows"], contract)
        except ValueError as error:
            raise ValueError(f"{phase}: {error}") from error

    tolerance = contract["same_model_absolute_tolerance"]
    previous_centers = [weights[1:] for weights in verified["holdout"][0].values()]
    replacement_centers = [weights[1:] for weights in verified["replacement"][0].values()]
    require(not any(
        all(same_coordinates(before, after, tolerance)
            for before, after in zip(previous_centers, reordered))
        for reordered in permutations(replacement_centers)
    ), "replacement: model coordinates match the previous model")

    for phase, reference in comparisons:
        weights, partition = verified[phase]
        previous_weights, previous_partition = verified[reference]
        require(weights.keys() == previous_weights.keys()
                and all(cluster == previous_weights[node][0]
                        and same_coordinates((x, y), previous_weights[node][1:], tolerance)
                        for node, (cluster, x, y) in weights.items()), f"{phase}: model weights or IDs changed")
        if phases[phase] == phases[reference]:
            require(all(row[:2] == before[:2]
                        and math.isclose(row[2], before[2], rel_tol=0, abs_tol=tolerance)
                        for row, before in zip(partition, previous_partition)),
                    f"{phase}: same input and model produced different assignments")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true", help="regenerate expected.json and the fixture manifest")
    mode.add_argument("--check", action="store_true", help="verify the frozen fixture files")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    parser.add_argument("--observed", type=Path, help="also check a normalized observation JSON")
    args = parser.parse_args()
    if args.observed and not args.check:
        parser.error("--observed requires --check")

    try:
        inputs, manifest = load_fixtures()
        contract = expected_contract(inputs)
        for path, document, name in ((args.expected, contract, "EXPECTED"), (MANIFEST, manifest, "MANIFEST")):
            content = render(document).encode("utf-8")
            if args.write:
                path.write_bytes(content)
            else:
                require(path.read_bytes() == content, f"ORACLE_{name}_MISMATCH")
        if args.observed:
            check_observed(json.loads(args.observed.read_text(encoding="utf-8")), contract)
            print("SONN_OBSERVED_INVARIANTS_OK")
        elif args.check:
            print("SONN_FIXTURE_ORACLE_OK")
    except (ValueError, KeyError, TypeError, AttributeError, OSError, csv.Error, OverflowError) as error:
        print(f"SONN_ORACLE_ERROR: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
