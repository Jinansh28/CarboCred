# CarboCred: Report Check Design

Status: **the report, the rules and the admin review are built. The model is only prepared (see [ml/README.md](../ml/README.md)) and has no results.** Written 2026-12-30 against commit `725b068`; "today" below means that commit.

What was built differently:

- The grid factor is 0.716 kg/kWh from CEA version 19 (2022-23), the newest official file that could be opened. The examples below still use 0.82.
- Planted errors are tried on every report instead of a random 5%. The average is the same, without chance.
Finding IDs such as `A2-07` refer to [AUDIT_REPORT_2.md](./AUDIT_REPORT_2.md). Task IDs such as `M7.2` refer to [TASKS.md](./TASKS.md).

---

## 1. Summary and recommendation

| Question | Answer |
|---|---|
| Is the check worth building? | **Yes, as structured reports plus rules.** Today an admin sees an amount and a generic reason, so there is nothing to judge. |
| Is the machine learning part worth building? | **As an offline experiment, yes. As a live feature, probably not.** |
| Why the doubt? | The US EPA data covers facilities that mostly emit 25,000 tonnes or more a year and excludes emissions from purchased electricity. CarboCred's inputs are electricity, kilometres, recycling, trees and solar from small businesses. |
| What ships first? | A report with raw values, amounts calculated on the server, and Stage A rules. |
| When does the model ship? | Only if it beats the rules by a margin fixed in advance (section 6.7). "The rules did as well, so I shipped the rules" is a valid result. |
| Biggest risk | Presenting a model tested on large US facilities as if it validates small Indian businesses. |

**The check only advises.** It never approves, rejects or mints. A person makes every decision.

---

## 2. What exists today

1. `frontend/src/lib/carbonCalculator.js` turns six inputs into two numbers.
2. `frontend/src/hooks/useCarbonAward.js:38-56` sends up to two unrelated requests with fixed reasons. The six inputs are discarded.
3. `POST /api/requests` stores whatever amount the browser sent (`A2-07`).
4. An admin approves each request separately, so credits can be issued while the matching debt is rejected or lost (`A2-08`).

There is no reporting period. The same solar output, or the same trees at 20 kg each, can be claimed again every day.

---

## 3. The structured report (build this first)

### 3.1 Where it lives

**Decision: extend `CreditRequest` with a version 2 shape. Do not add a second collection.**

One MongoDB document can be updated atomically. Two linked documents would need a multi-document transaction, which needs a replica set, and `docker-compose.yml` runs a single MongoDB server. One document also keeps the existing queue, "My Requests" and permission code working.

```js
// CreditRequest, schemaVersion 2 (illustrative)
{
  schemaVersion: 2,
  entityAddress, submittedBy,

  report: {                         // never edited after submission
    facilityName: "Pune workshop",
    facilityKey:  "pune workshop",  // trimmed, lower case, used for matching
    sector:       "food-processing",
    periodStart:  "2026-10-01",     // whole calendar months, stored as UTC dates
    periodEnd:    "2026-10-31",
    activities: {                   // null means "not reported"; 0 means "reported as zero"
      gridElectricityKwh: "1200.50",
      dieselLitres: null,
      vehicleKm: "340",
      otherDirectCo2eKg: null, otherDirectNote: null,
      solarKwh: "400", solarCapacityKw: "5",
      recycledKg: "0",
      treesPlanted: null
    },
    evidence: { reference: "Bill 2026-10", sha256: null }
  },

  calculation: {                    // written by the server only
    factorSetVersion: "in-2026.1",
    factorsUsed: { gridElectricityKwh: { gramsPerUnit: 820, source: "..." } },
    debtKg: 1056, creditKg: 328
  },

  checks:   [ /* section 5.4 */ ],
  decision: { action, by, at, reason, checkId },
  legs: [                           // DEBT is always first
    { type: "DEBT",   amount: 1056, state: "PENDING", txHash: null, nonce: null },
    { type: "CREDIT", amount: 328,  state: "PENDING", txHash: null, nonce: null }
  ],
  status: "PENDING"
}
```

The numbers above use today's calculator factors (1200.50 × 0.82 + 340 × 0.21 = 1055.81, and 400 × 0.82 = 328). They show the shape and do not endorse the factors.

### 3.2 Decisions and reasons

| Decision | Reason |
|---|---|
| Separate "not reported" from "zero" | A missing electricity figure is a common way to under-report. `nonNegativeAmount()` currently turns both into 0. |
| Round debt **up** and credits **down** | Rounding should never favour the reporter. Today both round down, so emissions under 1 kg create no debt. |
| Use integer arithmetic (grams per unit, inputs in hundredths) | Avoids floating-point differences and makes the result easy to explain and test. |
| Store the factors as well as their version | An old report must still be explainable after the factors change. |
| Require whole calendar months | Overlap and coverage checks become simple. |
| Ask for solar capacity | Without it, "more output than possible" cannot be checked. |
| Replace the free "CO₂ emitted" number with fuel quantities where possible | A person can check litres against a bill. The free number stays available but needs a note and is always marked for a closer look. |

### 3.3 Emission factors

Keep one versioned file, for example `backend/src/factors/in-2026.1.json`. Each factor needs a value, unit, source link and year. The browser fetches the current set from `GET /api/factors/current` to show a preview, and the server's result is the one that counts.

The current `0.82` kg/kWh grid factor has no source or date. A secondary source reports 0.727 for India in 2023-24, including renewables ([Saur Energy](https://www.saurenergy.com/solar-energy-news/ceas-co2-baseline-database-impact-of-re-on-indian-grid-emissions-intensity)). I did not confirm it in a Central Electricity Authority (CEA) document. CEA has since published a [Version 22.0 guide](https://cea.nic.in/wp-content/uploads/baseline/2026/09/User_Guide__Version_22.0.pdf), which revises some 2023-24 data. **Read it yourself and cite it before changing the value.** If 0.727 is right, 0.82 gives clean energy about 13% too much credit and records about 13% too much debt for grid use.

### 3.4 How this fixes the leads

- **L6 (server trusts the browser):** the browser sends raw values. The server calculates the amounts and ignores any amount in the request. The page may also send the preview it displayed. If that differs from the server's result, rule R1 records it.
- **L7 (credit and debt split):** one report has one decision. The debt is recorded first, and the credit is minted only after the debt is confirmed. If the process stops halfway, the user holds debt without credit, which is the safe direction, and recovery (`M5.4`) finishes the second leg.

### 3.5 Existing requests

- Documents without `schemaVersion` are treated as version 1. No raw values can be reconstructed, so none are invented.
- They show as **"Not checked: older request without activity data"**.
- Pending version 1 requests can still be approved by hand with a written reason, or rejected with a request to resubmit.
- After version 2 is live, `POST /api/requests` stops accepting the old shape.

---

## 4. Flow

```mermaid
flowchart TD
    U["User enters activity values and period"] --> API["POST /api/requests"]
    API --> V{"Valid shape, linked wallet?"}
    V -- no --> E["400 or 403, nothing stored"]
    V -- yes --> C["Server calculates debt and credit"]
    C --> S[("MongoDB: one report, status PENDING")]
    S --> R["Run Stage A rules"]
    R --> M{"Model approved for use?"}
    M -- "no (default)" --> L["Risk level and reasons"]
    M -- yes --> X["Compare debt with expected range"]
    X --> L
    R -. "error or timeout" .-> N["NOT CHECKED"]
    L --> Q["Admin queue"]
    N --> Q
    Q --> D{"Admin decides"}
    D -- "reject + reason" --> RJ["REJECTED"]
    D -- "approve (reason needed if HIGH or NOT CHECKED)" --> T1["Record DEBT on chain"]
    T1 --> T2["Mint CREDIT on chain"]
    T2 --> A["APPROVED, both hashes stored"]
```

The check has no arrow to the blockchain. Only the admin's decision leads there.

---

## 5. Stage A: rules

### 5.1 Rule list

Thresholds marked † are **starting guesses**, not measured values. Keep them in one configuration file with a version number.

| ID | Rule | Example that triggers it | Level | Applies to |
|---|---|---|---|---|
| R1 | Preview shown in the browser differs from the server's result | Page showed 328, server calculated 32,800 | Medium | Both |
| R2 | Physically impossible solar output: more than capacity × 24 h × days | 5 kW reporting 10,000 kWh in October (limit 3,720) | High | Credit |
| R3 | Implausible solar output: more than capacity × 24 h × days × 30%† | 5 kW reporting 2,000 kWh in October | Medium | Credit |
| R4 | Same facility, overlapping period, not rejected | October submitted twice | High | Both |
| R5 | Same evidence reference or file fingerprint used before | One bill attached to two reports | High | Both |
| R6 | Debt per day is under 50%† or over 200%† of the median of the last 3 to 6 comparable reports | Usually 1,000 kg, now 300 kg | High if low, Medium if high | Debt |
| R7 | One activity value is about 1,000 times larger or smaller than its own history (between 700 and 1,400 times†) | 1.2 entered for 1,200 kWh | High | Both |
| R8 | An activity reported in most earlier periods is now missing or zero | Electricity is blank this month | High | Debt |
| R9 | A period is missing between two reports | September and November reported, October absent | Medium | Debt |
| R10 | Credits claimed with no emissions reported for the period | Solar reported, electricity not reported | Medium | Both |
| R11 | Activity values copied exactly from an earlier period | Same non-zero kWh and km as last month | Medium | Both |
| R12 | Uses the free "other direct CO₂e" number, or has no evidence | Note says "furnace" with no bill | Low | Both |
| R13 | Fewer than three earlier comparable reports | First report from a new business | Information only | Debt |
| R14 | Credits for trees where the same planting may already have been claimed | 50 trees every month | Medium | Credit |

R6, R8 and R9 exist mainly to catch **under-reporting**, because low emissions mean less debt. For the same reason a low R6 result is rated higher than a high one.

R13 is important. History rules cannot run for a new business, and the admin must see that instead of a quiet "low risk".

### 5.2 Risk level

The risk level is the highest level among the rules that fired, with no points and no weights. An admin can see exactly why a report is High, and nobody has to defend an invented score.

| Level | Meaning | Text shown |
|---|---|---|
| `LOW` | Every applicable rule ran, and none fired above Low | "No issues found by the automatic check" |
| `MEDIUM` | At least one Medium rule fired | "Needs a closer look" |
| `HIGH` | At least one High rule fired | "Needs review before approval" |
| `NOT_CHECKED` | The check failed, or the request is an old one | "Not checked: review by hand" |

Never use "fraudulent", "verified", "safe" or "passed".

### 5.3 What rules cannot see

- A business that under-reports by the same share from its first report onwards. Its history looks consistent.
- False values supported by a false document.
- Whether trees were planted or are still alive.

### 5.4 Stored result

```js
{
  checkId: "...", checkVersion: "rules-1.0.0", modelVersion: null,
  factorSetVersion: "in-2026.1", ranAt: "...", trigger: "SUBMIT",   // or "APPROVE"
  level: "HIGH",
  reasons: [{
    rule: "R6", level: "HIGH",
    message: "Debt per day is 70% below this facility's recent median.",
    values: { current: 9.7, median: 32.3, reportsUsed: 5 }
  }],
  skipped: [{ rule: "R2", why: "No solar output reported" }]
}
```

Each run is added to the list and never overwritten. The rules are one pure function, `checkReport(report, history, config)`, with no database or network access inside it. That makes it easy to test and explain.

---

## 6. Stage B: one model, tested offline

### 6.1 Data

| Item | Detail |
|---|---|
| Source | [EPA GHGRP data sets page](https://www.epa.gov/ghgreporting/data-sets), "2023 Data Summary Spreadsheets" |
| Years | The latest public year is 2023 ([EPA](https://www.epa.gov/ghgreporting/find-and-use-ghgrp-data)). A [public project](https://github.com/AndreaBai52/si507-emissions-changes) using this data reports 2010 to 2023, 8,778 facilities and 94,377 facility-years. **I did not download the file, so confirm these numbers in `M8.1`.** |
| One row | One facility in one year |
| Fields needed | Facility ID, year, industry type, state, total direct emissions |
| Not covered | Purchased electricity, agriculture, land sinks and most facilities under 25,000 t CO₂e ([EPA](https://www.epa.gov/ghgreporting/what-ghgrp)) |
| Future of the programme | EPA has proposed ending most reporting, and a rule was reported as sent for final review in December 2026 ([Ethanol Producer](https://ethanolproducer.com/articles/epa-delivers-final-rule-to-partially-repeal-ghgrp-to-omb)). I could not confirm publication. Treat the 2023 file as a **frozen dataset**: save the download date and a SHA-256 checksum. |

EPA already checks these reports with range, statistical and year-to-year tests ([EPA fact sheet](https://origin-awswest-www.epa.gov/system/files/documents/2023-08/ghgrp-overview-fact-sheet.pdf)). Obvious mistakes have probably been corrected, so the file is cleaner than new CarboCred reports would be.

### 6.2 Which model

**Recommendation: ridge regression on the logarithm of emissions.**

```
ln(E this year) = a
                + b1 · ln(E last year)
                + b2 · [ln(E last year) − ln(E the year before)]
                + b3 · [industry's median change last year]
                + industry adjustment

surprise = (actual − expected) / typical spread of errors in that industry
```

A strongly negative surprise means "much lower than expected".

- **Why logs:** halving matters equally for a small and a large facility.
- **Why ridge:** it is ordinary linear regression with a small penalty that steadies industries with few facilities. Every prediction can be worked out by hand.
- **Why a spread per industry:** a 30% change may be normal in one industry and strange in another. This is the model's one real advantage over a fixed rule. Use the median absolute deviation, which outliers barely affect.
- **Why not random forest, isolation forest or a neural network:** they are harder to explain, harder to export, and unnecessary until the simple model is shown to fall short.

Facilities with zero emissions or fewer than two earlier years are not scored. Report how many there are.

### 6.3 Preventing leakage

| Set | Target years | Use |
|---|---|---|
| Training | 2012 to 2018 | Fit coefficients and spreads |
| Validation | 2019 to 2021 | Choose the penalty, thresholds and rule settings |
| Test | 2022 to 2023 | Run once, at the end |

Targets start in 2012 because two earlier years are needed.

- **Only the past is used.** "Industry's median change" means last year's change. This year's is unknown when a report arrives.
- **Industry spreads, medians and scaling come from training years only.**
- **Facilities in both sets are allowed.** In real use the check sees returning businesses, so their earlier years are legitimate inputs. The facility ID is never a feature. Report results separately for facilities that never appeared in training.
- **Plant errors after splitting.** Change only the year being judged. The earlier years used as inputs stay untouched.
- **2020 falls in validation.** The pandemic may distort thresholds. Show each validation year separately.
- **One leak cannot be removed.** The file holds values as corrected up to 2024, not as first submitted. State this in the results.

### 6.4 Planted errors

Plant one error in a random 5% of rows, repeat with 20 random seeds, and use different seeds for validation and test.

| Type | How it is planted |
|---|---|
| Under-reporting | Multiply by 0.9, 0.75, 0.5 and 0.25, each reported separately |
| Unit mistake | Divide or multiply by 1,000 |
| Dropped or extra digit | Divide or multiply by 10 |
| Copied value | Repeat last year's exact value |
| Sudden jump | Multiply by 2 and by 5 |

Before planting copies, count how often exact repeats occur naturally. Expect the model to miss copies, because a copy looks completely normal to it. That is a job for R11.

### 6.5 Fair comparison

Compare four methods on the same rows and planted errors:

1. **Fixed change rule:** alert when the change from last year passes a limit (R6 and R7).
2. **Fixed change rule plus exact copy** (adds R11): the real Stage A baseline.
3. **Model alone.**
4. **Model plus the exact copy and unit rules.**

EPA data has no kWh, solar capacity, evidence or monthly periods, so R1 to R5, R8 to R10, R12 and R14 cannot be tested on it. Unit tests cover them.

**Every method gets the same number of alerts.** Otherwise the method that alerts more always looks better.

### 6.6 What to report

For the rules and the model, at the same alert budget:

- **Share of planted errors caught,** for each error type and size
- **Alerts on unmodified rows** per 100 reports. Do not call them all false alarms, because some may be real mistakes
- **Share of alerts that were planted errors,** noting that it depends on the 5% planting rate
- **Results** per year, for large and small industries, and for facilities new to the model
- **95% ranges** from resampling whole facilities, not rows, because rows from one facility are related
- Number of rows that could not be scored

Do not report accuracy. If 95% of rows are normal, a method that never alerts scores 95%.

### 6.7 Threshold and shipping rule

**Threshold.** Start from the reviewer, not the model:

```
alerts allowed per week = minutes available for extra review / minutes per flagged report
alert share             = alerts allowed per week / reports expected per week
threshold               = the cut-off on clean validation rows that produces that share
```

*Example with invented numbers:* 60 minutes a week at 10 minutes each allows 6 alerts. With 100 reports a week, that is a 6% alert share. Also show results at 2%, 5% and 10%, because real volumes are unknown.

Impossible values and duplicates (R2, R4, R5) are always shown, whatever the budget.

**Shipping rule, fixed before looking at the test set.** The model is used in the application only if all four hold:

1. At the same alert budget, it catches at least 10 percentage points more under-reporting at the 0.5 and 0.75 levels than method 2.
2. The 95% range of that improvement stays above zero.
3. Method 4 is no worse than method 2 on unit mistakes and copied values.
4. CarboCred reports contain the inputs it needs: at least two earlier comparable periods.

If any fails, ship only the rules and publish the comparison. Even if all four hold, first run the model in **shadow mode**: record its result without showing it or changing the risk level.

**My expectation is that it will not ship.** This is a judgement, not a result. The strongest input is last year's value, which the fixed rule already uses.

---

## 7. Stage C: the approval queue

### 7.1 Admin screen

Each request shows the business, facility, period, raw values with units, server amounts, risk level, every reason with its numbers, and the check version. "Debt" amounts are labelled as debt, which the current screen gets wrong (`A2-23`).

### 7.2 Decision rules

| Situation | Approve | Reject |
|---|---|---|
| LOW or MEDIUM | Allowed | Reason required |
| HIGH | Reason of at least 20 characters | Reason required |
| NOT_CHECKED | Reason of at least 20 characters | Reason required |

The server enforces this, not only the button. The admin sends the `checkId` they saw. The server runs the rules again at approval, because another report may have arrived. If the level has risen, it returns `409` and asks the admin to look again.

The person who submitted a report cannot approve it (`A2-13`).

### 7.3 When the check fails

The report is saved **before** the check runs, so a crash never loses a submission. An exception, timeout or unreadable configuration produces `NOT_CHECKED` plus a log entry. No code path may turn an error into `LOW`. A test must force an exception and assert this.

### 7.4 Feedback

Store the level, decision and override reason. After some months this shows how often admins agree with each rule. It is **not** proof of who was right, and too little data for training.

---

## 8. Answers to the six questions

### Q1. How does Python fit in?

| Option | For | Against |
|---|---|---|
| Scheduled Python script | Simple | Results arrive late. An admin may decide before the check runs. Needs Python on the server. |
| Small Python service | Instant results, full Python libraries | A second service to deploy, secure and monitor. Breaks the "no microservices" decision in `ROADMAP.md`. |
| **Train in Python, export numbers, calculate in Node.js** | No new service. A ridge model is a few multiplications. Works offline. | The calculation exists twice, so a test must prove both agree. |

**Recommendation: the third option.** `ml/` holds the offline experiment and writes `model.json` with coefficients, industry spreads and a version. Python also writes about 50 example inputs and outputs. A Node test checks that both agree to six decimal places. If the model does not ship, `ml/` stays as a documented experiment and the backend is unchanged.

### Q2. How is leakage prevented?

Split by time, use only earlier years as inputs, take all statistics from training years, and open the test set once. Facilities may appear in both sets because that matches real use, and unseen facilities are reported separately. Details in 6.3.

### Q3. Which numbers are reported?

Errors caught by type and size, alerts on unmodified rows, and the share of alerts that were planted, for rules and model at the same alert budget, with 95% ranges. Details in 6.6.

### Q4. How is the threshold chosen?

From the number of reports one admin can review. Details in 6.7.

### Q5. Should a hash of the report go on-chain?

**Not now.**

| | |
|---|---|
| Benefit | Someone holding the report could prove it has not changed since approval. It would **not** prove that the report is true. |
| Cost | Small. The contracts already emit a `reason` string, so a hash could go there with no contract change. I estimate a few thousand gas for 64 characters; I did not measure it. |
| Privacy | A plain hash of a small report can be guessed by trying likely values. It needs a random secret (salt) stored with the report. Anything on-chain is permanent. |
| Who needs it? | Nobody yet. No external auditor uses CarboCred. |

If a real verifier appears, put `report:v1:<salted SHA-256>` in `reason`. Until then, keep the hash in MongoDB as part of the audit trail.

Separately, user-written `reason` text is **already** published on-chain by `awardCredits` and `recordDebt`. Version 2 should send only a neutral report ID (`A2-29`).

### Q6. What similar work exists?

| Work | What it does | Difference here |
|---|---|---|
| [AndreaBai52/si507-emissions-changes](https://github.com/AndreaBai52/si507-emissions-changes) | Ranks unusual changes in the same EPA data using year-over-year change and a three-year average, with a Streamlit app | It has no expected-value model, planted errors or measured catch rate that I found. This design adds those and connects the check to a decision. I found no licence, so do not copy its code. |
| [EPA's own verification](https://origin-awswest-www.epa.gov/system/files/documents/2023-08/ghgrp-overview-fact-sheet.pdf) | Range, statistical and year-to-year checks on submissions | The same idea at national scale, with people who follow up. Stage A is a small version, not an invention. |
| [Factory emission study in China](https://doi.org/10.1111/poms.13272) ([summary](https://www.ou.edu/price/faculty-and-research/ideas-at-work/using-ai-to-identify-fraudulent-environmental-reporting)) | Uses continuous sensor data from over 7,000 factories, with known violators | It had sensors and labels. CarboCred has neither, so its results cannot be claimed here. |
| [Cement plant study](https://doi.org/10.3390/atmos17060624) | Combines statistics and machine learning on one plant's data | Works on process data from a single plant. |

I found no paper applying machine learning to misreporting in this EPA dataset. That was a short search, so do not claim to be first.

**The honest difference** is not the algorithm. It is a measured comparison of rules and model, a reason shown for every flag, and a recorded human decision before any token is issued.

---

## 9. Limits to publish

Put these in the README and, in shorter form, beside the risk level:

1. The EPA data covers **emissions from large US facilities**. It says nothing about trees, recycling or solar. Credit claims are checked by rules only.
2. Nothing here has been tested on small or Indian businesses. A model trained on US facilities may not suit them.
3. An unusual report is not proof of wrongdoing. It means "needs review".
4. Results on planted errors do not show how many real errors would be caught.
5. "No issues found" does not mean the report is true.
6. A business that under-reports consistently from the start will not be flagged by history checks.

Suggested interface text:

> This automatic check compares the report with simple rules and the business's own history. It can miss problems and can flag correct reports. The decision is yours.

---

## 10. Budget: 40 hours of your time

| Part | Hours | Tasks |
|---|---|---|
| Structured report and server calculation | 11 | M6.1 to M6.4 |
| Rules and their tests | 9 | M7.1 to M7.3 |
| Model experiment | 11 | M8.1 to M8.4 |
| Admin screen and decision record | 7 | M9.1 to M9.3 |
| README and limits | 2 | M9.4 |

This is a planning limit, not a measured estimate. **If time runs short, cut the model experiment first.** The rest is complete without it. The security fixes in milestone M5 come before this and are not included.
