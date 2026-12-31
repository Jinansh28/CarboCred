import { describe, it, before, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { ethers } from "ethers";
import { app } from "../index.js";
import User from "../src/models/User.js";
import EntityProfile from "../src/models/EntityProfile.js";
import { createAuthRateLimiter } from "../src/middleware/rateLimiters.js";
import { createErrorHandler } from "../src/middleware/errorHandler.js";
import { createReadinessHandler } from "../src/middleware/readiness.js";
import { resetSigner, setSignerForTest } from "../signer.js";
import { hashAccountId } from "../src/utils/hashAccountId.js";
import { buildProfileSignatureMessage } from "../src/controllers/entityProfile.controller.js";

function createInMemoryStores() {
    const users = new Map();
    const profiles = new Map();

    function matchDoc(doc, filter = {}) {
        for (const [k, v] of Object.entries(filter)) {
            if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
                if ("$ne" in v && String(doc[k]) === String(v.$ne)) return false;
                if ("$gt" in v) {
                    const t = doc[k] ? new Date(doc[k]).getTime() : 0;
                    if (!(t > new Date(v.$gt).getTime())) return false;
                }
                continue;
            }
            if (String(doc[k]) !== String(v)) return false;
        }
        return true;
    }

    function install() {
        mock.method(User, "findById", async (id) => {
            const u = users.get(String(id));
            return u ? { ...u } : null;
        });

        mock.method(User, "findOne", (filter = {}) => {
            const found = [...users.values()].find((u) => matchDoc(u, filter)) ?? null;
            const copy = found ? { ...found } : null;
            const promise = Promise.resolve(copy);
            promise.select = async () => copy;
            return promise;
        });

        mock.method(User, "create", async (doc) => {
            const _id = new mongoose.Types.ObjectId().toString();
            const record = {
                _id,
                role: "USER",
                walletAddress: null,
                walletNonce: null,
                walletNonceExpiresAt: null,
                comparePassword: async (candidate) => candidate === doc.password,
                ...doc,
            };
            users.set(_id, record);
            return { ...record };
        });

        mock.method(User, "findByIdAndUpdate", async (id, update = {}, options = {}) => {
            const existing = users.get(String(id));
            if (!existing) return null;
            const next = { ...existing, ...(update.$set ?? {}) };
            users.set(String(id), next);
            return options.returnDocument === 'after' ? { ...next } : { ...existing };
        });

        mock.method(User, "findOneAndUpdate", async (filter = {}, update = {}, options = {}) => {
            for (const [id, doc] of users.entries()) {
                if (matchDoc(doc, filter)) {
                    const next = { ...doc, ...(update.$set ?? {}) };
                    users.set(id, next);
                    return options.returnDocument === 'after' ? { ...next } : { ...doc };
                }
            }
            return null;
        });

        mock.method(EntityProfile, "findOne", async (filter = {}) => {
            const found = profiles.get(String(filter.accountId || "").toLowerCase());
            return found ? { ...found } : null;
        });

        mock.method(EntityProfile, "findOneAndUpdate", async (filter = {}, update = {}) => {
            const key = String(filter.accountId || "").toLowerCase();
            const next = { accountId: key, ...(update ?? {}) };
            profiles.set(key, next);
            return { ...next };
        });
    }

    return { users, profiles, install };
}

describe("M4.1 Supertest Backend Integration Suite", () => {
    const savedEnv = {
        JWT_SECRET: process.env.JWT_SECRET,
        CORS_ORIGIN: process.env.CORS_ORIGIN,
    };

    before(() => {
        process.env.JWT_SECRET = "supertest-integration-secret";
        process.env.CORS_ORIGIN = "http://localhost:3000";
    });

    afterEach(() => {
        mock.restoreAll();
        resetSigner();
    });

    after(() => {
        if (savedEnv.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = savedEnv.JWT_SECRET;

        if (savedEnv.CORS_ORIGIN === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = savedEnv.CORS_ORIGIN;
    });

    it("covers auth register/login/me/nonce/link-wallet against Express app", async () => {
        const stores = createInMemoryStores();
        stores.install();
        const wallet = ethers.Wallet.createRandom();

        const regRes = await request(app)
            .post("/auth/register")
            .send({
                email: "SuperTest@Example.com",
                password: "password123",
                role: "ADMIN",
                adminSeedKey: "attempt-escalation",
            });

        assert.equal(regRes.status, 201);
        assert.equal(regRes.body.success, true);
        assert.equal(regRes.body.user.role, "USER");
        assert.equal(regRes.body.user.email, "supertest@example.com");

        const loginRes = await request(app)
            .post("/auth/login")
            .send({ email: "supertest@example.com", password: "password123" });
        assert.equal(loginRes.status, 200);
        const token = loginRes.body.token;
        assert.ok(token);

        const meRes = await request(app)
            .get("/auth/me")
            .set("Authorization", `Bearer ${token}`);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.user.email, "supertest@example.com");

        const nonceRes = await request(app)
            .get("/auth/nonce")
            .set("Authorization", `Bearer ${token}`);
        assert.equal(nonceRes.status, 200);
        assert.ok(nonceRes.body.message);

        const sig = await wallet.signMessage(nonceRes.body.message);
        const linkRes = await request(app)
            .post("/auth/link-wallet")
            .set("Authorization", `Bearer ${token}`)
            .send({ walletAddress: wallet.address, signature: sig });

        assert.equal(linkRes.status, 200);
        assert.equal(linkRes.body.user.walletAddress, wallet.address.toLowerCase());
    });

    it("covers /entity/profile GET and POST ownership checks via supertest", async () => {
        const stores = createInMemoryStores();
        stores.install();

        const wallet = ethers.Wallet.createRandom();
        const accountId = hashAccountId(wallet.address);
        const userId = new mongoose.Types.ObjectId().toString();
        stores.users.set(userId, { _id: userId, email: "p@example.com", role: "USER", walletAddress: wallet.address.toLowerCase() });
        const token = jwt.sign({ id: userId }, process.env.JWT_SECRET);

        const unauthRes = await request(app)
            .post("/entity/profile")
            .send({ accountId, businessName: "Green Grid", walletAddress: wallet.address, signature: "0x00" });
        assert.equal(unauthRes.status, 401);

        const forgedRes = await request(app)
            .post("/entity/profile")
            .set("Authorization", `Bearer ${token}`)
            .send({ accountId, businessName: "Green Grid", walletAddress: wallet.address, signature: "0xdeadbeef" });
        assert.equal(forgedRes.status, 403);

        const msg = buildProfileSignatureMessage(accountId, "Green Grid");
        const sig = await wallet.signMessage(msg);
        const okRes = await request(app)
            .post("/entity/profile")
            .set("Authorization", `Bearer ${token}`)
            .send({ accountId, businessName: "Green Grid", walletAddress: wallet.address, signature: sig });
        assert.equal(okRes.status, 200);
        assert.equal(okRes.body.success, true);

        const getRes = await request(app).get(`/entity/profile/${accountId}`);
        assert.equal(getRes.status, 200);
        assert.deepEqual(getRes.body, { exists: true, businessName: "Green Grid" });
    });

    it("covers /health, /ready, CORS restriction, 429 rate limiting, and masked 500 error handling", async () => {
        const healthAllowed = await request(app)
            .get("/health")
            .set("Origin", "http://localhost:3000");
        assert.equal(healthAllowed.status, 200);
        assert.equal(healthAllowed.headers["access-control-allow-origin"], "http://localhost:3000");

        const healthDisallowed = await request(app)
            .get("/health")
            .set("Origin", "https://evil.example");
        assert.equal(healthDisallowed.status, 200);
        assert.equal(healthDisallowed.headers["access-control-allow-origin"], undefined);

        // Stub RPC provider so GET /ready never starts a background JsonRpcProvider retry loop
        setSignerForTest({
            provider: {
                getBlockNumber: async () => {
                    throw new Error("RPC offline");
                },
            },
        });
        const readyRes = await request(app).get("/ready");
        assert.equal(readyRes.status, 503);
        assert.equal(readyRes.body.status, "not_ready");

        const secApp = express();
        secApp.use("/limited", createAuthRateLimiter({ windowMs: 60_000, limit: 2 }), (_req, res) => {
            res.json({ ok: true });
        });
        secApp.get("/ready-ok", createReadinessHandler({
            checkDb: () => true,
            getBlockNumber: async () => 123,
            timeoutMs: 80,
            log: { warn: () => {} },
        }));
        secApp.get("/boom", () => {
            throw new Error("internal db password leak");
        });
        secApp.use(createErrorHandler());

        assert.equal((await request(secApp).get("/ready-ok")).status, 200);
        assert.equal((await request(secApp).get("/limited")).status, 200);
        assert.equal((await request(secApp).get("/limited")).status, 200);
        const rateLimited = await request(secApp).get("/limited");
        assert.equal(rateLimited.status, 429);

        const errRes = await request(secApp).get("/boom");
        assert.equal(errRes.status, 500);
        assert.equal(errRes.body.success, false);
        assert.equal(errRes.body.error, "Internal server error.");
        assert.equal(JSON.stringify(errRes.body).includes("internal db password leak"), false);
    });
});
