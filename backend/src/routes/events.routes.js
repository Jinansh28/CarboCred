/**
 * backend/src/routes/events.routes.js
 *
 * Public read-only endpoints backed by the MongoDB ChainEvent index:
 *   GET /api/events/firms
 *   GET /api/events/global-stats
 *   GET /api/events/history/:address
 */

import express from 'express';
import { ethers } from 'ethers';
import ChainEvent from '../models/ChainEvent.js';
import EntityProfile from '../models/EntityProfile.js';
import { hashAccountId } from '../utils/hashAccountId.js';
import logger from '../utils/logger.js';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const CREDIT_TOKEN_ID = 0n;
const DEBT_TOKEN_ID = 1n;
const DEFAULT_CACHE_MS = 5_000;
const MAX_CACHED_CHAINS = 10; // chainId comes from the URL, so the number of keys needs a limit

const SEMANTIC_TOKEN_EVENTS = new Set([
    'CreditsAwarded',
    'DebtRecorded',
    'DebtCleared',
    'CreditsRetired',
    'BalanceUpdated',
]);

function toBigIntSafe(val) {
    if (val === undefined || val === null || val === '') return 0n;
    try {
        return BigInt(val);
    } catch {
        return 0n;
    }
}

export function aggregateFirmsAndStats(events = []) {
    const firmMap = new Map();
    const txGroups = new Map();

    const ensureFirm = (addr, blockNumber = 0) => {
        if (!addr || typeof addr !== 'string') return null;
        const lower = addr.toLowerCase();
        if (lower === ZERO_ADDRESS) return null;
        if (!firmMap.has(lower)) {
            firmMap.set(lower, {
                address: lower,
                credits: 0n,
                debt: 0n,
                lastBlock: Number(blockNumber) || 0,
            });
        }
        const entry = firmMap.get(lower);
        const bn = Number(blockNumber) || 0;
        if (bn > entry.lastBlock) entry.lastBlock = bn;
        return entry;
    };

    for (const ev of events) {
        const key = `${ev.chainId ?? 0}:${ev.txHash}`;
        if (!txGroups.has(key)) txGroups.set(key, []);
        txGroups.get(key).push(ev);
    }

    let totalCreditsIssued = 0n;
    let totalDebtIssued = 0n;
    let totalEvents = 0;

    for (const group of txGroups.values()) {
        const hasTransferLogs = group.some(
            (e) => e.eventName === 'TransferSingle' || e.eventName === 'TransferBatch'
        );
        const hasSemanticTokenEvent = group.some((e) => SEMANTIC_TOKEN_EVENTS.has(e.eventName));

        if (hasTransferLogs) {
            for (const ev of group) {
                if (ev.eventName !== 'TransferSingle' && ev.eventName !== 'TransferBatch') continue;
                const args = ev.args ?? {};
                const ids = ev.eventName === 'TransferBatch' ? (args.ids ?? []) : [args.id];
                const values = ev.eventName === 'TransferBatch' ? (args.values ?? []) : [args.value];
                const fromFirm = ensureFirm(args.from, ev.blockNumber);
                const toFirm = ensureFirm(args.to, ev.blockNumber);

                ids.forEach((rawId, idx) => {
                    const id = toBigIntSafe(rawId);
                    const amount = toBigIntSafe(values[idx]);
                    if (amount <= 0n) return;
                    if (id === CREDIT_TOKEN_ID) {
                        if (fromFirm) fromFirm.credits -= amount;
                        if (toFirm) toFirm.credits += amount;
                    } else if (id === DEBT_TOKEN_ID) {
                        if (fromFirm) fromFirm.debt -= amount;
                        if (toFirm) toFirm.debt += amount;
                    }
                });
            }
        }

        for (const ev of group) {
            const args = ev.args ?? {};
            const amount = toBigIntSafe(args.amount);

            switch (ev.eventName) {
                case 'CreditsAwarded': {
                    totalCreditsIssued += amount;
                    totalEvents += 1;
                    const f = ensureFirm(args.entity, ev.blockNumber);
                    if (!hasTransferLogs && f) f.credits += amount;
                    break;
                }
                case 'DebtRecorded': {
                    totalDebtIssued += amount;
                    totalEvents += 1;
                    const f = ensureFirm(args.entity, ev.blockNumber);
                    if (!hasTransferLogs && f) f.debt += amount;
                    break;
                }
                case 'DebtCleared': {
                    totalEvents += 1;
                    const f = ensureFirm(args.entity, ev.blockNumber);
                    if (!hasTransferLogs && f) f.debt -= amount;
                    break;
                }
                case 'CreditsRetired': {
                    totalEvents += 1;
                    const f = ensureFirm(args.entity, ev.blockNumber);
                    if (!hasTransferLogs && f) f.credits -= amount;
                    break;
                }
                case 'BalanceUpdated': {
                    totalEvents += 1;
                    const seller = ensureFirm(args.seller, ev.blockNumber);
                    const buyer = ensureFirm(args.buyer, ev.blockNumber);
                    if (!hasTransferLogs) {
                        if (seller) seller.credits -= amount;
                        if (buyer) buyer.credits += amount;
                    }
                    break;
                }
                case 'TransferSingle':
                case 'TransferBatch': {
                    if (!hasSemanticTokenEvent) {
                        totalEvents += 1;
                    }
                    break;
                }
                default:
                    break;
            }
        }
    }

    const firms = [];
    const negativeBalances = [];
    let activeCredits = 0n;
    let activeDebt = 0n;
    let netPositive = 0;
    let netNegative = 0;

    for (const firm of firmMap.values()) {
        const credits = firm.credits < 0n ? 0n : firm.credits;
        const debt = firm.debt < 0n ? 0n : firm.debt;
        const net = credits - debt;
        if (firm.credits < 0n || firm.debt < 0n) negativeBalances.push(firm.address);

        activeCredits += credits;
        activeDebt += debt;
        if (net > 0n) netPositive += 1;
        else if (net < 0n) netNegative += 1;

        firms.push({
            address: firm.address,
            credits: credits.toString(),
            debt: debt.toString(),
            net: net.toString(),
            lastBlock: firm.lastBlock,
        });
    }

    firms.sort((a, b) => {
        const netDiff = BigInt(b.net) - BigInt(a.net);
        if (netDiff !== 0n) return netDiff > 0n ? 1 : -1;
        return b.lastBlock - a.lastBlock;
    });

    return {
        firms,
        negativeBalances,
        stats: {
            totalCreditsIssued: totalCreditsIssued.toString(),
            totalDebtIssued: totalDebtIssued.toString(),
            activeCredits: activeCredits.toString(),
            activeDebt: activeDebt.toString(),
            totalEvents,
            firmCount: firms.length,
            netPositive,
            netNegative,
        },
    };
}

function directTransferRow(ev, userLower, marketplaceLower) {
    const args = ev.args ?? {};
    const sender = args.from?.toLowerCase();
    const recipient = args.to?.toLowerCase();
    if (!sender || !recipient || sender === ZERO_ADDRESS || recipient === ZERO_ADDRESS) return null;
    if (marketplaceLower && args.operator?.toLowerCase() === marketplaceLower) return null;
    if (sender !== userLower && recipient !== userLower) return null;

    let amount = 0n;
    if (ev.eventName === 'TransferBatch') {
        const ids = args.ids ?? [];
        const values = args.values ?? [];
        if (ids.length !== values.length) return null;
        ids.forEach((tokenId, idx) => {
            if (toBigIntSafe(tokenId) === CREDIT_TOKEN_ID) amount += toBigIntSafe(values[idx]);
        });
    } else if (args.id != null && toBigIntSafe(args.id) === CREDIT_TOKEN_ID && args.value != null) {
        amount = toBigIntSafe(args.value);
    }

    if (amount <= 0n) return null;
    const direction = sender === recipient ? 'SELF' : recipient === userLower ? 'IN' : 'OUT';
    return { type: 'TRANSFER', direction, amount, counterparty: recipient === userLower ? args.from : args.to };
}

function buildHistoryRow(ev, details) {
    return {
        id: `${ev.txHash}-${ev.logIndex}`,
        txHash: ev.txHash,
        blockNumber: Number(ev.blockNumber),
        eventName: ev.eventName,
        timestamp: ev.blockTimestamp ?? null,
        counterparty: null,
        ...details,
    };
}

function normalizeUserHistoryGroup(group, userLower, marketplaceLower) {
    const rows = [];
    const transfers = [];
    const retirements = [];
    const clearances = [];

    const hasBalanceUpdate = group.some(
        (ev) =>
            ev.eventName === 'BalanceUpdated' &&
            [ev.args?.buyer, ev.args?.seller].some((addr) => addr?.toLowerCase() === userLower)
    );

    for (const ev of group) {
        const args = ev.args ?? {};
        if (ev.eventName === 'TransferSingle' || ev.eventName === 'TransferBatch') {
            const transfer = directTransferRow(ev, userLower, marketplaceLower);
            if (transfer) transfers.push(buildHistoryRow(ev, transfer));
            continue;
        }

        const amount = toBigIntSafe(args.amount);
        if (amount <= 0n) continue;

        if (ev.eventName === 'BalanceUpdated' || ev.eventName === 'TradeExecuted') {
            if (ev.eventName === 'TradeExecuted' && hasBalanceUpdate) continue;
            if (args.buyer?.toLowerCase() === userLower) {
                rows.push(buildHistoryRow(ev, { type: 'BUY', amount, counterparty: args.seller }));
            } else if (args.seller?.toLowerCase() === userLower) {
                rows.push(buildHistoryRow(ev, { type: 'SELL', amount, counterparty: args.buyer }));
            }
        } else if (args.entity?.toLowerCase() === userLower) {
            switch (ev.eventName) {
                case 'CreditIssued':
                case 'CreditsAwarded':
                    rows.push(buildHistoryRow(ev, { type: 'MINT', amount }));
                    break;
                case 'DebtRecorded':
                    rows.push(buildHistoryRow(ev, { type: 'DEBT', amount, counterparty: 'Emissions' }));
                    break;
                case 'CreditsRetired':
                    retirements.push(ev);
                    break;
                case 'DebtCleared':
                    clearances.push(ev);
                    break;
                default:
                    break;
            }
        }
    }

    const offsets = retirements.length ? retirements : clearances;
    if (offsets.length) {
        const amount = offsets.reduce((sum, ev) => sum + toBigIntSafe(ev.args?.amount), 0n);
        const purchase = rows.find((row) => row.type === 'BUY');
        if (purchase) purchase.retiredAmount = amount;
        else rows.push(buildHistoryRow(offsets[0], { type: 'RETIRE', amount, counterparty: 'Offset' }));
    }

    return rows.length ? rows : transfers;
}

export function buildUserHistoryPayload(events = [], address, { marketplaceAddress, page = 1, limit = 50 } = {}) {
    const userLower = address.toLowerCase();
    const marketplaceLower = marketplaceAddress?.toLowerCase();

    const groups = new Map();
    for (const ev of events) {
        if (!ev.txHash) continue;
        const key = `${ev.chainId ?? 0}:${ev.txHash}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(ev);
    }

    const allRows = Array.from(groups.values()).flatMap((group) =>
        normalizeUserHistoryGroup(group, userLower, marketplaceLower)
    );

    allRows.sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber));

    const summary = {
        totalReceived: 0n,
        totalSent: 0n,
        totalMinted: 0n,
        totalRetired: 0n,
        totalDebt: 0n,
    };

    for (const tx of allRows) {
        switch (tx.type) {
            case 'MINT':
                summary.totalMinted += tx.amount;
                break;
            case 'DEBT':
                summary.totalDebt += tx.amount;
                break;
            case 'RETIRE':
                summary.totalRetired += tx.amount;
                break;
            case 'BUY':
                summary.totalReceived += tx.amount;
                summary.totalRetired += tx.retiredAmount ?? 0n;
                break;
            case 'SELL':
                summary.totalSent += tx.amount;
                break;
            case 'TRANSFER':
                if (tx.direction === 'IN' || tx.direction === 'SELF') summary.totalReceived += tx.amount;
                if (tx.direction === 'OUT' || tx.direction === 'SELF') summary.totalSent += tx.amount;
                break;
            default:
                break;
        }
    }

    const total = allRows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const pagedTransactions = allRows.slice(offset, offset + limit).map((tx) => ({
        ...tx,
        amount: tx.amount.toString(),
        ...(tx.retiredAmount != null ? { retiredAmount: tx.retiredAmount.toString() } : {}),
    }));

    const balanceLogs = events
        .filter((ev) => ev.eventName === 'TransferSingle' || ev.eventName === 'TransferBatch')
        .map((ev) => ({
            eventName: ev.eventName,
            transactionHash: ev.txHash,
            blockNumber: String(ev.blockNumber),
            logIndex: ev.logIndex,
            timestamp: ev.blockTimestamp ?? null,
            args: ev.args ?? {},
        }));

    return {
        address: userLower,
        transactions: pagedTransactions,
        balanceLogs,
        summary: {
            totalReceived: summary.totalReceived.toString(),
            totalSent: summary.totalSent.toString(),
            totalMinted: summary.totalMinted.toString(),
            totalRetired: summary.totalRetired.toString(),
            totalDebt: summary.totalDebt.toString(),
        },
        pagination: { page, limit, total, totalPages },
    };
}

function parsePagination(query) {
    const rawPage = Number.parseInt(query?.page, 10);
    const rawLimit = Number.parseInt(query?.limit, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50;
    return { page, limit };
}

function buildChainFilter(query) {
    if (query?.chainId != null && query.chainId !== '') {
        const parsed = Number.parseInt(query.chainId, 10);
        if (Number.isFinite(parsed)) return { chainId: parsed };
    }
    return {};
}

export function createEventsRouter({
    ChainEventModel = ChainEvent,
    EntityProfileModel = EntityProfile,
    marketplaceAddress = process.env.MARKETPLACE_ADDRESS,
    tokenAddress = process.env.CARBON_CREDIT_TOKEN_ADDRESS,
    cacheMs = DEFAULT_CACHE_MS,
    log = logger,
} = {}) {
    const router = express.Router();

    // Events of contracts from an earlier deployment stay in the database but must not be counted.
    const contracts = tokenAddress
        ? [tokenAddress, marketplaceAddress].filter(Boolean).map((address) => address.toLowerCase())
        : [];
    const buildFilter = (query) => ({
        ...buildChainFilter(query),
        ...(contracts.length ? { contractAddress: { $in: contracts } } : {}),
    });

    // Adding up all events is the expensive part, and it is the same for every visitor.
    const cache = new Map();
    function loadTotals(query) {
        const filter = buildFilter(query);
        const key = String(filter.chainId ?? 'all');
        const cached = cache.get(key);
        if (cached && Date.now() - cached.at < cacheMs) return cached.totals;

        const totals = (async () => {
            const events = await ChainEventModel.find(filter).sort({ blockNumber: 1, logIndex: 1 }).lean();
            const result = aggregateFirmsAndStats(events);
            if (result.negativeBalances.length) {
                log.warn({ addresses: result.negativeBalances }, '[Events] Negative balances: some events are missing');
            }
            return result;
        })();
        totals.catch(() => cache.delete(key));
        if (cache.size >= MAX_CACHED_CHAINS) cache.clear();
        cache.set(key, { at: Date.now(), totals });
        return totals;
    }

    // ── GET /api/events/firms ─────────────────────────────────────────────────
    router.get('/firms', async (req, res, next) => {
        try {
            const { page, limit } = parsePagination(req.query);
            const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
            const { firms } = await loadTotals(req.query);

            const accountIdToAddr = new Map();
            const accountIds = firms.map((f) => {
                const accountId = hashAccountId(f.address);
                accountIdToAddr.set(accountId, f.address);
                return accountId;
            });

            const profileMap = new Map();
            if (accountIds.length > 0) {
                const profiles = await EntityProfileModel.find({
                    accountId: { $in: accountIds },
                }).lean();
                for (const prof of profiles) {
                    const addr = accountIdToAddr.get(prof.accountId);
                    if (addr) profileMap.set(addr, prof.businessName);
                }
            }

            let enriched = firms.map((f) => ({
                ...f,
                businessName: profileMap.get(f.address) ?? null,
            }));

            if (search) {
                enriched = enriched.filter(
                    (f) =>
                        f.address.includes(search) ||
                        (f.businessName && f.businessName.toLowerCase().includes(search))
                );
            }

            const total = enriched.length;
            const totalPages = Math.max(1, Math.ceil(total / limit));
            const offset = (page - 1) * limit;
            const paged = enriched.slice(offset, offset + limit);

            res.json({
                success: true,
                firms: paged,
                pagination: { page, limit, total, totalPages },
            });
        } catch (err) {
            return next(err);
        }
    });

    // ── GET /api/events/global-stats ──────────────────────────────────────────
    router.get('/global-stats', async (req, res, next) => {
        try {
            const { stats } = await loadTotals(req.query);
            res.json({ success: true, stats });
        } catch (err) {
            return next(err);
        }
    });

    // ── GET /api/events/history/:address ──────────────────────────────────────
    router.get('/history/:address', async (req, res, next) => {
        try {
            const { address } = req.params;
            if (!address || !ethers.isAddress(address)) {
                return res.status(400).json({
                    success: false,
                    error: 'Invalid Ethereum address.',
                });
            }

            const { page, limit } = parsePagination(req.query);
            const filter = {
                ...buildFilter(req.query),
                participants: address.toLowerCase(),
            };

            const events = await ChainEventModel.find(filter)
                .sort({ blockNumber: -1, logIndex: -1 })
                .lean();

            const payload = buildUserHistoryPayload(events, address, {
                marketplaceAddress,
                page,
                limit,
            });

            res.json({
                success: true,
                ...payload,
            });
        } catch (err) {
            return next(err);
        }
    });

    return router;
}

export default createEventsRouter();
