#!/usr/bin/env python3
"""Compute the per-field summary for continuous integers and discrete text."""

import csv
import sys
from collections import Counter
from fractions import Fraction
from pathlib import Path


def histogram_mode(values):
    low, high = min(values), max(values)
    if low == high:
        return Fraction(low)
    count = (len(values) - 1).bit_length() + 1
    width = Fraction(high - low, count)
    bins = Counter(min(count - 1, (value - low) // width) for value in values)
    winner = max(bins, key=lambda index: (bins[index], -index))
    return low + (winner + Fraction(1, 2)) * width


def numeric_summary(raw):
    values = sorted(int(value) for value in raw if value != "?")
    average = Fraction(sum(values), len(values))
    distances = [(value - average) ** 2 for value in values]
    variance = sum(distances) / len(values)
    outliers = sum(9 * variance < distance <= 25 * variance for distance in distances)
    extremes = sum(distance > 25 * variance for distance in distances)
    return (outliers, extremes, format(float(average), ".15g"),
            format(float(histogram_mode(values)), ".15g"), values[len(values) // 2])


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/diagnostic.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    numeric = [row["Value"] for row in rows]
    notes = [row["Note"] for row in rows]
    counts = Counter(note for note in notes if note != "?")
    mode = max(counts, key=lambda note: (counts[note], note))
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow([f"Col{index}" for index in range(10)])
    writer.writerow((1, "Value", "Целый", "Непрерывный", numeric.count("?"), *numeric_summary(numeric)))
    writer.writerow((2, "Note", "Строковый", "Дискретный", notes.count("?"), 0, 0, "?", mode, "?"))
