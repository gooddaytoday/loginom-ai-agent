"""Derive the export from the CSV paired with the original LGD fixture."""
import csv
import sys
from argparse import ArgumentParser
from datetime import datetime
from hashlib import sha256
from pathlib import Path


INPUTS = Path(__file__).with_name("inputs")


def verify_source(data):
    # docs/node-development/nodes/imports-lgd/fixtures/files.json
    if sha256(data).hexdigest() != "f748f8652775e1173a34c91fe83c5ffe2d51f3b4985e2d612dbab5d086d18725":
        raise ValueError("source.lgd does not match the paired fixture")


def main(source_order=False):
    verify_source((INPUTS / "source.lgd").read_bytes())
    with (INPUTS / "lgd-values.csv").open(newline="", encoding="utf-8") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader)
        rows = list(reader)
    if not source_order:
        rows.sort(key=lambda row: int(row[0]), reverse=True)
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(header)
    for key, text, amount, occurred, active in rows:
        if occurred != r"\N":
            occurred = datetime.fromisoformat(occurred).isoformat(" ", timespec="seconds")
        active = {"true": "True", "false": "False", r"\N": "?"}[active]
        writer.writerow(["?" if cell == r"\N" else cell for cell in (key, text, amount, occurred, active)])


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--source-order", action="store_true")
    main(parser.parse_args().source_order)
