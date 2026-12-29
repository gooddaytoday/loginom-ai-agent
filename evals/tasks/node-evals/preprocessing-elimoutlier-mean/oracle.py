"""SD editing on port 0. Both kinds of anomaly use the same replacement."""
import csv
import sys
from argparse import ArgumentParser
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


def main(port=0):
    with (Path(__file__).with_name("inputs") / "readings.csv").open(newline="", encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    values = [None if row["X"] == "?" else float(row["X"]) for row in rows]
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["RowID", "X", "Note"])
    if port == 0:
        for row, x in zip(rows, replacements(values)):
            writer.writerow([row["RowID"], "?" if x is None else x, row["Note"]])
        return

    sample = [x for x in values if x is not None]
    center = fmean(sample)
    sigma = pstdev(sample, center)
    for row, x in zip(rows, values):
        if x is None:
            continue
        distance = abs(x - center)
        if (port == 1 and sigma < distance <= 2 * sigma) or (port == 2 and distance > 2 * sigma):
            writer.writerow([row["RowID"], row["X"], row["Note"]])


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--port", type=int, choices=(0, 1, 2), default=0)
    main(parser.parse_args().port)
