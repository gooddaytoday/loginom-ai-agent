"""Full port 0 for two equal-width bins with closed upper bounds."""
import csv
import sys
from argparse import ArgumentParser
from decimal import Decimal
from pathlib import Path


def bin_fields(raw):
    if raw == "?":
        return ["X", "?", "?", "?", "?", "?", "?", False, False, "?"]
    x = Decimal(raw)
    start, end = 0, 20
    if not start <= x <= end:
        raise ValueError("X outside the declared range")
    cut = (start + end) // 2
    number = int(x > cut)
    low, high = (start, cut) if number == 0 else (cut, end)
    label = ("[" if number == 0 else "(") + f"{low}..{high}]"
    return ["X", number, label, low, high, number == 0, True, False, False, 0]


def write_intervals(writer):
    writer.writerow([
        "BinsID", "BoundsDataType", "Number", "LowBound", "UppBound", "Label",
        "LowBoundQuota", "UppBoundQuota", "BinQuota", "LowDev", "UppDev", "LowLimitOpen", "UppLimitOpen",
    ])
    for boundary in ("0", "20"):
        field, number, label, low, high, low_included, high_included, open_low, open_high, _ = bin_fields(boundary)
        writer.writerow([field, 3, number, low, high, label, int(low_included), int(high_included),
                         "?", low, high, open_low, open_high])


def main(port=0):
    writer = csv.writer(sys.stdout, lineterminator="\n")
    if port == 1:
        write_intervals(writer)
        return
    writer.writerow([
        "RowID", "X", "X_BinsID", "X_Number", "X_Label", "X_LowBound", "X_UppBound",
        "X_LowBoundIncl", "X_UppBoundIncl", "X_LowLimOpen", "X_UppLimOpen", "X_OutOfBins", "Note",
    ])
    with (Path(__file__).with_name("inputs") / "values.csv").open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            writer.writerow([row["RowID"], row["X"], *bin_fields(row["X"]), row["Note"]])


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--port", type=int, choices=(0, 1), default=0)
    main(parser.parse_args().port)
