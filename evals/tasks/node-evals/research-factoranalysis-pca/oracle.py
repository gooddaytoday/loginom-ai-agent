#!/usr/bin/env python3
"""Compute the two eigenvalues of a centered 2×2 correlation matrix."""

import csv
import sys
from decimal import Decimal
from fractions import Fraction
from pathlib import Path


def eigenvalues(points):
    mean_x = sum(x for x, _ in points) / len(points)
    mean_y = sum(y for _, y in points) / len(points)
    centered = [(x - mean_x, y - mean_y) for x, y in points]
    sum_xx = sum(x * x for x, _ in centered)
    sum_yy = sum(y * y for _, y in centered)
    sum_xy = sum(x * y for x, y in centered)
    if not sum_xx or not sum_yy:
        raise ValueError("PCA requires two nonconstant features")
    squared = sum_xy ** 2 / (sum_xx * sum_yy)
    correlation_magnitude = (Decimal(squared.numerator) / Decimal(squared.denominator)).sqrt()
    return 1 + correlation_magnitude, 1 - correlation_magnitude


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/matrix.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        points = [(Fraction(row["X"]), Fraction(row["Y"])) for row in csv.DictReader(stream)]
    if not points:
        raise SystemExit("PCA requires observations")

    largest, smallest = eigenvalues(points)
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Eigenvalue1", "Eigenvalue2", "ExplainedVariance1", "ExplainedVariance2"))
    writer.writerow(format(value.normalize(), "f") for value in (largest, smallest, largest / 2, smallest / 2))


if __name__ == "__main__":
    main()
