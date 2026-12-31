/**
 * hooks/useUserTransactions.js
 *
 * Fetches transaction history, raw balance logs (for CarbonTrendChart), and summary
 * from the backend indexed API (GET /api/events/history/:address), with graceful
 * fallback to direct on-chain RPC scanning when the indexer is unavailable.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAccount } from 'wagmi';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { targetChain, rpcUrl } from '../lib/chainConfig';
import { apiGet } from '../lib/apiClient';
import { computeTransactionSummary, normalizeTransactions } from '../utils/transactionParser';

const TOKEN_ADDR = /** @type {`0x${string}`} */ (
    import.meta.env.VITE_CARBON_CREDIT_TOKEN_ADDRESS ?? '0x0'
);
const REFRESH_INTERVAL_MS = 30_000;
const MARKETPLACE_ADDR = import.meta.env.VITE_MARKETPLACE_ADDRESS ?? '0x0';
const BLOCK_CHUNK = 2000n;

const publicClient = createPublicClient({
    chain: targetChain,
    transport: http(rpcUrl),
});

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

async function getLogsInChunks(client, latest, params) {
    const allLogs = [];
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

function hydrateIndexedTransactions(rawTxs = []) {
    return rawTxs.map(tx => ({
        ...tx,
        amount: BigInt(tx.amount ?? 0),
        blockNumber: BigInt(tx.blockNumber ?? 0),
        ...(tx.retiredAmount != null ? { retiredAmount: BigInt(tx.retiredAmount) } : {}),
    }));
}

function hydrateIndexedBalanceLogs(rawLogs = []) {
    return rawLogs.map(log => ({
        ...log,
        blockNumber: BigInt(log.blockNumber ?? 0),
        args: {
            ...(log.args ?? {}),
            ...(log.args?.id != null ? { id: BigInt(log.args.id) } : {}),
            ...(log.args?.value != null ? { value: BigInt(log.args.value) } : {}),
            ...(Array.isArray(log.args?.ids) ? { ids: log.args.ids.map(x => BigInt(x)) } : {}),
            ...(Array.isArray(log.args?.values) ? { values: log.args.values.map(x => BigInt(x)) } : {}),
        },
    }));
}

function hydrateIndexedSummary(rawSummary) {
    if (!rawSummary) return null;
    return {
        totalReceived: BigInt(rawSummary.totalReceived ?? 0),
        totalSent: BigInt(rawSummary.totalSent ?? 0),
        totalMinted: BigInt(rawSummary.totalMinted ?? 0),
        totalRetired: BigInt(rawSummary.totalRetired ?? 0),
        totalDebt: BigInt(rawSummary.totalDebt ?? 0),
    };
}

export function useUserTransactions() {
    const { address, isConnected } = useAccount();

    const [history, setHistory] = useState({ transactions: [], balanceLogs: [], indexedSummary: null });
    const { transactions, balanceLogs, indexedSummary } = history;
    const computedSummary = useMemo(() => computeTransactionSummary(transactions), [transactions]);
    const summary = indexedSummary ?? computedSummary;
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [tick, setTick] = useState(0);

    const fetchTransactions = useCallback(async () => {
        if (!isConnected || !address) {
            setHistory({ transactions: [], balanceLogs: [], indexedSummary: null });
            setLoading(false);
            return;
        }

        setLoading(true);
        setError(null);

        const useIndexer = import.meta.env.VITE_USE_INDEXER !== 'false';
        if (useIndexer) {
            try {
                const data = await apiGet(`/api/events/history/${address}?limit=200`);
                if (data?.success) {
                    setHistory({
                        transactions: hydrateIndexedTransactions(data.transactions),
                        balanceLogs: hydrateIndexedBalanceLogs(data.balanceLogs),
                        indexedSummary: hydrateIndexedSummary(data.summary),
                        total: data.pagination?.total ?? 0,
                    });
                    setLoading(false);
                    return;
                }
            } catch {
                // Fall back to direct RPC scanning when indexed API is unavailable
            }
        }

        if (TOKEN_ADDR === '0x0') {
            setHistory({ transactions: [], balanceLogs: [], indexedSummary: null });
            setLoading(false);
            return;
        }

        try {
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

            const allLogs = logGroups.flat();
            const uniqueMap = new Map();
            for (const log of allLogs) {
                const id = `${log.transactionHash}-${log.logIndex}`;
                if (!uniqueMap.has(id)) {
                    uniqueMap.set(id, log);
                }
            }

            const uniqueLogs = Array.from(uniqueMap.values());
            const txs = normalizeTransactions(uniqueLogs, address, { marketplaceAddress: MARKETPLACE_ADDR });
            txs.sort((a, b) => Number(b.blockNumber - a.blockNumber));

            const transfers = uniqueLogs.filter(log => log.eventName === 'TransferSingle' || log.eventName === 'TransferBatch');
            const blockNumbers = [...new Set(uniqueLogs.map(log => log.blockNumber))];
            const blockCache = new Map();

            await Promise.all(
                blockNumbers.map(async (bn) => {
                    try {
                        const block = await publicClient.getBlock({ blockNumber: bn });
                        blockCache.set(bn, Number(block.timestamp) * 1000);
                    } catch {
                        blockCache.set(bn, null);
                    }
                })
            );

            txs.forEach(tx => {
                tx.timestamp = blockCache.get(tx.blockNumber) ?? null;
            });

            setHistory({
                transactions: txs,
                balanceLogs: transfers.map(log => ({ ...log, timestamp: blockCache.get(log.blockNumber) })),
                indexedSummary: null,
            });
        } catch (err) {
            console.error('[useUserTransactions]', err);
            setError(err.message || 'Failed to fetch transaction history');
        } finally {
            setLoading(false);
        }
    }, [address, isConnected]);

    useEffect(() => {
        fetchTransactions();
        const interval = setInterval(() => setTick(t => t + 1), REFRESH_INTERVAL_MS);
        return () => clearInterval(interval);
    }, [fetchTransactions]);

    useEffect(() => {
        if (tick > 0) fetchTransactions();
    }, [tick, fetchTransactions]);

    const refresh = useCallback(() => setTick(t => t + 1), []);

    return { transactions, total: history.total ?? transactions.length, balanceLogs, address, summary, loading, error, refresh };
}
