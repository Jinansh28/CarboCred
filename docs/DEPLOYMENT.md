# CarboCred — Deployment & Setup Guide

## Prerequisites
- Node.js 22+, npm 10+
- MongoDB 6+ (local `mongodb://127.0.0.1:27017/carbocred` or MongoDB Atlas)
- MetaMask browser extension (for wallet transactions; public `/verify` and `/public-dashboard.html` work without a wallet or login)
- (Testnet) Alchemy or Infura account for Sepolia

---

## Step 1 — Install Dependencies & Compile Contracts

```bash
npm install
npx hardhat compile
```

You should see: `Compiled X Solidity files successfully`.

---

## Step 2 — Local Development (Hardhat Node + MongoDB)

### 2a. Start the local blockchain

```bash
npx hardhat node
```

Keep this terminal open. Note the test account private keys printed — you can import one into MetaMask.

### 2b. Deploy contracts (new terminal)

```bash
npx hardhat run scripts/deploy.js --network localhost
```

Example output:
```
[1/4] Deploying CarbonCreditToken...  →  0xABCD...1234
[2/4] Deploying CarbonMarketplace...  →  0xEF01...5678
[3/4] MARKETPLACE_ROLE granted.
[4/4] BACKEND_ROLE granted.
```

*(Alternatively, `npx hardhat run scripts/getAddresses.js --network localhost` writes `addresses.json` at the repo root for local automation.)*

### 2c. Configure backend environment

```bash
cp backend/.env.example backend/.env
```

Edit `backend/.env`:
```env
RPC_URL=ws://127.0.0.1:8545
BACKEND_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
CARBON_CREDIT_TOKEN_ADDRESS=<from deploy output>
MARKETPLACE_ADDRESS=<from deploy output>
PORT=4000
CORS_ORIGIN=http://localhost:3000
MONGO_URI=mongodb://127.0.0.1:27017/carbocred
JWT_SECRET=<long-random-secret>
TRUST_PROXY=0
```

The backend refuses to start with the example `JWT_SECRET`. Set `TRUST_PROXY` to the number of reverse proxies in front of the server, usually `1` on a hosting platform. Leave it at `0` when clients connect directly, otherwise they could fake their IP address and avoid the rate limit.

Generate a strong `JWT_SECRET` with:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### 2d. Seed an admin user & optional local credits

Public signup (`/auth/register`) always creates a standard `USER` account. Create or promote an `ADMIN` account using the backend CLI:
```bash
cd backend
npm install
node scripts/seedAdmin.js --email admin@carbocred.local --password your-strong-password
```

To mint initial local development credits to Hardhat Account #0 (requires `addresses.json` from `scripts/getAddresses.js`):
```bash
npx hardhat run scripts/seedLocal.js --network localhost
```

### 2e. Start backend

```bash
cd backend
node index.js
```

The backend runs on `http://localhost:4000` (REST + WebSocket relay) with `/health` and `/ready` probes and incremental MongoDB event indexing (`ChainEvent` / `SyncState`).

### 2f. Configure & start frontend

```bash
cp frontend/.env.example frontend/.env
```

Edit `frontend/.env`:
```env
VITE_CARBON_CREDIT_TOKEN_ADDRESS=<from deploy output>
VITE_MARKETPLACE_ADDRESS=<from deploy output>
VITE_CHAIN_ID=31337
VITE_RPC_URL=http://127.0.0.1:8545
VITE_BACKEND_URL=http://localhost:4000
VITE_BACKEND_WS_URL=ws://localhost:4000
```

Install dependencies and start Vite:
```bash
cd frontend
npm install
npm run dev
```

Open:
- Main Marketplace App: [http://localhost:3000](http://localhost:3000)
- Public Emissions Dashboard (no login/wallet): [http://localhost:3000/public-dashboard.html](http://localhost:3000/public-dashboard.html)
- Public Transaction / QR Verification (no login/wallet): [http://localhost:3000/verify](http://localhost:3000/verify)

### 2g. Connect MetaMask to Hardhat localhost

- Network name: `Hardhat Local`
- RPC URL: `http://127.0.0.1:8545`
- Chain ID: `31337`
- Currency symbol: `ETH`

---

## Step 3 — Docker Compose (One-Command Local / Staging Stack)

Boot MongoDB, Hardhat node, automated contract deployment/seeding, Express backend (`/ready` healthchecked), and Nginx-served Vite frontend (`http://localhost:3000`). All ports are open to this computer only. First generate a secret and paste the printed line into a `.env` file next to `docker-compose.yml`:

```bash
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('hex'))"
docker compose up --build
```

Verify readiness:
```bash
curl http://localhost:4000/ready
```

Tear down with:
```bash
docker compose down
```

---

## Step 4 — Verification & Automated Test Commands

Run the full CI test matrix locally:

```bash
# Smart contracts (from repo root)
npm test

# Backend tests + production audit
cd backend && npm test && npm audit --omit=dev

# Frontend lint + Vitest suite + production Vite build
cd frontend && npm run lint && npm test && npm run build
```

---

## Step 5 — Sepolia Testnet Deployment

### 5a. Get test ETH
Use a Sepolia faucet (e.g. [https://sepoliafaucet.com](https://sepoliafaucet.com)).

### 5b. Configure root `.env`

```bash
cp .env.example .env
```

```env
DEPLOYER_PRIVATE_KEY=0x<your_deployer_private_key>
SEPOLIA_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/<YOUR_ALCHEMY_KEY>
ETHERSCAN_API_KEY=<YOUR_ETHERSCAN_KEY>
```

### 5c. Deploy to Sepolia

```bash
npx hardhat run scripts/deploy.js --network sepolia
```

### 5d. Verify contracts on Etherscan (optional)

```bash
npx hardhat verify --network sepolia <CARBON_CREDIT_TOKEN_ADDRESS> <admin_address> "https://carbocred.io/meta/{id}.json"
npx hardhat verify --network sepolia <MARKETPLACE_ADDRESS> <CARBON_CREDIT_TOKEN_ADDRESS>
```

### 5e. Update environment files
Update `RPC_URL`, `CARBON_CREDIT_TOKEN_ADDRESS`, `MARKETPLACE_ADDRESS` and `START_BLOCK` in `backend/.env` (the deploy script prints the last three), and update `VITE_CARBON_CREDIT_TOKEN_ADDRESS`, `VITE_MARKETPLACE_ADDRESS`, `VITE_RPC_URL`, and `VITE_CHAIN_ID=11155111` in `frontend/.env`.

---

## Architecture Summary

```
                    ┌──────────────────────────────────────────┐
                    │       Ethereum (Hardhat / Sepolia)       │
                    │  CarbonCreditToken  (ERC-1155 0 & 1)     │
                    │  CarbonMarketplace  (ETH settlement)     │
                    └────────────────────┬─────────────────────┘
                                         │ RPC / WSS events
                    ┌────────────────────┴─────────────────────┐
                    │       Backend (Express + MongoDB)        │
                    │  Incremental ChainSync + WS broadcaster  │
                    │  JWT auth, EIP-191 profile linking       │
                    │  Admin request queue + serialized signer │
                    │  Indexed /api/events/* & /ready probes   │
                    └────────────────────┬─────────────────────┘
                                         │ http:// + ws://
                    ┌────────────────────┴─────────────────────┐
                    │       Frontend (Vite + React 19)         │
                    │  wagmi v3 + viem v2                      │
                    │  Marketplace, Analytics, History, Admin  │
                    │  Public Dashboard & /verify QR node      │
                    └──────────────────────────────────────────┘
```

---

## Token ID Reference

| Token ID | Name | Description | Transferable |
|---|---|---|---|
| 0 | `CREDIT_TOKEN` | Carbon offsets / green energy | ✅ Tradeable |
| 1 | `DEBT_TOKEN` | Emission liabilities (soulbound) | ❌ Locked |

**Net position** = `balanceOf(addr, 0) - balanceOf(addr, 1)` — can be negative.
