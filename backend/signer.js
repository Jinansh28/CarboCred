/**
 * backend/signer.js
 *
 * Everything that touches the BACKEND_ROLE wallet.
 *
 * Signing and sending are separate steps on purpose. approvalService saves the signed transaction
 * between them, so a crash can never leave a mint on-chain that the database knows nothing about.
 */

import { ethers } from "ethers";
import "dotenv/config";

const CARBON_CREDIT_TOKEN_ABI = [
    "function awardCredits(address entity, uint256 amount, string calldata reason)",
    "function recordDebt(address entity, uint256 amount, string calldata reason)",
];

const LOCAL_CHAIN_ID = 31337n;

export let provider = null;
let wallet = null;
let creditToken = null;
let txQueue = Promise.resolve();

/**
 * Runs tasks one after another, so two approvals never sign with the same nonce.
 * This only works inside one process: run a single backend per wallet.
 */
export function enqueueTx(task) {
    const run = txQueue.then(() => task());
    txQueue = run.catch(() => {});
    return run;
}

function getRpcHttpUrl() {
    const rpcUrl = process.env.RPC_URL;
    if (!rpcUrl) {
        throw new Error("RPC_URL environment variable is required");
    }
    return rpcUrl.replace("ws://", "http://").replace("wss://", "https://");
}

export function getProvider() {
    if (!provider) {
        // ethers reuses answers for 250 ms by default. Two mints in a row would then get the same nonce.
        provider = new ethers.JsonRpcProvider(getRpcHttpUrl(), undefined, { cacheTimeout: -1 });
    }
    return provider;
}

export function initSigner() {
    const rpcProvider = getProvider();
    if (!wallet || !creditToken) {
        const privateKey = process.env.BACKEND_PRIVATE_KEY;
        const tokenAddress = process.env.CARBON_CREDIT_TOKEN_ADDRESS;
        if (!privateKey) {
            throw new Error("BACKEND_PRIVATE_KEY environment variable is required");
        }
        if (!tokenAddress) {
            throw new Error("CARBON_CREDIT_TOKEN_ADDRESS environment variable is required");
        }
        wallet = new ethers.Wallet(privateKey, rpcProvider);
        creditToken = new ethers.Contract(tokenAddress, CARBON_CREDIT_TOKEN_ABI, wallet);
    }
    return { provider: rpcProvider, wallet, creditToken };
}

export function resetSigner() {
    provider = null;
    wallet = null;
    creditToken = null;
    txQueue = Promise.resolve();
}

export function setSignerForTest({
    provider: testProvider,
    wallet: testWallet,
    creditToken: testToken,
} = {}) {
    provider = testProvider ?? null;
    wallet = testWallet ?? null;
    creditToken = testToken ?? null;
}

/**
 * Signs a mint without sending it. Any error here means nothing reached the network.
 * @param {{ type: 'DEBT' | 'CREDIT', entity: string, amount: bigint, reason: string }} mint
 * @returns {Promise<{ txHash: string, nonce: number, rawTx: string }>}
 */
export async function signMint({ type, entity, amount, reason }) {
    const { wallet: signer, creditToken: token } = initSigner();
    const method = { DEBT: "recordDebt", CREDIT: "awardCredits" }[type];
    if (!method) throw new Error(`Unknown token type: ${type}`);

    const call = await token[method].populateTransaction(entity, amount, reason);
    // Fills in nonce, gas and fees. It also simulates the call, so a mint that would revert stops here.
    const tx = await signer.populateTransaction(call);
    const rawTx = await signer.signTransaction(tx);
    return { txHash: ethers.keccak256(rawTx), nonce: Number(tx.nonce), rawTx };
}

/** Sends a signed transaction. Sending the same one twice is harmless. */
export async function broadcastTx(rawTx) {
    return getProvider().broadcastTransaction(rawTx);
}

/** Waits for a receipt, or throws an error with code TIMEOUT. */
export async function waitForTx(txHash, timeoutMs) {
    return getProvider().waitForTransaction(txHash, 1, timeoutMs);
}

/**
 * Finds out what happened to a transaction we may have sent.
 *   CONFIRMED  it was mined and worked
 *   REVERTED   it was mined and failed, so no tokens moved
 *   REPLACED   another transaction used its nonce, so it can never be mined
 *   UNKNOWN    it can still be mined
 */
export async function getTxOutcome({ txHash, nonce }) {
    const { provider: rpc, wallet: signer } = initSigner();
    const [{ chainId }, head] = await Promise.all([rpc.getNetwork(), rpc.getBlockNumber()]);

    // The nonce is read before the receipt. The other way round, a transaction mined between the two
    // reads would look replaced. On public networks it is also read a few blocks back, because a
    // hosted RPC may answer the two questions from servers that are not equally up to date.
    const settledBlock = chainId === LOCAL_CHAIN_ID ? head : Math.max(0, head - 5);
    const usedNonces = await rpc.getTransactionCount(signer.address, settledBlock);
    const receipt = await rpc.getTransactionReceipt(txHash);

    if (receipt) return receipt.status === 1 ? "CONFIRMED" : "REVERTED";
    return usedNonces > nonce ? "REPLACED" : "UNKNOWN";
}
