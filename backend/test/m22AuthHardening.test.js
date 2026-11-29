import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { ethers } from "ethers";
import User from "../src/models/User.js";
import EntityProfile from "../src/models/EntityProfile.js";
import CreditRequest from "../src/models/CreditRequest.js";
import authRoutes from "../src/routes/auth.routes.js";
import entityProfileRoutes from "../src/routes/entityProfile.routes.js";
import { createCreditRequestRouter } from "../src/routes/creditRequest.routes.js";
import { hashAccountId } from "../src/utils/hashAccountId.js";
import { buildProfileSignatureMessage } from "../src/controllers/entityProfile.controller.js";
import { parseCliArgs, seedAdmin } from "../scripts/seedAdmin.js";

function createInMemoryUserStore(initialUsers = []) {
    const store = new Map();
    for (const u of initialUsers) {
        store.set(String(u._id), { ...u });
    }

    function matches(doc, filter = {}) {
        for (const [key, val] of Object.entries(filter)) {
            if (val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)) {
                if ("$ne" in val && String(doc[key]) === String(val.$ne)) return false;
                if ("$gt" in val) {
                    const docTime = doc[key] ? new Date(doc[key]).getTime() : 0;
                    if (!(docTime > new Date(val.$gt).getTime())) return false;
                }
                continue;
            }
            if (String(doc[key]) !== String(val)) return false;
        }
        return true;
    }

    return {
        store,
        installMocks() {
            mock.method(User, "findById", async (id) => {
                const found = store.get(String(id));
                return found ? { ...found } : null;
            });
            mock.method(User, "findOne", (filter = {}) => {
                const matched = [...store.values()].find((u) => matches(u, filter)) ?? null;
                const copy = matched ? { ...matched } : null;
                if (copy) {
                    copy.select = async () => copy;
                }
                // Support both `await User.findOne(...)` and `await User.findOne(...).select(...)`
                const promise = Promise.resolve(copy);
                promise.select = async () => copy;
                return promise;
            });
            mock.method(User, "findByIdAndUpdate", async (id, update = {}, options = {}) => {
                const existing = store.get(String(id));
                if (!existing) return null;
                const next = { ...existing, ...(update.$set ?? {}) };
                store.set(String(id), next);
                return options.new ? { ...next } : { ...existing };
            });
            mock.method(User, "findOneAndUpdate", async (filter = {}, update = {}, options = {}) => {
                for (const [id, existing] of store.entries()) {
                    if (matches(existing, filter)) {
                        const next = { ...existing, ...(update.$set ?? {}) };
                        store.set(id, next);
                        return options.new ? { ...next } : { ...existing };
                    }
                }
                return null;
            });
            mock.method(User, "create", async (doc) => {
                const _id = new mongoose.Types.ObjectId().toString();
                const record = {
                    _id,
                    role: "USER",
                    walletNonce: null,
                    walletNonceExpiresAt: null,
                    ...doc,
                };
                store.set(_id, record);
                return { ...record };
            });
        },
    };
}

describe("M2.2 Auth Hardening, Profile Ownership, Wallet Linking & Seeder", () => {
    const savedSecret = process.env.JWT_SECRET;
    let server;
    let baseUrl;
    let userStore;
    let user1Id;
    let user2Id;
    let user1Token;
    let user2Token;

    before(async () => {
        process.env.JWT_SECRET = "m22-hardening-test-secret";

        const app = express();
        app.use(express.json());
        app.use("/auth", authRoutes);
        app.use("/entity", entityProfileRoutes);
        app.use("/api/requests", createCreditRequestRouter({ CreditRequestModel: CreditRequest }));

        server = http.createServer(app);
        await new Promise((resolve) => {
            server.listen(0, "127.0.0.1", () => {
                const { port } = server.address();
                baseUrl = `http://127.0.0.1:${port}`;
                resolve();
            });
        });
    });

    beforeEach(() => {
        user1Id = new mongoose.Types.ObjectId().toString();
        user2Id = new mongoose.Types.ObjectId().toString();
        user1Token = jwt.sign({ id: user1Id }, process.env.JWT_SECRET);
        user2Token = jwt.sign({ id: user2Id }, process.env.JWT_SECRET);

        userStore = createInMemoryUserStore([
            { _id: user1Id, email: "alice@example.com", role: "USER", walletNonce: null, walletNonceExpiresAt: null },
            { _id: user2Id, email: "bob@example.com", role: "USER", walletNonce: null, walletNonceExpiresAt: null },
        ]);
        userStore.installMocks();
    });

    afterEach(() => {
        mock.restoreAll();
    });

    after(async () => {
        if (savedSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = savedSecret;
        if (server?.listening) {
            await new Promise((resolve) => server.close(() => resolve()));
        }
    });

    it("POST /auth/register always assigns role USER even when adminSeedKey and role=ADMIN are passed", async () => {
        const res = await fetch(`${baseUrl}/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: "attacker@example.com",
                password: "password123",
                adminSeedKey: "any-secret-key",
                role: "ADMIN",
            }),
        });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.user.role, "USER");
        assert.equal(body.user.walletAddress, null);

        const stored = userStore.store.get(body.user.id);
        assert.equal(stored.role, "USER");
    });

    it("GET /auth/nonce + POST /auth/link-wallet verifies EIP-191 signature, prevents replay, and rejects duplicates", async () => {
        const wallet1 = ethers.Wallet.createRandom();
        const wrongWallet = ethers.Wallet.createRandom();

        // Unauthenticated requests fail
        assert.equal((await fetch(`${baseUrl}/auth/nonce`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/auth/link-wallet`, { method: "POST" })).status, 401);

        // Linking before requesting a nonce fails with 400
        const noNonceRes = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet1.address, signature: "0x1234" }),
        });
        assert.equal(noNonceRes.status, 400);

        // Request nonce for user1
        const nonceRes = await fetch(`${baseUrl}/auth/nonce`, {
            headers: { Authorization: `Bearer ${user1Token}` },
        });
        assert.equal(nonceRes.status, 200);
        const nonceBody = await nonceRes.json();
        assert.equal(nonceBody.success, true);
        assert.ok(nonceBody.nonce);
        assert.ok(nonceBody.message.includes(nonceBody.nonce));

        // Wrong signer returns 403
        const wrongSig = await wrongWallet.signMessage(nonceBody.message);
        const wrongSignerRes = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet1.address, signature: wrongSig }),
        });
        assert.equal(wrongSignerRes.status, 403);

        // Happy path: valid signature links wallet and clears nonce
        const validSig = await wallet1.signMessage(nonceBody.message);
        const linkRes = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet1.address, signature: validSig }),
        });
        assert.equal(linkRes.status, 200);
        const linkBody = await linkRes.json();
        assert.equal(linkBody.success, true);
        assert.equal(linkBody.user.walletAddress, wallet1.address.toLowerCase());
        assert.equal(userStore.store.get(user1Id).walletNonce, null);

        // Replay of the exact same nonce/signature is rejected
        const replayRes = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet1.address, signature: validSig }),
        });
        assert.equal(replayRes.status, 400);

        // User2 cannot link a wallet already owned by user1 (409)
        const u2NonceRes = await fetch(`${baseUrl}/auth/nonce`, {
            headers: { Authorization: `Bearer ${user2Token}` },
        });
        const u2NonceBody = await u2NonceRes.json();
        const u2Sig = await wallet1.signMessage(u2NonceBody.message);
        const dupRes = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user2Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet1.address, signature: u2Sig }),
        });
        assert.equal(dupRes.status, 409);
    });

    it("POST /auth/link-wallet rejects expired nonces with 400", async () => {
        const wallet = ethers.Wallet.createRandom();
        const nonceRes = await fetch(`${baseUrl}/auth/nonce`, {
            headers: { Authorization: `Bearer ${user1Token}` },
        });
        const { message } = await nonceRes.json();
        userStore.store.get(user1Id).walletNonceExpiresAt = new Date(Date.now() - 1000);

        const sig = await wallet.signMessage(message);
        const res = await fetch(`${baseUrl}/auth/link-wallet`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({ walletAddress: wallet.address, signature: sig }),
        });
        assert.equal(res.status, 400);
    });

    it("POST /entity/profile enforces JWT auth, hash match, EIP-191 sig, and linked wallet match", async () => {
        const wallet1 = ethers.Wallet.createRandom();
        const wallet2 = ethers.Wallet.createRandom();
        const accountId1 = hashAccountId(wallet1.address);
        const accountId2 = hashAccountId(wallet2.address);
        const msg1 = buildProfileSignatureMessage(accountId1, "SolarCorp");
        const sig1 = await wallet1.signMessage(msg1);

        // 401 without JWT
        const unauthRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                accountId: accountId1,
                businessName: "SolarCorp",
                walletAddress: wallet1.address,
                signature: sig1,
            }),
        });
        assert.equal(unauthRes.status, 401);

        // 403 when accountId does not match walletAddress
        const mismatchHashRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                accountId: accountId2,
                businessName: "SolarCorp",
                walletAddress: wallet1.address,
                signature: sig1,
            }),
        });
        assert.equal(mismatchHashRes.status, 403);

        // 403 when signature was signed for a different businessName
        const tamperedNameRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                accountId: accountId1,
                businessName: "SpoofedCorp",
                walletAddress: wallet1.address,
                signature: sig1,
            }),
        });
        assert.equal(tamperedNameRes.status, 403);

        // Link wallet2 to user1, then verify user1 cannot upsert profile for wallet1 (403)
        userStore.store.get(user1Id).walletAddress = wallet2.address.toLowerCase();
        const crossWalletRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                accountId: accountId1,
                businessName: "SolarCorp",
                walletAddress: wallet1.address,
                signature: sig1,
            }),
        });
        assert.equal(crossWalletRes.status, 403);

        // Now link wallet1 to user1 and succeed with 200
        userStore.store.get(user1Id).walletAddress = wallet1.address.toLowerCase();
        mock.method(EntityProfile, "findOneAndUpdate", async ({ accountId }, { businessName }) => ({
            accountId,
            businessName,
        }));
        const okRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                accountId: accountId1,
                businessName: "  SolarCorp  ",
                walletAddress: wallet1.address,
                signature: sig1,
            }),
        });
        assert.equal(okRes.status, 200);
        const okBody = await okRes.json();
        assert.equal(okBody.success, true);
        assert.equal(okBody.profile.accountId, accountId1);
        assert.equal(okBody.profile.businessName, "SolarCorp");
    });

    it("POST /api/requests rejects mismatched entityAddress with 403 when req.user.walletAddress is linked", async () => {
        const wallet1 = ethers.Wallet.createRandom();
        const wallet2 = ethers.Wallet.createRandom();
        userStore.store.get(user1Id).walletAddress = wallet1.address.toLowerCase();

        mock.method(CreditRequest, "create", async (doc) => ({ _id: "req-linked-1", ...doc }));

        const mismatchRes = await fetch(`${baseUrl}/api/requests`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                entityAddress: wallet2.address,
                type: "CREDIT",
                amount: 25,
                reason: "Spoofed entity",
            }),
        });
        assert.equal(mismatchRes.status, 403);
        const mismatchBody = await mismatchRes.json();
        assert.equal(mismatchBody.error, "entityAddress does not match your linked wallet.");

        const matchRes = await fetch(`${baseUrl}/api/requests`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${user1Token}`,
            },
            body: JSON.stringify({
                entityAddress: wallet1.address,
                type: "CREDIT",
                amount: 25,
                reason: "Own wallet submission",
            }),
        });
        assert.equal(matchRes.status, 201);
        const matchBody = await matchRes.json();
        assert.equal(matchBody.success, true);
        assert.equal(matchBody.requestId, "req-linked-1");
    });

    it("User schema keeps walletAddress undefined by default and configures sparse unique index", () => {
        const walletPath = User.schema.path("walletAddress");
        assert.equal(walletPath.options.unique, true);
        assert.equal(walletPath.options.sparse, true);
        assert.equal(walletPath.options.lowercase, true);

        const unlinkedDoc = new User({ email: "fresh@example.com", password: "password123" });
        assert.equal(unlinkedDoc.walletAddress, undefined);
        assert.equal(unlinkedDoc.walletNonce, null);
    });

    it("seedAdmin CLI parses arguments, creates or promotes ADMIN users, and closes DB connection", async () => {
        const parsed = parseCliArgs(["--email", "Admin@Example.com", "--password=supersecret"]);
        assert.deepEqual(parsed, { email: "Admin@Example.com", password: "supersecret", help: false });
        assert.throws(() => parseCliArgs(["--unknown"]), /Unknown argument/);

        const docs = new Map();
        let connects = 0;
        let disconnects = 0;
        const fakeUserModel = {
            async findOne({ email }) {
                return docs.get(email) ?? null;
            },
            async create({ email, password, role }) {
                const doc = {
                    email,
                    password,
                    role,
                    async save() {
                        docs.set(this.email, this);
                    },
                };
                docs.set(email, doc);
                return doc;
            },
        };

        const createResult = await seedAdmin({
            email: "Admin@Example.com",
            password: "password123",
            mongoUri: "mongodb://127.0.0.1:27017/test",
            UserModel: fakeUserModel,
            connectFn: async () => { connects += 1; },
            disconnectFn: async () => { disconnects += 1; },
            isInteractive: false,
        });
        assert.deepEqual(createResult, { action: "created", email: "admin@example.com", role: "ADMIN" });
        assert.equal(connects, 1);
        assert.equal(disconnects, 1);

        // Existing USER promotion without needing password
        docs.set("member@example.com", {
            email: "member@example.com",
            role: "USER",
            async save() {
                docs.set(this.email, this);
            },
        });
        const promoteResult = await seedAdmin({
            email: "member@example.com",
            mongoUri: "mongodb://127.0.0.1:27017/test",
            UserModel: fakeUserModel,
            connectFn: async () => { connects += 1; },
            disconnectFn: async () => { disconnects += 1; },
            isInteractive: false,
        });
        assert.deepEqual(promoteResult, { action: "promoted", email: "member@example.com", role: "ADMIN" });
        assert.equal(docs.get("member@example.com").role, "ADMIN");
        assert.equal(connects, 2);
        assert.equal(disconnects, 2);

        // Missing password when creating new user still disconnects cleanly
        await assert.rejects(
            seedAdmin({
                email: "newadmin@example.com",
                password: "123",
                mongoUri: "mongodb://127.0.0.1:27017/test",
                UserModel: fakeUserModel,
                connectFn: async () => { connects += 1; },
                disconnectFn: async () => { disconnects += 1; },
                isInteractive: false,
            }),
            /at least 6 characters/
        );
        assert.equal(connects, 3);
        assert.equal(disconnects, 3);
    });
});
