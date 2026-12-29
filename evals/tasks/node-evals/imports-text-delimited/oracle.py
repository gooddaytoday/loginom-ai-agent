import csv
import sys
from decimal import Decimal
from pathlib import Path


HEADER = ("Code", "Description", "Units", "Price")
NULL = "NULL"


def typed_rows(source):
    with source.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if tuple(next(reader, ())) != HEADER:
            raise ValueError(f"expected source columns {HEADER}")
        for code, description, units, price in reader:
            yield (
                code,
                description,
                NULL if units == NULL else int(units),
                NULL if price == NULL else format(Decimal(price).normalize(), "f"),
            )


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("inputs") / "receipts.csv"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(typed_rows(source))
