#!/usr/bin/env python3
"""Fit simple ordinary least squares with an intercept using exact rationals."""

import csv
import sys
from decimal import Decimal, ROUND_HALF_EVEN, localcontext
from fractions import Fraction
from pathlib import Path


def fit(points):
    mean_x = sum(x for x, _ in points) / len(points)
    mean_y = sum(y for _, y in points) / len(points)
    sum_x_squared = sum((x - mean_x) ** 2 for x, _ in points)
    if sum_x_squared == 0:
        raise ValueError("OLS requires variation in X")
    slope = sum((x - mean_x) * (y - mean_y) for x, y in points) / sum_x_squared
    return mean_y - slope * mean_x, slope


def decimal_text(value):
    with localcontext() as ctx:
        ctx.prec = 17
        ctx.rounding = ROUND_HALF_EVEN
        result = Decimal(value.numerator) / Decimal(value.denominator)
        return format(result.normalize(), "f")


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/train.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        points = [(Fraction(row["X"]), Fraction(row["Y"])) for row in csv.DictReader(stream)]
    if not points:
        raise SystemExit("OLS requires training rows")
    try:
        intercept, slope = fit(points)
    except ValueError as error:
        raise SystemExit(str(error)) from error

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Name", "Y_coefficients"))
    writer.writerow(("<Константа>", decimal_text(intercept)))
    writer.writerow(("X", decimal_text(slope)))
