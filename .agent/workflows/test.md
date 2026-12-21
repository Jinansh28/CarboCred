---
description: how to run project tests
---

### Smart Contract Tests
1. From the repository root directory, run:
```bash
npm test
```
(Runs `npx hardhat test` across `test/CarboCred.test.js`, `test/Deployment.test.js`, and `test/seedLocal.test.js`.)

### Backend Tests
1. Navigate to the `backend` directory and run the Node test suite and production dependency audit:
```bash
cd backend
npm test
npm audit --omit=dev
```

### Frontend Lint, Tests & Build
1. Navigate to the `frontend` directory and run ESLint, Vitest, and the Vite production build:
```bash
cd frontend
npm run lint && npm test && npm run build
```

### Manual Live Dev Verification (Optional)
1. Start the local dev environment (see `local-dev.md`).
2. Navigate to `http://localhost:3000`.
3. Verify that the "Live Feed" receives events, balances update after trades, and `/verify` resolves transaction proofs publicly.
