"""Regression cases with synthetic values in the completed-port reader format."""

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from oracle import ATOL, check_readback, load_demand, reference

HERE = Path(__file__).resolve().parent
MODEL_FIELDS = [
    ("Period", "Period", "integer"),
    ("Demand", "Demand", "real"),
    ("Demand_predicted", "Demand|Прогноз", "real"),
    ("Demand_residual", "Demand|Ошибка аппроксимации", "real"),
    ("Demand_lowerbound", "Demand|Нижняя граница", "real"),
    ("Demand_upperbound", "Demand|Верхняя граница", "real"),
]
COEFFICIENT_FIELDS = [
    ("CoefficientType", "Тип", "string"),
    ("CoefficientName", "Параметр", "string"),
    ("Lag", "Лаг", "integer"),
    ("Name", "Имя входного поля", "string"),
    ("UniqueValue", "Уникальное значение", "string"),
    ("Coefficient", "Коэффициент", "real"),
    ("SE", "Стандартное отклонение", "real"),
    ("TStat", "T-статистика", "real"),
    ("PValue", "P-value", "real"),
]


def cell(kind, value):
    if value is None:
        return {"type": kind, "is_null": True, "value": None, "precision": "exact_null"}
    if kind == "integer":
        value, precision = str(value), "exact_integer"
    elif kind == "real":
        precision = "17_significant_digits"
        # JS JSON serialization can emit an integral token for a Real.
        if float(value).is_integer():
            value = int(value)
    else:
        precision = "source_text"
    return {"type": kind, "is_null": False, "value": value, "precision": precision}


def port(index, fields, rows):
    return {
        "port": index, "port_guid": f"synthetic-port-{index}", "execution_id": "synthetic-run",
        "fresh": True, "freshness_basis": "completed_execution_port_source",
        "schema": [
            {"index": i, "name": name, "label": label, "type": kind}
            for i, (name, label, kind) in enumerate(fields)
        ],
        "row_count": len(rows), "sample_rows": len(rows), "sample_complete": True,
        "precision": {"numbers_verified": True},
        "sample": [[cell(kind, value) for (_, _, kind), value in zip(fields, row, strict=True)] for row in rows],
    }


def snapshot(series, fitted_on=None):
    (_, intercept), (_, phi) = reference(fitted_on or series)["coefficients"]["rows"]
    model = [[1, series[0], None, None, None, None]]
    for i, actual in enumerate(series[1:], 2):
        estimate = intercept + phi * series[i - 2]
        model.append([i, actual, estimate, actual - estimate, estimate - 1, estimate + 1])
    estimate = series[-1]
    for _ in range(6):
        estimate = intercept + phi * estimate
        model.append([None, None, estimate, None, estimate - 1, estimate + 1])
    coefficients = [
        ["AR", "AR[1]", 1, None, None, phi, 0.1, 5.0, 0.01],
        ["Intercept", "Константа", None, None, None, intercept, 0.2, 20.0, None],
    ]
    return [port(0, MODEL_FIELDS, model), port(1, COEFFICIENT_FIELDS, coefficients)]


class ReadbackTest(unittest.TestCase):
    def setUp(self):
        self.demand = load_demand(HERE / "data/demand.csv")
        self.replacement = load_demand(HERE.parent / "fixtures/replace.csv")

    def test_accepts_both_series_and_rejects_mixed_models(self):
        studio_intercept, studio_phi = 4.620217790160304, 0.5383337064971903
        self.assertAlmostEqual(studio_intercept + studio_phi * self.replacement[-1], 13.741044, delta=ATOL)
        for series, other, observed in (
            (self.demand, self.replacement, studio_intercept + studio_phi * self.demand[-1]),
            (self.replacement, self.demand, 17.641733),
        ):
            with self.subTest(first_observation=series[0]):
                result = snapshot(series)
                self.assertAlmostEqual(result[0]["sample"][len(series)][2]["value"], observed, delta=ATOL)
                check_readback(series, reference(series), result, "before-bounds")
                for invalid in (snapshot(series, fitted_on=other), [result[0], snapshot(other)[1]]):
                    with self.assertRaisesRegex(ValueError, "current series|disagrees with coefficients"):
                        check_readback(series, reference(series), invalid, "before-bounds")

    def test_rejects_port_substitution_or_incomplete_capture(self):
        model, coefficients = snapshot(self.demand)
        for invalid in (
            [model], [model, model], [model, dict(coefficients, port=2)],
            [dict(coefficients, port=0), dict(model, port=1)],
            [model, dict(coefficients, execution_id="other-run")],
            [model, dict(coefficients, port_guid=model["port_guid"])],
            [model, dict(coefficients, fresh=False)],
            [dict(model, sample_complete=False), coefficients],
            [dict(model, row_count=69), coefficients],
            reference(self.demand),
        ):
            with self.subTest(case=repr(invalid)[:64]), self.assertRaises(ValueError):
                check_readback(self.demand, reference(self.demand), invalid, "before-bounds")

    def test_checks_native_schema_order_and_rows(self):
        result = snapshot(self.demand)
        model = result[0]
        order = [0, 1, 2, 4, 5, 3]
        model["schema"] = [dict(model["schema"][i], index=j) for j, i in enumerate(order)]
        model["sample"] = [[row[i] for i in order] for row in model["sample"]]
        check_readback(self.demand, reference(self.demand), result, "last")
        with self.assertRaisesRegex(ValueError, "schema"):
            check_readback(self.demand, reference(self.demand), result, "before-bounds")

        for table, field, key, value in (
            (0, 2, "name", "Forecast"), (0, 3, "label", "Residual"),
            (1, 5, "type", "integer"), (1, 5, "index", 6),
        ):
            invalid = snapshot(self.demand)
            invalid[table]["schema"][field][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "schema"):
                check_readback(self.demand, reference(self.demand), invalid, "before-bounds")

        for table, i, j in ((0, 1, 2), (0, 64, 65), (1, 0, 1)):
            invalid = snapshot(self.demand)
            rows = invalid[table]["sample"]
            rows[i], rows[j] = rows[j], rows[i]
            with self.subTest(table=table, i=i), self.assertRaises(ValueError):
                check_readback(self.demand, reference(self.demand), invalid, "before-bounds")

    def test_rejects_wrong_values_and_nulls(self):
        for table, row, column, kind, value in (
            (0, 0, 2, "real", 1.0), (0, 1, 0, "integer", None),
            (0, 1, 1, "real", self.demand[1] + 1), (0, 1, 2, "real", None),
            (0, 1, 3, "real", 99.0), (0, 1, 4, "real", 999.0),
            (0, 1, 5, "real", None), (0, 64, 0, "integer", 65),
            (0, 64, 1, "real", 1.0), (0, 64, 2, "real", 0.0),
            (0, 64, 3, "real", 0.0), (1, 1, 2, "integer", 0),
            (1, 0, 3, "string", "Demand"), (1, 0, 4, "string", ""),
            (1, 0, 5, "real", -0.5), (1, 0, 5, "real", 1.0),
            (1, 1, 5, "real", 0.01), (1, 0, 6, "string", "0.1"),
        ):
            invalid = snapshot(self.demand)
            invalid[table]["sample"][row][column] = cell(kind, value)
            with self.subTest(table=table, row=row, column=column, value=value), self.assertRaises(ValueError):
                check_readback(self.demand, reference(self.demand), invalid, "before-bounds")

        invalid = snapshot(self.demand)
        invalid[0]["sample"][64][0]["is_null"] = False
        with self.assertRaises(ValueError):
            check_readback(self.demand, reference(self.demand), invalid, "before-bounds")

    def test_rejects_historical_fit_with_consistent_residual_and_bounds(self):
        for series in (self.demand, self.replacement):
            invalid = snapshot(series)
            row = invalid[0]["sample"][1]
            estimate = row[2]["value"] + 1
            row[2:] = [cell("real", value) for value in (estimate, series[1] - estimate, estimate - 1, estimate + 1)]
            with self.assertRaisesRegex(ValueError, "historical fit disagrees with coefficients at period 2"):
                check_readback(series, reference(series), invalid, "before-bounds")

    def test_cli_audits_both_parts_in_one_invocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            capture = Path(tmp) / "ports.json"
            command = [sys.executable, "-B", str(HERE / "oracle.py"), "--readback", str(capture),
                       "--series", "replace", "--residual-position", "before-bounds"]
            valid = snapshot(self.replacement)
            wrong_port = copy.deepcopy(valid)
            wrong_port[1]["port"] = 0
            for result, success in ((valid, True), (wrong_port, False), (snapshot(self.replacement, self.demand), False)):
                capture.write_text(json.dumps(result), encoding="utf-8")
                run = subprocess.run(command, capture_output=True, text=True, check=False)
                with self.subTest(success=success, stderr=run.stderr):
                    self.assertEqual(run.returncode, 0 if success else 1)
                    self.assertEqual("ARIMAX_NATIVE_READBACK_OK" in run.stdout, success)


if __name__ == "__main__":
    unittest.main()
