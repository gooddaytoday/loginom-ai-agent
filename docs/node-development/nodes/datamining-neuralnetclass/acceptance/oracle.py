#!/usr/bin/env python3
"""Compute Stage 0 expectations from the CSV inputs without Loginom."""

import argparse
from collections import Counter
import csv
from decimal import Decimal, InvalidOperation
import hashlib
import io
import json
from math import isclose, isfinite
from pathlib import Path
import sys


HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
MANIFEST = HERE.parent / "fixtures" / "manifest.json"
INPUT_COLUMNS = (
    ("RowID", "integer"), ("X", "real"), ("Y", "real"),
    ("Class", "string"), ("IsTest", "boolean"),
)
PROFILE_FILES = ("train.csv", "holdout.csv", "replace.csv")
BOUNDARY_FILES = ("empty.csv", "null.csv", "invalid.csv")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def encode(value):
    return json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def load_fixtures():
    paths = (*PROFILE_FILES, *BOUNDARY_FILES, *(f"binary/{name}" for name in PROFILE_FILES))
    require(
        sorted(path.relative_to(DATA).as_posix() for path in DATA.rglob("*") if path.is_file())
        == sorted(paths), "unexpected fixture paths",
    )
    tables = {}
    files = {}
    for name in paths:
        raw = (DATA / name).read_bytes()
        header, *rows = csv.reader(io.StringIO(raw.decode("utf-8"), newline=""), strict=True)
        require(header == [name for name, _ in INPUT_COLUMNS], f"{name}: wrong column names or order")
        require(all(len(row) == len(header) for row in rows), f"{name}: wrong row width")
        tables[name] = rows
        files[name] = {"rows": len(rows), "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    manifest = {
        "format": {"encoding": "UTF-8", "delimiter": ",", "decimal": ".", "null": "?",
                   "header": True, "boolean_literals": ["false", "true"]},
        "columns": [{"name": name, "type": kind} for name, kind in INPUT_COLUMNS],
        "generators": {"python": ">=3.9", "third_party_dependencies": []},
        "files": files,
    }
    return tables, manifest


def typed_rows(raw_rows, *, labels, is_test):
    flag = "true" if is_test else "false"
    rows = []
    for row_id, x, y, label, value in raw_rows:
        point = (Decimal(x), Decimal(y))
        require(all(coord.is_finite() for coord in point), "predictors must be finite")
        require(label in labels and value == flag, "unexpected class or IsTest")
        rows.append((int(row_id), point, label))
    ids = [row[0] for row in rows]
    require(len(ids) == len(set(ids)) and all(row_id > 0 for row_id in ids), "invalid or repeated RowID")
    return rows


def predict(source, holdout):
    predictions = []
    for row_id, (x, y), _ in holdout:
        distances = [((sx - x) ** 2 + (sy - y) ** 2, label) for _, (sx, sy), label in source]
        nearest = min(distance for distance, _ in distances)
        labels = {label for distance, label in distances if distance == nearest}
        require(len(labels) == 1, f"ambiguous reference label for RowID {row_id}")
        predictions.append([row_id, labels.pop()])
    return predictions


def expectations(tables, manifest):
    train = tables["train.csv"]
    null_rows = [row.copy() for row in train]
    null_rows[0][1] = "?"
    null_rows[1][3] = "?"
    null_rows[2][3] = ""
    invalid_rows = [row.copy() for row in train]
    invalid_rows[0][1] = "text"
    require(tables["empty.csv"] == [], "empty fixture must have only the header")
    require(tables["null.csv"] == null_rows, "NULL and empty-string cases differ from contract")
    require(tables["invalid.csv"] == invalid_rows, "invalid type case differs from contract")

    profiles = {}
    for profile, prefix, labels in (("multiclass", "", "ABC"), ("binary", "binary/", "AB")):
        if prefix:
            for name in PROFILE_FILES:
                projection = [
                    [row_id, x, y, "A" if label == "C" else label, flag]
                    for row_id, x, y, label, flag in tables[name]
                ]
                require(tables[prefix + name] == projection, f"{name}: wrong binary projection")

        train_file, holdout_file, replace_file = (prefix + name for name in PROFILE_FILES)
        initial = typed_rows(tables[train_file], labels=labels, is_test=False)
        holdout = typed_rows(tables[holdout_file], labels=labels, is_test=True)
        replacement = typed_rows(tables[replace_file], labels=labels, is_test=False)
        require(len(initial) == len(replacement) == 36 and len(holdout) == 9, "wrong fixture cardinality")
        train_ids = [row[0] for row in initial]
        require(train_ids == [row[0] for row in replacement], "replacement changed train IDs or order")
        require(set(train_ids).isdisjoint(row[0] for row in holdout), "train and holdout overlap")

        initial_rows = predict(initial, holdout)
        retrained_rows = predict(replacement, holdout)
        require(initial_rows == [[row_id, actual] for row_id, _, actual in holdout],
                "initial predictions disagree with holdout truth")
        require(initial_rows != retrained_rows, "replacement does not distinguish a stale model")

        profiles[profile] = {
            "holdout": {"input": holdout_file, "rows": len(holdout)},
            "runs": {
                name: {
                    "fit_input": fit_file,
                    "fit_sha256": manifest["files"][fit_file]["sha256"],
                    "train_rows": len(fit_rows),
                    "train_class_counts": dict(sorted(Counter(row[2] for row in fit_rows).items())),
                    "rows": result,
                }
                for name, fit_file, fit_rows, result in (
                    ("initial", train_file, initial, initial_rows),
                    ("retrained", replace_file, replacement, retrained_rows),
                )
            },
        }

    return {
        "component_id": "component.dataMining.NeuralnetClass",
        "ordered": True,
        "columns": [{"name": "RowID", "type": "integer"}, {"name": "PredictedClass", "type": "string"}],
        "posterior": {"type": "real", "finite": True, "min": 0.0, "max": 1.0, "reopen_atol": 1e-8},
        "profiles": profiles,
        "external_effects": [],
    }


def check_readback(actual, expected, manifest):
    require(isinstance(actual, dict), "readback must be an object")
    profile_name = actual.get("profile")
    profiles = expected["profiles"]
    require(isinstance(profile_name, str) and profile_name in profiles, "unknown readback profile")
    profile = profiles[profile_name]
    posterior = expected["posterior"]
    require(actual.get("columns") == [*expected["columns"], {"name": "Posterior", "type": "real"}],
            "wrong readback column names, types or order")
    holdout_file = profile["holdout"]["input"]
    require(actual.get("holdout_sha256") == manifest["files"][holdout_file]["sha256"], "wrong holdout")
    runs = actual.get("runs")
    require(isinstance(runs, dict) and set(runs) == {"initial", "before_teach", "retrained", "reopened"},
            "expected initial, before_teach, retrained and reopened readbacks")

    sample_counts = ("TotalSamples", "TotalSelectedSamples", "TrainSamples")
    summary_counts = {*sample_counts, "GTestDF_X", "GTestDF_Y"}
    summary_metrics = {"TrainRMSError", "TrainClsErrorPercentage", "TrainAvgCE"} | {
        f"{metric}_{field}" for field in ("X", "Y") for metric in ("GTest", "GTestPValue", "MutualInf")
    }
    for name, run in runs.items():
        fit_stage = "initial" if name in ("initial", "before_teach") else "retrained"
        reference = profile["runs"][fit_stage]
        require(isinstance(run, dict), f"{name}: readback must be an object")
        require(run.get("fit_sha256") == reference["fit_sha256"], f"{name}: wrong training source")
        count = run.get("train_rows")
        require(type(count) is int and count == reference["train_rows"], f"{name}: wrong train count")
        for key in ("node_id", "execution_id"):
            require(isinstance(run.get(key), str) and run[key].strip(), f"{name}: missing {key}")
        require(run["execution_id"] != run["node_id"], f"{name}: execution_id aliases node_id")
        require(run.get("mode") == "apply", f"{name}: mode must be apply")
        require(run.get("settings_applied") is False, f"{name}: settings must remain unapplied")
        require(run.get("draft_discarded") is True, f"{name}: draft discard must be confirmed")
        require(run.get("training") == {"status": "not_requested"}, f"{name}: training must be not_requested")
        if name != "retrained":
            require("retrain" not in run, f"{name}: unexpected retraining")

        summary = run.get("summary")
        require(isinstance(summary, dict), f"{name}: missing Summary")
        require(summary.get("execution_id") == run["execution_id"], f"{name}: Summary belongs to a different execution")
        values = summary.get("values")
        require(isinstance(values, dict) and set(values) == summary_counts | summary_metrics
                and all(type(values[key]) is int for key in summary_counts)
                and all(type(values[key]) is int or (type(values[key]) is float and isfinite(values[key]))
                        for key in summary_metrics),
                f"{name}: invalid Summary values")
        for key in sample_counts:
            require(values[key] == reference["train_rows"], f"{name}: wrong Summary {key}")
        rows = run.get("rows")
        require(isinstance(rows, list) and len(rows) == len(reference["rows"]), f"{name}: wrong row count")
        for row, exact in zip(rows, reference["rows"]):
            require(isinstance(row, list) and len(row) == 3, f"{name}: wrong row width")
            row_id, label, probability = row
            require(type(row_id) is int and isinstance(label, str) and [row_id, label] == exact,
                    f"{name}: RowID or prediction differs from the ordered reference")
            require(type(probability) in (int, float)
                    and posterior["min"] <= probability <= posterior["max"] and isfinite(probability), f"{name}: invalid posterior")

    first, before_teach = runs["initial"], runs["before_teach"]
    retrained, reopened = runs["retrained"], runs["reopened"]
    require(all(run["node_id"] == first["node_id"] for run in runs.values()), "node replaced")
    apply_ids = {run["execution_id"] for run in runs.values()}
    require(len(apply_ids) == len(runs), "Apply reused an execution")

    require(before_teach.get("rows_execution_id") == before_teach["execution_id"],
            "before_teach: predictions belong to a different execution")
    require(first["rows"] == before_teach["rows"], "predictions changed before Teach")
    require(first["summary"]["values"] == before_teach["summary"]["values"], "Summary changed before Teach")

    # The normalized evidence lists the observed actions between before_teach and retrained.
    actions = retrained.get("retrain")
    diagnostic = "retrained: expected explicit Deactivate then Teach"
    require(isinstance(actions, list) and len(actions) == 2 and all(isinstance(step, dict) for step in actions),
            diagnostic)
    deactivation, teach = actions
    teach_id = teach.get("execution_id")
    require(deactivation.get("action") == "deactivate" and deactivation.get("node_id") == first["node_id"]
            and deactivation.get("verified") is True
            and teach.get("action") == "teach" and teach.get("node_id") == first["node_id"]
            and teach.get("status") == "trained" and teach.get("fit_sha256") == retrained["fit_sha256"]
            and isinstance(teach_id, str) and teach_id.strip() and teach_id not in apply_ids | {first["node_id"]},
            diagnostic)
    replacement = before_teach.get("source_replacement")
    require(isinstance(replacement, dict) and replacement.get("sha256") == retrained["fit_sha256"],
            "before_teach: expected replacement source")
    # These positions come from the warm observation log, independent of JSON key order.
    events = (first, replacement, before_teach, deactivation, teach, retrained)
    positions = [event.get("event_index") for event in events]
    require(all(type(position) is int and position >= 0 for position in positions)
            and all(earlier < later for earlier, later in zip(positions, positions[1:])),
            "expected ordered source replacement, Apply, Deactivate and Teach")

    require(retrained["summary"]["values"] == reopened["summary"]["values"], "Summary changed after reopen")
    require(all(isclose(row[2], cold_row[2], rel_tol=0.0, abs_tol=posterior["reopen_atol"])
                for row, cold_row in zip(retrained["rows"], reopened["rows"])),
            "posterior changed after reopen")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="compare the recomputed JSON files")
    mode.add_argument("--manifest", action="store_true", help="print the fixture manifest")
    mode.add_argument("--actual", type=Path, help="verify a normalized readback against the frozen reference")
    args = parser.parse_args()
    try:
        tables, manifest = load_fixtures()
        expected = expectations(tables, manifest)
        if args.check or args.actual:
            require((HERE / "expected.json").read_bytes() == encode(expected).encode("utf-8"),
                    "expected.json differs from the computed reference")
            require(MANIFEST.read_bytes() == encode(manifest).encode("utf-8"),
                    "fixtures/manifest.json differs from the computed fixture metadata")
            if args.actual:
                check_readback(json.loads(args.actual.read_text(encoding="utf-8")), expected, manifest)
                print("oracle: normalized readback matches")
            else:
                print("oracle: expected.json and fixture manifest match")
        else:
            sys.stdout.write(encode(manifest if args.manifest else expected))
    except (OSError, ValueError, InvalidOperation, csv.Error) as error:
        print(f"oracle: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
