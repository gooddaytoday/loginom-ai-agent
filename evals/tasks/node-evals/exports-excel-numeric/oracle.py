"""Print the control CSV and optionally check the actual XLSX cells and formats."""
import argparse
import csv
import sys
import xml.etree.ElementTree as ET
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile


NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def expected_rows():
    source = Path(__file__).with_name("inputs") / "amounts.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader) != ["Code", "Amount"]:
            raise ValueError("unexpected amount schema")
        rows = [(code, Decimal(amount)) for code, amount in reader]
    return [("Code", "Amount"), *sorted(rows, key=lambda row: row[0])]


def read_sheet(book):
    workbook = ET.fromstring(book.read("xl/workbook.xml"))
    sheets = workbook.findall("s:sheets/s:sheet", NS)
    if len(sheets) != 1 or sheets[0].get("name") != "Данные" or sheets[0].get("state", "visible") != "visible":
        raise ValueError("expected one visible sheet named Данные")
    links = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
    link, = [item for item in links if item.get("Id") == sheets[0].attrib[REL_ID]]
    target = link.attrib["Target"]
    sheet = ET.fromstring(book.read(target[1:] if target.startswith("/") else "xl/" + target))
    if sheet.find(".//s:mergeCell", NS) is not None:
        raise ValueError("merged cells")
    return sheet.findall("s:sheetData/s:row/s:c", NS)


def check_workbook(path, rows):
    expected = {f"{col}{i}": value for i, row in enumerate(rows, 1) for col, value in zip("AB", row)}
    with ZipFile(path) as book:
        if sum(item.file_size for item in book.infolist()) > 2_000_000:
            raise ValueError("oversized workbook")
        styles = ET.fromstring(book.read("xl/styles.xml"))
        formats = {"4": "#,##0.00"}  # Built-in Excel number format.
        for fmt in styles.findall("s:numFmts/s:numFmt", NS):
            formats[fmt.attrib["numFmtId"]] = fmt.attrib["formatCode"]
        numeric = {str(i) for i, xf in enumerate(styles.findall("s:cellXfs/s:xf", NS))
                   if formats.get(xf.get("numFmtId")) == "#,##0.00" and xf.get("applyNumberFormat") != "0"}
        shared = {}
        if "xl/sharedStrings.xml" in book.namelist():
            strings = ET.fromstring(book.read("xl/sharedStrings.xml"))
            shared = {str(i): "".join(t.text or "" for t in item.findall(".//s:t", NS))
                      for i, item in enumerate(strings.findall("s:si", NS))}
        for cell in read_sheet(book):
            address = cell.get("r")
            if address not in expected or cell.find("s:f", NS) is not None:
                raise ValueError(f"unexpected cell or formula at {address}")
            wanted = expected.pop(address)
            kind = cell.get("t", "n")
            raw = cell.findtext("s:v", namespaces=NS)
            if isinstance(wanted, Decimal):
                if kind != "n" or cell.get("s", "0") not in numeric or not raw or Decimal(raw) != wanted:
                    raise ValueError(f"wrong number, precision or format at {address}")
            else:
                text = shared.get(raw) if kind == "s" else cell.findtext("s:is/s:t", namespaces=NS)
                if kind not in ("s", "inlineStr") or text != wanted:
                    raise ValueError(f"wrong text at {address}")
    if expected:
        raise ValueError(f"missing cells: {sorted(expected)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xlsx", nargs="?", type=Path)
    args = parser.parse_args()
    rows = expected_rows()
    if args.xlsx:
        check_workbook(args.xlsx, rows)
    csv.writer(sys.stdout, lineterminator="\n").writerows(rows)
