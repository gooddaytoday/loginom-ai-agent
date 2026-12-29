#!/usr/bin/env python3
"""Fit an intercept and one slope by maximum-likelihood logistic regression."""

import csv
import sys
from math import exp
from pathlib import Path


def probability(logit):
    tail = exp(-abs(logit))
    return (1 if logit >= 0 else tail) / (1 + tail)


def fit(observations):
    intercept = slope = 0.0
    for _ in range(50):
        score_0 = score_1 = information_00 = information_01 = information_11 = 0.0
        for x, is_event in observations:
            p = probability(intercept + slope * x)
            residual = is_event - p
            weight = p * (1 - p)
            score_0 += residual
            score_1 += x * residual
            information_00 += weight
            information_01 += x * weight
            information_11 += x * x * weight
        determinant = information_00 * information_11 - information_01 ** 2
        if determinant <= 0:
            raise ValueError("the logistic fit has singular information")
        step_0 = (information_11 * score_0 - information_01 * score_1) / determinant
        step_1 = (information_00 * score_1 - information_01 * score_0) / determinant
        intercept += step_0
        slope += step_1
        if max(abs(step_0), abs(step_1)) < 1e-12:
            return intercept, slope
    raise ValueError("the logistic fit did not converge")


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/train.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        rows = [(row["RowID"], float(row["X"]), {"yes": True, "no": False}[row["Target"]])
                for row in csv.DictReader(stream)]

    intercept, slope = fit([(x, is_event) for _, x, is_event in rows])
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RowID", "Target_predicted", "PredictionProbability"))
    for row_id, x, _ in rows:
        p = probability(intercept + slope * x)
        writer.writerow((row_id, "yes" if p >= 0.75 else "no", format(p, ".15g")))


if __name__ == "__main__":
    main()
