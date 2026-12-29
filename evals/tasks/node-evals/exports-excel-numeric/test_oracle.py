import io
import subprocess
import sys
import unittest
from pathlib import Path
from zipfile import ZipFile

if __package__:
    from .oracle import check_workbook, expected_rows
else:
    from oracle import check_workbook, expected_rows


def workbook(value="1234.56789", kind="n", style="4", code="010", sheet="Данные", header="Code"):
    """Build just the worksheet parts used by the independent OOXML check."""
    data = io.BytesIO()
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with ZipFile(data, "w") as book:
        book.writestr("xl/workbook.xml", f"""<workbook xmlns="{ns}" xmlns:r="{rel}">
          <sheets><sheet name="{sheet}" r:id="r1"/></sheets></workbook>""")
        book.writestr("xl/_rels/workbook.xml.rels", """
          <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="r1" Target="worksheets/sheet2.xml"/></Relationships>""")
        book.writestr("xl/sharedStrings.xml", f'<sst xmlns="{ns}"><si><t>{header}</t></si></sst>')
        book.writestr("xl/styles.xml", f"""<styleSheet xmlns="{ns}">
          <cellXfs><xf numFmtId="0"/><xf numFmtId="{style}"/></cellXfs></styleSheet>""")
        rows = [("0007", "0"), ("003", "0.004"), (code, value), ("02", "-2000.125")]
        cells = "".join(
            f'<row><c r="A{i}" t="inlineStr"><is><t>{key}</t></is></c>'
            f'<c r="B{i}" t="{kind}" s="1"><v>{amount}</v></c></row>'
            for i, (key, amount) in enumerate(rows, 2)
        )
        book.writestr("xl/worksheets/sheet2.xml", f"""<worksheet xmlns="{ns}"><sheetData>
          <row><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c></row>
          {cells}</sheetData></worksheet>""")
    return data


class NumericExportTest(unittest.TestCase):
    def test_control_csv_preserves_precision_and_text_codes(self):
        output = subprocess.check_output([sys.executable, Path(__file__).with_name("oracle.py")], text=True)
        self.assertEqual(output, "Code,Amount\n0007,0\n003,0.004\n010,1234.56789\n02,-2000.125\n")

    def test_numeric_cells_with_grouping_and_two_decimal_places(self):
        check_workbook(workbook(), expected_rows())

    def test_header_must_match_exactly(self):
        with self.assertRaises(ValueError):
            check_workbook(workbook(header="Code "), expected_rows())

    def test_rejects_rounding_text_general_style_changed_code_and_wrong_sheet(self):
        for change in (dict(value="1234.57"), dict(kind="str"), dict(style="0"),
                       dict(code="10"), dict(sheet="Лист1")):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_workbook(workbook(**change), expected_rows())
