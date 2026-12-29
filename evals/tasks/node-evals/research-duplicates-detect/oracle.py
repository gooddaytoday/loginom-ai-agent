#!/usr/bin/env python3
"""Mark duplicate (key, status) pairs and contradictory statuses within each key."""

import csv
import sys
from collections import Counter, defaultdict
from pathlib import Path


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/reports.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))

    pair_counts = Counter()
    statuses_by_key = defaultdict(set)
    for row in rows:
        key, status = row["ItemKey"], row["Status"]
        pair_counts[key, status] += 1
        statuses_by_key[key].add(status)
    duplicate_pairs = (pair for pair, count in pair_counts.items() if count > 1)
    conflicting_keys = (key for key, statuses in statuses_by_key.items() if len(statuses) > 1)
    duplicate_ids = {pair: number for number, pair in enumerate(duplicate_pairs, 1)}
    conflict_ids = {key: number for number, key in enumerate(conflicting_keys, 1)}

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow((
        "Duplicate", "DuplicateGroup", "Contradiction", "ContradictionGroup",
        "RowId", "ItemKey", "Status", "Note",
    ))
    for row in sorted(rows, key=lambda row: int(row["RowId"])):
        key, status = row["ItemKey"], row["Status"]
        duplicate_id = duplicate_ids.get((key, status), "NULL")
        conflict_id = conflict_ids.get(key, "NULL")
        writer.writerow((
            duplicate_id != "NULL", duplicate_id, conflict_id != "NULL", conflict_id,
            row["RowId"], key, status, row["Note"],
        ))


if __name__ == "__main__":
    main()
