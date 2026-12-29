#!/usr/bin/env python3
"""Compute local calendar parts and the signed offset between calendar days."""

import csv
import sys
from datetime import datetime
from pathlib import Path


def parse_datetime(value):
    return None if value == "?" else datetime.fromisoformat(value)


def midnight_text(value):
    if value is None:
        return "?"
    return value.replace(hour=0, minute=0, second=0, microsecond=0).isoformat(sep=" ")


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/intervals.csv"
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("EventID", "StartDay", "EndDay", "Year", "Month", "Day", "Hour", "DayDelta"))
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            start = parse_datetime(row["StartAt"])
            end = parse_datetime(row["EndAt"])
            parts = (start.year, start.month, start.day, start.hour) if start is not None else ("?",) * 4
            delta = (end.date() - start.date()).days if end is not None and start is not None else "?"
            writer.writerow((row["EventID"], midnight_text(start), midnight_text(end), *parts, delta))
