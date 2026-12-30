import { describe, it, before, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import jwt from "jsonwebtoken";
import { ethers } from "ethers";
import { WebSocket } from "ws";
import {
    app,
    server,
    wss,
    broadcast,
    handleWsConnection,
    WS_MAX_PAYLOAD_BYTES,
} from "../index.js";
import User from "../src/models/User.js";
import CreditRequest from "../src/models/CreditRequest.js";
import EntityProfile from "../src/models/EntityProfile.js";
import { hashAccountId } from "../src/utils/hashAccountId.js";
import { buildProfileSignatureMessage } from "../src/controllers/entityProfile.controller.js";

let baseUrl;
let port;

const savedEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    ADMIN_SEED_KEY: process.env.ADMIN_SEED_KEY,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
};

before(async () => {
    process.env.JWT_SECRET = "route-test-jwt-secret";
    process.env.CORS_ORIGIN = "http://localhost:3000,https://app.carbocred.io";

    await new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            ({ port } = server.address());
            baseUrl = `http://127.0.0.1:${port}`;
            resolve();
        });
    });
});

afterEach(() => {
    mock.restoreAll();
});

after(async () => {
    if (savedEnv.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedEnv.JWT_SECRET;

    if (savedEnv.ADMIN_SEED_KEY === undefined) delete process.env.ADMIN_SEED_KEY;
    else process.env.ADMIN_SEED_KEY = savedEnv.ADMIN_SEED_KEY;

    if (savedEnv.CORS_ORIGIN === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = savedEnv.CORS_ORIGIN;

    for (const client of wss.clients) {
        client.terminate();
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
    }
});

describe("Core Express endpoints and WebSocket", () => {
    it("GET /health returns 200 ok, helmet headers, and origin-restricted CORS headers", async () => {
        const allowedRes = await fetch(`${baseUrl}/health`, {
            headers: { Origin: "http://localhost:3000" },
        });
        assert.equal(allowedRes.status, 200);
        assert.equal(allowedRes.headers.get("access-control-allow-origin"), "http://localhost:3000");
        assert.equal(allowedRes.headers.get("x-content-type-options"), "nosniff");
        const body = await allowedRes.json();
        assert.deepEqual(body, { status: "ok" });

        const secondAllowedRes = await fetch(`${baseUrl}/health`, {
            headers: { Origin: "https://app.carbocred.io" },
        });
        assert.equal(secondAllowedRes.status, 200);
        assert.equal(secondAllowedRes.headers.get("access-control-allow-origin"), "https://app.carbocred.io");

        const disallowedRes = await fetch(`${baseUrl}/health`, {
            headers: { Origin: "https://evil.example" },
        });
        assert.equal(disallowedRes.status, 200);
        assert.equal(disallowedRes.headers.get("access-control-allow-origin"), null);
    });

    it("OPTIONS preflight returns 204 for allowed origin and omits ACAO for disallowed origin", async () => {
        const res = await fetch(`${baseUrl}/health`, {
            method: "OPTIONS",
            headers: {
                Origin: "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization,Content-Type",
            },
        });
        assert.equal(res.status, 204);
        assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:3000");

        const blockedRes = await fetch(`${baseUrl}/health`, {
            method: "OPTIONS",
            headers: { Origin: "https://evil.example" },
        });
        assert.equal(blockedRes.status, 404);
        assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);
    });

    it("GET /position/:address rejects invalid Ethereum addresses with 400", async () => {
        const res = await fetch(`${baseUrl}/position/not-an-address`);
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.error, "Invalid Ethereum address");
    });

    it("POST /award, /debt, and /clear-debt return 404 (removed legacy endpoints)", async () => {
        const awardRes = await fetch(`${baseUrl}/award`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entity: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", amount: 1000, reason: "Test credits" }),
        });
        assert.equal(awardRes.status, 404);

        const debtRes = await fetch(`${baseUrl}/debt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entity: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", amount: 100, reason: "Test debt" }),
        });
        assert.equal(debtRes.status, 404);

        const clearRes = await fetch(`${baseUrl}/clear-debt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entity: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", amount: 100 }),
        });
        assert.equal(clearRes.status, 404);
    });

    it("WebSocket clients receive welcome message and broadcast events", async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        const messages = [];

        await new Promise((resolve, reject) => {
            ws.on("error", reject);
            ws.on("message", (raw) => {
                messages.push(JSON.parse(raw.toString()));
                if (messages.length === 1) {
                    broadcast({ type: "CreditsAwarded", amount: "42" });
                } else if (messages.length === 2) {
                    resolve();
                }
            });
        });

        assert.equal(messages[0].type, "connected");
        assert.deepEqual(messages[1], { type: "CreditsAwarded", amount: "42" });
        ws.close();
    });

    it("keeps serving after a malformed WebSocket frame", async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        ws.on("error", () => {});
        await new Promise((resolve) => ws.once("open", resolve));

        const closed = new Promise((resolve) => ws.once("close", resolve));
        // 0xf1: FIN + reserved bits set without a negotiated extension, which is illegal.
        ws._socket.write(Buffer.from([0xf1, 0x80, 0, 0, 0, 0]));
        await closed;

        const res = await fetch(`${baseUrl}/health`);
        assert.equal(res.status, 200);
    });

    it("drops a client that sends more than the payload limit and keeps serving", async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        ws.on("error", () => {});
        await new Promise((resolve) => ws.once("open", resolve));

        const closeCode = new Promise((resolve) => ws.once("close", resolve));
        ws.send("x".repeat(WS_MAX_PAYLOAD_BYTES + 1));
        assert.equal(await closeCode, 1009);

        const res = await fetch(`${baseUrl}/health`);
        assert.equal(res.status, 200);
    });

    it("refuses new WebSocket clients once the connection limit is reached", () => {
        const fakeWs = Object.assign(new EventEmitter(), {
            sent: [],
            closeArgs: null,
            send(msg) { this.sent.push(msg); },
            close(...args) { this.closeArgs = args; },
        });

        handleWsConnection(fakeWs, { maxClients: 0 });

        assert.equal(fakeWs.closeArgs[0], 1013);
        assert.deepEqual(fakeWs.sent, []);
        // A refused client can still send a bad frame before it closes.
        assert.ok(fakeWs.listenerCount("error") > 0);
    });
});

describe("/auth routes", () => {
    it("POST /auth/register validates input and ignores adminSeedKey or role escalation", async () => {
        const resMissing = await fetch(`${baseUrl}/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "user@example.com" }),
        });
        assert.equal(resMissing.status, 400);

        const resShort = await fetch(`${baseUrl}/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "user@example.com", password: "123" }),
        });
        assert.equal(resShort.status, 400);

        process.env.ADMIN_SEED_KEY = "route-test-admin-seed";
        let createdPayload = null;
        mock.method(User, "findOne", async () => null);
        mock.method(User, "create", async (doc) => {
            createdPayload = doc;
            return {
                _id: "u-1",
                email: doc.email.toLowerCase(),
                role: doc.role,
            };
        });

        const res = await fetch(`${baseUrl}/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: "Green@Example.com",
                password: "password123",
                adminSeedKey: process.env.ADMIN_SEED_KEY,
                role: "ADMIN",
            }),
        });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(createdPayload.role, "USER");
        assert.equal(body.user.role, "USER");
        assert.equal(body.user.walletAddress, null);
        assert.ok(body.token);
    });

    it("POST /auth/login and GET /auth/me authenticate with mocked User", async () => {
        mock.method(User, "findOne", () => ({
            select: async () => ({
                _id: "u-2",
                email: "user@example.com",
                role: "USER",
                walletAddress: undefined,
                comparePassword: async (pw) => pw === "secret123",
            }),
        }));

        const loginRes = await fetch(`${baseUrl}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "user@example.com", password: "secret123" }),
        });
        assert.equal(loginRes.status, 200);
        const loginBody = await loginRes.json();
        assert.equal(loginBody.success, true);
        assert.equal(loginBody.user.walletAddress, null);
        assert.ok(loginBody.token);

        mock.method(User, "findById", async (id) =>
            id === "u-2" ? { _id: "u-2", email: "user@example.com", role: "USER" } : null
        );
        const meRes = await fetch(`${baseUrl}/auth/me`, {
            headers: { Authorization: `Bearer ${loginBody.token}` },
        });
        assert.equal(meRes.status, 200);
        const meBody = await meRes.json();
        assert.deepEqual(meBody.user, {
            id: "u-2",
            email: "user@example.com",
            role: "USER",
            walletAddress: null,
        });
    });
});

describe("/api/requests and /entity routes", () => {
    it("POST /api/requests requires auth and validates fields", async () => {
        const unauthRes = await fetch(`${baseUrl}/api/requests`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
        });
        assert.equal(unauthRes.status, 401);

        mock.method(User, "findById", async () => ({ _id: "u-user", email: "u@e.com", role: "USER" }));
        const userToken = jwt.sign({ id: "u-user" }, process.env.JWT_SECRET);

        const badAddrRes = await fetch(`${baseUrl}/api/requests`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${userToken}`,
            },
            body: JSON.stringify({
                entityAddress: "invalid",
                type: "CREDIT",
                amount: 10,
                reason: "Solar",
            }),
        });
        assert.equal(badAddrRes.status, 400);

        mock.method(CreditRequest, "create", async (doc) => ({ _id: "req-1", ...doc }));
        const okRes = await fetch(`${baseUrl}/api/requests`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${userToken}`,
            },
            body: JSON.stringify({
                entityAddress: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
                type: "CREDIT",
                amount: 100,
                reason: "Solar Q1",
            }),
        });
        assert.equal(okRes.status, 201);
        const okBody = await okRes.json();
        assert.equal(okBody.success, true);
        assert.equal(okBody.requestId, "req-1");
    });

    it("GET /api/requests/pending enforces ADMIN role and returns pending items", async () => {
        mock.method(User, "findById", async (id) =>
            id === "u-admin"
                ? { _id: "u-admin", email: "admin@e.com", role: "ADMIN" }
                : { _id: "u-user", email: "u@e.com", role: "USER" }
        );

        const userToken = jwt.sign({ id: "u-user" }, process.env.JWT_SECRET);
        const forbiddenRes = await fetch(`${baseUrl}/api/requests/pending`, {
            headers: { Authorization: `Bearer ${userToken}` },
        });
        assert.equal(forbiddenRes.status, 403);

        mock.method(CreditRequest, "find", () => ({
            sort: () => ({
                lean: async () => [{ _id: "req-1", status: "PENDING", amount: 50 }],
            }),
        }));
        const adminToken = jwt.sign({ id: "u-admin" }, process.env.JWT_SECRET);
        const adminRes = await fetch(`${baseUrl}/api/requests/pending`, {
            headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(adminRes.status, 200);
        const adminBody = await adminRes.json();
        assert.equal(adminBody.requests.length, 1);
    });

    it("/entity/profile GET and POST require auth, verify EIP-191 ownership, and persist via model", async () => {
        const wallet = ethers.Wallet.createRandom();
        const otherWallet = ethers.Wallet.createRandom();
        const validAccountId = hashAccountId(wallet.address);

        mock.method(EntityProfile, "findOne", async ({ accountId }) =>
            accountId === validAccountId ? { businessName: "SolarGrid Inc" } : null
        );

        const foundRes = await fetch(`${baseUrl}/entity/profile/${validAccountId}`);
        assert.equal(foundRes.status, 200);
        assert.deepEqual(await foundRes.json(), { exists: true, businessName: "SolarGrid Inc" });

        const missingRes = await fetch(`${baseUrl}/entity/profile/${"b".repeat(64)}`);
        assert.equal(missingRes.status, 200);
        assert.deepEqual(await missingRes.json(), { exists: false });

        // Unauthenticated POST is rejected
        const unauthRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId: validAccountId, businessName: "SolarGrid Inc" }),
        });
        assert.equal(unauthRes.status, 401);

        mock.method(User, "findById", async () => ({
            _id: "u-profile",
            email: "profile@example.com",
            role: "USER",
        }));
        const token = jwt.sign({ id: "u-profile" }, process.env.JWT_SECRET);

        const badHexRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                accountId: "short",
                businessName: "SolarGrid",
                walletAddress: wallet.address,
                signature: "0x1234",
            }),
        });
        assert.equal(badHexRes.status, 400);

        const validMessage = buildProfileSignatureMessage(validAccountId, "SolarGrid Inc");
        const forgedSig = await otherWallet.signMessage(validMessage);
        const forgedRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                accountId: validAccountId,
                businessName: "SolarGrid Inc",
                walletAddress: wallet.address,
                signature: forgedSig,
            }),
        });
        assert.equal(forgedRes.status, 403);

        mock.method(EntityProfile, "findOneAndUpdate", async ({ accountId }, { businessName }) => ({
            accountId,
            businessName,
        }));
        const validSig = await wallet.signMessage(validMessage);
        const upsertRes = await fetch(`${baseUrl}/entity/profile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                accountId: validAccountId,
                businessName: "SolarGrid Inc",
                walletAddress: wallet.address,
                signature: validSig,
            }),
        });
        assert.equal(upsertRes.status, 200);
        const upsertBody = await upsertRes.json();
        assert.equal(upsertBody.success, true);
        assert.equal(upsertBody.profile.businessName, "SolarGrid Inc");
    });
});
