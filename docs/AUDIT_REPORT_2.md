# CarboCred: Second Audit Report

> **Update, 2026-12-31:** this report describes commit `725b068`. Most findings have been fixed since. [TASKS.md](./TASKS.md) shows which, and A2-01 (exposed credentials) is still open.

Audited commit: `725b068` on `main`. Date: 2026-12-30. No source code, tests, dependencies or configuration were changed.

**Status words**

- **Confirmed:** shown by reading the code or by running it. "By run" means I reproduced it in a scratch copy with a local Hardhat chain or test doubles, never with a real database, key or network.
- **Potential:** likely, but not shown.
- **Unverified:** could not be checked here.

Related documents: [ML_CHECK_DESIGN.md](./ML_CHECK_DESIGN.md), [ROADMAP.md](./ROADMAP.md), [TASKS.md](./TASKS.md).

---

## 1. Summary

The first audit's work was mostly real. The open mint routes are gone, auto-offset accounting is correct, approvals are locked against double clicks, and three test suites pass.

Three kinds of problem remain:

1. **Exposed secrets.** Two public branches still contain database credentials in their current files.
2. **Money and token safety.** A very large listing amount bypasses the net-position rule. An approval can mint twice after a database failure. One bad WebSocket message stops the server.
3. **Trust in the reports.** The server accepts any amount from the browser, and debt can be separated from the matching credit.

| Severity | Count | IDs |
|---|---|---|
| Critical | 1 | A2-01 |
| High | 7 | A2-02 to A2-08 |
| Medium | 17 | A2-09 to A2-25 |
| Low | 4 | A2-26 to A2-29 |

---

## 2. Were the first audit's fixes completed?

| Task | Result | Evidence |
|---|---|---|
| M0.1 Rotate credentials, clean `start.ps1` | **Not complete** | `main` is clean. Secrets remain in history and in the current files of `origin/KK` and `origin/hassan`. Rotation cannot be proven from the repository. See A2-01. |
| M0.2 Remove open mint routes | Complete | Routes are gone and a test expects 404 |
| M0.3 Remove symlink loop and dead files | Complete | `start.ps1` still writes an unused `ADMIN_SEED_KEY` (section 6) |
| M1.1 Fix auto-offset, add `retireOwnCredits` | Complete, with test gaps | Accounting is correct. The callback and reentrancy test required by roadmap P0-3 does not exist. |
| M2.1 Atomic approval and queue | **Partly complete** | Double clicks are blocked. A failure after minting still allows a second mint (A2-02), and nothing recovers stuck requests (A2-05). |
| M2.2 Authentication and wallet linking | **Partly complete** | The backend supports linking, but the interface never calls it, so ordinary users are unlinked and unrestricted (A2-12) |
| M2.3 Dependencies and hardening | Mostly complete | A new moderate Mongoose advisory now fails the CI audit step (A2-22). `zod` checks only environment variables, not request bodies as roadmap P2-1 asked. |
| M3.1 Admin statistics and signs | Complete | Debt requests are still labelled "credits" (A2-23) |
| M3.2 Transaction history | Complete | History stops at 200 rows without saying so (A2-28) |
| M3.3 Units and real trend data | Complete | The factors have no source or version (A2-24) |
| M3.4 Contract-aware verification | Complete | |
| M3.5 Marketplace flow and chain config | **Partly complete** | Receipts are awaited but their result is ignored (A2-11). The wrong network is not blocked (A2-06). |
| M4.1 Tests and CI | Complete, with gaps | Section 5 |
| M4.2 Event indexer | **Partly complete** | Roadmap P2-3 required `START_BLOCK` and a safety window for chain reorganisations. Neither exists (A2-14). |
| M4.3 Bundle and documentation | Complete for the bundle | Several documents are out of date (section 8) |
| M4.4 Partial fills and Docker | Complete in code | I did not start Docker, as instructed. Roadmap P3-2 also promised a "Retire Credits" button, which does not exist. |

---

## 3. Your leads, L1 to L10

| Lead | Result | Short evidence | Finding |
|---|---|---|---|
| L1 Credentials in history | **Confirmed**, and worse than expected | Also in the current files of two branches | A2-01 |
| L2 Double mint after a database failure | **Confirmed by run** | First approval: 500, `FAILED`, no hash, 1 mint. After resubmitting: 2 mints | A2-02 |
| L3 Stuck in `PROCESSING` | **Confirmed by code** | No code looks for such requests at startup or later | A2-05 |
| L4 One transaction blocks the queue | **Confirmed by run** | A second mint was still waiting after 8 s. A fully unreachable RPC does **not** hang; it fails quickly | A2-09, A2-10 |
| L5 Unlinked users can use any address | **Confirmed by run** | Returned 201 for another person's address | A2-12 |
| L6 Server trusts the amount | **Confirmed by run** | Accepted 9,007,199,254,740,991 | A2-07 |
| L7 Credit and debt are separate | **Confirmed by code** | Two independent requests with no shared ID | A2-08 |
| L8 `retireCredits` has no event | **Confirmed by run**, low impact | Balances stay correct. History and the retired total miss it. No backend route calls it | A2-27 |
| L9 Listed credits can still move | **Confirmed by run** | Full and partial purchases both revert. Buyers lose no payment | A2-17 |
| L10 Pending queue has no pages | **Confirmed by code** | No limit in the query | A2-21 |

---

## 4. Findings

### Critical

#### A2-01: Database credentials are still public
- **Status:** Confirmed that they are present. Whether they still work is **Unverified**; I did not test them.
- **Location:**

| Type of secret | File | Commits | Current branch files |
|---|---|---|---|
| MongoDB Atlas address with password | `start.ps1` | `9fe6b42`, `d4ec054`, `fc18370`, `c1992e9`, `7e64a54`, `e79028b` | `origin/KK`, `origin/hassan` |
| MongoDB Atlas address with password | `start_fixed.ps1` | `9fe6b42`, `d4ec054` | |
| `JWT_SECRET` and `ADMIN_SEED_KEY` | `start.ps1` | `c1992e9`, `7e64a54`, `e79028b` | `origin/hassan` |

- **What goes wrong:** anyone who can read the repository can try the database password. If the database still uses these users, they could make themselves an admin and approve mints.
- **Fix, in this order:**
  1. In Atlas, change or delete the database user, check the network access list, and review recent access.
  2. Use a new `JWT_SECRET` anywhere the app runs. This logs everyone out.
  3. Check the `users` collection for admins you do not recognise.
  4. With your teammates' agreement, delete the old branches.
  5. Cleaning history is optional and last. It breaks existing clones and does not undo the exposure.
- **Proof:** the old password is refused, and a secret scan of all branch tips finds nothing. Add that scan to CI.

### High

#### A2-02: A database failure after minting allows a second mint
- **Status:** Confirmed by run
- **Location:** `backend/src/routes/creditRequest.routes.js:190-242`
- **What goes wrong:** minting (193-195) and saving the result (197-207) share one `try`. If the save fails, the error handler marks the request `FAILED` (226-236) without the transaction hash. The user sees a failure, submits again, and receives tokens twice.
- **Fix:** sign the transaction, save its hash and nonce, and only then send it. Every transaction that could be on-chain then has a stored hash. After that point, never use `FAILED` for an unknown result; use a "needs checking" state.
- **Proof:** a test makes the save fail after a mint, runs recovery, and expects `APPROVED`, the correct hash and exactly one mint.

#### A2-03: A huge listing amount bypasses the net-position rule
- **Status:** Confirmed by run
- **Location:** `contracts/CarbonMarketplace.sol:156-159` (`listCredits`), also `:239-243` (`_executePurchase`)
- **What goes wrong:** `int256(amount)` turns any amount of 2^255 or more into a negative number, so the check passes. The price check at 141-144 does not help when the price is 1 wei. I reproduced three cases:
  - An account with no credits listed 2^256−1 credits.
  - A net emitter with 100 credits and 500 debt was refused normally. It then listed 2^255+1000 and sold its 100 credits with a partial purchase.
  - The same 100 credits were listed twice.
- **Impact:** the main rule of the marketplace, "net emitters cannot sell", can be avoided. No credits are created from nothing.
- **Fix:** require `amount <= creditToken.balanceOf(msg.sender, CREDIT_TOKEN)` before casting, or use OpenZeppelin `SafeCast.toInt256`. Deployed contracts must be redeployed.
- **Proof:** listing 2^255, 2^255+1000 and 2^256−1 at 1 wei must revert.

#### A2-04: One bad WebSocket message stops the backend
- **Status:** Confirmed by run
- **Location:** `backend/index.js:133-143`
- **What goes wrong:** the connection has no `error` handler. One malformed frame from anyone, without login, caused an uncaught `RangeError` and the process exited with code 1. If an approval was running, it becomes stuck (A2-05).
- **Fix:** add `ws.on("error", ...)`, set a small `maxPayload`, and limit the number of connections. Clients never need to send data.
- **Proof:** a test sends the malformed frame and then expects `/health` to return 200.

#### A2-05: A restart during approval leaves the request stuck
- **Status:** Confirmed by code
- **Location:** `creditRequest.routes.js:164-174`; `backend/index.js:229-271` (`shutdown`) and `:302-327` (`boot`)
- **What goes wrong:** the request stays `PROCESSING` forever. It is missing from the pending list, cannot be approved or rejected, and tokens may or may not have been issued. A normal shutdown can cause this too, because it does not wait for the transaction queue and forces an exit after 10 seconds.
- **Fix:** a recovery function that runs at startup and on a timer. No stored hash means nothing was sent, so return it to `PENDING`. With a hash, ask the chain and finish or release the request.
- **Proof:** tests for no hash, confirmed, reverted, still waiting, and replaced by another transaction with the same nonce.

#### A2-06: Buying on the wrong network can lose ETH
- **Status:** Confirmed in the code and the installed wagmi and viem libraries. Not tried with a real wallet.
- **Location:** `frontend/src/App.jsx:57, 254-256`; `frontend/src/hooks/useMarketplace.js` (all three writes)
- **What goes wrong:** the page only shows a "Switch" button. The writes pass no `chainId`, so wagmi does not check the network. If the wallet is on another network, a purchase can send ETH to an address with no contract there. That transaction succeeds and the ETH is probably unrecoverable.
- **Fix:** pass `chainId: targetChainId` in every write and disable the actions while on the wrong network.
- **Proof:** a test on the wrong network expects disabled buttons and no write call.

#### A2-07: The server trusts the amount calculated in the browser
- **Status:** Confirmed by run
- **Location:** `creditRequest.routes.js:69, 93-107`; `frontend/src/hooks/useCarbonAward.js:25-56`
- **What goes wrong:** any logged-in user can request any amount, with the same generic reason as an honest request. The raw values are discarded, so the admin cannot notice.
- **Fix:** submit raw values and calculate on the server ([design, section 3](./ML_CHECK_DESIGN.md)).
- **Proof:** a request with a false amount stores the server's result.

#### A2-08: Credits can be approved without the matching debt
- **Status:** Confirmed by code
- **Location:** `useCarbonAward.js:38-70`
- **What goes wrong:** two separate requests are sent, with nothing linking them. A user can send only the credit. An admin can approve one and reject the other. If one fails, the page reports success, and trying again duplicates the other.
- **Fix:** one report, one decision, debt recorded first.
- **Proof:** if the credit step fails, debt exists, credit does not, and recovery completes it once.

### Medium

| ID | Problem and trigger | Location | Fix | Proving test |
|---|---|---|---|---|
| **A2-09** | **One slow transaction blocks all approvals.** `tx.wait()` has no time limit and the queue waits for it. Confirmed by run. | `backend/signer.js:27-31, 82-98` | Wait with a timeout, then leave the request for recovery. Do not send a new transaction until the old nonce is settled. | A transaction that never confirms does not block the HTTP response, and no second mint happens |
| **A2-10** | **`FAILED` is a dead end.** If the RPC refuses the connection, nothing was sent, yet the request becomes `FAILED` permanently. No screen shows it to admins. Confirmed by run. | `creditRequest.routes.js:226-236` | Follow A2-02. Show an "Attention needed" list. | Connection refused returns the request to `PENDING` |
| **A2-11** | **A failed purchase is shown as successful.** viem returns a receipt for reverted transactions too, and `status` is never checked. If two buyers race, the loser sees "Confirmed on-chain". Confirmed by code. | `useMarketplace.js:50, 75, 98`; `App.jsx:147-160` | Throw unless `receipt.status === 'success'`. Show purchase and cancel errors, which currently go only to the console. | A reverted receipt shows an error and never opens the success page |
| **A2-12** | **Unlinked users can submit for any address.** The interface has no "link wallet" step, so this is the normal case. Someone could try to record debt against a rival. Confirmed by run. | `creditRequest.routes.js:80` | Require a linked wallet and add the signing step to the interface | Unlinked submission returns 403 |
| **A2-13** | **An admin can approve their own request.** Confirmed by run. | `creditRequest.routes.js:157-174` | Refuse when `submittedBy` equals the reviewer | Self-approval returns 403 |
| **A2-14** | **The indexer is not ready for Sepolia.** It starts at block 0: a chain at height 10,000,000 needed 5,001 log requests. It also reads the newest block immediately, so if the chain reorganises, removed events stay and replacements are missed. Confirmed by run. | `backend/src/services/chainSync.js:327-346, 366-410` | Add `START_BLOCK`, stay a few blocks behind, and re-read recent blocks, replacing what changed | A replaced block leaves only the new event |
| **A2-15** | **Old deployments mix into statistics.** Queries filter only by an optional chain ID, never by contract. After a local chain reset, old events also remain. Confirmed by code. | `backend/src/routes/events.routes.js:394-400`; `chainSync.js:334-345` | Filter by the configured contract addresses | Events from another contract are not counted |
| **A2-16** | **Public pages load every event into memory on each request,** with no rate limit. Negative balances are changed to 0, which hides missing events. Confirmed by code. | `events.routes.js:160-161, 416-420`; `index.js:198` | Add a rate limit and a short in-process cache first. Log negative balances. | Two quick calls cause one database read |
| **A2-17** | **Dead listings.** A seller can retire or transfer listed credits. The listing stays open and every purchase fails. Buyers waste gas only. Confirmed by run. | `CarbonMarketplace.sol:235-243` | Hide or mark listings the seller can no longer cover. Escrow is stronger but a larger contract change. | An uncovered listing is not shown as available |
| **A2-18** | **The debt rule can be avoided with a second wallet.** A net emitter sent 100 credits to a clean wallet, which sold them. Confirmed by run. | `CarbonCreditToken.sol:318` (`_update`) | Decide first. Either block direct transfers from net emitters, or document that the rule covers one wallet, not one business. | A transfer that would leave the sender below zero reverts, if you choose to block |
| **A2-19** | **A stolen backend key has unlimited power.** It can mint any amount, add debt, and burn anyone's credits. There is no cap or pause. `deploy.js` also defaults the backend wallet to the deployer, who is the contract admin. Confirmed by run. | `CarbonCreditToken.sol:104-160`; `scripts/deploy.js:57` | Require a separate backend wallet outside local chains. Add OpenZeppelin `Pausable` and remove the unused `retireCredits`. | Deployment to Sepolia without a separate wallet fails; minting while paused reverts |
| **A2-20** | **A short database outage logs users out.** `requireAuth` answers 401 for any error, and the browser deletes its token after any failed `/auth/me`, including rate limiting. Confirmed by code. | `backend/src/middleware/requireAuth.js:16-25`; `frontend/src/context/AuthContext.jsx:34` | Use 401 only for bad tokens. Delete the token only on 401. | A database error gives 5xx and the token is kept |
| **A2-21** | **The pending queue has no pages** and shows the newest first, so old requests wait longest. Confirmed by code. | `creditRequest.routes.js:144-153` | Add pages and sort oldest first | With 60 requests, page 1 holds the oldest 20 |
| **A2-22** | **CI will fail now.** The backend job runs `npm audit --omit=dev`, which exits 1 because of a new moderate Mongoose advisory. The frontend has 4 more advisories, which CI does not check. Confirmed by run. | `.github/workflows/ci.yml`; section 7 | Update Mongoose to 9.13.5 or later. Make CI fail on `high` and above so moderate news does not block work, and add the frontend. | All three audits pass at the chosen level |
| **A2-23** | **The admin screen hides important details.** Debt is labelled "credits". Rejecting sends no reason, although the server supports one. After a failed approval the buttons disappear until the page is reloaded. Confirmed by code. | `frontend/src/pages/AdminDashboard.jsx:258, 349, 371` | Correct the label, ask for a reason, and restore the buttons | A debt request never shows the word "credits" |
| **A2-24** | **Emission factors have no source, date or period.** 0.82 kg/kWh may be too high for recent Indian grid data. Trees earn 20 kg each with no period, so they can be claimed repeatedly. Confirmed by code; the correct factor is Unverified. | `frontend/src/lib/carbonCalculator.js:29-42` | Versioned factors with sources, plus reporting periods | The stored report names its factor version |
| **A2-25** | **Unsafe deployment defaults.** Docker Compose publishes MongoDB without a password and the test chain on all network interfaces, and has a default JWT secret. There is no `trust proxy` setting, so behind a hosting proxy all users may share one rate limit. Confirmed by code. | `docker-compose.yml:4-5, 19-20, 71`; `backend/index.js` | Bind to `127.0.0.1`, require a JWT secret, reject known placeholders, configure the proxy | Startup fails with the placeholder secret |

### Low

| ID | Problem | Location | Fix |
|---|---|---|---|
| **A2-26** | **Misleading claims in the interface.** "No database" and "directly from the blockchain" (it now uses MongoDB). "Successfully minted" after a purchase, which is a transfer. "Government Admin Panel" and "Pending Government Audit". "Every purchase directly funds real-world emission reduction projects." "Verified carbon credits." An interviewer may notice these first. | `PublicDashboard.jsx:53, 115`; `PurchaseSuccess.jsx:32, 56`; `AdminDashboard.jsx:423`; `BusinessAnalytics.jsx:154-155`; `MarketplacePage.jsx:322, 454`; `UserTransactions.jsx:71` | Say only what the code does |
| **A2-27** | `retireCredits` emits no `CreditsRetired`, so history and totals would miss it. Only the backend key can call it, and no route does. | `CarbonCreditToken.sol:154-160` | Remove it, or emit the event |
| **A2-28** | Small correctness problems: a reason over 500 characters returns 500 instead of 400. A new listing may not appear at once, because `nextListingId` is not refreshed. A failed profile lookup is treated as "no profile" and opens onboarding. Only 200 history rows and 200 firms load, without a notice. Form labels are not linked to inputs, and table sorting does not work from the keyboard. | `errorHandler.js:10-43`; `useMarketplace.js:13-33`; `useEntityProfile.js:39-41, 103`; `useUserTransactions.js:120`; `usePublicCarbonData.js:83` | Fix each when working in that file |
| **A2-29** | The free-text `reason` is published on-chain permanently. Personal details typed there could never be removed. The current interface sends only fixed text, but the API accepts anything. | `creditRequest.routes.js:193-195` | Send a neutral report ID instead |

### Checked and fine

- Auto-offset accounting across full, partial and final purchases
- Token functions protected with `nonReentrant`, and state updated before ETH is sent
- Exact ETH amount required, with no rounding because amounts are whole numbers
- A seller who cannot receive ETH blocks only their own listing
- Simultaneous approvals of one request: exactly one wins
- Duplicate events rejected by a unique index, and downtime caught up after a restart
- Public signup cannot create admins, and passwords are hashed and never returned
- Profile changes need a wallet signature. A signature can be reused later to restore an old name, which has little impact
- One use of `dangerouslySetInnerHTML` (`BusinessAnalytics.jsx:105`) contains fixed text only, so it is not exploitable
- The login token is in `localStorage`. This is a known trade-off, acceptable for a demo if you can explain it

---

## 5. Tests and CI

### Would the tests notice a broken feature?

I broke ten behaviours in a scratch copy, one at a time, and ran the related tests. **Seven of ten were not noticed.** I chose these ten as likely weak spots, so this is not a score for the whole test suite.

| Deliberate break | Noticed? |
|---|---|
| Purchase no longer re-checks the seller's net position | Yes |
| `retireOwnCredits` no longer burns debt | Yes |
| `/pending` open to ordinary users | Yes |
| All `nonReentrant` guards removed from the marketplace | **No** |
| `/reject` open to ordinary users | **No** |
| **Approving a DEBT request mints credits instead** | **No** |
| Signer does not wait for confirmation | **No** |
| Indexer no longer notices a chain reset | **No** |
| Browser sends DEBT in place of CREDIT | **No** |
| Purchase sends 0 ETH | **No** |

The debt case has a clear cause: `creditRequests.test.js` collects `recordDebtCalls` but never checks them.

### Other gaps

- Backend tests use in-memory stand-ins, never a real MongoDB. Unique indexes and atomic updates are therefore assumed.
- The test for a failed approval checks for `FAILED` but not for the missing hash, so it accepts bug A2-02.
- There is no test for amounts above 2^255, a malicious receiving contract, or total supply after random sequences of actions.
- CI has no secret scan and no frontend audit.

---

## 6. Refactors and deletions

| Refactor | Real problem it solves | Risk | Tests needed first |
|---|---|---|---|
| **Move approval logic out of the route** into `backend/src/services/approvalService.js` | Recovery (A2-02, A2-05) must run at startup and on a timer, not only from HTTP | Medium: this is the most sensitive code | DEBT approval calls `recordDebt`; `/reject` needs an admin; save failure after mint |
| **Extract the approval queue** from `AdminDashboard.jsx` | The check adds reasons and override text. The queue should be testable alone. | Low | Debt label, error state, reject reason |
| **Extract the calculator form** from `MarketplacePage.jsx` | The structured report replaces this form entirely | Low | Submitted values match the form |
| **One source for emission factors** | Server and browser must agree on factor versions | Low | Server result for fixed examples |

**Leave alone:** `chainSync.js`. It is 697 lines but organised and testable. Change only its start block and reorganisation handling. The rest of `MarketplacePage.jsx` (980 lines) is mostly layout and styles, so splitting it fixes no bug.

**Can be deleted**

- `settleTransfer` in `CarbonCreditToken.sol`, used only by its own tests
- `clearDebt` in `backend/signer.js`, which no route calls
- `getRecentTransfers` in `frontend/src/utils/blockchainReader.js`, which nothing uses
- `isConfirming`, `isSuccess` and `useWaitForTransactionReceipt` in `useMarketplace.js`
- `ADMIN_SEED_KEY` in `start.ps1`
- `.next/` and `out/` lines in `.gitignore`
- `@types/react` and `@types/react-dom`: no first-party file uses TypeScript. Confirm lint and build still pass.

---

## 7. Check results

Run one at a time on Windows 11 with Node 22.13.0. `git status` was the same before and after.

| Command | Result |
|---|---|
| `npm test` (root) | Pass: 45 tests |
| `npm test` (backend) | Pass: 80 tests |
| `npm run lint` (frontend) | Pass: no errors or warnings |
| `npm test` (frontend) | Pass: 74 tests in 14 files |
| `npm run build` (frontend) | Pass. Largest file 386 kB (112 kB compressed). No size warnings |
| `npm audit --omit=dev` (root) | Pass: 0 vulnerabilities |
| `npm audit --omit=dev` (backend) | **Fail:** 1 moderate (`mongoose` below 9.13.5; 9.13.1 is installed) |
| `npm audit --omit=dev` (frontend) | **Fail:** 1 moderate and 3 high (`es-toolkit`, `ws`, `viem`, `zod`) |

The frontend advisories look hard to reach. `es-toolkit` comes from the chart library and its affected `template` function is not called by CarboCred. Browsers use their own WebSocket instead of `ws`. This is my reading of the code, not a test, so update them anyway.

---

## 8. Out-of-date documents

These were not rewritten.

| Document | Statements no longer true |
|---|---|
| `docs/ARCHITECTURE.md` | Open `/award`, `/debt` and `/clear-debt` routes (lines 38, 104, 189). `Ownable` (49, 87, 92). Auto-offset bug (85). Database connection not awaited and CORS open to all (99-100). Simulated analytics inputs (132). 26 Hardhat tests (177; now 45). Fixed chain ID (193). Links beginning `./docs/` do not work from inside `docs/` (4, 70). |
| `docs/AUDIT_REPORT.md` | Describes the project before the fixes: no backend or frontend tests, 29 lint errors, committed secrets in `start.ps1`, broken admin statistics. Correct as history, but it needs a note at the top. |
| `docs/FINAL_PROJECT_ANALYSIS.md` | Same period: "0 backend tests", "not resume-ready", no "My Requests", verification needs login, Tailwind CDN |
| `docs/PRD.md` | FR-04, 05, 07, 08, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19 and 20 show old statuses. FR-05 is now half done: contract only, no button. The non-functional table and personas describe fixed bugs. |
| `docs/TRD.md` | Package versions, the "Current Endpoints" table, missing schema fields, no tests, no CI, CommonJS, no code splitting, `Ownable` |
| `docs/DEPLOYMENT.md` | Two sections named "Step 4" (lines 151 and 168) |
| `README.md` | "Trustless on-chain verification" (line 4) overstates it: an admin approves every credit |
| `docs/TASKS.md` | M0.1, M2.1, M2.2, M3.5 and M4.2 are ticked but incomplete (section 2) |

---

## 9. What was inspected

**Read:** both contracts, `scripts/`, Hardhat configuration, all backend source, all frontend JavaScript and JSX, contract tests, credit request and indexer tests, Docker files, CI workflow, `start.ps1`, and the documents in `docs/`.

**Partly read:** other backend tests and the frontend tests. I ran them all but reviewed many by title only.

**Not inspected:** CSS in detail, lockfiles line by line, and your untracked `first_tests/`, `reports/` and `research_notes/`.

**Could not verify**

- Whether the exposed credentials still work or were changed
- Behaviour with a real wallet, a real MongoDB, Docker, or Sepolia
- Whether CI is green on GitHub
- The current official grid emission factor
- The EPA file itself, because I did not download it

---

## 10. Resume and interviews

### What you can honestly claim

**Today**

- A working full-stack marketplace on a local chain: Solidity, Node.js, MongoDB and React
- Double-click-safe approvals, wallet signatures, and an event indexer that catches up after downtime
- 199 automated tests (45 contract, 80 backend, 74 frontend) and a CI workflow
- That you audited it and found real problems, once you have fixed them

**Not today:** "production-ready", "trustless", "verified credits", "secure", "deployed", any user numbers, or any machine learning.

**After the check is built**

- Reports with raw data, versioned factors and amounts calculated on the server
- Rule-based checks with reasons and a recorded human decision
- Recovery that prevents double minting after a crash
- A measured comparison of rules and a model, **only** if you finish milestone M8. Say "planted errors in public EPA data", never "detects fraud".

### Resume bullets (use after the matching work is done)

- Built crash recovery for a blockchain approval workflow (Node.js, MongoDB, ethers) by storing transaction hashes before sending, preventing duplicate token issuance across [X] simulated failure points.
- Designed an explainable check for carbon reports with [X] rules and server-side recalculation, requiring a recorded reason to override high-risk warnings.
- Compared a rules baseline with ridge regression on [X] facility-years of US EPA data with planted errors; the [rules/model] caught [X]% of 50% under-reporting at a [X]% alert rate.

### Which work is yours

Commits on `main`: Jinansh28 23, Kasshan Khan 3, Hassan-code1 1 (one more of each on other branches for you and Hassan). Commit counts can mislead, so I also counted who last changed each current line.

| Area | Your share of current lines | Others |
|---|---|---|
| Contracts, `test/`, `scripts/`, backend tests, CI, Docker | All | |
| Backend source (`backend/src`) | About 87% | Hassan: original login, users, credit requests. Kasshan: business profiles |
| `signer.js`, `listener.js` | All | |
| **Frontend source** | **About 41%** | Hassan: most of the admin, marketplace, login, signup and analytics pages. Kasshan: QR, charts, dashboard styling, `carbonCalculator.js` |

- **Safe to claim:** contracts, backend hardening, indexer, tests, CI and Docker, plus transaction verification, marketplace hooks and history parsing on the frontend.
- **Do not claim alone:** the interface design, the admin and marketplace pages, QR features or the original login system. Say "in a team of three".
- Line counts show who last edited a line, not who had the idea. You know the history better than Git does.

### Ten hard interview questions

| # | Question | Where to look |
|---|---|---|
| 1 | The mint succeeds and the database save fails. What happens, and how did you fix it? | `creditRequest.routes.js:190-242` |
| 2 | Why save the transaction hash before sending rather than after? How can you know it before sending? | `backend/signer.js:82-98` |
| 3 | How did an amount of 2^255 pass a check in Solidity 0.8, which has overflow protection? | `CarbonMarketplace.sol:156-159` |
| 4 | Why does the auto-offset burn both credit and debt? | `CarbonCreditToken.sol:246-280` |
| 5 | MongoDB and the blockchain disagree. Which is right, and how do you repair the other? | `chainSync.js:297-419`, `events.routes.js` |
| 6 | What is a chain reorganisation, and what does your indexer do about it? | `chainSync.js:321-347` |
| 7 | What can an attacker do with your backend key? | `CarbonCreditToken.sol:104-160` |
| 8 | If an admin approves every credit, why use a blockchain at all? | `README.md`, both contracts |
| 9 | Your in-memory queue protects nonces. What breaks with two backend servers? | `signer.js:21-31` |
| 10 | Why not use a more powerful model? How do you know planted errors resemble real ones? | [ML_CHECK_DESIGN.md](./ML_CHECK_DESIGN.md), section 6 |

For question 8, a fair answer is: "The chain gives a public, tamper-evident record of balances and trades. It does not prove that a report is true. For one trusted operator, a database would be simpler."

### What to study

| Work | Study |
|---|---|
| Approval recovery (M5.3, M5.4) | Idempotency, Ethereum nonces, transaction receipts, state machines, the transactional outbox pattern |
| Contract fixes (M5.2) | Two's complement, explicit casts, `SafeCast`, checks-effects-interactions |
| Indexer (M5.10) | Confirmations, finality, reorganisations |
| Structured report (M6) | Schema versioning, MongoDB single-document atomicity, fixed-point arithmetic, emission scopes 1 to 3 |
| Rules (M7) | Pure functions, boundary tests, median and other robust statistics |
| Model experiment (M8) | Linear and ridge regression, log transforms, time-based splits, leakage, precision and recall, bootstrap ranges |
| Queue integration (M9) | Optimistic concurrency, audit logs, safe failure |
