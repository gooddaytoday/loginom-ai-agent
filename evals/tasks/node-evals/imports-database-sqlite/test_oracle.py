import sqlite3
import subprocess
import sys
import unittest
from contextlib import closing
from pathlib import Path

if __package__:
    from .oracle import select_rows
else:
    from oracle import select_rows


CASE = Path(__file__).parent
SOURCE = CASE / "inputs/people.db"


class SqliteImportTest(unittest.TestCase):
    def test_projection_order_null_and_empty_string(self):
        before = SOURCE.read_bytes()
        output = subprocess.check_output([sys.executable, CASE / "oracle.py"], encoding="utf-8")
        self.assertEqual(output, "Amount,Id,Label\n30.0,6,Б\n-5.25,4,\n?,3,?\n10.5,1,А\n")
        self.assertEqual(SOURCE.read_bytes(), before)

    def test_matches_independent_query_on_real_database(self):
        with closing(sqlite3.connect(SOURCE.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))
            expected = db.execute(
                "SELECT Amount, Id, Label FROM People "
                "WHERE Active = 1 OR Active IS NULL ORDER BY Id DESC"
            ).fetchall()
            self.assertEqual(select_rows(db), expected)

    def test_zero_amount_and_numeric_sort_on_new_rows(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE People (Id INTEGER, Label TEXT, Amount REAL, Active BOOLEAN)")
            db.executemany("INSERT INTO People VALUES (?,?,?,?)", [
                (2, "X", 0, 1), (12, "Y", 9, 0), (10, "X", -1, None),
            ])
            self.assertEqual(select_rows(db), [(-1, 10, "X"), (0, 2, "X")])
