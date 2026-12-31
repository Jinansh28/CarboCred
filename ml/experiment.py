"""Does a simple model notice wrong emission reports better than fixed rules?

    python ml/experiment.py            uses the validation years 2019 to 2021
    python ml/experiment.py --final    uses the test years 2022 and 2023. Run this once, at the end.

See docs/ML_CHECK_DESIGN.md, section 6, for the reasons behind each choice.
"""

import argparse
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge

DATA = Path(__file__).parent / "data" / "facility_years.csv"
TRAIN, VALIDATION, TEST = range(2012, 2019), range(2019, 2022), range(2022, 2024)
ALERT_SHARES = [0.02, 0.05, 0.06, 0.10]
MAIN_SHARE = 0.06
PENALTIES = [0.1, 1, 10, 100, 1000]
MIN_INDUSTRY_ROWS = 30
PLANTED_SHARE = 0.05  # only used to translate the results into "how many alerts were real"

PLANTED_ERRORS = {
    "reported 90%": 0.9, "reported 75%": 0.75, "reported 50%": 0.5, "reported 25%": 0.25,
    "divided by 1,000": 1 / 1000, "multiplied by 1,000": 1000,
    "digit dropped": 1 / 10, "digit added": 10,
    "copied from last year": None,
    "doubled": 2, "five times": 5,
}
NUMBERS = ["last", "last_change", "industry_change"]


def build_rows(data: pd.DataFrame) -> pd.DataFrame:
    """One row per report that can be judged: it needs the two years directly before it."""
    log = data.assign(log=np.log(data["tonnes"]))[["facility", "industry", "year", "log"]]
    rows = log
    for back, name in [(1, "last"), (2, "before_last")]:
        earlier = log[["facility", "year", "log"]].rename(columns={"log": name})
        rows = rows.merge(earlier.assign(year=earlier["year"] + back), on=["facility", "year"], how="left")
    rows = rows.dropna(subset=["last", "before_last"]).copy()
    rows["last_change"] = rows["last"] - rows["before_last"]
    # LAST year's typical change. This year's is not known yet when a report arrives.
    rows["industry_change"] = rows.groupby(["industry", "year"])["last_change"].transform("median")
    return rows.reset_index(drop=True)


class ExpectedEmissions:
    """ln(expected) = a + b1*last + b2*last_change + b3*industry_change + industry adjustment"""

    def __init__(self, penalty: float):
        self.ridge = Ridge(alpha=penalty)

    def _inputs(self, rows):
        industries = np.column_stack([rows["industry"] == name for name in self.industries]).astype(float)
        return np.column_stack([rows[NUMBERS].to_numpy(), industries])

    def fit(self, rows):
        self.industries = sorted(rows["industry"].unique())
        self.ridge.fit(self._inputs(rows), rows["log"])
        errors = rows["log"] - self.expected(rows)
        # The median distance from the median. A few extreme values hardly change it.
        typical = lambda values: 1.4826 * np.median(np.abs(values - np.median(values)))
        self.overall_spread = typical(errors)
        groups = errors.groupby(rows["industry"])
        self.spread = {name: typical(values) for name, values in groups if len(values) >= MIN_INDUSTRY_ROWS}
        return self

    def expected(self, rows):
        return self.ridge.predict(self._inputs(rows))

    def surprise(self, rows, reported):
        spread = rows["industry"].map(self.spread).fillna(self.overall_spread).clip(lower=1e-6)
        return ((reported - self.expected(rows)) / spread).to_numpy()


def make_methods(model):
    """Each method gives every report a score. The highest scores become alerts."""
    def change(rows, reported):
        return np.abs(reported - rows["last"].to_numpy())

    def model_score(rows, reported):
        return np.abs(model.surprise(rows, reported))

    def always_alert(score, rows, reported, unit_rule):
        size = change(rows, reported)
        certain = size < 1e-9
        if unit_rule:
            certain |= (size > np.log(700)) & (size < np.log(1400))
        return np.where(certain, 1e9, score(rows, reported))

    return {
        "1 change rule": change,
        "2 change + copy rule": lambda rows, reported: always_alert(change, rows, reported, False),
        "3 model": model_score,
        "4 model + copy + unit rule": lambda rows, reported: always_alert(model_score, rows, reported, True),
    }


def plant(rows, factor):
    return rows["last"].to_numpy() if factor is None else rows["log"].to_numpy() + np.log(factor)


def choose_penalty(train, validation):
    def typical_error(penalty):
        model = ExpectedEmissions(penalty).fit(train)
        return np.median(np.abs(validation["log"] - model.expected(validation)))
    return min(PENALTIES, key=typical_error)


def threshold(scores, share):
    """The score that this share of ordinary validation reports exceeds."""
    return np.quantile(scores, 1 - share)


def confidence_range(difference, facilities, seed=1, repeats=2000):
    """95% range of a mean, drawing whole facilities because reports of one facility are related."""
    groups = pd.DataFrame({"value": np.asarray(difference, float), "facility": np.asarray(facilities)}).groupby("facility")["value"]
    totals, counts = groups.sum().to_numpy(), groups.size().to_numpy()
    draws = np.random.default_rng(seed).multinomial(len(totals), np.full(len(totals), 1 / len(totals)), size=repeats)
    return np.quantile(draws @ totals / (draws @ counts), [0.025, 0.975])


def run(data, final=False):
    rows = build_rows(data)
    train, validation, test = (rows[rows["year"].isin(years)].reset_index(drop=True) for years in (TRAIN, VALIDATION, TEST))
    judged = test if final else validation
    penalty = choose_penalty(train, validation)
    model = ExpectedEmissions(penalty).fit(train)
    methods = make_methods(model)

    # Every planted error is tried on every report. A report's score does not depend on the other
    # reports, so this gives the average over all random choices of planted reports, without chance.
    caught, clean = {}, {}
    for method, score in methods.items():
        ordinary = score(validation, validation["log"].to_numpy())
        for share in ALERT_SHARES:
            limit = threshold(ordinary, share)
            clean[method, share] = score(judged, judged["log"].to_numpy()) > limit
            for error, factor in PLANTED_ERRORS.items():
                caught[method, share, error] = score(judged, plant(judged, factor)) > limit
    return {"rows": rows, "train": train, "judged": judged, "model": model, "penalty": penalty,
            "methods": list(methods), "caught": caught, "clean": clean}


def shipping_decision(result):
    """The rule from design section 6.7, written before the test years were opened."""
    rules, model = "2 change + copy rule", "4 model + copy + unit rule"
    facilities = result["judged"]["facility"]
    gain = lambda error: (result["caught"][model, MAIN_SHARE, error].astype(float)
                          - result["caught"][rules, MAIN_SHARE, error])
    under = ["reported 50%", "reported 75%"]
    ranges = {error: confidence_range(gain(error), facilities) for error in under}
    checks = {
        "at least 10 points more under-reporting caught": all(gain(error).mean() >= 0.10 for error in under),
        "95% range of that gain is above zero": all(low > 0 for low, _ in ranges.values()),
        "not worse on unit mistakes and copies": all(
            gain(error).mean() >= 0 for error in ["divided by 1,000", "multiplied by 1,000", "copied from last year"]),
    }
    return checks, {error: (gain(error).mean(), *ranges[error]) for error in under}


def print_report(data, result):
    rows, judged, train = result["rows"], result["judged"], result["train"]
    percent = lambda values: f"{100 * np.mean(values):.1f}%" if len(values) else "no rows"
    years = sorted(judged["year"].unique())
    not_scored = data["year"].isin(years).sum() - len(judged)
    copies = np.abs(judged["log"] - judged["last"]) < 1e-9
    print(f"\nJudged {len(judged)} reports from {years[0]} to {years[-1]}; {not_scored} could not be judged (no two earlier years)")
    print(f"Trained on {len(train)} reports, penalty {result['penalty']}. Unchanged from last year without planting: {percent(copies)}")

    for share in ALERT_SHARES:
        table = pd.DataFrame({method: {
            "alerts on unmodified reports": percent(result["clean"][method, share]),
            **{error: percent(result["caught"][method, share, error]) for error in PLANTED_ERRORS},
        } for method in result["methods"]})
        print(f"\nShare caught when {share:.0%} of ordinary reports may raise an alert\n{table.to_string()}")

    known = judged["facility"].isin(train["facility"])
    big_industries = judged["industry"].isin(train["industry"].value_counts()[lambda n: n >= MIN_INDUSTRY_ROWS * 10].index)
    groups = {**{str(year): judged["year"] == year for year in years},
              "facility seen in training": known, "facility new to the model": ~known,
              "large industries": big_industries, "small industries": ~big_industries}
    print(f"\n'reported 50%' caught per group, {MAIN_SHARE:.0%} alerts")
    print(pd.DataFrame({method: {name: percent(result["caught"][method, MAIN_SHARE, "reported 50%"][mask.to_numpy()])
                                 for name, mask in groups.items()} for method in result["methods"]}).to_string())

    print(f"\nIf {PLANTED_SHARE:.0%} of reports were halved, this share of alerts would point at one:")
    for method in result["methods"]:
        hits = PLANTED_SHARE * result["caught"][method, MAIN_SHARE, "reported 50%"].mean()
        others = (1 - PLANTED_SHARE) * result["clean"][method, MAIN_SHARE].mean()
        print(f"  {method}: {hits / (hits + others):.1%}" if hits + others else f"  {method}: no alerts")

    checks, gains = shipping_decision(result)
    print("\nMay the model be used? Every line must be True.")
    for error, (mean, low, high) in gains.items():
        print(f"  Gain on '{error}': {100 * mean:.1f} points (95% range {100 * low:.1f} to {100 * high:.1f})")
    for name, passed in checks.items():
        print(f"  {name}: {bool(passed)}")
    print("  CarboCred reports have two earlier comparable periods: decide by hand")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--final", action="store_true", help="use the test years; run this once")
    options = parser.parse_args()
    if not DATA.exists():
        raise SystemExit("Run ml/prepare.py first. See ml/README.md.")
    table = pd.read_csv(DATA)
    print_report(table, run(table, options.final))
