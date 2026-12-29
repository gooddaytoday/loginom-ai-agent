import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


CASE_DIR = Path(__file__).parent
TRAIN = ["1,A,10", "3,A,30", "5,A,50", "7,B,70", "9,B,90", "11,B,110"]
TEST = ["2,A,20", "4,A,40", "8,B,80", "10,B,100"]


def combined(train, test):
    return [f"false,{row}" for row in train] + [f"true,{row}" for row in test]


class DataPartitionUniformTest(unittest.TestCase):
    def check_exports(self, first, second):
        with TemporaryDirectory() as directory:
            exports = []
            for run, outputs in enumerate((first, second), 1):
                for name, rows in zip(("combined", "train", "test"), outputs):
                    export = Path(directory) / f"{name}-{run}.csv"
                    header = "RowID,Class,Value\n"
                    if name == "combined":
                        header = "IsTestSet," + header
                    export.write_text(header + "\n".join(rows) + "\n", encoding="utf-8")
                    exports.append(export)
            return subprocess.run(
                [sys.executable, str(CASE_DIR / "oracle.py"), *exports],
                capture_output=True,
                text=True,
            )

    def test_accepts_repeatable_disjoint_subsets_and_matching_combined_port(self):
        outputs = (combined(TRAIN, TEST), TRAIN, TEST)
        result = self.check_exports(outputs, outputs)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_wrong_count_duplicate_altered_row_and_overlap(self):
        for test, reason in (
            (TEST[:-1], "expected 4 rows"),
            ([*TEST[:-1], TEST[0]], "duplicate RowID"),
            ([*TEST[:-1], "10,B,999"], "row does not match the source"),
            ([*TEST[:-1], TRAIN[0]], "train and test share a RowID"),
        ):
            with self.subTest(reason=reason):
                outputs = (combined(TRAIN, test), TRAIN, test)
                result = self.check_exports(outputs, outputs)
                self.assertEqual(result.returncode, 1)
                self.assertIn(reason, result.stderr)

    def test_rejects_combined_port_with_wrong_flag_or_order(self):
        correct = combined(TRAIN, TEST)
        for actual in ([f"true,{TRAIN[0]}", *correct[1:]], list(reversed(correct))):
            with self.subTest(actual=actual):
                result = self.check_exports((actual, TRAIN, TEST), (correct, TRAIN, TEST))
                self.assertEqual(result.returncode, 1)
                self.assertIn("expected train then test with matching IsTestSet", result.stderr)

    def test_rejects_changed_partition_or_order_on_repeat(self):
        first = (combined(TRAIN, TEST), TRAIN, TEST)
        for train in ([*TRAIN[:-1], "12,B,120"], list(reversed(TRAIN))):
            with self.subTest(train=train):
                result = self.check_exports(first, (combined(train, TEST), train, TEST))
                self.assertEqual(result.returncode, 1)
                self.assertIn("repeated partition differs", result.stderr)
