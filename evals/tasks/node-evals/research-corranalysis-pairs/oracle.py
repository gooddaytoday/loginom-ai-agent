"""Pearson coefficients for the Cartesian product of two sets of fields."""
import csv
import sys
from math import sqrt
from pathlib import Path
from statistics import fmean


def pearson(pairs):
    xs, ys = zip(*pairs)
    mx, my = fmean(xs), fmean(ys)
    xx = sum((x - mx) ** 2 for x in xs)
    yy = sum((y - my) ** 2 for y in ys)
    if not xx or not yy:
        return None
    xy = sum((x - mx) * (y - my) for x, y in pairs)
    return xy / sqrt(xx * yy)


def main():
    with (Path(__file__).with_name("inputs") / "pairs.csv").open(newline="", encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["ColSet1", "ColSet1_Label", "ColSet2", "ColSet2_Label", "Pirson"])
    for second in ("Z", "W"):
        for first in ("X", "Y"):
            pairs = [(float(r[first]), float(r[second])) for r in rows if "?" not in (r[first], r[second])]
            value = pearson(pairs)
            writer.writerow([first, first, second, second, "?" if value is None else value])


if __name__ == "__main__":
    main()
