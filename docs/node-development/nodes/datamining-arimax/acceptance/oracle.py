#!/usr/bin/env python3
"""Recompute the synthetic AR(1) reference and audit a pair of native output reads."""

import argparse
import csv
import json
import math
import re
from pathlib import Path
from statistics import NormalDist, mean

HERE = Path(__file__).resolve().parent
HORIZON = 6
CONFIDENCE = 0.95
ATOL = 1e-6
MODEL = [
    ["Period", "Period", "integer"],
    ["Demand", "Demand", "real"],
    ["Forecast", "Demand|Прогноз", "real"],
    ["Residual", "Demand|Ошибка аппроксимации", "real"],
    ["Lower", "Demand|Нижняя граница", "real"],
    ["Upper", "Demand|Верхняя граница", "real"],
]
COEFFICIENTS = [
    ["Parameter", "Parameter", "string"],
    ["Coefficient", "Coefficient", "real"],
]

NATIVE_MODEL = [
    ["Period", "Period", "integer"],
    ["Demand", "Demand", "real"],
    ["Demand_predicted", "Demand|Прогноз", "real"],
    ["Demand_residual", "Demand|Ошибка аппроксимации", "real"],
    ["Demand_lowerbound", "Demand|Нижняя граница", "real"],
    ["Demand_upperbound", "Demand|Верхняя граница", "real"],
]
NATIVE_COEFFICIENTS = [
    ["CoefficientType", "Тип", "string"],
    ["CoefficientName", "Параметр", "string"],
    ["Lag", "Лаг", "integer"],
    ["Name", "Имя входного поля", "string"],
    ["UniqueValue", "Уникальное значение", "string"],
    ["Coefficient", "Коэффициент", "real"],
    ["SE", "Стандартное отклонение", "real"],
    ["TStat", "T-статистика", "real"],
    ["PValue", "P-value", "real"],
]


def load_demand(path):
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != ["Period", "Demand"]:
            raise ValueError("expected ordered input columns Period,Demand")
        demand = []
        for period, row in enumerate(reader, 1):
            if len(row) != 2 or row[0] != str(period) or not re.fullmatch(r"-?\d+\.\d{4}", row[1]):
                raise ValueError(f"invalid Period or Demand on data row {period}")
            demand.append(float(row[1]))
    if len(demand) != 64 or not all(map(math.isfinite, demand)):
        raise ValueError("expected 64 finite demand observations")
    return demand


def reference(demand):
    # Conditional OLS on (y[t-1], y[t]); e[t] supplied by the generator is
    # irrelevant to the fit. Use the actual rounded CSV observations.
    x, y = demand[:-1], demand[1:]
    x_mean, y_mean = mean(x), mean(y)
    phi = math.fsum((a - x_mean) * (b - y_mean) for a, b in zip(x, y, strict=True))
    phi /= math.fsum((a - x_mean) ** 2 for a in x)
    intercept = y_mean - phi * x_mean
    fitted = [intercept + phi * value for value in x]
    residuals = [actual - prediction for actual, prediction in zip(y, fitted, strict=True)]
    sigma = math.sqrt(math.fsum(residual ** 2 for residual in residuals) / (len(y) - 2))
    z = NormalDist().inv_cdf((1 + CONFIDENCE) / 2)

    rows = [[1, demand[0], None, None, None, None]]
    for period, actual in enumerate(y, 2):
        prediction, residual = fitted[period - 2], residuals[period - 2]
        rows.append([period, actual, prediction, residual, prediction - z * sigma, prediction + z * sigma])

    prediction = demand[-1]
    variance_factor = 0.0
    for step in range(1, HORIZON + 1):
        prediction = intercept + phi * prediction
        variance_factor += phi ** (2 * (step - 1))
        width = z * sigma * math.sqrt(variance_factor)
        rows.append([len(demand) + step, None, prediction, None, prediction - width, prediction + width])

    # Freeze computed values to 12 decimals so insignificant libm differences
    # do not change the JSON. Retain the source observations and integer periods.
    for row in rows:
        row[2:] = [round(value, 12) if value is not None else None for value in row[2:]]
    return {
        "kind": "synthetic_conditional_ols_ar1",
        "parameters": {"p": 1, "d": 0, "q": 0, "constant": True, "horizon": HORIZON,
                       "confidence": CONFIDENCE, "residuals": True},
        "readback_atol": ATOL,
        "model": {"columns": MODEL, "rows": rows},
        "coefficients": {
            "columns": COEFFICIENTS,
            "rows": [["intercept", round(intercept, 12)], ["phi", round(phi, 12)]],
        },
    }


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def read_cell(cell, kind, where):
    if not isinstance(cell, dict) or cell.get("type") != kind or "value" not in cell:
        raise ValueError(f"{where}: missing value or wrong cell type")
    value, precision = cell["value"], cell.get("precision")
    if cell.get("is_null") is True and value is None and precision == "exact_null":
        return None
    if cell.get("is_null") is False:
        if kind == "integer" and precision == "exact_integer" and isinstance(value, str):
            if re.fullmatch(r"-?(?:0|[1-9][0-9]*)", value):
                return int(value)
        # Native JSON numbers can carry integer tokens in Real columns.
        if kind == "real" and precision == "17_significant_digits" and type(value) in (int, float):
            if math.isfinite(value):
                return value
        if kind == "string" and precision == "source_text" and isinstance(value, str):
            return value
    raise ValueError(f"{where}: invalid native value, precision or NULL")


def read_rows(port, columns, count):
    label = f"port {port['port']}"
    schema = port.get("schema")
    if not isinstance(schema, list) or len(schema) != len(columns) or any(
        not isinstance(field, dict) or type(field.get("index")) is not int
        or [field["index"], field.get("name"), field.get("label"), field.get("type")] != [i, *column]
        for i, (field, column) in enumerate(zip(schema, columns, strict=True))
    ):
        raise ValueError(f"{label}: schema names, labels, types or order differ")
    sample, precision = port.get("sample"), port.get("precision")
    if (
        port.get("sample_complete") is not True
        or not isinstance(precision, dict) or precision.get("numbers_verified") is not True
        or any(type(port.get(key)) is not int or port[key] != count for key in ("row_count", "sample_rows"))
        or not isinstance(sample, list) or len(sample) != count
    ):
        raise ValueError(f"{label}: incomplete or imprecise readback or wrong row count")
    rows = []
    for i, row in enumerate(sample, 1):
        if not isinstance(row, list) or len(row) != len(columns):
            raise ValueError(f"{label}: wrong cell count at row {i}")
        rows.append({
            name: read_cell(cell, kind, f"{label}, row {i}, {name}")
            for cell, (name, _, kind) in zip(row, columns, strict=True)
        })
    return rows


def check_readback(demand, baseline, readback, residual_position):
    if not isinstance(readback, list) or len(readback) != 2 or any(
        not isinstance(port, dict) or type(port.get("port")) is not int for port in readback
    ):
        raise ValueError("readback must contain two native port outputs")
    ports = {port["port"]: port for port in readback}
    if set(ports) != {0, 1}:
        raise ValueError("readback must include exactly one output per port 0 and 1")

    model, coefficients = ports[0], ports[1]
    if any(
        not all(isinstance(port.get(key), str) and port[key].strip() for key in ("port_guid", "execution_id"))
        or port.get("fresh") is not True
        or port.get("freshness_basis") != "completed_execution_port_source"
        for port in ports.values()
    ) or model["execution_id"] != coefficients["execution_id"] or model["port_guid"] == coefficients["port_guid"]:
        raise ValueError("readback must have distinct ports from the same completed execution")

    if residual_position == "before-bounds":
        columns = NATIVE_MODEL
    elif residual_position == "last":
        columns = NATIVE_MODEL[:3] + NATIVE_MODEL[4:] + NATIVE_MODEL[3:4]
    else:
        raise ValueError("select the expected native residual column position")

    model_rows = read_rows(model, columns, len(demand) + HORIZON)
    coefficient_rows = read_rows(coefficients, NATIVE_COEFFICIENTS, 2)
    identity_fields = ("CoefficientType", "CoefficientName", "Lag", "Name", "UniqueValue")
    identities = [tuple(row[name] for name in identity_fields) for row in coefficient_rows]
    if identities != [("AR", "AR[1]", 1, None, None), ("Intercept", "Константа", None, None, None)]:
        raise ValueError("readback coefficient order, identity or NULLs differ")
    phi, intercept = (row["Coefficient"] for row in coefficient_rows)
    for (_, conditional), estimate in zip(baseline["coefficients"]["rows"], (intercept, phi), strict=True):
        if estimate is None or not 0.1 < estimate / conditional < 10:
            raise ValueError("readback coefficient sign or magnitude differs")
    if not abs(phi) < 1:
        raise ValueError("readback AR coefficient must be stationary")

    forecast = demand[-1]
    for index, row in enumerate(model_rows):
        period = index + 1
        actual = row["Demand"]
        estimate = row["Demand_predicted"]
        residual = row["Demand_residual"]
        lower, upper = row["Demand_lowerbound"], row["Demand_upperbound"]
        if index < len(demand):
            if row["Period"] != period or actual != demand[index]:
                raise ValueError(f"readback input differs at period {period}")
            if index == 0:
                if any(value is not None for value in (estimate, residual, lower, upper)):
                    raise ValueError("readback first period must have null estimate, residual and bounds")
                continue
            if estimate is None or residual is None:
                raise ValueError(f"missing historical estimate or residual at period {period}")
            fitted = intercept + phi * demand[index - 1]
            if not math.isclose(estimate, fitted, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback historical fit disagrees with coefficients at period {period}")
            if not math.isclose(residual, actual - estimate, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback residual differs at period {period}")
        else:
            forecast = intercept + phi * forecast
            if row["Period"] is not None or actual is not None or residual is not None or estimate is None:
                raise ValueError(f"invalid future observation at period {period}")
            if not math.isclose(estimate, forecast, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback forecast disagrees with coefficients at period {period}")
            # Conditional OLS agrees with recorded first forecasts for these two fixtures.
            if index == len(demand) and not math.isclose(
                estimate, baseline["model"]["rows"][index][2], rel_tol=0, abs_tol=ATOL
            ):
                raise ValueError("readback first forecast differs from the current series")
        if lower is None or upper is None or not lower <= estimate <= upper:
            raise ValueError(f"readback interval does not contain the estimate at period {period}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify the frozen synthetic reference")
    mode.add_argument("--readback", type=Path, help="audit two completed native table-port outputs")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    parser.add_argument("--series", choices=("demand", "replace"), help="known input series for --readback")
    parser.add_argument("--residual-position", choices=("before-bounds", "last"),
                        help="expected position of the native residual column for --readback")
    args = parser.parse_args()
    if args.readback and not (args.series and args.residual_position):
        parser.error("--readback requires --series and --residual-position")
    if not args.readback and (args.series or args.residual_position):
        parser.error("--series and --residual-position require --readback")
    try:
        source = HERE.parent / "fixtures/replace.csv" if args.series == "replace" else HERE / "data/demand.csv"
        demand = load_demand(source)
        baseline = reference(demand)
        if args.check:
            expected = json.loads(args.expected.read_text(encoding="utf-8"))
            if canonical(baseline) != canonical(expected):
                raise ValueError("frozen reference differs in schema, parameters or ordered values")
            print("ARIMAX_ORACLE_OK")
        elif args.readback:
            readback = json.loads(args.readback.read_text(encoding="utf-8"))
            check_readback(demand, baseline, readback, args.residual_position)
            print("ARIMAX_NATIVE_READBACK_OK")
        else:
            print(json.dumps(baseline, ensure_ascii=False, indent=2, allow_nan=False))
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError, csv.Error) as error:
        parser.exit(1, f"ARIMAX_ORACLE_MISMATCH: {error}\n")


if __name__ == "__main__":
    main()
