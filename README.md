# CarboCred

A carbon credit marketplace on Ethereum (ERC-1155).

Companies report raw activity such as electricity and fuel. The server calculates the emissions, an automatic check points out anything unusual, and an admin decides. Only then are tokens issued. Trading happens in a smart contract.

**A student project, not a real carbon registry.** An admin approves every credit, so the blockchain proves *what was issued and traded*, not that a claim is true.

---

## How credits work

| State | Meaning |
|---|---|
| `+N credits` | More reductions than emissions |
| `0 credits` | Reductions equal emissions |
| `-N credits` | More emissions than reductions |

Balances are stored as two **ERC-1155** token types:
- **Token ID 0** — `CREDIT_TOKEN` — green energy / offset credits (tradeable)
- **Token ID 1** — `DEBT_TOKEN` — emission liabilities (soulbound, non-transferable)

**Net position** = `CREDIT_TOKEN balance − DEBT_TOKEN balance`

One token is 1 kg CO₂e. Debt rounds up and credit rounds down.

---

## The automatic check

Every report is compared with simple rules and with earlier approved reports from the same facility. It looks for impossible solar output, overlapping periods, reused evidence, sudden drops, missing values and unit mistakes.

Try it without a database or blockchain:

```bash
cd backend && npm install && npm run demo:check
```

It shows a normal month, a month with less than half the usual emissions, and a unit mistake.

**What it cannot do**

- It only advises. An admin decides, and must write a reason to approve a report that needs review.
- "No issues found" does not prove a report is true. Someone who under-reports by the same share from the start looks consistent.
- An unusual report is not proof of wrongdoing.
- It cannot tell whether trees were planted or a document is real.
- New facilities have no history, so sudden changes cannot be noticed. The admin is told this.
- The limits, such as "less than half the usual level", are starting guesses and were not measured.
- Tree and recycling factors are project assumptions, not official figures. Car travel uses a US figure. Sources are in `backend/src/factors/`.

A small model experiment is prepared in [`ml/`](./ml/README.md). It is not used by the application and has no results yet.

---

## Project structure

```
CarboCred/
├── contracts/
│   ├── CarbonCreditToken.sol          # ERC-1155 multi-token registry (credits + soulbound debt)
│   └── CarbonMarketplace.sol          # P2P credit marketplace with ETH settlement & auto-offset
├── scripts/
│   ├── deploy.js                      # Two-step contract deploy + role setup (ESM)
│   ├── getAddresses.js                # Local Hardhat deploy writing addresses.json
│   └── seedLocal.js                   # Local Hardhat dev credit seeding script
├── test/
│   ├── CarboCred.test.js              # Contract unit & integration tests
│   ├── Deployment.test.js             # Deployment & role setup tests
│   ├── invariants.test.js             # Random sequences that must never break the rules
│   └── seedLocal.test.js              # Local seeding script tests
├── backend/
│   ├── index.js                       # Express REST API, WebSocket relay & graceful lifecycle
│   ├── listener.js                    # Start/stop wrapper for chainSync indexer
│   ├── signer.js                      # Signs, sends and looks up BACKEND_ROLE transactions
│   ├── scripts/
│   │   ├── seedAdmin.js               # Creates or promotes an ADMIN account
│   │   └── demoCheck.js               # Runs the check on three sample reports
│   ├── src/
│   │   ├── config/env.js              # Zod environment validation
│   │   ├── controllers/               # Entity profile & EIP-191 signature verification
│   │   ├── middleware/                # JWT auth, admin guard, rate limiters, /ready, errors
│   │   ├── models/                    # User, CreditRequest, EntityProfile, ChainEvent, SyncState
│   │   ├── routes/                    # /auth, /entity, /api/requests, /api/events
│   │   ├── factors/                   # Versioned emission factors with sources
│   │   ├── services/                  # Report calculation and check, approvals, event indexer
│   │   └── utils/                     # hashAccountId, logger, verifyWalletSignature
│   └── test/                          # Node test runner + supertest integration tests
├── frontend/
│   ├── index.html                     # Main Vite SPA entry
│   ├── public-dashboard.html          # Standalone public emissions dashboard entry
│   ├── vite.config.js                 # Vite + Vitest + manualChunks code splitting
│   └── src/
│       ├── App.jsx                    # Auth gate, public /verify route, lazy-loaded pages
│       ├── context/AuthContext.jsx    # JWT auth state & persistence
│       ├── components/                # Charts, QR generator/scanner, tables, MyRequestsPanel
│       ├── hooks/                     # wagmi/viem contract hooks, indexed API hooks, WS live feed
│       ├── lib/                       # chainConfig, wagmiConfig, apiClient, contracts, calculator
│       ├── pages/                     # Marketplace, History, Analytics, Admin, Verify, Public
│       ├── styles/                    # Obsidian & Bioluminescence CSS themes (dark + light)
│       └── utils/                     # Blockchain reader, analytics engine, tx parser, formatters
├── docs/
│   ├── ARCHITECTURE.md                # How the parts work together, and their limits
│   └── DEPLOYMENT.md                  # Full local & Sepolia deployment guide
├── ml/                                # Offline model experiment (Python, not part of the app)
└── start.ps1                          # One-command Windows local dev stack launcher
```

---

## Quick start

See **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)** for the full setup, MongoDB, admin seeding, and Sepolia guide.

```bash
# 1. Install dependencies & compile contracts
npm install
npx hardhat compile

# 2. Run smart contract tests
npm test

# 3. Backend (requires MongoDB + backend/.env)
cd backend && npm install
npm test
node index.js

# 4. Frontend
cd frontend && npm install
npm run lint && npm test && npm run build
npm run dev
```

On Windows, `./start.ps1` starts a local Hardhat node, deploys contracts, syncs `backend/.env` and `frontend/.env`, seeds initial local credits via `scripts/seedLocal.js`, and launches both backend and frontend.

Alternatively, boot the full containerized stack (`mongo`, `hardhat`, `deployer`, `backend`, `frontend`) with Docker Compose. It needs a `JWT_SECRET` in a `.env` file in this folder, so generate one first and paste the printed line there:

```bash
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('hex'))"
docker compose up --build
```

---

## Tech stack

| Layer | Technology |
|---|---|
| Smart Contracts | Solidity 0.8.24, OpenZeppelin ERC-1155, AccessControl, ReentrancyGuard |
| Contract Tooling | Hardhat 2.x (ESM), Chai, ethers.js v6 |
| Backend | Node.js 22, Express 4, MongoDB + Mongoose 9, ws, ethers.js v6, JWT, helmet, pino, zod |
| Frontend | Vite 7, React 19, wagmi v3, viem v2, TanStack Query, Recharts, Framer Motion, jsQR / qrcode |
| Testing & CI | Hardhat tests, Node `node --test` + Supertest, ESLint 9, Vitest + Testing Library, GitHub Actions |

---

## Contributors

Jinansh28, Kasshan Khan and Hassan-code1. The commit history shows who wrote what.
