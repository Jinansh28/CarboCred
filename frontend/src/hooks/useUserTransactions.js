/**
 * hooks/useUserTransactions.js
 *
 * Fetches the complete transaction history for a specific user directly from the blockchain.
 * Uses viem public client, parsing raw logs with transactionParser.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAccount } from 'wagmi';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { hardhat } from 'viem/chains';
import { computeTransactionSummary, normalizeTransactions } from '../utils/transactionParser';

const RPC_URL = import.meta.env.VITE_RPC_URL ?? 'http://127.0.0.1:8545';
const TOKEN_ADDR = /** @type {`0x${string}`} */ (
    import.meta.env.VITE_CARBON_CREDIT_TOKEN_ADDRESS ?? '0x0'
);
const REFRESH_INTERVAL_MS = 30_000;
const MARKETPLACE_ADDR = import.meta.env.VITE_MARKETPLACE_ADDRESS ?? '0x0';
const BLOCK_CHUNK = 2000n;

// Initialize a generic read-only client
const publicClient = createPublicClient({
    chain: hardhat,
    transport: http(RPC_URL),
});

// Event Signatures
const CREDITS_AWARDED_ABI = parseAbiItem('event CreditsAwarded(address indexed entity, uint256 amount, string reason)');
const DEBT_RECORDED_ABI = parseAbiItem('event DebtRecorded(address indexed entity, uint256 amount, string reason)');
const CREDITS_RETIRED_ABI = parseAbiItem('event CreditsRetired(address indexed entity, uint256 amount)');
const DEBT_CLEARED_ABI = parseAbiItem('event DebtCleared(address indexed entity, uint256 amount)');
const BALANCE_UPDATED_ABI = parseAbiItem('event BalanceUpdated(address indexed seller, address indexed buyer, uint256 amount, uint256 sellerCreditBalance, uint256 buyerCreditBalance)');
const TRANSFER_SINGLE_ABI = parseAbiItem('event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)');

const TRANSFER_BATCH_ABI = parseAbiItem('event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)');

async function withRetry(fn, times = 3) {
    let lastErr;
    for (let i = 0; i < times; i++) {
        try { return await fn(); }
        catch (err) {
            lastErr = err;
            await new Promise(r => setTimeout(r, 300 * (i + 1)));
        }
    }
    throw lastErr;
}

/**
 * Fetch logs in chunks to avoid RPC limits
 */
async function getLogsInChunks(client, latest, params) {
    const allLogs = [];
    // Assuming a reasonably recent deployment block to save time, defaulting to 0 for local hardhat
    const fromBlock = params.fromBlock || 0n;

    for (let from = fromBlock; from <= latest; from += BLOCK_CHUNK) {
        const to = from + BLOCK_CHUNK - 1n < latest ? from + BLOCK_CHUNK - 1n : latest;
        const chunk = await withRetry(() =>
            client.getLogs({ ...params, fromBlock: from, toBlock: to })
        );
        allLogs.push(...chunk);
    }
    return allLogs;
}

export function useUserTransactions() {
    const { address, isConnected } = useAccount();

    const [history, setHistory] = useState({ transactions: [], balanceLogs: [] });
    const { transactions, balanceLogs } = history;
    const summary = useMemo(() => computeTransactionSummary(transactions), [transactions]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [tick, setTick] = useState(0);

    const fetchTransactions = useCallback(async () => {
        if (!isConnected || !address || TOKEN_ADDR === '0x0') {
            setHistory({ transactions: [], balanceLogs: [] });
            setLoading(false);
            return;
        }

        setLoading(true);
        setError(null);

        try {
            // 1. Fetch relevant logs in parallel using Promise.all
            // Note: We use indexed arguments to filter efficiently at the RPC level.
            const latest = await publicClient.getBlockNumber();
            const logGroups = await Promise.all([
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: CREDITS_AWARDED_ABI, args: { entity: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: DEBT_RECORDED_ABI, args: { entity: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: CREDITS_RETIRED_ABI, args: { entity: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: DEBT_CLEARED_ABI, args: { entity: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: BALANCE_UPDATED_ABI, args: { seller: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: BALANCE_UPDATED_ABI, args: { buyer: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: TRANSFER_SINGLE_ABI, args: { from: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: TRANSFER_SINGLE_ABI, args: { to: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: TRANSFER_BATCH_ABI, args: { from: address } }),
                getLogsInChunks(publicClient, latest, { address: TOKEN_ADDR, event: TRANSFER_BATCH_ABI, args: { to: address } }),
            ]);

            // 2. Combine all raw logs
            const allLogs = logGroups.flat();

            // 3. Deduplicate by unique id (txHash-logIndex)
            const uniqueMap = new Map();
            for (const log of allLogs) {
                const id = `${log.transactionHash}-${log.logIndex}`;
                if (!uniqueMap.has(id)) {
                    uniqueMap.set(id, log);
                }
            }

            const uniqueLogs = Array.from(uniqueMap.values());

            // 4. Normalize and sort
            const txs = normalizeTransactions(uniqueLogs, address, { marketplaceAddress: MARKETPLACE_ADDR });

            // Sort newest first
            txs.sort((a, b) => Number(b.blockNumber - a.blockNumber));

            // Balance history includes burns and transfers without a custom action event.
            const transfers = uniqueLogs.filter(log => log.eventName === 'TransferSingle' || log.eventName === 'TransferBatch');
            const blockNumbers = [...new Set(uniqueLogs.map(log => log.blockNumber))];
            const blockCache = new Map();

            // Batch fetch timestamps
            await Promise.all(
                blockNumbers.map(async (bn) => {
                    try {
                        const block = await publicClient.getBlock({ blockNumber: bn });
                        blockCache.set(bn, Number(block.timestamp) * 1000); // ms
                    } catch {
                        blockCache.set(bn, null);
                    }
                })
            );

            // Hydrate timestamps
            txs.forEach(tx => {
                tx.timestamp = blockCache.get(tx.blockNumber) ?? null;
            });

            setHistory({
                transactions: txs,
                balanceLogs: transfers.map(log => ({ ...log, timestamp: blockCache.get(log.blockNumber) })),
            });
        } catch (err) {
            console.error('[useUserTransactions]', err);
            setError(err.message || 'Failed to fetch transaction history');
        } finally {
            setLoading(false);
        }
    }, [address, isConnected]);

    // Auto-refresh interval
    useEffect(() => {
        fetchTransactions();
        const interval = setInterval(() => setTick(t => t + 1), REFRESH_INTERVAL_MS);
        return () => clearInterval(interval);
    }, [fetchTransactions]);

    useEffect(() => {
        if (tick > 0) fetchTransactions();
    }, [tick, fetchTransactions]);

    const refresh = useCallback(() => setTick(t => t + 1), []);

    return { transactions, balanceLogs, address, summary, loading, error, refresh };
}
