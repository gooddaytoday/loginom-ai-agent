#!/usr/bin/env python3
"""Find the exact minimum within-cluster sum of squares for a tiny 2D fixture."""

import csv
import sys
from fractions import Fraction
from itertools import combinations
from math import sqrt
from pathlib import Path


def center(group):
    return tuple(sum(axis) / len(group) for axis in zip(*group, strict=True))


def squared_distance(point, centroid):
    return sum((coordinate - mean) ** 2 for coordinate, mean in zip(point, centroid, strict=True))


def partition(points):
    best_score = None
    best = None
    unique = False
    # Anchor the first row in one group to count each unordered split once.
    for size in range(len(points) - 1):
        for other_ids in combinations(list(points)[1:], size):
            first = (next(iter(points)), *other_ids)
            second = tuple(row_id for row_id in points if row_id not in first)
            groups = [(ids, center([points[row_id] for row_id in ids])) for ids in (first, second)]
            score = sum(squared_distance(points[row_id], centroid)
                        for ids, centroid in groups for row_id in ids)
            if best_score is None or score < best_score:
                best_score, best, unique = score, groups, True
            elif score == best_score:
                unique = False
    if not unique:
        raise ValueError("the fixture must have a unique two-cluster minimum")
    return best


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/points.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        points = {int(row["RowID"]): (Fraction(row["X"]), Fraction(row["Y"]))
                  for row in csv.DictReader(stream)}

    assignments = {}
    groups = sorted(partition(points), key=lambda group: group[1][0])
    if not groups[0][1][0] < 0 < groups[1][1][0]:
        raise SystemExit("the fixture must have a center on each side of X=0")
    for (ids, centroid), label in zip(groups, ("left", "right"), strict=True):
        for row_id in ids:
            distance = sqrt(squared_distance(points[row_id], centroid))
            assignments[row_id] = (label, *centroid, distance)

    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RowID", "ClusterLabel", "CenterX", "CenterY", "Distance"))
    for row_id, (label, x, y, distance) in sorted(assignments.items()):
        writer.writerow((row_id, label, *(format(float(value), ".17g") for value in (x, y, distance))))


if __name__ == "__main__":
    main()
