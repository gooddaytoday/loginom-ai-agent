import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


CASE_DIR = Path(__file__).parent
ROWS = ["1,A,10", "3,A,30", "5,A,50", "7,B,70", "9,B,90", "11,B,110"]


class SamplingUniformTest(unittest.TestCase):
    def check_exports(self, first, second):
        with TemporaryDirectory() as directory:
            exports = [Path(directory) / name for name in ("uniform-1.csv", "uniform-2.csv")]
            for export, rows in zip(exports, (first, second)):
                export.write_text("RowID,Class,Value\n" + "\n".join(rows) + "\n", encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(CASE_DIR / "oracle.py"), *exports],
                capture_output=True,
                text=True,
            )

    def test_accepts_repeatable_selection_of_six_unchanged_source_rows(self):
        result = self.check_exports(ROWS, ROWS)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_wrong_count_duplicate_and_altered_row(self):
        for rows, reason in (
            (ROWS[:-1], "expected 6 rows"),
            ([*ROWS[:-1], ROWS[0]], "duplicate RowID"),
            ([*ROWS[:-1], "11,B,999"], "row does not match the source"),
        ):
            with self.subTest(reason=reason):
                result = self.check_exports(rows, rows)
                self.assertEqual(result.returncode, 1)
                self.assertIn(reason, result.stderr)

    def test_rejects_changed_selection_or_order_on_repeat(self):
        for second in ([*ROWS[:-1], "12,B,120"], list(reversed(ROWS))):
            with self.subTest(second=second):
                result = self.check_exports(ROWS, second)
                self.assertEqual(result.returncode, 1)
                self.assertIn("repeated sample differs", result.stderr)
