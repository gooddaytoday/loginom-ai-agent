#!/usr/bin/env python3
"""Compute time-domain ACF with one global mean and Bartlett standard errors."""

import csv
import math
import sys
from fractions import Fraction
from pathlib import Path


LAG_COUNT = 8


def acf_rows(values):
    mean = sum(values) / len(values)
    centered = [value - mean for value in values]
    denominator = sum(value * value for value in centered)
    prior_squares = Fraction(0)
    for lag in range(min(LAG_COUNT, len(values))):
        coefficient = sum(left * right for left, right in zip(centered, centered[lag:])) / denominator
        variance = (1 + 2 * prior_squares) / len(values) if lag else Fraction(0)
        yield lag, format(float(coefficient), ".15g"), format(math.sqrt(variance), ".15g"), str(coefficient ** 2 > variance).lower()
        if lag:
            prior_squares += coefficient ** 2


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/series.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        values = [Fraction(row["X"]) for row in csv.DictReader(stream)]
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Lag", "X_ACF", "X_StdErr", "X_Significant"))
    writer.writerows(acf_rows(values))
