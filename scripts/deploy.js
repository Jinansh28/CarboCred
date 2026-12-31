import pkg from "hardhat";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";

const { ethers } = pkg;

/**
 * The backend key sits on a server, so it is the key most likely to be stolen. On a real network it
 * must not also be the contract admin, or the thief could stop us from revoking it.
 */
export function resolveBackendWallet({ chainId, deployer, configured }) {
    if (configured && !ethers.isAddress(configured)) {
        throw new Error("BACKEND_WALLET_ADDRESS is not a valid address");
    }
    const isLocal = BigInt(chainId) === 31337n;
    if (!isLocal && (!configured || configured.toLowerCase() === deployer.toLowerCase())) {
        throw new Error("Set BACKEND_WALLET_ADDRESS to a wallet other than the deployer on public networks");
    }
    return configured || deployer;
}

/**
 * Deployment script for the CarboCred ecosystem (ERC-1155 edition).
 *
 * Execution order:
 *   1. Deploy CarbonCreditToken   (ERC-1155 — the single source of truth)
 *   2. Deploy CarbonMarketplace   (pass CarbonCreditToken address)
 *   3. Grant MARKETPLACE_ROLE     to CarbonMarketplace in CarbonCreditToken
 *   4. Grant BACKEND_ROLE         to the trusted backend wallet
 *
 * Usage:
 *   npx hardhat run scripts/deploy.js --network localhost
 *   npx hardhat run scripts/deploy.js --network sepolia
 */
async function main() {
    const [deployer] = await ethers.getSigners();
    console.log("Deploying with:", deployer.address);
    console.log(
        "Deployer balance:",
        ethers.formatEther(await ethers.provider.getBalance(deployer.address)),
        "ETH\n"
    );

    // Checked before anything is deployed, so a wrong setting costs no gas.
    const backendWallet = resolveBackendWallet({
        chainId: (await ethers.provider.getNetwork()).chainId,
        deployer: deployer.address,
        configured: process.env.BACKEND_WALLET_ADDRESS,
    });

    // Metadata URI for ERC-1155 token JSON
    // Token 0 → https://carbocred.io/meta/0.json  (CREDIT_TOKEN)
    // Token 1 → https://carbocred.io/meta/1.json  (DEBT_TOKEN)
    const metaURI = process.env.TOKEN_META_URI || "https://carbocred.io/meta/{id}.json";

    // ── Step 1: Deploy CarbonCreditToken (ERC-1155) ───────────────────────────
    console.log("[1/4] Deploying CarbonCreditToken (ERC-1155)...");
    const CarbonCreditToken = await ethers.getContractFactory("CarbonCreditToken");
    const creditToken = await CarbonCreditToken.deploy(deployer.address, metaURI);
    await creditToken.waitForDeployment();
    const tokenAddress = await creditToken.getAddress();
    const { blockNumber } = await creditToken.deploymentTransaction().wait();
    console.log("      CarbonCreditToken deployed to:", tokenAddress);

    // ── Step 2: Deploy CarbonMarketplace ──────────────────────────────────────
    console.log("\n[2/4] Deploying CarbonMarketplace...");
    const CarbonMarketplace = await ethers.getContractFactory("CarbonMarketplace");
    const marketplace = await CarbonMarketplace.deploy(tokenAddress);
    await marketplace.waitForDeployment();
    const marketplaceAddress = await marketplace.getAddress();
    console.log("      CarbonMarketplace deployed to:", marketplaceAddress);

    // ── Step 3: Grant MARKETPLACE_ROLE ────────────────────────────────────────
    console.log("\n[3/4] Granting MARKETPLACE_ROLE to CarbonMarketplace...");
    const MARKETPLACE_ROLE = await creditToken.MARKETPLACE_ROLE();
    const tx1 = await creditToken.grantRole(MARKETPLACE_ROLE, marketplaceAddress);
    await tx1.wait();
    console.log("      MARKETPLACE_ROLE granted.");

    // ── Step 4: Grant BACKEND_ROLE ────────────────────────────────────────────
    console.log("\n[4/4] Granting BACKEND_ROLE to:", backendWallet);
    const BACKEND_ROLE = await creditToken.BACKEND_ROLE();
    const tx2 = await creditToken.grantRole(BACKEND_ROLE, backendWallet);
    await tx2.wait();
    console.log("      BACKEND_ROLE granted.");

    // ── Summary ───────────────────────────────────────────────────────────────
    console.log("\n=========================================");
    console.log("  Deployment complete!");
    console.log("=========================================");
    console.log("  CarbonCreditToken  :", tokenAddress);
    console.log("  CarbonMarketplace  :", marketplaceAddress);
    console.log("  Backend wallet     :", backendWallet);
    console.log("\nAdd these to your .env files:");
    console.log(`  CARBON_CREDIT_TOKEN_ADDRESS=${tokenAddress}`);
    console.log(`  MARKETPLACE_ADDRESS=${marketplaceAddress}`);
    console.log(`  START_BLOCK=${blockNumber}`);
}

const isDirectExecution = process.argv.some((arg) => path.resolve(arg) === fileURLToPath(import.meta.url));

if (isDirectExecution) {
    main().catch((err) => {
        console.error(err);
        process.exitCode = 1;
    });
}
