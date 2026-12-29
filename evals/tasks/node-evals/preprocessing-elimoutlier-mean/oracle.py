"""SD editing on port 0. Both kinds of anomaly use the same replacement."""
import csv
import sys
from pathlib import Path
from statistics import fmean, pstdev


def replacements(values):
    sample = [x for x in values if x is not None]
    center = fmean(sample)
    sigma = pstdev(sample, center)
    # Both policies are mean, so the first threshold suffices for port 0.
    normal = [x for x in sample if abs(x - center) <= sigma]
    replacement = fmean(normal)
    return [replacement if x is not None and abs(x - center) > sigma else x for x in values]


def main():
    with (Path(__file__).with_name("inputs") / "readings.csv").open(newline="", encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    values = [None if row["X"] == "?" else float(row["X"]) for row in rows]
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["RowID", "X", "Note"])
    for row, x in zip(rows, replacements(values)):
        writer.writerow([row["RowID"], "?" if x is None else x, row["Note"]])


if __name__ == "__main__":
    main()
