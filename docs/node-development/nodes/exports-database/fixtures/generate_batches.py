#!/usr/bin/env python3
"""Emit a synthetic CSV for one PostgreSQL loader boundary."""
import argparse
import csv
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("count", type=int, choices=[99, 100, 499, 500, 501])
    parser.add_argument("--invalid-second-batch", action="store_true", help="NULL at row 101 for batches of 100")
    args = parser.parse_args()
    if args.invalid_second_batch and args.count < 101:
        parser.error("the invalid row requires at least 101 data rows")

    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["Id", "Label", "Amount"])
    for row_id in range(1, args.count + 1):
        label = r"\N" if args.invalid_second_batch and row_id == 101 else f"L{row_id}"
        writer.writerow([row_id, label, row_id])


if __name__ == "__main__":
    main()
