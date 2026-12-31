# Model experiment

Question: does a simple model notice wrong emission reports better than fixed rules, when both may raise the same number of alerts? If not, CarboCred ships only the rules. The reasons for each choice are in [ML_CHECK_DESIGN.md](../docs/ML_CHECK_DESIGN.md), section 6.

**Status: the code is ready and tested on invented data. It has not been run on the EPA file, so there are no results yet.**

## Run it

1. Create an environment, so these packages stay out of your other projects:
   ```powershell
   python -m venv ml/.venv; ml/.venv/Scripts/pip install -r ml/requirements.txt
   ```
2. Download "2023 Data Summary Spreadsheets" from the [EPA data sets page](https://www.epa.gov/ghgreporting/data-sets) and unpack it into `ml/data/`. Git ignores that folder.
3. Prepare the data. Use the name of the workbook that covers all years:
   ```powershell
   ml/.venv/Scripts/python ml/prepare.py ml/data/WORKBOOK.xlsx
   ```
   Write the download date, the printed SHA-256 and the row counts here.
4. Look at the validation years as often as you like:
   ```powershell
   ml/.venv/Scripts/python ml/experiment.py
   ```
5. When nothing will change any more, open the test years **once** and save the output as `ml/RESULTS.md`:
   ```powershell
   ml/.venv/Scripts/python ml/experiment.py --final
   ```

Tests: `ml/.venv/Scripts/python -m unittest discover ml`

## Shipping rule

Fixed before opening the test years. At a 6% alert share, "model + copy + unit rule" is compared with "change + copy rule". The model may be used only if all four hold:

1. It catches at least 10 percentage points more reports that were lowered to 50%, and to 75%.
2. The 95% range of both gains is above zero.
3. It is not worse on unit mistakes and copied values.
4. CarboCred reports have at least two earlier comparable periods.

Even then it first runs in the background without changing any risk level.

## One change from the design

The design plants errors in a random 5% of reports, 20 times. The code plants each error in every report instead. A report's score does not depend on other reports, so this gives the same average without the randomness.

## Limits

- The data covers large US facilities. Results do not carry over to small Indian businesses.
- The errors are planted. The results do not show how many real errors would be found.
- Alerts on unmodified reports are not all false alarms. Some may be real mistakes that nobody corrected.
- EPA has already corrected many reports in this file, so it is cleaner than first submissions.
- The file gives each facility's latest industry, which may differ from earlier years.
