"""Run with: python -m unittest discover ml

These tests use invented facilities. They show that the code does what it says, not how well the
method works on real reports.
"""

import unittest

import numpy as np
import pandas as pd

import experiment as ex
from prepare import find_table, to_facility_years


def invented_facilities(count=240, seed=7):
    random = np.random.default_rng(seed)
    parts = []
    for facility in range(count):
        noise = 0.05 if facility % 2 else 0.3  # one steady industry, one that changes a lot
        path = random.normal(11, 1) + np.cumsum(random.normal(0, noise, 14))
        parts.append(pd.DataFrame({"facility": facility, "industry": "steady" if facility % 2 else "changing",
                                   "year": range(2010, 2024), "tonnes": np.exp(path)}))
    return pd.concat(parts, ignore_index=True)


class Experiment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = invented_facilities()
        cls.result = ex.run(cls.data, final=True)

    def test_same_input_gives_same_result(self):
        again = ex.run(self.data, final=True)
        for key, values in self.result["caught"].items():
            np.testing.assert_array_equal(values, again["caught"][key])

    def test_inputs_never_use_this_year_or_later(self):
        changed = self.data.copy()
        changed.loc[changed["year"] >= 2018, "tonnes"] *= 50
        columns = ["last", "last_change", "industry_change"]
        before, after = (ex.build_rows(table).query("year == 2018")[columns] for table in (self.data, changed))
        np.testing.assert_allclose(before, after)

    def test_training_and_thresholds_never_see_the_test_years(self):
        changed = self.data.copy()
        later = changed["year"] >= 2022
        changed.loc[later, "tonnes"] = np.random.default_rng(1).uniform(1, 1e6, later.sum())
        other = ex.run(changed, final=True)
        np.testing.assert_allclose(self.result["model"].ridge.coef_, other["model"].ridge.coef_)
        self.assertEqual(self.result["penalty"], other["penalty"])
        self.assertEqual(self.result["model"].spread, other["model"].spread)

    def test_one_prediction_by_hand(self):
        model = self.result["model"]
        row = self.result["judged"].iloc[[0]]
        a, (b1, b2, b3, *industries) = model.ridge.intercept_, model.ridge.coef_
        adjustment = industries[model.industries.index(row["industry"].item())]
        by_hand = (a + b1 * row["last"].item() + b2 * row["last_change"].item()
                   + b3 * row["industry_change"].item() + adjustment)
        self.assertAlmostEqual(by_hand, model.expected(row)[0])

        spread = model.spread[row["industry"].item()]
        self.assertAlmostEqual((row["log"].item() - by_hand) / spread, model.surprise(row, row["log"].to_numpy())[0])

    def test_facilities_without_two_earlier_years_are_not_judged(self):
        data = pd.DataFrame({"facility": 1, "industry": "x", "year": [2010, 2011, 2012, 2014, 2015], "tonnes": 5.0})
        self.assertEqual(ex.build_rows(data)["year"].tolist(), [2012])

    def test_copies_and_unit_mistakes_are_caught_by_their_rules(self):
        caught = self.result["caught"]
        self.assertTrue(caught["2 change + copy rule", 0.02, "copied from last year"].all())
        self.assertFalse(caught["1 change rule", 0.02, "copied from last year"].any())
        self.assertGreater(caught["4 model + copy + unit rule", 0.02, "divided by 1,000"].mean(), 0.95)

    def test_a_perfect_method_would_be_allowed_and_an_equal_one_would_not(self):
        rows = self.result["judged"]
        def decide(model_catches):
            caught = {(method, ex.MAIN_SHARE, error): np.full(len(rows), catches)
                      for method, catches in [("2 change + copy rule", False), ("4 model + copy + unit rule", model_catches)]
                      for error in ex.PLANTED_ERRORS}
            return all(ex.shipping_decision({"judged": rows, "caught": caught})[0].values())
        self.assertTrue(decide(True))
        self.assertFalse(decide(False))

    def test_the_report_prints(self):
        ex.print_report(self.data, self.result)


class Prepare(unittest.TestCase):
    HEADER = ["Facility Id", "State", "Latest Reported Industry Type (sectors)",
              "2023 Total reported direct emissions", "2022 Total reported direct emissions"]

    def table(self, *rows):
        return find_table({"Notes": pd.DataFrame([["Read me"]]),
                           "Direct": pd.DataFrame([["Title"] + [None] * 4, self.HEADER, *rows])})

    def test_one_row_per_facility_and_year_without_empty_or_zero_values(self):
        result = to_facility_years(self.table([1, "TX", "Power Plants,Waste", 100.5, None], [2, "CA", None, 0, "7"]))
        self.assertEqual(result[["facility", "industry", "year", "tonnes"]].values.tolist(),
                         [[1, "Power Plants", 2023, 100.5], [2, "Unknown", 2022, 7.0]])

    def test_stops_when_a_facility_appears_twice(self):
        with self.assertRaises(SystemExit):
            to_facility_years(self.table([1, "TX", "Waste", 1, 1], [1, "TX", "Waste", 2, 2]))


if __name__ == "__main__":
    unittest.main()
