import csv
from pathlib import Path
import unittest

from oracle import calculate

ROOT = Path(__file__).resolve().parent


class ReplacementTests(unittest.TestCase):
    def setUp(self):
        with (ROOT / "inputs/replacement-source.csv").open(encoding="utf-8", newline="") as stream:
            self.source = list(csv.DictReader(stream))
        with (ROOT / "inputs/replacement-rules.csv").open(encoding="utf-8", newline="") as stream:
            self.rules = list(csv.DictReader(stream))

    def test_table_rules_are_exact_case_sensitive_and_applied_once(self):
        rows = calculate(self.source, self.rules)

        self.assertEqual(list(rows[0]), ["RowID", "Code", "Code_Replaced", "Region"])
        self.assertEqual([(row["RowID"], row["Code"], row["Code_Replaced"], row["Region"])
                          for row in rows],
                         [(41, "Q-2", True, "west"), (15, "approved", True, "north"),
                          (39, "a-7", False, "south"), (12, "A-70", False, "east"),
                          (26, "missing", True, "west"), (52, "", False, "north"),
                          (38, "Q-2", True, "south")])

    def test_rejects_duplicate_lookup_keys(self):
        ambiguous = self.rules + [{"Search": "A-7", "Replacement": "ambiguous"}]

        with self.assertRaisesRegex(ValueError, "duplicate replacement key"):
            calculate(self.source, ambiguous)
