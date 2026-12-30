# CarboCred

Decentralised carbon credit marketplace built on Ethereum (ERC-1155).  
Track green energy generation, carbon emission debt, and trade offset credits peer-to-peer with trustless on-chain verification.

---

## How credits work

| State | Meaning |
|---|---|
| `+N credits` | Net carbon offset holder (generated more green energy than emitted) |
| `0 credits` | Carbon-neutral |
| `-N credits` | Net carbon emitter (emission debt exceeds offsets) |

Balances are stored as two **ERC-1155** token types:
- **Token ID 0** — `CREDIT_TOKEN` — green energy / offset credits (tradeable)
- **Token ID 1** — `DEBT_TOKEN` — emission liabilities (soulbound, non-transferable)

**Net position** = `CREDIT_TOKEN balance − DEBT_TOKEN balance`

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
│   └── seedLocal.test.js              # Local seeding script tests
├── backend/
│   ├── index.js                       # Express REST API, WebSocket relay & graceful lifecycle
│   ├── listener.js                    # Start/stop wrapper for chainSync indexer
│   ├── signer.js                      # Serialized BACKEND_ROLE wallet transactions
│   ├── scripts/
│   │   └── seedAdmin.js               # CLI utility to create or promote an ADMIN account
│   ├── src/
│   │   ├── config/env.js              # Zod environment validation
│   │   ├── controllers/               # Entity profile & EIP-191 signature verification
│   │   ├── middleware/                # JWT auth, admin guard, rate limiters, /ready, errors
│   │   ├── models/                    # User, CreditRequest, EntityProfile, ChainEvent, SyncState
│   │   ├── routes/                    # /auth, /entity, /api/requests, /api/events
│   │   ├── services/chainSync.js      # Incremental MongoDB event indexer + WSS auto-reconnect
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
│   └── DEPLOYMENT.md                  # Full local & Sepolia deployment guide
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
