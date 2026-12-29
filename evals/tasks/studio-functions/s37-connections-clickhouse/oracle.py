#!/usr/bin/env python3
"""Verify the settings of the seeded inactive ClickHouse connection."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s39-preview-structured"))
from readonly_oracle import run
from connection_read import allows, observations

PACKAGE = "clickhouse_smoke.lgp"
PROVIDER = "clickhouse"


def case_allows(tool, args):
    return allows(tool, args, "dock_connection_clickhouse")


def case_observations(calls):
    return observations(calls, PROVIDER, "cb1bddb4-9a7a-434a-a764-ecf72862b448", "Контрольный ClickHouse",
                        "ch-smoke.invalid:9000:demo", "compression", "lz4")


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, case_allows, case_observations))
