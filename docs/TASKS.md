# CarboCred — Independent Implementation Task Checklist

> Follow milestones sequentially. Every task references its source finding (`AUDIT_REPORT.md`) or roadmap item (`ROADMAP.md`), concrete file paths, acceptance criteria, and verification test command.

---

## Milestone 0: Emergency Security & Repository Hygiene (`P0`)

- [x] **M0.1 — Rotate Leaked Credentials & Clean `start.ps1` / Git Junk** *(Refs: C-02, P0-1)*
  - **Steps:**
    1. Rotate MongoDB Atlas DB user password, `JWT_SECRET`, and `ADMIN_SEED_KEY` externally; update local `backend/.env` only.
    2. Edit `start.ps1` (L92–104): remove hardcoded `MONGO_URI`, `JWT_SECRET`, and `ADMIN_SEED_KEY`; read from existing `backend/.env` or fall back to `mongodb://127.0.0.1:27017/carbocred` + random per-run local `JWT_SECRET`.
    3. Remove tracked error dumps `hardhat_error.txt` and `hh_err.txt` (`git rm hardhat_error.txt hh_err.txt`) and add `*_err*.txt` / `*_error.txt` to `.gitignore`.
  - **Acceptance Criteria:** Zero credentials in `start.ps1` or any Git-tracked file.
  - **Verification:** `git diff` + `git status` + grep for `mongodb+srv://` across tracked files returns 0 hits.

- [x] **M0.2 — Remove Unauthenticated `/award`, `/debt`, `/clear-debt` Endpoints** *(Refs: C-01, P0-2)*
  - **Steps:**
    1. Delete `app.post("/award", ...)`, `app.post("/debt", ...)`, and `app.post("/clear-debt", ...)` from `backend/index.js` (L131–200), plus unused `getNetCredits` destructuring on L34.
    2. Create `scripts/seedLocal.js` to mint initial local dev credits to Hardhat Account #0 via Hardhat signer directly.
    3. Update `start.ps1` (L138–149) to run `npx hardhat run scripts/seedLocal.js --network localhost` instead of calling `POST /award`.
  - **Acceptance Criteria:** `POST /award`, `/debt`, and `/clear-debt` return `404`; local seed script succeeds against Hardhat node.
  - **Verification:** Curl or backend integration test confirms `404` on legacy routes; `npx hardhat run scripts/seedLocal.js --network localhost` succeeds.

- [x] **M0.3 — Fix `carbocred: "file:.."` Infinite Symlink Loop & Remove Dead Files/Deps** *(Refs: B-01, P1-1)*
  - **Steps:**
    1. Remove `"carbocred": "file:.."` from `backend/package.json` (L12) and `frontend/package.json` (L15).
    2. Uninstall unused `@yudiel/react-qr-scanner` from `frontend/package.json` (`npm uninstall @yudiel/react-qr-scanner` inside `frontend/`).
    3. Run `npm install` in `backend/` and `frontend/` to update lockfiles and eliminate recursive `node_modules/carbocred/` symlink.
    4. Delete obsolete `frontend/next-env.d.ts` and update root `package.json` `"test"` script to `"npx hardhat test"`.
    5. Fix `.env.example` (replace `ENTITY_REGISTRY_ADDRESS` with `CARBON_CREDIT_TOKEN_ADDRESS` & `BACKEND_WALLET_ADDRESS`), add `MONGO_URI` & `CORS_ORIGIN` to `backend/.env.example`, and create `frontend/.env.example`.
  - **Acceptance Criteria:** No `node_modules/carbocred` symlink exists; `npm test` at root runs Hardhat tests.
  - **Verification:** `Get-ChildItem -Recurse` succeeds without `DirectoryNotFoundException`; root `npm test` passes.

---

## Milestone 1: Smart Contract & Accounting Integrity (`P0`)

- [x] **M1.1 — Fix `settleTransferWithAutoOffset` Double-Counting Bug** *(Refs: C-03, P-03, P0-3)*
  - **Steps:**
    1. In `contracts/CarbonCreditToken.sol` (L214–250):
       - Compute `debtBurned = buyerDebt < amount ? buyerDebt : amount`.
       - Before or after transferring `amount - debtBurned` to `buyer`: if `debtBurned > 0`, burn `debtBurned` of `CREDIT_TOKEN` (from `seller` directly or transfer then burn *before* `onERC1155Received` callback—best: transfer `amount - debtBurned` from `seller` to `buyer` if `> 0`, burn `debtBurned` from `seller`'s `CREDIT_TOKEN`, and burn `debtBurned` from `buyer`'s `DEBT_TOKEN`! Verify `BalanceUpdated` & `CreditsRetired` events reflect net outcome cleanly).
       - Add `event CreditsRetired(address indexed entity, uint256 amount);`.
    2. Add `function retireOwnCredits(uint256 amount) external nonReentrant` allowing any entity to burn `CREDIT_TOKEN` (and automatically burn `min(debt, amount)` of `DEBT_TOKEN`), emitting `CreditsRetired` and `DebtCleared`.
    3. Remove unused `Ownable` inheritance from `contracts/CarbonMarketplace.sol` (L4, L43, L113) and validate `amount * pricePerCredit` at `listCredits` time (implicitly checked by Solidity 0.8 overflow check if computed).
  - **Acceptance Criteria:** Buyer with `50` debt purchasing `100` credits ends with `50` credits, `0` debt, `netCredits == +50`.
  - **Verification:** Update `test/CarboCred.test.js` L249–264 and add tests for `retireOwnCredits`, zero-price listing revert, double-cancel revert, and post-listing debt gain preventing purchase -> `npx hardhat test` passes 100%.

---

## Milestone 2: Backend Hardening, Atomic Approvals & API Hygiene (`P0`/`P2`)

- [x] **M2.1 — Atomic `CreditRequest` Approval & Signer Nonce Serialization** *(Refs: C-04, P-02, P0-4)*
  - **Steps:**
    1. Update `backend/src/models/CreditRequest.js`: add `'PROCESSING'` to `status` enum, add `submittedBy`, `reviewedBy`, `reviewedAt`, `rejectionReason`, and index `{ entityAddress: 1, createdAt: -1 }`.
    2. In `backend/src/routes/creditRequest.routes.js`:
       - Validate `mongoose.isValidObjectId(req.params.id)` (return `400` if invalid).
       - Validate `amount` with `Number.isSafeInteger(parsed) && parsed >= 1` (reject `NaN`/`Infinity`/floats with `400`).
       - Replace read-then-save in `/:id/approve` with atomic `findOneAndUpdate({ _id, status: 'PENDING' }, { $set: { status: 'PROCESSING', reviewedBy: req.user._id } }, { new: true })`. If null, check existence (`404`) vs status (`409`).
       - Save `txHash` cleanly upon completion (`APPROVED`); on tx submission error before broadcast, reset to `PENDING` (or mark `FAILED` if broadcast error uncertain, avoiding blind retry).
       - Add `GET /api/requests/mine` (`requireAuth`) returning the logged-in user's submitted requests paginated.
    3. Wrap `awardCredits`/`recordDebt`/`clearDebt` in `backend/signer.js` with a sequential async queue/mutex so concurrent approvals serialize EOA nonces.
  - **Acceptance Criteria:** Concurrent `approve` calls for the same ID execute at most 1 on-chain tx (`200` + `409`).
  - **Verification:** Write automated integration test mocking `signer.js` with artificial `50ms` delay and calling `Promise.all([approve, approve])` -> assert `awardCredits` called exactly once.

- [x] **M2.2 — Harden Auth, Profile Ownership & Remove Public Admin Seed Escalation** *(Refs: C-05, C-06, P0-5)*
  - **Steps:**
    1. Remove `adminSeedKey` elevation from `POST /auth/register` (`backend/src/routes/auth.routes.js` L44–50) and remove admin seed toggle from `frontend/src/pages/SignupPage.jsx`. Create `backend/scripts/seedAdmin.js` CLI utility.
    2. Protect `POST /entity/profile` with `requireAuth` and require `{ accountId, businessName, walletAddress, signature }` verified via `ethers.verifyMessage` + `hashAccountId(walletAddress) === accountId` (reuse `backend/src/utils/hashAccountId.js`!).
    3. Add optional/required `walletAddress` linking on `User` (`GET /auth/nonce`, `POST /auth/link-wallet`) and check `entityAddress.toLowerCase() === req.user.walletAddress` in `POST /api/requests` (or record `submittedBy: req.user._id`).
  - **Acceptance Criteria:** Unauthenticated or forged-address profile updates return `401`/`403`; public signup always creates `USER`.
  - **Verification:** Integration test suite verifying 401/403 on unauthorized mutations and valid EIP-191 signature flow.

- [x] **M2.3 — Patch Vulnerable Backend Dependencies & Add Security/Observability Middleware** *(Refs: P-05, P2-1)*
  - **Steps:**
    1. Inside `backend/`: upgrade `mongoose` (`^9.13.1`), `express` (`^4.22.3`), `ws` (`^8.23.0`); install `helmet`, `cors`, `express-rate-limit`, `zod`, `pino`.
    2. Create `backend/src/config/env.js` validating all required env vars at boot; await `mongoose.connect(env.MONGO_URI)` before `server.listen()`.
    3. Lift read-only `Contract` instance out of `GET /position/:address` handler into module scope.
    4. Add `helmet()`, `cors({ origin: env.CORS_ORIGIN })`, rate limiters on `/auth/*` & `/api/requests`, unified error middleware masking internal errors on 500, `/ready` check (`DB + RPC`), and graceful `SIGINT`/`SIGTERM` shutdown.
  - **Acceptance Criteria:** `npm audit --omit=dev` in `backend/` reports 0 critical/high vulnerabilities; invalid env vars exit cleanly on startup.
  - **Verification:** `cd backend && npm audit --omit=dev` + unit tests for error middleware, rate limiting, and `/ready`.

---

## Milestone 3: Frontend Bug Fixes, ESLint & Core UX Coherence (`P1`)

- [x] **M3.1 — Fix `AdminDashboard` Stats, Inverted Net Signs & Render Side Effects** *(Refs: C-07, B-08, P1-2)*
  - **Steps:**
    1. In `frontend/src/pages/AdminDashboard.jsx`:
       - Fix L90–93 to read `globalStats.firmCount`, `globalStats.activeCredits`, `globalStats.activeDebt`, and `globalStats.activeCredits - globalStats.activeDebt`.
       - Fix L149 & L173–179: `const isPositive = net >= 0n`; color `net > 0n` green (`🟢 Net-Positive`), `net === 0n` neutral, `net < 0n` red (`🔴 Net-Emitter`).
       - Move `fetchPending()` at L235 into `useEffect(..., [fetchPending])`.
    2. In `frontend/src/pages/MarketplacePage.jsx` L188 & L232: fix color condition to `netCredits >= 0n ? 'var(--obs-green)' : 'var(--obs-red)'`.
    3. In `frontend/src/utils/blockchainReader.js` & `usePublicCarbonData.js`: compute `totalCreditsIssued`, `totalDebtIssued`, and `totalEvents` over ALL fetched logs, not the 50-item `recentEvents` slice.
  - **Acceptance Criteria:** Admin dashboard cards show live totals; positive net entities render green everywhere.
  - **Verification:** Component test asserting `+100` net renders green badge and non-zero stat cards.

- [x] **M3.2 — Fix `UserTransactions` Event Duplication & Explorer Links** *(Refs: C-08, P1-3)*
  - **Steps:**
    1. In `frontend/src/hooks/useUserTransactions.js` & `frontend/src/utils/transactionParser.js`:
       - Stop double-counting overlapping `TransferSingle` + custom events in the same transaction (`CreditsAwarded`, `DebtRecorded`, `DebtCleared`, `CreditsRetired`, `BalanceUpdated`).
       - Filter `TransferSingle` only to direct wallet-to-wallet transfers (`from !== 0x0 && to !== 0x0 && operator.toLowerCase() !== MARKETPLACE_ADDR.toLowerCase()`).
       - Update summary reducer to classify `DEBT`, `MINT`, `RETIRE`, `BUY`, `SELL`, `TRANSFER` accurately.
    2. Update `UserTransactionTable.jsx` L133 to use dynamic explorer URL based on `VITE_CHAIN_ID` (plain copyable hash with no broken Etherscan link on chain `31337`).
  - **Acceptance Criteria:** 1 transaction produces 1 history row; summary metrics reconcile with wallet events.
  - **Verification:** Vitest unit test suite on `transactionParser.js` with multi-log tx fixtures.

- [x] **M3.3 — Align Carbon Units & Separate Real History from What-If Simulator** *(Refs: B-04, P1-4)*
  - **Steps:**
    1. Standardize canonical unit (`1 token = 1 kg CO₂e`) across `carbonCalculator.js`, `carbonAnalyticsEngine.js`, and explanatory text in `BusinessAnalytics.jsx` (remove `1000×` mismatch and fix `BusinessAnalytics.jsx` L89 sign description).
    2. Build real time-bucketed credit/debt/net aggregation from on-chain events for `CarbonTrendChart.jsx` (removing synthetic `1 + i*0.05` mock loop).
    3. Label the `CarbonImpactDashboard` input editor clearly as an optional **"What-If Scenario Simulator"** defaulting to `0` rather than hardcoded fake corporate usage.
  - **Acceptance Criteria:** Zero fabricated data in `CarbonTrendChart`; calculator and analytics report identical units.
  - **Verification:** Vitest unit tests on `carbonCalculator` & `carbonAnalyticsEngine` verifying `0` defaults and exact arithmetic.

- [x] **M3.4 — Fix `VerifyTransaction` Contract Validation & Public Access** *(Refs: B-02, P1-5)*
  - **Steps:**
    1. Update `frontend/src/hooks/useTxVerification.js` to validate `receipt.to` matches `CONTRACT_ADDRESSES.carbonCreditToken` or `CONTRACT_ADDRESSES.marketplace` and decode matching contract event logs using `viem` `decodeEventLog`.
    2. Update `VerifyTransaction.jsx` to render decoded action type (`CreditsAwarded`, `TradeExecuted`, `DebtCleared`, etc.), participating addresses/business names, and credit amount—and reject unrelated transactions with a clear message.
    3. Expose `VerifyTransaction` without requiring login (linkable from `PublicDashboard` or route `/verify`).
  - **Acceptance Criteria:** Non-CarboCred Ethereum transactions are rejected; CarboCred transactions show decoded event proof.
  - **Verification:** Unit tests for `useTxVerification` covering valid CarboCred tx, unrelated tx, reverted tx, and missing hash.

- [x] **M3.5 — Fix Marketplace Flow, Dynamic Chain Config, FeedItem & All 29 ESLint Errors** *(Refs: B-06, B-07, B-09, B-11, P1-6)*
  - **Steps:**
    1. Parameterize chain (`hardhat` vs `sepolia`) from `VITE_CHAIN_ID` in `wagmiConfig.js`, `App.jsx`, `usePublicCarbonData.js`, and `useUserTransactions.js`; share one `src/lib/apiClient.js` and `src/utils/formatters.js` (`shortenAddr`).
    2. In `App.jsx` & `useMarketplace.js`: read `availableNetCredits`, use `writeContractAsync` + `waitForTransactionReceipt` before clearing forms/invalidating queries (removing `setTimeout(..., 3000)`), and add a `"My Requests"` status view showing `GET /api/requests/mine`.
    3. Fix `MarketplacePage.jsx` `FeedItem` to handle `TradeExecuted`, `BalanceUpdated`, `DebtCleared`, `CreditsRetired`.
    4. Fix all 29 ESLint errors & 1 warning across `AuthContext.jsx`, `PublicDashboard.jsx` (move countdown tick into `useEffect` interval), `VerifyTransaction.jsx`, `useTxVerification.js`, `vite.config.js` (`import.meta.dirname` or `fileURLToPath`), `eslint.config.js`, and unused imports.
  - **Acceptance Criteria:** `cd frontend && npm run lint` outputs 0 errors and 0 warnings; Sepolia chain ID env var switches target network cleanly.
  - **Verification:** `cd frontend && npm run lint && npm run build`.

---

## Milestone 4: Automated Testing, Indexer & Production Readiness (`P2`/`P3`)

- [x] **M4.1 — Add Backend & Frontend Automated Test Suites + GitHub Actions CI** *(Refs: P2-2)*
  - **Steps:**
    1. Add `test` script (`node --test tests/*.test.js`) to `backend/package.json` with `supertest` integration tests for auth, requests, concurrency, and profiles.
    2. Add `vitest` + `@testing-library/react` + `jsdom` to `frontend/package.json` with unit/component tests.
    3. Create `.github/workflows/ci.yml` running root `npm test`, backend `npm test`, frontend `npm run lint && npm test && npm run build`.
    4. Update `.agent/workflows/test.md` to match actual working commands.
  - **Acceptance Criteria:** All 3 test suites + lint + build pass in CI.
  - **Verification:** Run full test matrix locally and inspect CI green run.

- [x] **M4.2 — Build MongoDB Incremental Event Indexer & Auto-Reconnecting Listener** *(Refs: P-01, P2-3)*
  - **Steps:**
    1. Create `ChainEvent` and `SyncState` Mongoose models with unique compound index `{ chainId: 1, txHash: 1, logIndex: 1 }`.
    2. Refactor `backend/listener.js` into `src/services/chainSync.js`: on startup & periodic interval / WSS reconnect, query `getLogs(lastSyncedBlock + 1, latest)` in safe chunks, persist events idempotently, update `SyncState`, and broadcast new events via `ws`.
    3. Add paginated endpoints `GET /api/events/firms`, `GET /api/events/global-stats`, and `GET /api/events/history/:address` and wire `usePublicCarbonData` & `useUserTransactions` to fetch from the indexed API (with optional on-chain balance spot-check).
    4. Add auto-reconnect with exponential backoff to `useLiveFeed.js`.
  - **Acceptance Criteria:** Restarting Hardhat/RPC or dropping WSS recovers missed events without duplicates; dashboard queries load in 1 HTTP call.
  - **Verification:** Integration test replaying overlapping block ranges asserts zero duplicate `ChainEvent` docs and matching stats.

- [x] **M4.3 — Frontend Bundle Optimization, Remove Tailwind CDN & Update Docs** *(Refs: P2-4)*
  - **Steps:**
    1. Remove `<script src="https://cdn.tailwindcss.com">` from `frontend/index.html` and replace Tailwind classes in `PurchaseSuccess.jsx`, `QRScanner.jsx`, `TransactionQR.jsx`, `UserTransactionTable.jsx` with `--obs-*` CSS classes (fixing light-theme contrast on `VerifyTransaction.jsx`).
    2. Lazy-load `AdminDashboard`, `BusinessAnalytics`, `VerifyTransaction`, `UserTransactions` with `React.lazy` + `Suspense`, and add `manualChunks` in `frontend/vite.config.js`.
    3. Update `README.md` & `DEPLOYMENT.md` to reflect Vite + React 19, MongoDB, JWT auth, and actual setup/test commands.
  - **Acceptance Criteria:** Zero CDN script tags; Vite build emits zero >500 kB chunk warnings; docs match code 100%.
  - **Verification:** `cd frontend && npm run build` inspects chunk sizes; light/dark mode visual check.

- [x] **M4.4 — Differentiating Upgrades: Partial Listing Fills & Docker Compose (`P3`)**
  - **Steps:**
    1. Add `purchasePartial(listingId, amount)` to `CarbonMarketplace.sol` + Hardhat tests (`P3-2`).
    2. Add `backend/Dockerfile`, `frontend/Dockerfile`, and root `docker-compose.yml` for one-command reproducible local/staging deployment (`P3-3`).
  - **Acceptance Criteria:** Partial buys update `listing.amount` and `lockedCredits` accurately; `docker compose up` boots full stack cleanly.
  - **Verification:** Hardhat tests + `docker compose up` `/ready` health check.


---

# Phase 2: second audit and report check

Added 2026-12-30 from [AUDIT_REPORT_2.md](./AUDIT_REPORT_2.md) and [ML_CHECK_DESIGN.md](./ML_CHECK_DESIGN.md). The completed tasks above are kept as history. **M0.1, M2.1, M2.2, M3.5 and M4.2 are ticked but were not fully done.** The tasks below finish them.

**How to read a task**

- **⭐** marks the smallest set worth showing on a resume. M8 (the model experiment) is a valuable extra, but the project is complete without it.
- **Write myself:** core logic you must be able to explain. **AI can help:** setup, repetitive code and documentation.
- **Effort:** S is up to half a day, M is one to two days, L is longer. These are rough guesses.
- Work from top to bottom unless "Depends on" says otherwise. Write the failing test first.

## Milestone 5: Security and data loss

- [ ] **M5.1 ⭐ Replace the exposed credentials** *(A2-01, reopens M0.1)*
  - **Steps:** 1. In Atlas, change or delete the exposed user, check the network access list and recent access. 2. Replace `JWT_SECRET` wherever the app runs. 3. Look for unknown admins in `users`. 4. Agree with teammates, then delete the old branches `KK` and `hassan`. 5. Add a secret scan to CI.
  - **Files:** `.github/workflows/ci.yml`; the rest happens outside the repository
  - **Done when:** the old password no longer works and no branch contains a real secret
  - **Test:** CI secret scan passes on every branch tip
  - **Effort:** S. **Depends on:** nothing. **Who:** do steps 1 to 4 yourself; AI can help with step 5
  - **Progress:** step 5 is done (`scripts/checkSecrets.js`, run by CI). Steps 1 to 4 are open. `node scripts/checkSecrets.js origin/KK origin/hassan` still reports secrets.

- [x] **M5.2 ⭐ Reject oversized listing amounts** *(A2-03)*
  - **Steps:** 1. Add failing tests for 2^255, 2^255+1000 and 2^256−1 at 1 wei. 2. Require the amount to be no more than the seller's credit balance before any cast. 3. Review every other `int256(...)` cast. 4. Redeploy locally.
  - **Files:** `contracts/CarbonMarketplace.sol`, `test/CarboCred.test.js`
  - **Done when:** all three listings revert and existing tests pass
  - **Test:** the three amounts, plus the net emitter partial-sale case from the audit
  - **Effort:** S. **Depends on:** nothing. **Who:** Write myself

- [x] **M5.3 ⭐ Save the transaction hash before sending** *(A2-02, A2-09, A2-10)*
  - **Steps:** 1. Add the missing test that approving DEBT calls `recordDebt`. 2. Move approval logic to an `approvalService`. 3. Sign the transaction, store its hash and nonce, then send it. 4. Wait with a timeout. 5. Use a `NEEDS_CHECK` state, never `FAILED`, when the result is unknown.
  - **Files:** `backend/signer.js`, `backend/src/services/approvalService.js` (new), `backend/src/routes/creditRequest.routes.js`, `backend/src/models/CreditRequest.js`, `backend/test/`
  - **Done when:** every transaction that could be on-chain has a stored hash, and a slow one does not block the HTTP response
  - **Test:** save failure after mint; `wait()` never finishing; connection refused; reverted receipt
  - **Effort:** M. **Depends on:** nothing. **Who:** Write myself
  - **Progress:** Checked on a local chain on 2026-12-31. That run found a further bug, now fixed: ethers reused an old nonce for the second mint.

- [x] **M5.4 ⭐ Recover unfinished approvals** *(A2-02, A2-05)*
  - **Steps:** 1. Write `reconcile(request)`: no hash returns to `PENDING`; a successful receipt becomes `APPROVED`; a reverted one is released; a missing one is checked by nonce. 2. Run it at startup and on a timer. 3. Let shutdown wait for the current step. 4. Show unfinished requests to admins.
  - **Files:** `backend/src/services/approvalService.js`, `backend/index.js`, `frontend/src/pages/AdminDashboard.jsx`
  - **Done when:** stopping the server at any step and restarting gives exactly one mint and a correct status
  - **Test:** simulate a stop after each step; count mints on a local chain
  - **Effort:** M. **Depends on:** M5.3. **Who:** Write myself

- [x] **M5.5 ⭐ Survive bad WebSocket messages** *(A2-04)*
  - **Steps:** 1. Add the crash test. 2. Handle `error` on every connection. 3. Set `maxPayload` and a connection limit.
  - **Files:** `backend/index.js`, `backend/test/`
  - **Done when:** the server still answers after a malformed frame
  - **Test:** send the malformed frame, then expect `/health` to return 200
  - **Effort:** S. **Depends on:** nothing. **Who:** AI can help

- [x] **M5.6 ⭐ Make purchases safe** *(A2-06, A2-11)*
  - **Steps:** 1. Pass `chainId` in all three writes. 2. Disable actions on the wrong network. 3. Throw when a receipt is not `success`. 4. Show purchase and cancel errors on the page.
  - **Files:** `frontend/src/hooks/useMarketplace.js`, `frontend/src/App.jsx`, `frontend/src/pages/MarketplacePage.jsx`, `frontend/src/pages/PurchaseSuccess.jsx`
  - **Done when:** a reverted or wrong-network purchase never reaches the success page
  - **Test:** hook tests for wrong chain, reverted receipt and the ETH value sent
  - **Effort:** S. **Depends on:** nothing. **Who:** Write myself

- [x] **M5.7 ⭐ Require wallet ownership and separate reviewers** *(A2-12, A2-13, reopens M2.2)*
  - **Steps:** 1. Return 403 for unlinked users. 2. Add a "Link wallet" step to the interface using the existing endpoints. 3. Stop admins approving their own requests. 4. Test that `/reject` needs an admin.
  - **Files:** `creditRequest.routes.js`, `frontend/src/App.jsx`, a new link-wallet hook, `backend/test/`
  - **Done when:** a user can only submit for a wallet they proved they own
  - **Test:** unlinked, wrong wallet, self-approval, and non-admin reject all return 403
  - **Effort:** M. **Depends on:** nothing. **Who:** AI can help; explain the signature flow yourself

- [ ] **M5.8 Repair CI and dependencies** *(A2-22)*
  - **Steps:** 1. Update Mongoose to 9.13.5 or later, then the affected frontend packages. 2. Fail CI on high severity and above. 3. Audit all three folders.
  - **Files:** `package-lock.json` files, `.github/workflows/ci.yml`
  - **Done when:** CI is green
  - **Test:** all test suites and three audits pass
  - **Effort:** S. **Depends on:** nothing. **Who:** AI can help
  - **Progress:** the changes are made, and all suites and audits pass locally. Tick this once CI is green on GitHub.

- [x] **M5.9 Handle outages and unsafe defaults** *(A2-20, A2-25)*
  - **Steps:** 1. Return 401 only for bad tokens. 2. Keep the browser token unless the answer is 401. 3. Bind Docker ports to `127.0.0.1`. 4. Reject placeholder secrets. 5. Configure `trust proxy`.
  - **Files:** `requireAuth.js`, `AuthContext.jsx`, `docker-compose.yml`, `backend/src/config/env.js`, `backend/index.js`
  - **Done when:** a database outage does not log users out and placeholder secrets stop startup
  - **Test:** database error returns 5xx; placeholder secret is rejected
  - **Effort:** S. **Depends on:** nothing. **Who:** AI can help

- [x] **M5.10 Finish the indexer** *(A2-14, A2-15, A2-16, reopens M4.2)*
  - **Steps:** 1. Add `START_BLOCK`. 2. Stay a set number of blocks behind on public networks. 3. Re-read recent blocks and replace changed events. 4. Filter queries by contract address. 5. Add a rate limit and short cache.
  - **Files:** `backend/src/services/chainSync.js`, `backend/src/routes/events.routes.js`, `backend/src/config/env.js`, `backend/index.js`
  - **Done when:** a simulated reorganisation leaves the correct events only
  - **Test:** replaced block, chain reset, and events from an old contract
  - **Effort:** M. **Depends on:** nothing; required before any Sepolia demo. **Who:** Write myself (steps 2 and 3); AI can help with the rest

- [x] **M5.11 ⭐ Correct misleading text and out-of-date documents** *(A2-23, A2-26, A2-28, audit section 8)*
  - **Steps:** 1. Fix interface claims, the debt label and the small problems in A2-28. 2. Update `README.md`, `ARCHITECTURE.md` and `DEPLOYMENT.md`. 3. Add a "historical" note to the first audit, project analysis, PRD and TRD. 4. Name all contributors in the README.
  - **Files:** pages listed in A2-26, `docs/`, `README.md`
  - **Done when:** every claim matches the code
  - **Test:** a component test for the debt label; read the rest by hand
  - **Effort:** S. **Depends on:** nothing. **Who:** AI can help

- [x] **M5.12 Decide and close the contract design gaps** *(A2-17, A2-18, A2-19, A2-27)*
  - **Steps:** 1. Decide whether net emitters may transfer credits, and write down why. 2. Hide listings the seller cannot cover. 3. Require a separate backend wallet outside local chains. 4. Consider `Pausable`. 5. Remove `settleTransfer` and `retireCredits`.
  - **Files:** both contracts, `scripts/deploy.js`, `useMarketplace.js`, `test/`
  - **Done when:** each gap is fixed or documented as an accepted limit
  - **Test:** one test per chosen behaviour, plus a malicious receiver test for reentrancy
  - **Effort:** M. **Depends on:** M5.2. **Who:** Write myself
  - **Progress:** Decisions and accepted limits are in [ARCHITECTURE.md](./ARCHITECTURE.md), section 2.

## Milestone 6: Structured report

- [x] **M6.1 ⭐ Versioned emission factors and server calculation** *(A2-07, A2-24, design 3.2 and 3.3)*
  - **Steps:** 1. Read the newest official grid factor and cite it. 2. Create the factor file. 3. Write `calculateReport(activities, factors)` with integer arithmetic. 4. Round debt up and credits down. 5. Add `GET /api/factors/current`.
  - **Files:** `backend/src/factors/` (new), `backend/src/services/reportCalculator.js` (new)
  - **Done when:** every factor has a value, unit, source and year
  - **Test:** hand-calculated examples, zero, not reported, decimals and very large values
  - **Effort:** S. **Depends on:** nothing. **Who:** Write myself
  - **Progress:** The grid factor is 0.716 kg/kWh (CEA version 19, 2022-23). CEA has published newer versions, but their files could not be opened. Add a new factor set when you have read one; never edit the published one.

- [x] **M6.2 ⭐ Store reports in `CreditRequest` version 2** *(A2-07, A2-08, design 3.1 and 3.5)*
  - **Steps:** 1. Add the schema fields. 2. Validate request bodies with `zod`. 3. Ignore amounts sent by the browser. 4. Keep old requests readable. 5. Refuse new requests in the old shape.
  - **Files:** `backend/src/models/CreditRequest.js`, `creditRequest.routes.js`, `backend/test/`
  - **Done when:** one submission creates one report holding both amounts
  - **Test:** a false amount is ignored; an old document still loads; invalid periods return 400
  - **Effort:** M. **Depends on:** M5.7, M6.1. **Who:** Write myself (schema and validation rules); AI can help with route code

- [x] **M6.3 ⭐ Approve debt and credit as one decision** *(A2-08, A2-29, design 3.4)*
  - **Steps:** 1. Process DEBT, then CREDIT, each with its own hash. 2. Extend recovery to finish the second step. 3. Send a neutral report ID as the on-chain reason.
  - **Files:** `backend/src/services/approvalService.js`, `backend/signer.js`
  - **Done when:** no failure leaves credit issued without debt
  - **Test:** stop between the two steps, restart, and expect one of each
  - **Effort:** M. **Depends on:** M5.4, M6.2. **Who:** Write myself

- [x] **M6.4 ⭐ New report form** *(design 3.1)*
  - **Steps:** 1. Extract the calculator form from `MarketplacePage.jsx`. 2. Add facility, period, solar capacity and evidence reference. 3. Let users choose "not reported". 4. Show a preview marked as an estimate.
  - **Files:** `frontend/src/components/ActivityReportForm.jsx` (new), `MarketplacePage.jsx`, `useCarbonAward.js`, `MyRequestsPanel.jsx`
  - **Done when:** the page sends raw values once, and shows the server's result
  - **Test:** submitted body matches the form; blank and zero differ
  - **Effort:** M. **Depends on:** M6.2. **Who:** AI can help

## Milestone 7: Rules

- [x] **M7.1 ⭐ Rules that need one report** *(design 5: R1, R2, R3, R10, R12)*
  - **Steps:** 1. Write `checkReport(report, history, config)` as a pure function. 2. Return the level, reasons and skipped rules. 3. Keep thresholds in one versioned file.
  - **Files:** `backend/src/services/reportCheck/` (new)
  - **Done when:** each reason shows the numbers behind it
  - **Test:** for each rule, one case just below, at and just above the limit
  - **Effort:** S. **Depends on:** M6.1. **Who:** Write myself

- [x] **M7.2 ⭐ Rules that need history** *(design 5: R4 to R9, R11, R13, R14)*
  - **Steps:** 1. Load the facility's earlier reports. 2. Compare values per day. 3. Report clearly when history is too short.
  - **Files:** `backend/src/services/reportCheck/`, an index on `CreditRequest`
  - **Done when:** halved, missing, copied and 1,000-times-wrong values are flagged
  - **Test:** boundary cases per rule; overlapping months; no history gives an information note, not silence
  - **Effort:** M. **Depends on:** M6.2, M7.1. **Who:** Write myself

- [x] **M7.3 ⭐ Run and store the check safely** *(design 5.4 and 7.3)*
  - **Steps:** 1. Save the report first, then run the check. 2. Store each result with its version. 3. Turn any error or timeout into `NOT_CHECKED`.
  - **Files:** `creditRequest.routes.js`, `CreditRequest.js`
  - **Done when:** no failure can produce `LOW`
  - **Test:** a rule that throws gives `NOT_CHECKED`, and the report is still saved
  - **Effort:** S. **Depends on:** M7.2. **Who:** Write myself

## Milestone 8: Model experiment (offline, optional)

- [ ] **M8.1 Prepare the EPA data** *(design 6.1)*
  - **Steps:** 1. Download the 2023 summary file yourself and record the date and SHA-256. 2. Confirm years, columns and row counts. 3. Build one row per facility and year. 4. Do not commit the raw file.
  - **Files:** `ml/prepare.py` (new), `ml/README.md` (new), `ml/requirements.txt` (new), `.gitignore`
  - **Done when:** the script rebuilds the same table and prints rows kept and dropped, with reasons
  - **Test:** no duplicate facility and year; row counts match the notes
  - **Effort:** S. **Depends on:** nothing. **Who:** AI can help; check the output yourself
  - **Progress:** the script and its tests are ready (`ml/prepare.py`). The EPA file has not been downloaded, so nothing has been run on real data.

- [ ] **M8.2 Planted errors and rule baseline** *(design 6.3 to 6.5)*
  - **Steps:** 1. Split by year. 2. Write the error planter with fixed seeds. 3. Implement the fixed change, unit and copy rules. 4. Measure them on validation years only.
  - **Files:** `ml/plant_errors.py`, `ml/baseline.py`, `ml/evaluate.py` (new)
  - **Done when:** results exist per error type at 2%, 5%, 6% and 10% alert shares
  - **Test:** same seed gives the same result; no future value reaches an input
  - **Effort:** M. **Depends on:** M8.1. **Who:** Write myself
  - **Progress:** the code is ready and tested on invented data (`ml/experiment.py`). It plants each error in every report instead of a random 5%, see [ml/README.md](../ml/README.md).

- [ ] **M8.3 Ridge regression** *(design 6.2)*
  - **Steps:** 1. Fit on 2012 to 2018. 2. Calculate industry spreads from training years. 3. Choose the penalty and threshold on 2019 to 2021. 4. Write the shipping rule in the README **before** opening the test years.
  - **Files:** `ml/train.py` (new)
  - **Done when:** you can calculate one prediction by hand and match the program
  - **Test:** that hand calculation as a unit test
  - **Effort:** S. **Depends on:** M8.2. **Who:** Write myself
  - **Progress:** the code and the hand calculation test are ready. The shipping rule is written in `ml/README.md`.

- [ ] **M8.4 Final comparison and decision** *(design 6.6 and 6.7)*
  - **Steps:** 1. Run the test years once. 2. Report every number in design 6.6. 3. Apply the shipping rule. 4. Write the decision, including a negative one.
  - **Files:** `ml/evaluate.py`, `ml/RESULTS.md` (new)
  - **Done when:** the results state clearly whether the model or only the rules will be used
  - **Test:** one command reproduces the results table
  - **Effort:** M. **Depends on:** M8.3. **Who:** Write myself
  - **Progress:** waits for M8.1.

## Milestone 9: Connect the check to approvals

- [x] **M9.1 ⭐ Show the check to admins** *(A2-21, A2-23, design 7.1)*
  - **Steps:** 1. Extract the queue from `AdminDashboard.jsx`. 2. Show raw values, level, reasons and version. 3. Add pages, oldest first. 4. Show the limits text.
  - **Files:** `frontend/src/components/ReportQueue.jsx` (new), `AdminDashboard.jsx`, `creditRequest.routes.js`
  - **Done when:** an admin can explain a flag without opening the database
  - **Test:** each level displays correctly, including `NOT_CHECKED`; the text never says "fraud"
  - **Effort:** M. **Depends on:** M7.3. **Who:** AI can help

- [x] **M9.2 ⭐ Record decisions and require reasons** *(design 7.2)*
  - **Steps:** 1. Require a reason for HIGH, `NOT_CHECKED` and every rejection, on the server. 2. Run the check again at approval. 3. Return 409 if the level has risen.
  - **Files:** `approvalService.js`, `creditRequest.routes.js`, `CreditRequest.js`
  - **Done when:** every decision stores who, when, why and which check they saw
  - **Test:** a HIGH report without a reason returns 400; a new duplicate causes 409
  - **Effort:** S. **Depends on:** M5.4, M7.3. **Who:** Write myself

- [ ] **M9.3 Export the model, only if it passed** *(design 8, Q1)*
  - **Steps:** 1. Export `model.json` and example results. 2. Calculate in Node. 3. Run in shadow mode only.
  - **Files:** `ml/export.py`, `backend/src/services/reportCheck/model.js` (new)
  - **Done when:** Python and Node agree to six decimal places
  - **Test:** compare about 50 exported examples; a missing file never gives `LOW`
  - **Effort:** S. **Depends on:** M8.4 with a positive result. **Who:** Write myself
  - **Progress:** waits for a positive result in M8.4.

- [ ] **M9.4 ⭐ Publish limits and a demo** *(design 9)*
  - **Steps:** 1. Add the limits to the README. 2. Prepare three sample reports: normal, halved, and wrong unit. 3. Record a short demo.
  - **Files:** `README.md`, `scripts/` sample data
  - **Done when:** a visitor understands what the check can and cannot do in two minutes
  - **Test:** follow the demo from a fresh clone
  - **Effort:** S. **Depends on:** M9.2. **Who:** AI can help
  - **Progress:** the README limits and three samples (`cd backend && npm run demo:check`) are done. The recording is open.

## Milestone 10: Future features

Start these only after the ⭐ tasks. Reasons are in [ROADMAP.md](./ROADMAP.md).

- [x] **M10.1 Audit trail page** *(F1)*
  - **Steps:** 1. Return report, checks, decision and hashes together. 2. Show them as a timeline. 3. Allow only the submitter and admins.
  - **Files:** `creditRequest.routes.js`, a new frontend page
  - **Done when:** one page explains why any token was issued
  - **Test:** another user receives 403
  - **Effort:** S. **Depends on:** M9.2. **Who:** AI can help

- [x] **M10.2 Random-sequence contract tests** *(F2)*
  - **Steps:** 1. List rules that must always hold. 2. Run random actions with a printed seed. 3. Check the rules after each action.
  - **Files:** `test/invariants.test.js` (new)
  - **Done when:** reintroducing the A2-03 bug makes the test fail
  - **Test:** the task is itself a test
  - **Effort:** M. **Depends on:** M5.2. **Who:** Write myself

- [x] **M10.3 Evidence fingerprints** *(F3)*
  - **Steps:** 1. Calculate SHA-256 in the browser. 2. Send only the fingerprint. 3. Connect it to rule R5.
  - **Files:** `ActivityReportForm.jsx`, `CreditRequest.js`, `reportCheck/`
  - **Done when:** using the same file twice is flagged without storing the file
  - **Test:** same file, renamed file and changed file
  - **Effort:** S. **Depends on:** M7.2. **Who:** AI can help

- [ ] **M10.4 Public Sepolia demo** *(F4, replaces P4-3)*
  - **Steps:** 1. Use new keys and a separate backend wallet. 2. Set `START_BLOCK`. 3. Deploy and publish a sample transaction.
  - **Files:** `docs/DEPLOYMENT.md`, `README.md`, hosting settings
  - **Done when:** a recruiter can open a link and verify a transaction
  - **Test:** repeat the demo steps on the public site
  - **Effort:** M. **Depends on:** M5.1 to M5.10, M5.12. **Who:** AI can help
  - **Progress:** needs your own keys and hosting account, and M5.1 first.

- [ ] **M10.5 Credits labelled by year** *(F5)*
  - **Steps:** 1. Write a one-page design first. 2. Decide how token IDs, listings and offsets handle years. 3. Build only if the design stays simple.
  - **Files:** both contracts, indexer, marketplace pages
  - **Done when:** a buyer can see which year a credit comes from
  - **Test:** credits from different years never mix
  - **Effort:** L. **Depends on:** M6.2, M10.2. **Who:** Write myself
  - **Progress:** step 1 is done: [CREDIT_YEARS_DESIGN.md](./CREDIT_YEARS_DESIGN.md). It recommends not building this now, because the design is not simple.
