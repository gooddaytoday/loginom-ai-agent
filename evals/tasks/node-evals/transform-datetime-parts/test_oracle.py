import csv
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ORACLE = Path(__file__).with_name("oracle.py")


class DateTimeOracleTest(unittest.TestCase):
    def test_extracts_local_calendar_parts_and_signed_day_delta(self):
        actual = subprocess.check_output([sys.executable, "-B", ORACLE], encoding="utf-8")
        self.assertEqual(list(csv.reader(io.StringIO(actual))), [
            ["EventID", "StartDay", "EndDay", "Year", "Month", "Day", "Hour", "DayDelta"],
            ["31", "2024-02-28 00:00:00", "2024-03-01 00:00:00", "2024", "2", "28", "18", "2"],
            ["8", "2025-01-01 00:00:00", "2024-12-31 00:00:00", "2025", "1", "1", "7", "-1"],
            ["46", "2024-02-29 00:00:00", "2024-02-29 00:00:00", "2024", "2", "29", "8", "0"],
            ["7", "?", "2024-07-14 00:00:00", "?", "?", "?", "?", "?"],
            ["5", "2023-12-31 00:00:00", "?", "2023", "12", "31", "23", "?"],
        ])

    def test_century_boundary_uses_gregorian_dates(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "intervals.csv"
            source.write_text(
                "EventID,StartAt,EndAt\n9,2100-02-28 23:59:59,2100-03-01 00:00:00\n",
                encoding="utf-8",
            )
            actual = subprocess.check_output([sys.executable, "-B", ORACLE, source], encoding="utf-8")

        _, row = csv.reader(io.StringIO(actual))
        self.assertEqual(row, ["9", "2100-02-28 00:00:00", "2100-03-01 00:00:00", "2100", "2", "28", "23", "1"])
