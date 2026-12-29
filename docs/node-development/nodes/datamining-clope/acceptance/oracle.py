#!/usr/bin/env python3
"""Compute the offline CLOPE reference for the five-transaction Stage 1 fixture."""

import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal, localcontext
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
NODE_TYPE = "datamining.clope"
REPULSION = Decimal("2.6")
PRECISION = 40


def read_transactions():
    transactions = defaultdict(list)
    with (DATA / "transactions.csv").open(encoding="utf-8", newline="") as source:
        rows = csv.reader(source, strict=True)
        if next(rows, None) != ["Transaction", "Item"]:
            raise ValueError("transactions.csv must start with Transaction,Item")
        pairs = set()
        for transaction, item in rows:
            if transaction in {"", "?"} or item in {"", "?"} or (transaction, item) in pairs:
                raise ValueError("the primary fixture requires nonempty, unique transaction-item pairs")
            pairs.add((transaction, item))
            transactions[transaction].append(item)
    if len(transactions) != 5:
        raise ValueError("the exhaustive reference requires the five fixture transactions")
    return transactions


def partitions(ids):
    if not ids:
        yield ()
        return
    first, *rest = ids
    for partition in partitions(rest):
        yield ((first,), *partition)
        for index, group in enumerate(partition):
            yield (*partition[:index], (first, *group), *partition[index + 1:])


def measures(group, transactions):
    items = Counter(item for transaction in group for item in transactions[transaction])
    return {"N": len(group), "W": len(items), "S": sum(items.values())}


def profit(statistics):
    numerators_by_width = Counter()
    for row in statistics:
        numerators_by_width[row["W"]] += row["S"] * row["N"]
    with localcontext() as context:
        context.prec = PRECISION
        terms = [Decimal(numerator) / Decimal(width) ** REPULSION
                 for width, numerator in sorted(numerators_by_width.items())]
        return sum(terms) / sum(row["N"] for row in statistics)


def table(port, columns, rows):
    return {
        "output_node_type": NODE_TYPE,
        "output_port": port,
        "column_order": "exact",
        "ordered": False,
        "columns": [
            {"name": name, "type": field_type, "label": "Номер кластера"}
            if name == "Cluster" else {"name": name, "type": field_type}
            for name, field_type in columns
        ],
        "rows": rows,
    }


def reference(transactions):
    ids = sorted(transactions)
    ranked = sorted((profit([measures(group, transactions) for group in partition]), partition)
                    for partition in partitions(ids))
    best_profit, partition = ranked[-1]
    if best_profit == ranked[-2][0]:
        raise ValueError("the fixture must have a unique best reference partition")

    groups = dict(enumerate(sorted(partition), start=1))
    by_id = {transaction: number for number, group in groups.items() for transaction in group}
    return {
        "package_path": "/own/clope.lgp",
        "nodes": [{"type": NODE_TYPE}],
        "outputs": [
            table(0, [("Cluster", "integer"), ("Transaction", "string")],
                  [{"Transaction": transaction, "Cluster": by_id[transaction]} for transaction in ids]),
            table(1, [(name, "integer") for name in ("Cluster", "N", "W", "S")],
                  [{"Cluster": number, **measures(group, transactions)} for number, group in groups.items()]),
        ],
        "reference": {
            "repulsion": str(REPULSION),
            "partitions": len(ranked),
            "profit": format(best_profit, ".24f"),
            "next_profit": format(ranked[-2][0], ".24f"),
        },
    }


def json_value(value):
    # JSON comparison preserves array order and distinguishes integers, reals and booleans.
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)


def check_manifest():
    manifest = json.loads((HERE.parent / "fixtures/manifest.json").read_text(encoding="utf-8"))
    if set(manifest["files"]) != {path.name for path in DATA.iterdir()}:
        raise ValueError("fixture inventory mismatch")
    for name, entry in manifest["files"].items():
        payload = (DATA / name).read_bytes()
        if (len(payload) != entry["bytes"] or hashlib.sha256(payload).hexdigest() != entry["sha256"]
                or payload.count(b"\n") != entry["rows"] + 1):
            raise ValueError(f"{name} differs from the fixture manifest")


def membership(rows, transactions):
    groups = defaultdict(list)
    seen = set()
    for row in rows:
        transaction, cluster = row["Transaction"], row["Cluster"]
        if (set(row) != {"Transaction", "Cluster"} or type(transaction) is not str
                or type(cluster) is not int or transaction not in transactions or transaction in seen):
            raise ValueError("invalid or duplicate transaction assignment")
        seen.add(transaction)
        groups[cluster].append(transaction)
    if seen != set(transactions):
        raise ValueError("missing transaction assignments")
    return groups


def check_actual(actual, expected, transactions):
    outputs = actual["outputs"]
    schema = lambda tables: [{key: value for key, value in entry.items() if key != "rows"} for entry in tables]
    if json_value(schema(outputs)) != json_value(schema(expected["outputs"])):
        raise ValueError("output schema, field order or port mismatch")

    groups = membership(outputs[0]["rows"], transactions)
    computed = [{"Cluster": number, **measures(group, transactions)} for number, group in sorted(groups.items())]
    actual_rows = Counter(json_value(row) for row in outputs[1]["rows"])
    if actual_rows != Counter(json_value(row) for row in computed):
        raise ValueError("N/W/S values, types or multiplicity differ from the assignments")

    wanted = membership(expected["outputs"][0]["rows"], transactions)
    if ({frozenset(group) for group in groups.values()} != {frozenset(group) for group in wanted.values()}
            or format(profit(computed), ".24f") != expected["reference"]["profit"]):
        raise ValueError("cluster membership or profit differs from the fixture reference")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    parser.add_argument("--actual", type=Path, help="optional two-port snapshot in the documented format")
    args = parser.parse_args()
    if args.actual and not args.check:
        parser.error("--actual requires --check")

    try:
        check_manifest()
        transactions = read_transactions()
        computed = reference(transactions)
        if not args.check:
            print(json.dumps(computed, ensure_ascii=False, indent=2))
            return 0
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
        if json_value(computed) != json_value(expected):
            raise ValueError("expected.json differs from the generated reference")
        if args.actual:
            check_actual(json.loads(args.actual.read_text(encoding="utf-8")), expected, transactions)
    except (OSError, ValueError, KeyError, TypeError, csv.Error) as error:
        print(f"CLOPE_ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    print("CLOPE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
