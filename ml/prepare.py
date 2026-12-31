"""Turns EPA's yearly summary workbook into one row per facility and year.

    python ml/prepare.py path/to/ghgp_data_by_year.xlsx

Writes ml/data/facility_years.csv and prints what was kept and dropped, plus the file's SHA-256.
"""

import argparse
import hashlib
import re
from pathlib import Path

import pandas as pd

OUTPUT = Path(__file__).parent / "data" / "facility_years.csv"
YEAR_COLUMN = re.compile(r"^(20\d\d) total reported direct emissions$", re.IGNORECASE)


def find_table(sheets: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """The table starts below some notes, so look for the row that names the columns."""
    for name, raw in sheets.items():
        for index in range(min(10, len(raw))):
            header = [str(value).strip() for value in raw.iloc[index]]
            if "Facility Id" in header and any(YEAR_COLUMN.match(column) for column in header):
                print(f"Using sheet '{name}', column names in row {index + 1}")
                table = raw.iloc[index + 1:].copy()
                table.columns = header
                return table
    raise SystemExit("No sheet has a 'Facility Id' column and yearly direct emissions. Has the layout changed?")


def to_facility_years(table: pd.DataFrame) -> pd.DataFrame:
    industry = next(column for column in table.columns if "Industry Type (sectors)" in column)
    years = {column: int(YEAR_COLUMN.match(column)[1]) for column in table.columns if YEAR_COLUMN.match(column)}

    long = table.melt(id_vars=["Facility Id", industry], value_vars=list(years), var_name="year", value_name="tonnes")
    long["year"] = long["year"].map(years)
    long["tonnes"] = pd.to_numeric(long["tonnes"], errors="coerce")
    long = long.rename(columns={"Facility Id": "facility", industry: "industry"})
    # Some facilities list several industries. The first one is enough to group similar facilities.
    long["industry"] = long["industry"].fillna("Unknown").astype(str).str.split(",").str[0].str.strip()

    print(f"Facilities: {table['Facility Id'].nunique()}, years: {min(years.values())} to {max(years.values())}")
    print(f"Facility-years in the file:     {len(long)}")
    print(f"Dropped, nothing reported:      {long['tonnes'].isna().sum()}")
    print(f"Dropped, zero or negative:      {(long['tonnes'] <= 0).sum()}")
    kept = long[long["tonnes"] > 0].sort_values(["facility", "year"])
    if kept.duplicated(["facility", "year"]).any():
        raise SystemExit("A facility appears twice in one year. Check the file by hand.")
    print(f"Kept:                           {len(kept)}")
    return kept


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook", type=Path)
    path = parser.parse_args().workbook
    print("SHA-256:", hashlib.sha256(path.read_bytes()).hexdigest())
    result = to_facility_years(find_table(pd.read_excel(path, sheet_name=None, header=None)))
    OUTPUT.parent.mkdir(exist_ok=True)
    result.to_csv(OUTPUT, index=False)
    print("Written to", OUTPUT)
