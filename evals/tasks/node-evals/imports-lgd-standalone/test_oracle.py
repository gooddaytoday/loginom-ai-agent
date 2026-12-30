import csv
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import verify_source
else:
    from oracle import verify_source


CASE = Path(__file__).parent
SOURCE = CASE / "inputs" / "source.lgd"


class StandaloneTest(unittest.TestCase):
    def test_only_the_binary_is_attached(self):
        task = json.loads((CASE / "task.json").read_text(encoding="utf-8"))
        self.assertEqual(task["inputs"], ["inputs/source.lgd"])

    def test_changed_binary_is_rejected(self):
        data = bytearray(SOURCE.read_bytes())
        data[320] ^= 1
        with self.assertRaises(ValueError):
            verify_source(data)

    def test_complete_export_in_descending_id_order(self):
        output = subprocess.check_output([sys.executable, CASE / "oracle.py"], encoding="utf-8")
        stamp = "2024-02-29 12:30:00"
        self.assertEqual(list(csv.reader(io.StringIO(output))), [
            ["Id", "Text", "Amount", "Occurred", "Active"],
            ["5", "=SUM(A1:A2)", "10", stamp, "True"],
            ["4", "", "-2.5", stamp, "False"],
            ["3", "?", "?", "?", "?"],
            ["2", 'строка с "кавычкой"\nи переносом', "0", stamp, "False"],
            ["1", "Кириллица", "1234.56789", stamp, "True"],
        ])
