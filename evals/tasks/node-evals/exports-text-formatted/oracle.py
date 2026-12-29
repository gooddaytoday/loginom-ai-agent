import csv
import sys
from pathlib import Path


HEADER = ("Parcel", "Note", "Quantity")


def export_rows(source):
    with source.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if tuple(next(reader, ())) != HEADER:
            raise ValueError(f"expected source columns {HEADER}")
        for parcel, note, quantity in reader:
            yield (
                parcel,
                "?" if note == "NULL" else note,
                "?" if quantity == "NULL" else int(quantity),
            )


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("inputs") / "dispatch.csv"
    writer = csv.writer(sys.stdout, delimiter=";", lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(export_rows(source))
