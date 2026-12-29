#!/usr/bin/env python3
"""Recompute the synthetic AR(1) reference and audit a normalized readback."""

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


def finite_real(value):
    return type(value) is float and math.isfinite(value)


def check_readback(demand, baseline, readback):
    # The producer documents and verifies the native schema before projection.
    # Both tables here must be extracted from the same execution.
    model, coefficients = readback["model"], readback["coefficients"]
    if model["columns"] != MODEL or coefficients["columns"] != COEFFICIENTS:
        raise ValueError("readback names, labels, types or column order differ")
    coeff_rows, model_rows = coefficients["rows"], model["rows"]
    if len(coeff_rows) != 2 or any(len(row) != 2 for row in coeff_rows):
        raise ValueError("readback must contain exactly two coefficient rows")
    if [row[0] for row in coeff_rows] != ["intercept", "phi"]:
        raise ValueError("readback coefficient order or identity differs")
    intercept, phi = (row[1] for row in coeff_rows)
    for (_, estimate), (_, conditional) in zip(coeff_rows, baseline["coefficients"]["rows"], strict=True):
        if not finite_real(estimate) or not 0.1 < estimate / conditional < 10:
            raise ValueError("readback coefficient type, sign or magnitude differs")
    if not abs(phi) < 1:
        raise ValueError("readback AR coefficient must be stationary")

    if len(model_rows) != len(demand) + HORIZON:
        raise ValueError("readback row count differs")
    forecast = demand[-1]
    for index, row in enumerate(model_rows):
        period, actual, estimate, residual, lower, upper = row
        if type(period) is not int or period != index + 1:
            raise ValueError("readback period order or type differs")
        if index < len(demand):
            if not finite_real(actual) or actual != demand[index]:
                raise ValueError(f"readback input differs at period {period}")
            if index == 0:
                if any(value is not None for value in (estimate, residual, lower, upper)):
                    raise ValueError("readback first period must have null estimate, residual and bounds")
                continue
            if not finite_real(estimate) or not finite_real(residual):
                raise ValueError(f"missing historical estimate or residual at period {period}")
            fitted = intercept + phi * demand[index - 1]
            if not math.isclose(estimate, fitted, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback historical fit disagrees with coefficients at period {period}")
            if not math.isclose(residual, actual - estimate, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback residual differs at period {period}")
        else:
            forecast = intercept + phi * forecast
            if actual is not None or residual is not None or not finite_real(estimate):
                raise ValueError(f"invalid future observation at period {period}")
            if not math.isclose(estimate, forecast, rel_tol=0, abs_tol=ATOL):
                raise ValueError(f"readback forecast disagrees with coefficients at period {period}")
            # The first conditional-OLS forecast agrees with the recorded Studio
            # observations for both stage-0 fixtures (see discovery.md).
            if index == len(demand) and not math.isclose(
                estimate, baseline["model"]["rows"][index][2], rel_tol=0, abs_tol=ATOL
            ):
                raise ValueError("readback first forecast differs from the current series")
        if not (finite_real(lower) and finite_real(upper) and lower <= estimate <= upper):
            raise ValueError(f"readback interval does not contain the estimate at period {period}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify the frozen synthetic reference")
    mode.add_argument("--readback", type=Path, help="audit a normalized Studio snapshot")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        demand = load_demand(HERE / "data/demand.csv")
        baseline = reference(demand)
        if args.check:
            expected = json.loads(args.expected.read_text(encoding="utf-8"))
            if canonical(baseline) != canonical(expected):
                raise ValueError("frozen reference differs in schema, parameters or ordered values")
            print("ARIMAX_ORACLE_OK")
        elif args.readback:
            check_readback(demand, baseline, json.loads(args.readback.read_text(encoding="utf-8")))
            print("ARIMAX_NORMALIZED_READBACK_OK")
        else:
            print(json.dumps(baseline, ensure_ascii=False, indent=2, allow_nan=False))
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError, csv.Error) as error:
        parser.exit(1, f"ARIMAX_ORACLE_MISMATCH: {error}\n")


if __name__ == "__main__":
    main()
