import { ethers } from "ethers";

const IFACE = new ethers.Interface([
    "function awardCredits(address entity, uint256 amount, string reason)",
    "function recordDebt(address entity, uint256 amount, string reason)",
]);

/**
 * A tiny blockchain that follows the rules our recovery depends on: transactions are really signed,
 * a nonce can be used only once, and sending the same transaction twice changes nothing.
 */
export function createFakeChain({ chainId = 31337n } = {}) {
    const wallet = new ethers.Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
    const mempool = new Map();
    const receipts = new Map();
    let minedNonce = 0;

    const chain = {
        autoMine: true,
        revertTypes: new Set(),
        mints: [],
        sent: 0,
        mine() {
            let next;
            while ((next = [...mempool.values()].find((tx) => tx.nonce === minedNonce))) {
                mempool.delete(next.hash);
                minedNonce += 1;
                const { name, args } = IFACE.parseTransaction({ data: next.data });
                const type = name === "recordDebt" ? "DEBT" : "CREDIT";
                const status = chain.revertTypes.has(type) ? 0 : 1;
                if (status) chain.mints.push({ type, entity: args[0], amount: args[1], reason: args[2] });
                receipts.set(next.hash, { hash: next.hash, status });
            }
        },
        /** Uses up a nonce with an unrelated transaction, as if the wallet was used elsewhere. */
        useNonceElsewhere() {
            for (const tx of mempool.values()) if (tx.nonce === minedNonce) mempool.delete(tx.hash);
            minedNonce += 1;
        },
        dropMempool() { mempool.clear(); },
        count: (type) => chain.mints.filter((mint) => mint.type === type).length,
    };

    const provider = {
        getNetwork: async () => ({ chainId }),
        getBlockNumber: async () => 100,
        getTransactionCount: async () => minedNonce,
        getTransactionReceipt: async (hash) => receipts.get(hash) ?? null,
        async broadcastTransaction(rawTx) {
            const tx = ethers.Transaction.from(rawTx);
            chain.sent += 1;
            if (tx.nonce < minedNonce) throw Object.assign(new Error("nonce too low"), { code: "NONCE_EXPIRED" });
            if ([...mempool.values()].some((other) => other.nonce === tx.nonce && other.hash !== tx.hash)) {
                throw Object.assign(new Error("replacement underpriced"), { code: "REPLACEMENT_UNDERPRICED" });
            }
            mempool.set(tx.hash, tx);
            if (chain.autoMine) chain.mine();
        },
        async waitForTransaction(hash) {
            if (receipts.has(hash)) return receipts.get(hash);
            throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
        },
    };

    const signer = {
        address: wallet.address,
        async populateTransaction(call) {
            const nonce = minedNonce + [...mempool.values()].filter((tx) => tx.nonce >= minedNonce).length;
            return { ...call, nonce, chainId, gasLimit: 200000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, type: 2 };
        },
        signTransaction: (tx) => wallet.signTransaction(tx),
    };

    const method = (name) => ({
        populateTransaction: async (...args) => ({
            to: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
            data: IFACE.encodeFunctionData(name, args),
        }),
    });

    chain.install = { provider, wallet: signer, creditToken: { awardCredits: method("awardCredits"), recordDebt: method("recordDebt") } };
    return chain;
}
