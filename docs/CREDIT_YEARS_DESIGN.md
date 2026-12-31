# Credits labelled by year: one-page design

Task M10.5. **Status: designed, not built.** Recommendation: do not build it now.

## Problem

All credits are the same token (ID 0). A buyer cannot see whether a credit comes from solar power in 2025 or trees in 2020. Real carbon markets record the year (the "vintage").

## Simplest design that would work

| Part | Change |
|---|---|
| Token IDs | Debt stays ID 1. Credits for year Y use ID Y, for example 2025. Old ID 0 credits stay valid as "no year". |
| Minting | `awardCredits` takes the year from the end of the reporting period. A report that covers two years is refused. |
| Net position | Needs the total over all years. ERC-1155 cannot add up IDs, so the contract keeps a `totalCredits[wallet]` counter and updates it in `_update`. |
| Listings | Each listing names one year. Locks are kept per wallet **and** per year. |
| Offsetting | A purchase brings credits of one year, so debt is burned with that year's credits only. |
| Retiring | The holder names the year. |
| Indexer and pages | Every balance, history row and total needs a year. |

## Why not now

1. **It touches the most sensitive rule.** "Credits must cover debt and locked listings" would hold for the total and for each year at once. Most serious bugs in the audits were in this area.
2. **Existing tokens cannot be converted.** Their year was never recorded.
3. **The label would look stronger than it is.** The year comes from the report. The check cannot confirm that solar panels or trees exist.
4. **It is large work for a small gain.** The report behind each token already stores its period, and the on-chain reason `report:<id>` links to it.

## When to build it

When buyers choose between listings by year, or when a new deployment is planned anyway. Before that, a smaller step gives most of the value: show the reporting period next to a mint in the transaction history.

## Tests it would need

- Credits of different years never mix in a sale, an offset or a retirement
- `totalCredits` always equals the sum over all years (add to `test/invariants.test.js`)
- A report that crosses a new year is refused
