import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class PrincipalComponentsOracleTest(unittest.TestCase):
    def test_uses_centered_correlations_despite_different_scales(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["Eigenvalue1", "Eigenvalue2", "ExplainedVariance1", "ExplainedVariance2"],
            ["1.8", "0.2", "0.9", "0.1"],
        ])

    def test_recomputes_ordered_eigenvalues_for_negative_correlation(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "negative.csv"
            source.write_text("X,Y\n-3,1\n-1,3\n1,-3\n3,-1\n", encoding="utf-8")
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        self.assertEqual(actual.splitlines()[1], "1.6,0.4,0.8,0.2")
