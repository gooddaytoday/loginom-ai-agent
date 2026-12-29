#!/usr/bin/env python3
"""Compute the Stage 0 linear reference from CSVs, independently of Loginom."""

import argparse
import csv
from fractions import Fraction
from hashlib import sha256
import json
from math import isfinite, sqrt
from pathlib import Path
import sys


HERE = Path(__file__).resolve().parent
NODE_TYPE = "datamining.neural_net_reg"
PREDICTION = "Y_predicted"
INPUT_COLUMNS = {"RowID": "integer", "X": "real", "Y": "real", "IsTest": "boolean"}
RMSE_LIMIT = 1e-3


def read_rows(node_dir, filename, is_test):
    with (node_dir / "acceptance" / "data" / filename).open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, []) != list(INPUT_COLUMNS):
            raise ValueError(f"{filename}: unexpected headers or column order")
        rows = []
        for row_id, x, y, flag in reader:
            if flag != str(is_test).lower():
                raise ValueError(f"{filename}: incorrect IsTest flag")
            rows.append((int(row_id), Fraction(x), Fraction(y), is_test))
    if not rows or len({row[0] for row in rows}) != len(rows):
        raise ValueError(f"{filename}: missing or duplicate RowID")
    return rows


def fit_linear(rows):
    x_mean = sum(row[1] for row in rows) / len(rows)
    y_mean = sum(row[2] for row in rows) / len(rows)
    variance = sum((x - x_mean) ** 2 for _, x, _, _ in rows)
    slope = sum((x - x_mean) * (y - y_mean) for _, x, y, _ in rows) / variance
    return slope, y_mean - slope * x_mean


def table(rows, fit):
    slope, intercept = fit
    return {
        "output_node_type": NODE_TYPE,
        "output_port": 0,
        "ordered": True,
        "column_order": "exact",
        "columns": [
            {"name": PREDICTION, "label": "Y|Прогноз", "type": "real"}
        ] + [
            {"name": name, "label": name, "type": kind}
            for name, kind in INPUT_COLUMNS.items()
        ],
        "rows": [
            {"RowID": key, "X": float(x), "Y": float(y), "IsTest": flag,
             PREDICTION: float(slope * x + intercept)}
            for key, x, y, flag in rows
        ],
    }


def compute(node_dir):
    train = read_rows(node_dir, "train.csv", False)
    holdout = read_rows(node_dir, "holdout.csv", True)
    replace = read_rows(node_dir, "replace.csv", False)
    if {r[0] for r in holdout} & {r[0] for r in train + replace}:
        raise ValueError("holdout overlaps training RowIDs")
    if [(r[0], r[1]) for r in train] != [(r[0], r[1]) for r in replace]:
        raise ValueError("replacement changed RowID or X")
    initial_fit, replacement_fit = fit_linear(train), fit_linear(replace)
    if initial_fit == replacement_fit:
        raise ValueError("replacement must distinguish a stale model")

    final = table(replace, replacement_fit)
    # This per-cell cold bound is necessary for the aggregate RMSE limit.
    prediction_column = next(column for column in final["columns"] if column["name"] == PREDICTION)
    prediction_column["tolerance"] = {"abs": sqrt(len(replace)) * RMSE_LIMIT}
    return {
        "package_path": "/own/datamining-neuralnetreg.lgp",
        "nodes": [{"type": NODE_TYPE}],
        "outputs": [final],
        "checkpoints": {
            "initial_train": table(train, initial_fit),
            "holdout": table(holdout, initial_fit),
        },
        "rmse_limit": RMSE_LIMIT,
    }


def verify_table(actual, reference):
    columns = [{k: c[k] for k in ("name", "label", "type")} for c in reference["columns"]]
    if not isinstance(actual, dict) or actual["columns"] != columns or len(actual["rows"]) != len(reference["rows"]):
        raise ValueError("output schema, field order or row count differs")
    errors, relative = [], []
    for row, wanted in zip(actual["rows"], reference["rows"]):
        if not isinstance(row, dict) or row.keys() != wanted.keys():
            raise ValueError("output field names differ")
        for key in ("RowID", "IsTest"):
            if type(row[key]) is not type(wanted[key]) or row[key] != wanted[key]:
                raise ValueError(f"{key}: type, value or row order differs")
        for key in ("X", "Y", PREDICTION):
            if type(row[key]) not in (int, float) or not isfinite(row[key]):
                raise ValueError(f"{key}: expected a finite real value")
        if (row["X"], row["Y"]) != (wanted["X"], wanted["Y"]):
            raise ValueError("source values differ")
        error = abs(row[PREDICTION] - wanted["Y"])
        errors.append(error)
        if wanted["Y"] != 0:
            relative.append(error / abs(wanted["Y"]))
    rmse = sqrt(sum(error ** 2 for error in errors) / len(errors))
    if rmse > RMSE_LIMIT:
        raise ValueError(f"RMSE {rmse:.8g} exceeds {RMSE_LIMIT}")
    return {
        "rmse": rmse,
        "mae": sum(errors) / len(errors),
        "mean_relative_error_ratio": sum(relative) / len(relative) if relative else None,
        "zero_targets": len(errors) - len(relative),
    }


def verify_manifest(node_dir):
    path = node_dir / "fixtures" / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    data_dir = node_dir / "acceptance" / "data"
    if {p.name for p in data_dir.iterdir()} != set(manifest["files"]):
        raise ValueError("fixture inventory differs")
    for filename, metadata in manifest["files"].items():
        contents = (data_dir / filename).read_bytes()
        if len(contents) != metadata["bytes"] or sha256(contents).hexdigest() != metadata["sha256"]:
            raise ValueError(f"{filename}: fixture bytes differ from manifest")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-dir", type=Path, default=HERE.parent)
    parser.add_argument("--expected", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--actual", type=Path)
    args = parser.parse_args()
    try:
        verify_manifest(args.node_dir)
        expected = compute(args.node_dir)
        serialized = json.dumps(expected, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        if args.check:
            path = args.expected or args.node_dir / "acceptance" / "expected.json"
            if path.read_bytes() != serialized.encode("utf-8"):
                raise ValueError("expected.json differs from the computed reference")
            print("NEURALNETREG_ORACLE_OK")
        elif args.actual:
            actual = json.loads(args.actual.read_text(encoding="utf-8"))
            if len(actual["outputs"]) != 1 or actual["checkpoints"].keys() != expected["checkpoints"].keys():
                raise ValueError("unexpected set of checkpoints or outputs")
            metrics = {
                name: verify_table(actual["checkpoints"][name], reference)
                for name, reference in expected["checkpoints"].items()
            }
            train_samples = actual["checkpoints"]["holdout"].get("TrainSamples")
            expected_train_samples = len(expected["checkpoints"]["initial_train"]["rows"])
            if type(train_samples) is not int or train_samples != expected_train_samples:
                raise ValueError(f"checkpoints.holdout.TrainSamples: expected integer {expected_train_samples}")
            metrics["replacement"] = verify_table(actual["outputs"][0], expected["outputs"][0])
            print(json.dumps(metrics, indent=2))
        else:
            print(serialized, end="")
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError, csv.Error) as error:
        print(f"ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
