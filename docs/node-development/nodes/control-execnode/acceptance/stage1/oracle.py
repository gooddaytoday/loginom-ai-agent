#!/usr/bin/env python3
"""Compute the complete Stage 1 expectations from the three CSV inputs."""

import argparse
import csv
import hashlib
import io
import json
import re
from pathlib import Path


STAGE = Path(__file__).resolve().parent
FIXTURES = STAGE.parents[1] / "fixtures"
COLUMNS = [
    {"name": "Y", "label": "Результат", "type": "integer"},
    {"name": "X", "label": "X", "type": "integer"},
]


def read_input(name, manifest):
    payload = (STAGE / "data" / name).read_bytes()
    record = manifest["files"][name]
    if len(payload) != record["bytes"] or hashlib.sha256(payload).hexdigest() != record["sha256"]:
        raise ValueError(f"{name}: input bytes differ from fixtures/manifest.json")
    if payload != (FIXTURES / name).read_bytes():
        raise ValueError(f"{name}: input differs from fixture")
    reader = csv.reader(io.StringIO(payload.decode("utf-8"), newline=""), strict=True)
    if next(reader, None) != ["X"]:
        raise ValueError(f"{name}: expected exactly one field, X")
    values = []
    for row in reader:
        if len(row) != 1 or re.fullmatch(r"[+-]?[0-9]+", row[0]) is None:
            raise ValueError(f"{name}: Stage 1 X must be a non-null integer")
        values.append(int(row[0]))
    if len(values) != record["rows"]:
        raise ValueError(f"{name}: unexpected row count")
    return values


def output_rows(values):
    return [{"Y": value + 1, "X": value} for value in values]


def expected():
    manifest = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
    base = read_input("base.csv", manifest)
    initial = read_input("new-input.csv", manifest)
    replacement = read_input("replace.csv", manifest)

    return {
        "package_path": "{{PACKAGE_PATH}}",
        "nodes": [
            {"type": "imports.text"},
            {"type": "transform.calculator"},
            {"type": "control.exec_node"},
        ],
        "outputs": [{
            "output_node_type": "control.exec_node",
            "output_node_label": "Повторный расчёт",
            "output_port": 0,
            "ordered": True,
            "column_order": "exact",
            "columns": COLUMNS,
            "rows": output_rows(replacement),
        }],
        "execnode_stage1": {
            "base": {
                "label": "Расчёт",
                "description": "Основной источник",
                "upstream_label": "Базовые данные",
                "expression": "X+1",
            },
            "decoy": {
                "label": "Расчёт",
                "description": "Контрольный дубль",
                "upstream_label": "Базовые данные",
                "expression": "X+2",
            },
            "base_input_rows": [{"X": value} for value in base],
            "exec_node": {
                "label": "Повторный расчёт",
                "save_own_configuration": False,
                "input": {"source_label": "Новые данные", "source_port": 0, "target_port": 0},
                "output_port": 0,
            },
            "initial": {"input": "new-input.csv", "rows": output_rows(initial)},
            "replacement_input": "replace.csv",
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare against the committed expected.json")
    args = parser.parse_args()
    target = STAGE / "expected.json"
    frozen = (json.dumps(expected(), ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if args.check:
        if not target.is_file() or target.read_bytes() != frozen:
            parser.exit(1, "expected.json differs from the independent Stage 1 calculation\n")
        print("PASS: expected.json matches the independent Stage 1 calculation")
    else:
        target.write_bytes(frozen)


if __name__ == "__main__":
    main()
