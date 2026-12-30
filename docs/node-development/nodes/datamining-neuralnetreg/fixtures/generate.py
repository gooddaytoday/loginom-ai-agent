#!/usr/bin/env python3
"""Regenerate the Stage 0 CSV fixtures and their manifest using the standard library."""

import argparse
import csv
from decimal import Decimal
from hashlib import sha256
import io
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("node_dir", type=Path)
    args = parser.parse_args()
    header = ("RowID", "X", "Y", "IsTest")
    types = ("integer", "real", "real", "boolean")
    grid = [Decimal(i) / 10 for i in range(-20, 21)]
    train = [(i, f"{x:.1f}", f"{2*x+3:.1f}", "false") for i, x in enumerate(grid, 1)]
    holdout = [
        (i, format(x, "f"), format(2*x+3, "f"), "true")
        for i, x in enumerate(map(Decimal, ("-1.75", "-0.25", "1.25", "1.75")), 101)
    ]
    replace = [(i, f"{x:.1f}", f"{11-x:.1f}", "false") for i, x in enumerate(grid, 1)]
    missing = [(1, "?", train[0][2], "false"), (2, train[1][1], "?", "false"), *train[2:]]
    invalid = [(1, train[0][1], "not-numeric", "false"), (2, train[1][1], "", "false"), *train[2:]]
    fixtures = {
        "train.csv": train, "holdout.csv": holdout, "replace.csv": replace,
        "empty.csv": [], "null.csv": missing, "invalid.csv": invalid,
    }

    manifest = {
        "format": {
            "encoding": "UTF-8", "header": True, "delimiter": ",",
            "decimal": ".", "null": "?", "empty": "", "record_separator": "LF",
        },
        "dependencies": {"python": ">=3.10", "external": []},
        "files": {},
    }
    for name, rows in fixtures.items():
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)
        path = args.node_dir / "acceptance" / "data" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        contents = buffer.getvalue().encode("utf-8")
        path.write_bytes(contents)
        columns = (*types[:2], "string", types[3]) if name == "invalid.csv" else types
        manifest["files"][name] = {
            "columns": [{"name": field, "type": kind} for field, kind in zip(header, columns)],
            "rows": len(rows),
            "bytes": len(contents),
            "sha256": sha256(contents).hexdigest(),
        }

    path = args.node_dir / "fixtures" / "manifest.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
