import json
import subprocess
import sys
import unittest
from pathlib import Path

if __package__:
    from .oracle import calculate
else:
    from oracle import calculate


CASE = Path(__file__).parent


class VariableBoundaryTest(unittest.TestCase):
    def test_single_row_and_field_order(self):
        output = subprocess.check_output([sys.executable, CASE / "oracle.py"], text=True)
        self.assertEqual(output, "Skip,Page,Limit\n91,7,13\n")

    def test_zero_page_is_not_a_missing_value(self):
        params = json.loads((CASE / "inputs/params.json").read_text(encoding="utf-8"))
        params[0]["value"] = 0
        self.assertEqual(calculate(params), (0, 0, 13))

    def test_requires_two_ordered_integer_definitions(self):
        params = json.loads((CASE / "inputs/params.json").read_text(encoding="utf-8"))
        for invalid in [params[::-1], params[:1], [params[0], params[0]]]:
            with self.assertRaises(ValueError):
                calculate(invalid)
        for value in (None, True, 1.5, "3"):
            with self.assertRaises(ValueError):
                calculate([params[0], dict(params[1], value=value)])
        with self.assertRaises(ValueError):
            calculate([dict(params[0], type="real"), params[1]])
