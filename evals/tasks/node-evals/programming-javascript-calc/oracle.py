#!/usr/bin/env python3
"""Compute independent per-account balances in source row order."""

import csv
import sys
from pathlib import Path


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs" / "ledger.csv"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Id", "Account", "Balance"))
    balances = {}
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            item_id, account, delta = int(row["Id"]), row["Account"], row["Delta"]
            if delta == "?":
                writer.writerow((item_id, account, "?"))
                continue
            balances[account] = balances.get(account, 0) + int(delta)
            writer.writerow((item_id, account, balances[account]))
