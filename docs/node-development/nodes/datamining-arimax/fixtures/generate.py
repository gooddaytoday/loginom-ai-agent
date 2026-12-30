#!/usr/bin/env python3
"""Reproduce the Stage 0 CSV inputs without external data or random state."""

import argparse
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHOCKS = (
    -10, 0, -11, 6, 6, -5, 8, 4, -8, 6, 5, -11, -12, -10, -2, 8,
    -11, -12, -8, 5, -3, 4, -2, 10, 12, -10, 0, 10, 3, -1, -8, 3,
    2, -10, 2, 11, 10, 5, 7, -9, 1, -5, -2, 4, 2, 12, 10, -4,
    -8, -9, 7, -1, -10, 7, -2, 2, 0, -7, 0, -3, -1, 12, 12,
)


def series(level, weight, shocks):
    value = Decimal(level)
    values = [value]
    for shock in shocks:
        value = level + weight * (value - level) + Decimal(shock) / 10
        values.append(value)
    return values


def csv_text(values, header="Period,Demand"):
    return header + "\n" + "".join(
        f"{period},{value}\n" for period, value in enumerate(values, 1)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="regenerate the CSV files")
    args = parser.parse_args()
    demand = [f"{value:.4f}" for value in series(10, Decimal("0.5"), SHOCKS)]
    # Ten decimals retain the exact mean of 64 values with four decimals.
    centered = [Decimal(value) for value in demand]
    mean = sum(centered) / len(centered)
    replaced = series(18, Decimal("0.25"), reversed(SHOCKS))
    trend = [Decimal(4)] + [
        4 + Decimal(i) / 5 + Decimal(shock) / 10
        for i, shock in enumerate(SHOCKS, 1)
    ]
    inputs = {
        HERE.parent / "acceptance/data/demand.csv": csv_text(demand),
        HERE / "ar1.csv": csv_text(demand),
        HERE / "ar1-noconst.csv": csv_text([f"{value - mean:.10f}" for value in centered]),
        HERE / "trend.csv": csv_text([f"{value:.4f}" for value in trend]),
        HERE / "replace.csv": csv_text([f"{value:.4f}" for value in replaced]),
        HERE / "short.csv": csv_text(demand[:2]),
        HERE / "null.csv": csv_text(demand[:31] + [""] + demand[32:]),
        HERE / "integer.csv": csv_text([round(Decimal(value)) for value in demand]),
        HERE / "two-targets.csv": csv_text(
            [f"{value},{source:.4f}" for value, source in zip(demand, replaced, strict=True)],
            header="Period,Demand,OtherDemand",
        ),
    }
    for path, content in inputs.items():
        if args.write:
            path.write_bytes(content.encode("utf-8"))
        elif path.read_bytes() != content.encode("utf-8"):
            parser.exit(1, f"FIXTURE_MISMATCH: {path.name}\n")
    print(f"ARIMAX_FIXTURES_OK ({len(inputs)} CSV)")


if __name__ == "__main__":
    main()
