#!/usr/bin/env python3
"""Fit two discrete classes and apply their frozen statistics to a holdout."""

import csv
import sys
from collections import Counter
from decimal import Decimal, localcontext
from pathlib import Path


def fit_classes(source):
    with source.open(encoding="utf-8", newline="") as stream:
        counts = Counter((row["Segment"], row["Target"]) for row in csv.DictReader(stream))
    segments = {segment for segment, _ in counts}
    events = sum(counts[segment, "yes"] for segment in segments)
    non_events = sum(counts[segment, "no"] for segment in segments)
    with localcontext() as context:
        context.prec = 50
        classes = []
        for segment in sorted(segments):
            pe = Decimal(counts[segment, "yes"]) / events
            pn = Decimal(counts[segment, "no"]) / non_events
            woe = (pn / pe).ln()
            classes.append((woe, segment, (pn - pe) * woe))
    return {segment: (number, format(iv, ".15g")) for number, (_, segment, iv) in enumerate(sorted(classes))}


if __name__ == "__main__":
    inputs = Path(__file__).parent / "inputs"
    train, holdout = map(Path, sys.argv[1:]) if len(sys.argv) > 1 else (inputs / "train.csv", inputs / "holdout.csv")
    classes = fit_classes(train)
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RowID", "Segment", "Segment_ClassNum", "Segment_ClassMark", "Segment_ClassSignificant", "Target", "Note"))
    with holdout.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            segment = row["Segment"]
            number, iv = classes[segment]
            writer.writerow((row["RowID"], segment, number, f"[{segment}]", iv, row["Target"], row["Note"]))
