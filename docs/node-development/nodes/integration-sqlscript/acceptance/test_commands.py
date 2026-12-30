"""Check the PostgreSQL table names in the synthetic Ledger commands."""

import json
import re
import unittest
from pathlib import Path


class LedgerCommandsTest(unittest.TestCase):
    def test_insert_targets_the_table_created_by_ddl(self):
        fixture = Path(__file__).with_name("data") / "commands.json"
        commands = json.loads(fixture.read_text(encoding="utf-8"))
        self.assertEqual(commands["ledger_table"], "Ledger")

        insert = commands["insert_pattern"].format(
            table=commands["ledger_table"], id=10, value="'once'"
        )
        created_table = self.table_name("CREATE TABLE", commands["ledger_ddl"])
        inserted_table = self.table_name("INSERT INTO", insert)
        self.assertEqual(created_table, commands["ledger_table"])
        self.assertEqual(inserted_table, created_table)

    def table_name(self, prefix, sql):
        # The fixture uses simple identifiers. PostgreSQL folds only the unquoted name.
        identifier = r'(?:"([a-z_][a-z_0-9]*)"|([a-z_][a-z_0-9]*))'
        match = re.match(rf"{prefix}\s+{identifier}\s*\(", sql, re.IGNORECASE | re.ASCII)
        self.assertIsNotNone(match, f"Could not read the table name after {prefix}")
        quoted, unquoted = match.groups()
        return quoted if quoted is not None else unquoted.lower()


if __name__ == "__main__":
    unittest.main()
