#!/usr/bin/env python3
"""Read the named worksheet of the synthetic XLSX and emit expected CSV."""

import csv
import sys
from decimal import Decimal
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree
from zipfile import ZipFile


SHEET_NAME = "Sales 2026"
HEADER = ("Id", "Region", "Amount")
SPREADSHEET = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
OFFICE_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PACKAGE_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def read_sheet(source):
    with ZipFile(source) as book:
        workbook = ElementTree.fromstring(book.read("xl/workbook.xml"))
        sheets = workbook.findall(f"{SPREADSHEET}sheets/{SPREADSHEET}sheet")
        for sheet in sheets:
            if sheet.attrib["name"] == SHEET_NAME:
                sheet_id = sheet.attrib[f"{OFFICE_REL}id"]
                break
        else:
            raise ValueError(f"Missing worksheet: {SHEET_NAME}")

        relations = ElementTree.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        target = next(rel.attrib["Target"] for rel in relations.findall(f"{PACKAGE_REL}Relationship")
                      if rel.attrib["Id"] == sheet_id)
        worksheet_path = target.lstrip("/") if target.startswith("/") else str(PurePosixPath("xl") / target)
        worksheet = ElementTree.fromstring(book.read(worksheet_path))

    for row in worksheet.findall(f"{SPREADSHEET}sheetData/{SPREADSHEET}row"):
        cells = {}
        for cell in row.findall(f"{SPREADSHEET}c"):
            column = cell.attrib["r"].rstrip("0123456789")
            if cell.attrib.get("t") == "inlineStr":
                value_path = f"{SPREADSHEET}is/{SPREADSHEET}t"
            else:
                value_path = f"{SPREADSHEET}v"
            cells[column] = cell.findtext(value_path)
        yield tuple(cells.get(column) for column in ("A", "B", "C"))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs" / "departments.xlsx"
    rows = read_sheet(source)
    if next(rows, None) != HEADER:
        raise ValueError(f"Unexpected headers in worksheet: {SHEET_NAME}")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(HEADER)
    for item_id, region, amount in rows:
        writer.writerow((int(item_id), region, "?" if amount is None else Decimal(amount)))
