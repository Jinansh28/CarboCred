# CarboCred: system architecture

This describes the code as it is now. Reasons for the report check are in [ML_CHECK_DESIGN.md](./ML_CHECK_DESIGN.md), known problems in [AUDIT_REPORT_2.md](./AUDIT_REPORT_2.md), and open work in [TASKS.md](./TASKS.md).

## 1. Overview

| Part | Technology | Job |
|---|---|---|
| Contracts | Solidity 0.8.24, OpenZeppelin 5, Hardhat | Balances, listings and payment. The source of truth for tokens |
| Backend | Node.js 22, Express, Mongoose, ethers | Accounts, reports, the automatic check, issuing tokens, event index |
| Frontend | React 19, Vite, wagmi, viem | Reporting, trading, admin review, public pages |

One backend process, one database. No queues or extra services.

```mermaid
flowchart LR
    User["Browser + wallet"] -->|"report, login"| API["Express API"]
    User -->|"list, buy, cancel"| Market["CarbonMarketplace"]
    API --> Check["Report check<br/>(rules only)"]
    API <--> DB[("MongoDB")]
    Admin["Admin"] -->|"approve or reject"| API
    API --> Approval["approvalService<br/>+ signer"]
    Approval -->|"mint"| Token["CarbonCreditToken"]
    Market -->|"move credits, offset debt"| Token
    Token -->|"events"| Indexer["chainSync"]
    Market -->|"events"| Indexer
    Indexer --> DB
    Indexer -->|"WebSocket"| User
```

## 2. Contracts

**1 token = 1 kg CO₂e.** Net position = credits (ID 0) minus debt (ID 1).

`CarbonCreditToken.sol` (ERC-1155)

| Role | Holder | May |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | Deployer | Grant roles, pause and unpause all token movements |
| `BACKEND_ROLE` | Backend wallet | `awardCredits`, `recordDebt`, `clearDebt` |
| `MARKETPLACE_ROLE` | Marketplace contract | `settleTransferWithAutoOffset` |

- Debt cannot be transferred.
- A wallet cannot send credits away if that leaves fewer credits than debt.
- Anyone can retire their own credits with `retireOwnCredits`. There is no button for it yet.

`CarbonMarketplace.sol`

- `listCredits` locks part of the seller's net credits. Tokens stay in the seller's wallet.
- `purchaseListing` and `purchasePartial` need the exact ETH amount, pay the seller, move the credits and offset the buyer's debt.
- State changes come before payment, and all entry points are `nonReentrant`.

**Accepted limits**

- **The debt rule is per wallet.** Someone can move credits to a second wallet *before* debt is recorded. Preventing that needs verified identities.
- **Listed credits can still be moved or retired,** because there is no escrow. The contract then refuses the purchase, and the interface hides the listing. Buyers lose nothing.
- **A stolen backend key can mint.** The admin can pause the token and remove the role. Outside a local chain the deploy script insists on a separate backend wallet.
- `getListings` returns old listings too, so it grows over time.

## 3. From report to tokens

```mermaid
sequenceDiagram
    actor U as User
    participant A as API
    participant D as MongoDB
    actor Ad as Admin
    participant C as Blockchain
    U->>A: Raw values for a facility and period
    A->>A: Validate, calculate debt and credit
    A->>D: Save report
    A->>D: Run check, save result
    Ad->>A: Approve (check seen, reason)
    A->>A: Run check again. Worse? Stop with 409
    A->>D: Claim the request
    loop Debt first, then credit
        A->>D: Save signed transaction and hash
        A->>C: Send
        C-->>A: Receipt
        A->>D: Mark confirmed
    end
    A->>D: APPROVED
```

| File | Job |
|---|---|
| `src/services/reportInput.js` | Decides what a valid report is |
| `src/factors/in-2026.1.json` | Emission factors with source and year. Published sets never change |
| `src/services/reportCalculator.js` | Exact whole-number calculation. Debt rounds up, credit rounds down |
| `src/services/reportCheck/` | Rules R1 to R14. Any failure gives `NOT_CHECKED` |
| `src/services/approvalService.js` | Issues tokens once, and finishes interrupted approvals |
| `signer.js` | Signs, sends and looks up transactions |

**Why approvals cannot mint twice.** The hash of a signed transaction is known before sending, so it is saved first. After a crash, the server looks that hash up. Sending the same signed transaction again is harmless, because its number (nonce) can be used only once. Recovery runs at startup and every minute.

**Why debt goes first.** If the process stops halfway, a company may have debt without its credit for a moment, never credit without its debt.

| Status | Meaning |
|---|---|
| `PENDING` | Waiting for an admin |
| `PROCESSING` | Being issued |
| `NEEDS_CHECK` | Sent, but not confirmed yet. Finishes by itself |
| `APPROVED`, `REJECTED` | Final |
| `FAILED` | Older requests only. Check by hand |

This works for **one** backend process. Running two at once would need a shared lock.

## 4. Backend routes

| Route | Access |
|---|---|
| `POST /auth/register`, `/auth/login` | Public, rate limited |
| `GET /auth/me`, `/auth/nonce`, `POST /auth/link-wallet` | Login |
| `GET /api/factors/current` | Public |
| `POST /api/requests` | Login and a linked wallet |
| `GET /api/requests/mine` | Login |
| `GET /api/requests/:id` | Submitter or admin |
| `GET /api/requests/pending`, `/attention` | Admin |
| `POST /api/requests/:id/approve`, `/reject` | Admin. Nobody can approve their own report |
| `GET /api/events/firms`, `/global-stats`, `/history/:address` | Public, rate limited, cached for 5 seconds |
| `GET /entity/profile/:accountId`, `POST /entity/profile` | Public read; saving needs login and a wallet signature |
| `GET /position/:address`, `/health`, `/ready` | Public |

**Linking a wallet:** the server creates a single-use text, the wallet signs it, and the server works out the address from the signature. The user never sends a key.

## 5. Event index

`chainSync.js` copies contract events into MongoDB, so pages do not scan the blockchain.

- Starts at `START_BLOCK`, and continues where it stopped after a restart
- On public networks its saved position stays 12 blocks behind. Newer blocks are read again each time, and events from replaced blocks are removed
- A restarted local chain is recognised by its block hash, and its old events are deleted
- Events from earlier contract addresses are not counted

## 6. Frontend

- `App.jsx` holds the login gate and switches views. `/verify` and `public-dashboard.html` are public.
- `useMarketplace.js` sends trades for the configured network only, and treats a reverted transaction as an error.
- `ActivityReportForm.jsx` sends raw values. Its amounts are an estimate; the server's count.
- `ReportQueue.jsx` is the admin review page. `RequestTrail.jsx` shows a request from report to transaction.
- If the backend is down, history and public totals are read from the blockchain directly. That is slow on public networks.

## 7. Other limits

- An admin must be trusted. The check only advises.
- The login token is kept in `localStorage`, which a cross-site scripting bug could read.
- The ID in the on-chain reason is public. It reveals nothing without access to the database.
