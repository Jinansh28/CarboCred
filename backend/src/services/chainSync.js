/**
 * backend/src/services/chainSync.js
 *
 * Incremental, idempotent blockchain event indexer and auto-reconnecting
 * WebSocket listener for CarbonCreditToken and CarbonMarketplace.
 */

import { ethers } from 'ethers';
import mongoose from 'mongoose';
import ChainEvent from '../models/ChainEvent.js';
import SyncState from '../models/SyncState.js';
import logger from '../utils/logger.js';

export const CARBON_CREDIT_TOKEN_EVENTS_ABI = [
    'event CreditsAwarded(address indexed entity, uint256 amount, string reason)',
    'event DebtRecorded(address indexed entity, uint256 amount, string reason)',
    'event DebtCleared(address indexed entity, uint256 amount)',
    'event CreditsRetired(address indexed entity, uint256 amount)',
    'event BalanceUpdated(address indexed seller, address indexed buyer, uint256 amount, uint256 sellerCreditBalance, uint256 buyerCreditBalance)',
    'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
    'event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)',
];

export const CARBON_MARKETPLACE_EVENTS_ABI = [
    'event ListingCreated(uint256 indexed id, address indexed seller, uint256 amount, uint256 pricePerCredit)',
    'event ListingCancelled(uint256 indexed id, address indexed seller)',
    'event TradeExecuted(uint256 indexed id, address indexed seller, address indexed buyer, uint256 amount, uint256 totalPrice)',
];

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const DEFAULT_CHUNK_SIZE = 2000;
const LOCAL_CHAIN_IDS = new Set([1337, 31337]);

// A public network can still replace its newest blocks (a "reorganisation"). The saved position
// therefore stays this many blocks behind, and everything after it is read again on every sync.
// A local Hardhat chain never does this, so its position is always the newest block.
const PUBLIC_CONFIRMATIONS = 12;
const DEFAULT_SYNC_INTERVAL_MS = 15_000;
const DEFAULT_BASE_RECONNECT_MS = 1_000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;

const LIVE_WS_EVENT_NAMES = new Set([
    'CreditsAwarded',
    'DebtRecorded',
    'DebtCleared',
    'CreditsRetired',
    'BalanceUpdated',
    'ListingCreated',
    'ListingCancelled',
    'TradeExecuted',
]);

const tokenInterface = new ethers.Interface(CARBON_CREDIT_TOKEN_EVENTS_ABI);
const marketplaceInterface = new ethers.Interface(CARBON_MARKETPLACE_EVENTS_ABI);

function normalizeValue(val) {
    if (typeof val === 'bigint') return val.toString();
    if (Array.isArray(val)) return val.map(normalizeValue);
    if (typeof val === 'string' && ethers.isAddress(val)) return val.toLowerCase();
    return val;
}

function serializeParsedArgs(eventName, parsedArgs) {
    const out = {};
    switch (eventName) {
        case 'CreditsAwarded':
        case 'DebtRecorded':
            out.entity = normalizeValue(parsedArgs.entity ?? parsedArgs[0]);
            out.amount = normalizeValue(parsedArgs.amount ?? parsedArgs[1]);
            out.reason = String(parsedArgs.reason ?? parsedArgs[2] ?? '');
            break;
        case 'DebtCleared':
        case 'CreditsRetired':
            out.entity = normalizeValue(parsedArgs.entity ?? parsedArgs[0]);
            out.amount = normalizeValue(parsedArgs.amount ?? parsedArgs[1]);
            break;
        case 'BalanceUpdated':
            out.seller = normalizeValue(parsedArgs.seller ?? parsedArgs[0]);
            out.buyer = normalizeValue(parsedArgs.buyer ?? parsedArgs[1]);
            out.amount = normalizeValue(parsedArgs.amount ?? parsedArgs[2]);
            out.sellerCreditBalance = normalizeValue(parsedArgs.sellerCreditBalance ?? parsedArgs[3]);
            out.buyerCreditBalance = normalizeValue(parsedArgs.buyerCreditBalance ?? parsedArgs[4]);
            break;
        case 'TransferSingle':
            out.operator = normalizeValue(parsedArgs.operator ?? parsedArgs[0]);
            out.from = normalizeValue(parsedArgs.from ?? parsedArgs[1]);
            out.to = normalizeValue(parsedArgs.to ?? parsedArgs[2]);
            out.id = normalizeValue(parsedArgs.id ?? parsedArgs[3]);
            out.value = normalizeValue(parsedArgs.value ?? parsedArgs[4]);
            break;
        case 'TransferBatch':
            out.operator = normalizeValue(parsedArgs.operator ?? parsedArgs[0]);
            out.from = normalizeValue(parsedArgs.from ?? parsedArgs[1]);
            out.to = normalizeValue(parsedArgs.to ?? parsedArgs[2]);
            out.ids = normalizeValue(parsedArgs.ids ?? parsedArgs[3] ?? []);
            out.values = normalizeValue(parsedArgs.values ?? parsedArgs[4] ?? []);
            break;
        case 'ListingCreated':
            out.id = normalizeValue(parsedArgs.id ?? parsedArgs[0]);
            out.seller = normalizeValue(parsedArgs.seller ?? parsedArgs[1]);
            out.amount = normalizeValue(parsedArgs.amount ?? parsedArgs[2]);
            out.pricePerCredit = normalizeValue(parsedArgs.pricePerCredit ?? parsedArgs[3]);
            break;
        case 'ListingCancelled':
            out.id = normalizeValue(parsedArgs.id ?? parsedArgs[0]);
            out.seller = normalizeValue(parsedArgs.seller ?? parsedArgs[1]);
            break;
        case 'TradeExecuted':
            out.id = normalizeValue(parsedArgs.id ?? parsedArgs[0]);
            out.seller = normalizeValue(parsedArgs.seller ?? parsedArgs[1]);
            out.buyer = normalizeValue(parsedArgs.buyer ?? parsedArgs[2]);
            out.amount = normalizeValue(parsedArgs.amount ?? parsedArgs[3]);
            out.totalPrice = normalizeValue(parsedArgs.totalPrice ?? parsedArgs[4]);
            break;
        default:
            break;
    }
    return out;
}

export function extractParticipants(serializedArgs = {}) {
    const participants = [];
    const seen = new Set();
    for (const candidate of [
        serializedArgs.entity,
        serializedArgs.seller,
        serializedArgs.buyer,
        serializedArgs.from,
        serializedArgs.to,
    ]) {
        if (typeof candidate === 'string' && candidate) {
            const lower = candidate.toLowerCase();
            if (lower !== ZERO_ADDRESS && !seen.has(lower)) {
                seen.add(lower);
                participants.push(lower);
            }
        }
    }
    return participants;
}

export function toLiveEventPayload(doc) {
    const args = doc.args ?? {};
    const base = {
        type: doc.eventName,
        txHash: doc.txHash,
        blockNumber: doc.blockNumber,
    };

    switch (doc.eventName) {
        case 'CreditsAwarded':
        case 'DebtRecorded':
            return { ...base, entity: args.entity, amount: args.amount, reason: args.reason };
        case 'DebtCleared':
        case 'CreditsRetired':
            return { ...base, entity: args.entity, amount: args.amount };
        case 'BalanceUpdated':
            return {
                ...base,
                seller: args.seller,
                buyer: args.buyer,
                amount: args.amount,
                sellerBalance: args.sellerCreditBalance,
                buyerBalance: args.buyerCreditBalance,
            };
        case 'ListingCreated':
            return {
                ...base,
                id: args.id,
                seller: args.seller,
                amount: args.amount,
                pricePerCredit: args.pricePerCredit,
            };
        case 'ListingCancelled':
            return { ...base, id: args.id, seller: args.seller };
        case 'TradeExecuted':
            return {
                ...base,
                id: args.id,
                seller: args.seller,
                buyer: args.buyer,
                amount: args.amount,
                totalPrice: args.totalPrice,
            };
        default:
            return { ...base, ...args };
    }
}

export function parseRawLog(rawLog, { chainId, tokenAddress, marketplaceAddress, blockTimestamp = null }) {
    if (!rawLog || !rawLog.address) return null;
    const logAddr = rawLog.address.toLowerCase();
    const tokenLower = tokenAddress?.toLowerCase();
    const marketLower = marketplaceAddress?.toLowerCase();

    let iface = null;
    if (tokenLower && logAddr === tokenLower) iface = tokenInterface;
    else if (marketLower && logAddr === marketLower) iface = marketplaceInterface;
    else return null;

    let parsed = null;
    try {
        parsed = iface.parseLog({ topics: rawLog.topics, data: rawLog.data });
    } catch {
        return null;
    }
    if (!parsed) return null;

    const txHash = String(rawLog.transactionHash ?? rawLog.hash ?? '').toLowerCase();
    const logIndex = Number(rawLog.index ?? rawLog.logIndex ?? 0);
    const blockNumber = Number(rawLog.blockNumber);
    const args = serializeParsedArgs(parsed.name, parsed.args);

    return {
        chainId: Number(chainId),
        contractAddress: logAddr,
        eventName: parsed.name,
        txHash,
        logIndex,
        blockNumber,
        blockTimestamp,
        args,
        participants: extractParticipants(args),
    };
}

async function withRetry(fn, times = 3) {
    let lastErr;
    for (let i = 0; i < times; i++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err;
            if (i < times - 1) {
                await new Promise((r) => setTimeout(r, 200 * (i + 1)));
            }
        }
    }
    throw lastErr;
}

function getUpsertedIndices(bulkResult) {
    const indices = new Set();
    const upsertedIds = bulkResult?.upsertedIds;
    if (!upsertedIds) return indices;

    if (upsertedIds instanceof Map) {
        for (const idx of upsertedIds.keys()) indices.add(Number(idx));
    } else if (Array.isArray(upsertedIds)) {
        for (const entry of upsertedIds) {
            if (entry && typeof entry === 'object' && 'index' in entry) {
                indices.add(Number(entry.index));
            }
        }
    } else if (typeof upsertedIds === 'object') {
        for (const key of Object.keys(upsertedIds)) {
            indices.add(Number(key));
        }
    }
    return indices;
}

export async function persistEventsIdempotently(
    docs,
    { ChainEventModel = ChainEvent, onEvent } = {}
) {
    if (!Array.isArray(docs) || docs.length === 0) {
        return { total: 0, inserted: 0 };
    }

    const sorted = [...docs].sort((a, b) =>
        a.blockNumber !== b.blockNumber
            ? a.blockNumber - b.blockNumber
            : a.logIndex - b.logIndex
    );

    const ops = sorted.map((doc) => ({
        updateOne: {
            filter: { chainId: doc.chainId, txHash: doc.txHash, logIndex: doc.logIndex },
            update: { $setOnInsert: doc },
            upsert: true,
        },
    }));

    const result = await ChainEventModel.bulkWrite(ops, { ordered: false });
    const insertedIndices = getUpsertedIndices(result);

    for (let i = 0; i < sorted.length; i++) {
        if (!insertedIndices.has(i)) continue;
        const doc = sorted[i];
        if (LIVE_WS_EVENT_NAMES.has(doc.eventName) && typeof onEvent === 'function') {
            onEvent(toLiveEventPayload(doc));
        }
    }

    const insertedCount = insertedIndices.size > 0
        ? insertedIndices.size
        : Number(result?.upsertedCount ?? 0);

    return { total: sorted.length, inserted: insertedCount };
}

/** Deletes stored events that the chain no longer has in these blocks. */
async function removeReplacedEvents(freshDocs, { chainId, addresses, from, to, ChainEventModel, log }) {
    const describe = (doc) => `${doc.txHash}:${doc.logIndex}:${doc.blockNumber}:${JSON.stringify(doc.args)}`;
    const fresh = new Set(freshDocs.map(describe));
    const stored = await ChainEventModel.find({
        chainId,
        contractAddress: { $in: addresses },
        blockNumber: { $gte: from, $lte: to },
    }).lean();

    const replaced = stored.filter((doc) => !fresh.has(describe(doc)));
    if (!replaced.length) return;
    log.warn({ chainId, from, to, count: replaced.length }, '[ChainSync] Removing events from replaced blocks');
    await ChainEventModel.deleteMany({
        chainId,
        $or: replaced.map(({ txHash, logIndex }) => ({ txHash, logIndex })),
    });
}

export async function syncMissedLogs({
    provider,
    tokenAddress,
    marketplaceAddress,
    onEvent,
    ChainEventModel = ChainEvent,
    SyncStateModel = SyncState,
    chunkSize = DEFAULT_CHUNK_SIZE,
    startBlock: firstBlock = 0,
    fromBlockOverride,
    chainIdOverride,
    confirmations,
    log = logger,
} = {}) {
    if (!provider || !tokenAddress) {
        return { synced: 0, inserted: 0, skipped: true };
    }

    // Skip when using default Mongoose models without an active DB connection
    if (
        (ChainEventModel === ChainEvent || SyncStateModel === SyncState) &&
        mongoose.connection.readyState !== 1
    ) {
        return { synced: 0, inserted: 0, skipped: true };
    }

    const latestBlock = Number(await provider.getBlockNumber());
    const chainId = chainIdOverride != null
        ? Number(chainIdOverride)
        : Number((await provider.getNetwork()).chainId);
    const key = `${chainId}:${tokenAddress.toLowerCase()}`;

    const isLocal = LOCAL_CHAIN_IDS.has(chainId);
    const confirmedBlock = latestBlock - (confirmations ?? (isLocal ? 0 : PUBLIC_CONFIRMATIONS));

    const syncDoc = await SyncStateModel.findOne({ key });
    let lastSyncedBlock = syncDoc ? Number(syncDoc.lastSyncedBlock) : -1;
    let lastSyncedHash = syncDoc?.lastSyncedHash ?? null;

    let startBlock;
    if (fromBlockOverride != null) {
        startBlock = Math.max(0, Number(fromBlockOverride));
    } else {
        if (latestBlock < lastSyncedBlock && !isLocal) {
            // Public providers use several servers, and one of them can be a little behind.
            log.warn({ chainId, lastSyncedBlock, latestBlock }, '[ChainSync] The provider is behind; will retry');
            return { synced: 0, inserted: 0, skipped: true };
        }
        // Comparing the hash also notices a restarted local chain that is already longer again.
        const savedBlock = latestBlock >= lastSyncedBlock && lastSyncedHash
            ? await withRetry(() => provider.getBlock(lastSyncedBlock))
            : null;
        const hashChanged = Boolean(savedBlock?.hash && savedBlock.hash !== lastSyncedHash);
        if (latestBlock < lastSyncedBlock || hashChanged) {
            log.warn({ chainId, lastSyncedBlock, latestBlock }, '[ChainSync] This is a different chain history; reading it again');
            if (isLocal) await ChainEventModel.deleteMany({ chainId });
            lastSyncedBlock = -1;
            lastSyncedHash = null;
        }
        startBlock = Math.max(lastSyncedBlock + 1, Number(firstBlock) || 0);
    }

    if (startBlock > latestBlock) {
        return {
            synced: 0,
            inserted: 0,
            fromBlock: startBlock,
            toBlock: latestBlock,
            lastSyncedBlock,
        };
    }

    const addresses = [tokenAddress, marketplaceAddress].filter(Boolean).map((address) => address.toLowerCase());

    const blockTimestampCache = new Map();
    let totalSynced = 0;
    let totalInserted = 0;

    for (let from = startBlock; from <= latestBlock; from += chunkSize) {
        const to = Math.min(from + chunkSize - 1, latestBlock);
        const rawLogs = await withRetry(() =>
            provider.getLogs({ address: addresses, fromBlock: from, toBlock: to })
        );

        const uniqueBlocks = [...new Set(rawLogs.map((l) => Number(l.blockNumber)))];
        await Promise.all(
            uniqueBlocks.map(async (bn) => {
                if (blockTimestampCache.has(bn)) return;
                try {
                    const block = await provider.getBlock(bn);
                    blockTimestampCache.set(bn, block?.timestamp != null ? Number(block.timestamp) * 1000 : null);
                } catch {
                    blockTimestampCache.set(bn, null);
                }
            })
        );

        const docs = [];
        for (const rawLog of rawLogs) {
            const parsed = parseRawLog(rawLog, {
                chainId,
                tokenAddress,
                marketplaceAddress,
                blockTimestamp: blockTimestampCache.get(Number(rawLog.blockNumber)) ?? null,
            });
            if (parsed) docs.push(parsed);
        }

        await removeReplacedEvents(docs, { chainId, addresses, from, to, ChainEventModel, log });
        const { total, inserted } = await persistEventsIdempotently(docs, {
            ChainEventModel,
            onEvent,
        });
        totalSynced += total;
        totalInserted += inserted;

        const nextPosition = Math.max(lastSyncedBlock, Math.min(to, confirmedBlock));
        if (nextPosition !== lastSyncedBlock) {
            lastSyncedBlock = nextPosition;
            lastSyncedHash = (await withRetry(() => provider.getBlock(nextPosition)))?.hash ?? null;
            await SyncStateModel.findOneAndUpdate(
                { key },
                { $set: { key, chainId, lastSyncedBlock, lastSyncedHash } },
                { upsert: true, returnDocument: 'after' }
            );
        }
    }

    return {
        synced: totalSynced,
        inserted: totalInserted,
        fromBlock: startBlock,
        toBlock: latestBlock,
        lastSyncedBlock,
    };
}

function defaultCreateProvider(rpcUrl) {
    if (/^https?:\/\//i.test(rpcUrl)) {
        return new ethers.JsonRpcProvider(rpcUrl);
    }
    return new ethers.WebSocketProvider(rpcUrl);
}

export function createChainIndexer({
    rpcUrl,
    tokenAddress,
    marketplaceAddress,
    onEvent,
    ChainEventModel = ChainEvent,
    SyncStateModel = SyncState,
    createProviderFn = defaultCreateProvider,
    syncIntervalMs = DEFAULT_SYNC_INTERVAL_MS,
    baseReconnectMs = DEFAULT_BASE_RECONNECT_MS,
    maxReconnectMs = DEFAULT_MAX_RECONNECT_MS,
    chunkSize = DEFAULT_CHUNK_SIZE,
    startBlock = 0,
    log = logger,
} = {}) {
    if (!rpcUrl) {
        throw new Error('RPC_URL environment variable is required');
    }
    if (!tokenAddress || !marketplaceAddress) {
        throw new Error('Contract addresses are required to start listeners');
    }

    let provider = null;
    let tokenContract = null;
    let marketplaceContract = null;
    let stopped = false;
    let reconnectAttempt = 0;
    let reconnectTimer = null;
    let syncTimer = null;
    let syncPromise = null;
    let resyncRequested = false;

    async function runSync() {
        if (stopped || !provider) return null;
        if (syncPromise) {
            resyncRequested = true;
            return syncPromise;
        }

        syncPromise = (async () => {
            try {
                const res = await syncMissedLogs({
                    provider,
                    tokenAddress,
                    marketplaceAddress,
                    onEvent,
                    ChainEventModel,
                    SyncStateModel,
                    chunkSize,
                    startBlock,
                    log,
                });
                reconnectAttempt = 0;
                return res;
            } catch (err) {
                log.warn({ err: err?.message }, '[ChainSync] Incremental sync failed');
                return null;
            } finally {
                syncPromise = null;
                if (resyncRequested && !stopped) {
                    resyncRequested = false;
                    await runSync();
                }
            }
        })();

        return syncPromise;
    }

    function clearTimers() {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (syncTimer) {
            clearInterval(syncTimer);
            syncTimer = null;
        }
    }

    async function teardownProvider() {
        if (tokenContract) {
            tokenContract.removeAllListeners?.();
            tokenContract = null;
        }
        if (marketplaceContract) {
            marketplaceContract.removeAllListeners?.();
            marketplaceContract = null;
        }
        if (provider) {
            const p = provider;
            provider = null;
            try {
                await p.destroy?.();
            } catch {
                // ignore teardown errors
            }
        }
    }

    function scheduleReconnect(reason) {
        if (stopped || reconnectTimer) return;
        const delay = Math.min(baseReconnectMs * (2 ** reconnectAttempt), maxReconnectMs);
        reconnectAttempt += 1;
        log.warn({ delay, attempt: reconnectAttempt, reason }, '[ChainSync] Scheduling WebSocket reconnect');

        reconnectTimer = setTimeout(async () => {
            reconnectTimer = null;
            if (stopped) return;
            await teardownProvider();
            connect();
        }, delay);
        if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
    }

    async function handleRealtimeLog(eventName, args, eventObj) {
        try {
            const logEntry = eventObj?.log ?? eventObj;
            if (!logEntry || !provider) return;

            const network = await provider.getNetwork();
            const chainId = Number(network.chainId);
            const blockNumber = Number(logEntry.blockNumber);
            let blockTimestamp = null;
            try {
                const block = await provider.getBlock(blockNumber);
                blockTimestamp = block?.timestamp != null ? Number(block.timestamp) * 1000 : null;
            } catch {
                blockTimestamp = null;
            }

            const serialized = serializeParsedArgs(eventName, args);
            const doc = {
                chainId,
                contractAddress: (logEntry.address ?? tokenAddress).toLowerCase(),
                eventName,
                txHash: String(logEntry.transactionHash ?? '').toLowerCase(),
                logIndex: Number(logEntry.index ?? logEntry.logIndex ?? 0),
                blockNumber,
                blockTimestamp,
                args: serialized,
                participants: extractParticipants(serialized),
            };

            if (
                ChainEventModel === ChainEvent &&
                mongoose.connection.readyState !== 1
            ) {
                if (LIVE_WS_EVENT_NAMES.has(eventName) && typeof onEvent === 'function') {
                    onEvent(toLiveEventPayload(doc));
                }
                return;
            }

            await persistEventsIdempotently([doc], { ChainEventModel, onEvent });
        } catch (err) {
            log.warn({ err: err?.message, eventName }, '[ChainSync] Real-time event handling error');
        }
    }

    function attachListenersToProvider(activeProvider) {
        activeProvider.on?.('error', (error) => {
            log.error({ err: error?.message }, '[ChainSync] Provider error');
            scheduleReconnect('provider-error');
        });

        const attachRawWsHandlers = () => {
            const rawWs = activeProvider._websocket ?? activeProvider.websocket;
            if (!rawWs || typeof rawWs.on !== 'function') return;
            if (rawWs.listenerCount?.('error') === 0) {
                rawWs.on('error', (err) => {
                    log.error({ err: err?.message }, '[ChainSync] WebSocket error (kept alive)');
                    scheduleReconnect('ws-error');
                });
            }
            if (rawWs.listenerCount?.('close') === 0) {
                rawWs.on('close', () => {
                    scheduleReconnect('ws-close');
                });
            }
        };

        attachRawWsHandlers();
        try {
            (activeProvider._websocket ?? activeProvider.websocket)?.once?.('open', () => {
                attachRawWsHandlers();
                runSync();
            });
        } catch {
            // ignore
        }

        tokenContract = new ethers.Contract(tokenAddress, CARBON_CREDIT_TOKEN_EVENTS_ABI, activeProvider);
        marketplaceContract = new ethers.Contract(marketplaceAddress, CARBON_MARKETPLACE_EVENTS_ABI, activeProvider);

        const subscribeEvent = (contract, eventName, handler) => {
            try {
                const subPromise = contract.on(eventName, handler);
                if (subPromise && typeof subPromise.catch === 'function') {
                    subPromise.catch(() => {});
                }
            } catch {
                // Fallback to periodic & reconnect sync if provider does not support subscriptions
            }
        };

        subscribeEvent(tokenContract, 'CreditsAwarded', (entity, amount, reason, event) =>
            handleRealtimeLog('CreditsAwarded', { entity, amount, reason }, event)
        );
        subscribeEvent(tokenContract, 'DebtRecorded', (entity, amount, reason, event) =>
            handleRealtimeLog('DebtRecorded', { entity, amount, reason }, event)
        );
        subscribeEvent(tokenContract, 'DebtCleared', (entity, amount, event) =>
            handleRealtimeLog('DebtCleared', { entity, amount }, event)
        );
        subscribeEvent(tokenContract, 'CreditsRetired', (entity, amount, event) =>
            handleRealtimeLog('CreditsRetired', { entity, amount }, event)
        );
        subscribeEvent(tokenContract, 'BalanceUpdated', (seller, buyer, amount, sellerCreditBalance, buyerCreditBalance, event) =>
            handleRealtimeLog('BalanceUpdated', { seller, buyer, amount, sellerCreditBalance, buyerCreditBalance }, event)
        );

        subscribeEvent(marketplaceContract, 'ListingCreated', (id, seller, amount, pricePerCredit, event) =>
            handleRealtimeLog('ListingCreated', { id, seller, amount, pricePerCredit }, event)
        );
        subscribeEvent(marketplaceContract, 'ListingCancelled', (id, seller, event) =>
            handleRealtimeLog('ListingCancelled', { id, seller }, event)
        );
        subscribeEvent(marketplaceContract, 'TradeExecuted', (id, seller, buyer, amount, totalPrice, event) =>
            handleRealtimeLog('TradeExecuted', { id, seller, buyer, amount, totalPrice }, event)
        );
    }

    function connect() {
        if (stopped) return;
        provider = createProviderFn(rpcUrl);
        attachListenersToProvider(provider);
        runSync();
    }

    function start() {
        stopped = false;
        connect();
        if (syncIntervalMs > 0) {
            syncTimer = setInterval(() => {
                runSync();
            }, syncIntervalMs);
            if (typeof syncTimer.unref === 'function') syncTimer.unref();
        }
        return { runSync };
    }

    async function stop() {
        stopped = true;
        clearTimers();
        if (syncPromise) {
            try {
                await syncPromise;
            } catch {
                // ignore
            }
        }
        await teardownProvider();
    }

    return {
        start,
        stop,
        runSync,
        getState: () => ({ stopped, reconnectAttempt, hasProvider: Boolean(provider) }),
    };
}
