"""Read the base table only. Filter, project and order independently in Python."""
import csv
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


def select_rows(db):
    rows = db.execute("SELECT Id, Label, Amount, Active FROM People")
    selected = [(amount, key, label) for key, label, amount, active in rows if active in (1, None)]
    return sorted(selected, key=lambda row: row[1], reverse=True)


if __name__ == "__main__":
    source = Path(__file__).resolve().with_name("inputs") / "people.db"
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db:
        rows = select_rows(db)
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["Amount", "Id", "Label"])
    for row in rows:
        writer.writerow(["?" if value is None else value for value in row])
