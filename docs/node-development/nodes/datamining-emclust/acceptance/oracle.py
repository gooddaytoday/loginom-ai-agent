#!/usr/bin/env python3
"""Generate and check the independent EM fixture reference."""
import argparse
import csv
from hashlib import sha256
import json
from math import exp, fsum, isfinite, log
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
FIELDS = ["RowID", "X", "Y"]
COUNTS = {
    "points": 16, "replace": 16, "holdout": 2, "probe": 2,
    "empty": 0, "null": 3, "invalid": 3,
}


def read_inputs():
    tables = {}
    files = {}
    for name, count in COUNTS.items():
        filename = f"{name}.csv"
        raw = (HERE / "data" / filename).read_bytes()
        header, *rows = csv.reader(raw.decode("utf-8").splitlines(), strict=True)
        if header != FIELDS or len(rows) != count or any(len(row) != 3 for row in rows):
            raise ValueError(f"{filename}: unexpected columns or row count")

        types = ["integer", "string" if name == "invalid" else "real", "real"]
        table = []
        for row_id, x, y in rows:
            if name == "null" and x in ("?", ""):
                x = None if x == "?" else ""
            elif name != "invalid":
                x = float(x)
            y = float(y)
            if not isfinite(y) or (isinstance(x, float) and not isfinite(x)):
                raise ValueError(f"{filename}: nonfinite coordinate")
            table.append([int(row_id), x, y])
        if len({row[0] for row in table}) != count:
            raise ValueError(f"{filename}: repeated RowID")
        tables[name] = table
        files[filename] = {
            "types_in_column_order": types,
            "rows": count,
            "bytes": len(raw),
            "sha256": sha256(raw).hexdigest(),
        }

    if [row[0] for row in tables["replace"]] != [row[0] for row in tables["points"]]:
        raise ValueError("replacement changed RowID or input order")
    seen_ids = {row[0] for row in tables["points"]}
    for name in ("holdout", "probe"):
        ids = {row[0] for row in tables[name]}
        if ids & seen_ids:
            raise ValueError(f"{name}.csv: overlapping RowID")
        seen_ids.update(ids)
    return tables, files


def reference_mixture(rows):
    # The unique largest X gap separates the deliberately disjoint fixture clouds.
    ordered = sorted(rows, key=lambda row: row[1])
    gaps = [right[1] - left[1] for left, right in zip(ordered, ordered[1:])]
    split = gaps.index(max(gaps)) + 1
    if gaps.count(max(gaps)) != 1 or min(split, len(rows) - split) < 2:
        raise ValueError("no unique separating gap between two nontrivial clouds")

    mixture = []
    for group in (ordered[:split], ordered[split:]):
        xs, ys = zip(*(row[1:] for row in group))
        center = [fsum(axis) / len(group) for axis in (xs, ys)]
        variance = [
            fsum((value - mean) ** 2 for value in axis) / len(group)
            for axis, mean in zip((xs, ys), center)
        ]
        if min(variance) <= 0:
            raise ValueError("reference cloud has zero variance")
        mixture.append((center, variance, len(group) / len(rows)))
    return mixture


def assign(rows, mixture):
    result = []
    for row_id, x, y in rows:
        scores = [
            log(weight) - 0.5 * fsum(
                log(var) + (value - mean) ** 2 / var
                for value, mean, var in zip((x, y), center, variance)
            )
            for center, variance, weight in mixture
        ]
        cluster = max(range(len(scores)), key=scores.__getitem__)
        probability = 1.0 / fsum(exp(score - scores[cluster]) for score in scores)
        result.append([row_id, x, y, cluster, round(probability, 12)])
    return result


def reference_outputs(tables):
    original = reference_mixture(tables["points"])
    replacement = reference_mixture(tables["replace"])
    holdout = assign(tables["holdout"], original)
    holdout_after_refit = assign(tables["holdout"], replacement)
    if [row[3] for row in holdout] == [row[3] for row in holdout_after_refit]:
        raise ValueError("holdout does not distinguish the original and replacement models")

    return {
        "kind": "independent_fixture_reference",
        "studio_contract": "not_checked",
        "studio_probability_accuracy": "not_checked",
        "requested_settings": {"clusters": 2, "seed": 42, "normalization": "none",
                               "independent_variables": True, "median_modification": False},
        "comparison": {
            "assignment_order": "input_row_order",
            "model_center_order": "ascending_center_x",
            "cluster_ids": "zero_based_after_center_ordering",
            "center_atol": 0.001,
            "saved_model_repeat_atol": 0.00000001,
        },
        "schemas": {
            "assignments": list(zip(FIELDS + ["Cluster", "Probability"],
                                    ["integer", "real", "real", "integer", "real"])),
            "model_centers": [("Cluster", "integer"), ("X", "real"), ("Y", "real")],
        },
        "points": {
            "assignments": assign(tables["points"], original),
            "model_centers": [[index, *center] for index, (center, _, _) in enumerate(original)],
        },
        "holdout_saved_model": {"assignments": holdout},
        "probe_saved_model": {"assignments": assign(tables["probe"], original)},
        "replace_retrained": {
            "assignments": assign(tables["replace"], replacement),
            "model_centers": [[index, *center] for index, (center, _, _) in enumerate(replacement)],
        },
        "holdout_retrained_model": {"assignments": holdout_after_refit},
        "boundary_inputs": {name: tables[name] for name in ("empty", "null", "invalid")},
    }


def render(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--manifest", action="store_true", help="print the fixture manifest")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        tables, files = read_inputs()
        manifest = render({
            "directory": "../acceptance/data",
            "encoding": "UTF-8", "line_ending": "LF", "delimiter": ",",
            "decimal_separator": ".", "null_marker": "?", "empty_field": "",
            "columns_in_order": FIELDS, "generator_runtime": "CPython 3.14.4, standard library",
            "files": files,
        })
        expected = render(reference_outputs(tables))
        if args.check:
            for path, computed in ((args.expected, expected), (HERE / "../fixtures/manifest.json", manifest)):
                if path.read_bytes() != computed:
                    raise ValueError(f"{path.name}: differs from recomputed fixture reference")
            print("EMCLUST_ORACLE_OK")
        else:
            sys.stdout.buffer.write(manifest if args.manifest else expected)
    except (OSError, ValueError, csv.Error) as error:
        print(f"EMCLUST_ORACLE_MISMATCH: {error.strerror if isinstance(error, OSError) else error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
