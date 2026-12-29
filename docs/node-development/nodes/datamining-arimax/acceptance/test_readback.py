"""Regression cases for normalized ARIMAX readback on the two stage-0 series."""

import unittest
from pathlib import Path

from oracle import ATOL, check_readback, load_demand, reference


class ReadbackTest(unittest.TestCase):
    def setUp(self):
        node = Path(__file__).resolve().parents[1]
        self.demand = load_demand(node / "acceptance/data/demand.csv")
        self.replacement = load_demand(node / "fixtures/replace.csv")

    def test_rejects_forecast_from_other_series_even_when_ports_agree(self):
        for current, other in [(self.demand, self.replacement), (self.replacement, self.demand)]:
            with self.subTest(first_observation=current[0]):
                baseline = reference(current)
                readback = reference(current)
                coeff_rows = reference(other)["coefficients"]["rows"]
                readback["coefficients"]["rows"] = coeff_rows
                (_, intercept), (_, phi) = coeff_rows
                forecast = current[-1]
                for row in readback["model"]["rows"][len(current):]:
                    forecast = intercept + phi * forecast
                    row[2:] = [forecast, None, forecast - 1, forecast + 1]

                with self.assertRaisesRegex(ValueError, "first forecast differs from the current series"):
                    check_readback(current, baseline, readback)

    def test_accepts_both_fits_and_checks_recorded_first_forecasts(self):
        studio_intercept, studio_phi = 4.620217790160304, 0.5383337064971903
        observations = [
            (self.demand, studio_intercept + studio_phi * self.demand[-1]),
            (self.replacement, 17.641733),
        ]
        for series, observed_first in observations:
            with self.subTest(first_observation=series[0]):
                baseline = reference(series)
                self.assertAlmostEqual(
                    baseline["model"]["rows"][len(series)][2], observed_first, delta=ATOL
                )
                check_readback(series, baseline, reference(series))

        # Studio retained the original fit after this input replacement.
        self.assertAlmostEqual(
            studio_intercept + studio_phi * self.replacement[-1], 13.741044, delta=ATOL
        )


if __name__ == "__main__":
    unittest.main()
