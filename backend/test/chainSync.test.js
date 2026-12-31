import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import request from "supertest";
import { ethers } from "ethers";
import ChainEvent from "../src/models/ChainEvent.js";
import SyncState from "../src/models/SyncState.js";
import {
    CARBON_CREDIT_TOKEN_EVENTS_ABI,
    CARBON_MARKETPLACE_EVENTS_ABI,
    createChainIndexer,
    syncMissedLogs,
} from "../src/services/chainSync.js";
import { createEventsRouter } from "../src/routes/events.routes.js";
import { hashAccountId } from "../src/utils/hashAccountId.js";

const TOKEN_ADDR = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const MARKET_ADDR = "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const SELLER = "0x1111111111111111111111111111111111111111";
const BUYER = "0x2222222222222222222222222222222222222222";
const ZERO = "0x0000000000000000000000000000000000000000";

const tokenIface = new ethers.Interface(CARBON_CREDIT_TOKEN_EVENTS_ABI);
const marketIface = new ethers.Interface(CARBON_MARKETPLACE_EVENTS_ABI);

function makeRawLog({ address, iface, eventName, values, blockNumber, txHash, logIndex }) {
    const encoded = iface.encodeEventLog(iface.getEvent(eventName), values);
    return {
        address,
        topics: encoded.topics,
        data: encoded.data,
        blockNumber,
        transactionHash: txHash,
        index: logIndex,
    };
}

function createInMemoryEventStore() {
    const docs = new Map();
    const syncStates = new Map();

    const ChainEventModel = {
        docs,
        async bulkWrite(ops = []) {
            const upsertedIds = {};
            let upsertedCount = 0;

            ops.forEach((op, idx) => {
                const { filter, update } = op.updateOne;
                const key = `${filter.chainId}:${filter.txHash}:${filter.logIndex}`;
                if (!docs.has(key)) {
                    docs.set(key, { ...update.$setOnInsert });
                    upsertedIds[idx] = key;
                    upsertedCount += 1;
                }
            });

            return { upsertedCount, upsertedIds };
        },
        async deleteMany({ chainId, $or }) {
            for (const [key, doc] of docs) {
                const matches = !$or || $or.some((s) => s.txHash === doc.txHash && s.logIndex === doc.logIndex);
                if (doc.chainId === chainId && matches) docs.delete(key);
            }
        },
        find(filter = {}) {
            let items = [...docs.values()].filter((doc) => {
                if (filter.chainId != null && doc.chainId !== filter.chainId) return false;
                if (filter.participants && !doc.participants.includes(filter.participants)) return false;
                if (filter.contractAddress && !filter.contractAddress.$in.includes(doc.contractAddress)) return false;
                const range = filter.blockNumber;
                return !range || (doc.blockNumber >= range.$gte && doc.blockNumber <= range.$lte);
            });

            const chain = {
                sort(spec = {}) {
                    items.sort((a, b) => {
                        const dir = spec.blockNumber === -1 ? -1 : 1;
                        if (a.blockNumber !== b.blockNumber) {
                            return (a.blockNumber - b.blockNumber) * dir;
                        }
                        const idxDir = spec.logIndex === -1 ? -1 : 1;
                        return (a.logIndex - b.logIndex) * idxDir;
                    });
                    return chain;
                },
                async lean() {
                    return items.map((d) => ({ ...d }));
                },
            };
            return chain;
        },
    };

    const SyncStateModel = {
        syncStates,
        async findOne({ key }) {
            const found = syncStates.get(key);
            return found ? { ...found } : null;
        },
        async findOneAndUpdate({ key }, update = {}) {
            const next = { key, ...(update.$set ?? {}) };
            syncStates.set(key, next);
            return { ...next };
        },
    };

    return { ChainEventModel, SyncStateModel };
}

describe("M5.10 replaced blocks, restarted chains and old contracts", () => {
    const silent = { warn() {}, info() {}, error() {} };
    const tx = (digit) => "0x" + digit.repeat(64);

    /** A chain whose history a test can rewrite. blocks: { [number]: { hash, awards: [[tx, amount]] } } */
    function createChain(chainId, latest, blocks = {}, address = TOKEN_ADDR) {
        const chain = { latest, blocks, ranges: [] };
        chain.provider = {
            getNetwork: async () => ({ chainId: BigInt(chainId) }),
            getBlockNumber: async () => chain.latest,
            getBlock: async (n) => ({ timestamp: 1_700_000_000 + n, hash: chain.blocks[n]?.hash ?? `hash-${n}` }),
            getLogs: async ({ fromBlock, toBlock }) => {
                chain.ranges.push([fromBlock, toBlock]);
                return Object.entries(chain.blocks)
                    .filter(([n]) => n >= fromBlock && n <= toBlock)
                    .flatMap(([n, { awards = [] }]) => awards.map(([txHash, amount], logIndex) => makeRawLog({
                        address, iface: tokenIface, eventName: "CreditsAwarded",
                        values: [SELLER, amount, "report"], blockNumber: Number(n), txHash, logIndex,
                    })));
            },
        };
        return chain;
    }
    const sync = (chain, models, options) => syncMissedLogs({
        provider: chain.provider, tokenAddress: TOKEN_ADDR, marketplaceAddress: MARKET_ADDR, log: silent, ...models, ...options,
    });
    const stored = (models) => [...models.ChainEventModel.docs.values()].map((d) => [d.blockNumber, d.args.amount]);

    it("replaces events when a public network rewrites recent blocks", async () => {
        const models = createInMemoryEventStore();
        const chain = createChain(11155111, 100, { 80: { awards: [[tx("1"), 5n]] }, 95: { awards: [[tx("2"), 10n]] }, 96: { awards: [[tx("3"), 20n]] } });
        await sync(chain, models);
        assert.deepEqual(stored(models), [[80, "5"], [95, "10"], [96, "20"]]);

        // One transaction disappears, the other lands in a later block.
        chain.latest = 101;
        chain.blocks = { 80: { awards: [[tx("1"), 5n]] }, 95: { hash: "new" }, 97: { awards: [[tx("3"), 20n]] } };
        await sync(chain, models);
        assert.deepEqual(stored(models), [[80, "5"], [97, "20"]]);
    });

    it("stays 12 blocks behind on a public network and reads the rest again without repeating events", async () => {
        const models = createInMemoryEventStore();
        const chain = createChain(11155111, 100, { 95: { awards: [[tx("1"), 10n]] } });
        const broadcasts = [];
        const options = { onEvent: (event) => broadcasts.push(event) };
        await sync(chain, models, options);
        await sync(chain, models, options);
        assert.equal([...models.SyncStateModel.syncStates.values()][0].lastSyncedBlock, 88);
        assert.deepEqual(chain.ranges, [[0, 100], [89, 100]]);
        assert.equal(broadcasts.length, 1);
    });

    it("starts at START_BLOCK", async () => {
        const chain = createChain(11155111, 5_000_100);
        await sync(chain, createInMemoryEventStore(), { startBlock: 5_000_000 });
        assert.deepEqual(chain.ranges, [[5_000_000, 5_000_100]]);
    });

    it("does not throw data away because a public provider is briefly behind", async () => {
        const models = createInMemoryEventStore();
        const chain = createChain(11155111, 100, { 50: { awards: [[tx("1"), 10n]] } });
        await sync(chain, models);
        chain.latest = 60;
        assert.equal((await sync(chain, models)).skipped, true);
        assert.equal(models.ChainEventModel.docs.size, 1);
    });

    for (const [name, latest] of [["shorter", 2], ["already longer", 9]]) {
        it(`forgets the old events when a local chain restarts and is ${name}`, async () => {
            const models = createInMemoryEventStore();
            await sync(createChain(31337, 5, { 3: { awards: [[tx("1"), 10n]] }, 5: { hash: "old-5" } }), models);
            await sync(createChain(31337, latest, { 1: { awards: [[tx("2"), 7n]] } }), models);
            assert.deepEqual(stored(models), [[1, "7"]]);
        });
    }

    it("leaves events of an earlier deployment out of the totals, and caches them briefly", async () => {
        const models = createInMemoryEventStore();
        const OLD_TOKEN = "0x9999999999999999999999999999999999999999";
        await sync(createChain(11155111, 9, { 1: { awards: [[tx("1"), 1000n]] } }, OLD_TOKEN), models, { tokenAddress: OLD_TOKEN });
        await sync(createChain(11155111, 9, { 2: { awards: [[tx("2"), 7n]] } }), models);
        assert.equal(models.ChainEventModel.docs.size, 2);

        let queries = 0;
        const { find } = models.ChainEventModel;
        models.ChainEventModel.find = (filter) => { queries += 1; return find(filter); };
        const app = express();
        app.use(createEventsRouter({ ChainEventModel: models.ChainEventModel, tokenAddress: TOKEN_ADDR, marketplaceAddress: MARKET_ADDR, log: silent }));
        for (let i = 0; i < 3; i++) {
            assert.equal((await request(app).get("/global-stats")).body.stats.totalCreditsIssued, "7");
        }
        assert.equal(queries, 1);
    });
});

describe("M4.2 ChainEvent & SyncState schemas", () => {
    it("defines unique compound index on ChainEvent and unique key on SyncState", () => {
        const eventIndexes = ChainEvent.schema.indexes();
        assert.ok(
            eventIndexes.some(
                ([keys, opts]) =>
                    keys.chainId === 1 &&
                    keys.txHash === 1 &&
                    keys.logIndex === 1 &&
                    opts.unique === true
            )
        );
        assert.ok(
            eventIndexes.some(
                ([keys]) => keys.chainId === 1 && keys.participants === 1 && keys.blockNumber === -1
            )
        );

        const syncKeyOpts = SyncState.schema.path("key").options;
        assert.equal(syncKeyOpts.unique, true);
    });
});

describe("M4.2 Incremental ChainSync & Reconnect", () => {
    let activeIndexer = null;

    afterEach(async () => {
        if (activeIndexer) {
            await activeIndexer.stop();
            activeIndexer = null;
        }
    });

    it("replays overlapping block ranges idempotently with zero duplicates and updates SyncState", async () => {
        const { ChainEventModel, SyncStateModel } = createInMemoryEventStore();
        const broadcasts = [];

        const tx1 = "0x" + "1".repeat(64);
        const tx2 = "0x" + "2".repeat(64);
        const tx3 = "0x" + "3".repeat(64);

        const allLogs = [
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "TransferSingle",
                values: [SELLER, ZERO, SELLER, 0n, 100n],
                blockNumber: 3,
                txHash: tx1,
                logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "CreditsAwarded",
                values: [SELLER, 100n, "Solar Q1"],
                blockNumber: 3,
                txHash: tx1,
                logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "TransferSingle",
                values: [BUYER, ZERO, BUYER, 1n, 25n],
                blockNumber: 7,
                txHash: tx2,
                logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "DebtRecorded",
                values: [BUYER, 25n, "Fleet diesel"],
                blockNumber: 7,
                txHash: tx2,
                logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "TransferSingle",
                values: [MARKET_ADDR, SELLER, BUYER, 0n, 15n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "TransferSingle",
                values: [MARKET_ADDR, SELLER, ZERO, 0n, 25n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "TransferSingle",
                values: [MARKET_ADDR, BUYER, ZERO, 1n, 25n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 2,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "CreditsRetired",
                values: [BUYER, 25n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 3,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "DebtCleared",
                values: [BUYER, 25n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 4,
            }),
            makeRawLog({
                address: TOKEN_ADDR,
                iface: tokenIface,
                eventName: "BalanceUpdated",
                values: [SELLER, BUYER, 40n, 60n, 15n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 5,
            }),
            makeRawLog({
                address: MARKET_ADDR,
                iface: marketIface,
                eventName: "TradeExecuted",
                values: [0n, SELLER, BUYER, 40n, 400000000000000000n],
                blockNumber: 12,
                txHash: tx3,
                logIndex: 6,
            }),
        ];

        let latestBlock = 10;
        const provider = {
            getNetwork: async () => ({ chainId: 31337n }),
            getBlockNumber: async () => latestBlock,
            getBlock: async (bn) => ({ timestamp: 1700000000 + bn * 12 }),
            getLogs: async ({ fromBlock, toBlock }) =>
                allLogs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock),
        };

        // Pass 1: blocks 0..10
        const res1 = await syncMissedLogs({
            provider,
            tokenAddress: TOKEN_ADDR,
            marketplaceAddress: MARKET_ADDR,
            onEvent: (ev) => broadcasts.push(ev),
            ChainEventModel,
            SyncStateModel,
            chunkSize: 5,
        });

        assert.equal(res1.inserted, 4); // 2 TransferSingle + CreditsAwarded + DebtRecorded
        assert.equal(res1.lastSyncedBlock, 10);
        assert.equal(ChainEventModel.docs.size, 4);
        assert.deepEqual(
            broadcasts.map((b) => b.type),
            ["CreditsAwarded", "DebtRecorded"]
        );

        // Pass 2: replay overlapping range 5..15
        latestBlock = 15;
        const res2 = await syncMissedLogs({
            provider,
            tokenAddress: TOKEN_ADDR,
            marketplaceAddress: MARKET_ADDR,
            onEvent: (ev) => broadcasts.push(ev),
            ChainEventModel,
            SyncStateModel,
            fromBlockOverride: 5,
            chunkSize: 5,
        });

        assert.equal(res2.inserted, 7); // Only block 12 logs are new (block 7 logs already existed)
        assert.equal(res2.lastSyncedBlock, 15);
        assert.equal(ChainEventModel.docs.size, 11);
        // No duplicate DebtRecorded broadcast from block 7!
        assert.deepEqual(
            broadcasts.map((b) => b.type),
            ["CreditsAwarded", "DebtRecorded", "CreditsRetired", "DebtCleared", "BalanceUpdated", "TradeExecuted"]
        );
    });

    it("reconnects on WebSocket drop with backoff and catches up missed blocks", async () => {
        const { ChainEventModel, SyncStateModel } = createInMemoryEventStore();
        const broadcasts = [];
        const providers = [];

        const tx1 = "0x" + "a".repeat(64);
        const tx2 = "0x" + "b".repeat(64);

        const logsByBlock = new Map([
            [2, [
                makeRawLog({
                    address: TOKEN_ADDR,
                    iface: tokenIface,
                    eventName: "CreditsAwarded",
                    values: [SELLER, 50n, "Initial"],
                    blockNumber: 2,
                    txHash: tx1,
                    logIndex: 0,
                }),
            ]],
            [5, [
                makeRawLog({
                    address: TOKEN_ADDR,
                    iface: tokenIface,
                    eventName: "CreditsAwarded",
                    values: [BUYER, 30n, "Missed during disconnect"],
                    blockNumber: 5,
                    txHash: tx2,
                    logIndex: 0,
                }),
            ]],
        ]);

        let currentChainHead = 2;

        function createMockProvider() {
            const ws = new EventEmitter();
            const p = new EventEmitter();
            p._websocket = ws;
            p.getNetwork = async () => ({ chainId: 31337n });
            p.getBlockNumber = async () => currentChainHead;
            p.getBlock = async (bn) => ({ timestamp: 1700000000 + bn });
            p.getLogs = async ({ fromBlock, toBlock }) => {
                const out = [];
                for (let b = fromBlock; b <= toBlock; b++) {
                    if (logsByBlock.has(b)) out.push(...logsByBlock.get(b));
                }
                return out;
            };
            p.destroy = async () => {};
            providers.push(p);
            return p;
        }

        activeIndexer = createChainIndexer({
            rpcUrl: "ws://127.0.0.1:8545",
            tokenAddress: TOKEN_ADDR,
            marketplaceAddress: MARKET_ADDR,
            onEvent: (ev) => broadcasts.push(ev),
            ChainEventModel,
            SyncStateModel,
            createProviderFn: createMockProvider,
            syncIntervalMs: 0,
            baseReconnectMs: 25,
            maxReconnectMs: 100,
        });

        const handle = activeIndexer.start();
        await handle.runSync();
        assert.equal(broadcasts.length, 1);
        assert.equal(providers.length, 1);

        // Advance chain while WS drops
        currentChainHead = 5;
        providers[0]._websocket.emit("close");

        // Wait for reconnect + catch-up sync
        await new Promise((r) => setTimeout(r, 120));
        await activeIndexer.runSync();

        assert.ok(providers.length >= 2);
        assert.equal(broadcasts.length, 2);
        assert.equal(broadcasts[1].amount, "30");
    });

    it("serves GET /api/events/firms, /global-stats, and /history/:address accurately", async () => {
        const { ChainEventModel, SyncStateModel } = createInMemoryEventStore();

        const tx1 = "0x" + "4".repeat(64);
        const tx2 = "0x" + "5".repeat(64);
        const tx3 = "0x" + "6".repeat(64);

        const rawLogs = [
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "TransferSingle",
                values: [SELLER, ZERO, SELLER, 0n, 100n], blockNumber: 1, txHash: tx1, logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "CreditsAwarded",
                values: [SELLER, 100n, "Wind"], blockNumber: 1, txHash: tx1, logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "TransferSingle",
                values: [BUYER, ZERO, BUYER, 1n, 25n], blockNumber: 2, txHash: tx2, logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "DebtRecorded",
                values: [BUYER, 25n, "Gas"], blockNumber: 2, txHash: tx2, logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "TransferSingle",
                values: [MARKET_ADDR, SELLER, BUYER, 0n, 15n], blockNumber: 3, txHash: tx3, logIndex: 0,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "TransferSingle",
                values: [MARKET_ADDR, SELLER, ZERO, 0n, 25n], blockNumber: 3, txHash: tx3, logIndex: 1,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "TransferSingle",
                values: [MARKET_ADDR, BUYER, ZERO, 1n, 25n], blockNumber: 3, txHash: tx3, logIndex: 2,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "CreditsRetired",
                values: [BUYER, 25n], blockNumber: 3, txHash: tx3, logIndex: 3,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "DebtCleared",
                values: [BUYER, 25n], blockNumber: 3, txHash: tx3, logIndex: 4,
            }),
            makeRawLog({
                address: TOKEN_ADDR, iface: tokenIface, eventName: "BalanceUpdated",
                values: [SELLER, BUYER, 40n, 60n, 15n], blockNumber: 3, txHash: tx3, logIndex: 5,
            }),
        ];

        const provider = {
            getNetwork: async () => ({ chainId: 31337n }),
            getBlockNumber: async () => 3,
            getBlock: async (bn) => ({ timestamp: 1700000000 + bn * 10 }),
            getLogs: async ({ fromBlock, toBlock }) =>
                rawLogs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock),
        };

        await syncMissedLogs({
            provider,
            tokenAddress: TOKEN_ADDR,
            marketplaceAddress: MARKET_ADDR,
            ChainEventModel,
            SyncStateModel,
        });

        const sellerHash = hashAccountId(SELLER);
        const EntityProfileModel = {
            find() {
                return {
                    async lean() {
                        return [{ accountId: sellerHash, businessName: "WindCo" }];
                    },
                };
            },
        };

        const testApp = express();
        testApp.use(
            "/api/events",
            createEventsRouter({
                ChainEventModel,
                EntityProfileModel,
                marketplaceAddress: MARKET_ADDR,
            })
        );

        const firmsRes = await request(testApp).get("/api/events/firms?page=1&limit=10");
        assert.equal(firmsRes.status, 200);
        assert.equal(firmsRes.body.success, true);
        assert.equal(firmsRes.body.pagination.total, 2);
        assert.deepEqual(firmsRes.body.firms, [
            { address: SELLER, credits: "60", debt: "0", net: "60", lastBlock: 3, businessName: "WindCo" },
            { address: BUYER, credits: "15", debt: "0", net: "15", lastBlock: 3, businessName: null },
        ]);

        const statsRes = await request(testApp).get("/api/events/global-stats");
        assert.equal(statsRes.status, 200);
        assert.deepEqual(statsRes.body.stats, {
            totalCreditsIssued: "100",
            totalDebtIssued: "25",
            activeCredits: "75",
            activeDebt: "0",
            totalEvents: 5,
            firmCount: 2,
            netPositive: 2,
            netNegative: 0,
        });

        const badHistory = await request(testApp).get("/api/events/history/not-an-address");
        assert.equal(badHistory.status, 400);

        const buyerHistory = await request(testApp).get(`/api/events/history/${BUYER}`);
        assert.equal(buyerHistory.status, 200);
        assert.equal(buyerHistory.body.success, true);
        assert.equal(buyerHistory.body.transactions.length, 2);
        assert.equal(buyerHistory.body.transactions[0].type, "BUY");
        assert.equal(buyerHistory.body.transactions[0].amount, "40");
        assert.equal(buyerHistory.body.transactions[0].retiredAmount, "25");
        assert.deepEqual(buyerHistory.body.summary, {
            totalReceived: "40",
            totalSent: "0",
            totalMinted: "0",
            totalRetired: "25",
            totalDebt: "25",
        });
        assert.ok(buyerHistory.body.balanceLogs.length >= 2);
    });
});
