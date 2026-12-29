import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile


ORACLE = Path(__file__).with_name("oracle.py")
WORKBOOK = ORACLE.parent / "inputs" / "departments.xlsx"


class ExcelSheetOracleTest(unittest.TestCase):
    def test_only_named_sheet_in_sheet_order(self):
        actual = subprocess.check_output([sys.executable, ORACLE], encoding="utf-8")
        self.assertEqual(
            actual,
            'Id,Region,Amount\n31,Урал,125.5\n14,"Юг, центр",?\n29,Север,-3.25\n4,Восток,0\n',
        )

    def test_missing_sheet_name_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            changed = Path(directory) / "renamed.xlsx"
            with ZipFile(WORKBOOK) as source, ZipFile(changed, "w") as target:
                for name in source.namelist():
                    data = source.read(name)
                    if name == "xl/workbook.xml":
                        data = data.replace(b" 2026", b" 2027")
                    target.writestr(name, data)
            result = subprocess.run([sys.executable, ORACLE, changed], capture_output=True, encoding="utf-8")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Sales 2026", result.stderr)
