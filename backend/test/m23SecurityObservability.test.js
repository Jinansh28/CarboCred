import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import mongoose from "mongoose";
import { validateEnv } from "../src/config/env.js";
import { createErrorHandler } from "../src/middleware/errorHandler.js";
import { createAuthRateLimiter, createApiRateLimiter } from "../src/middleware/rateLimiters.js";
import { createReadinessHandler } from "../src/middleware/readiness.js";
import {
    app,
    boot,
    getReadCreditTokenContract,
    resetReadCreditTokenContract,
    resetShutdownForTest,
    shutdown,
} from "../index.js";
import { resetSigner, setSignerForTest } from "../signer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, "..");

const VALID_ENV = {
    PORT: "4000",
    MONGO_URI: "mongodb://127.0.0.1:27017/carbocred",
    RPC_URL: "ws://127.0.0.1:8545",
    BACKEND_PRIVATE_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    CARBON_CREDIT_TOKEN_ADDRESS: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    MARKETPLACE_ADDRESS: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
    JWT_SECRET: "a-very-strong-jwt-secret-key",
    CORS_ORIGIN: "http://localhost:3000, https://app.carbocred.io",
};

async function startTempServer(expressApp) {
    const srv = http.createServer(expressApp);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address();
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => srv.close(resolve)),
    };
}

describe("M2.3 Security, Env Validation, Rate Limiting & Observability", () => {
    const savedEnv = {
        RPC_URL: process.env.RPC_URL,
        CARBON_CREDIT_TOKEN_ADDRESS: process.env.CARBON_CREDIT_TOKEN_ADDRESS,
    };

    afterEach(() => {
        mock.restoreAll();
        resetSigner();
        resetReadCreditTokenContract();
        resetShutdownForTest();
        if (savedEnv.RPC_URL === undefined) delete process.env.RPC_URL;
        else process.env.RPC_URL = savedEnv.RPC_URL;
        if (savedEnv.CARBON_CREDIT_TOKEN_ADDRESS === undefined) {
            delete process.env.CARBON_CREDIT_TOKEN_ADDRESS;
        } else {
            process.env.CARBON_CREDIT_TOKEN_ADDRESS = savedEnv.CARBON_CREDIT_TOKEN_ADDRESS;
        }
    });

    it("validateEnv() parses valid env with defaults and rejects invalid fields", () => {
        const parsed = validateEnv({
            MONGO_URI: VALID_ENV.MONGO_URI,
            RPC_URL: "https://sepolia.example.com",
            BACKEND_PRIVATE_KEY: VALID_ENV.BACKEND_PRIVATE_KEY,
            CARBON_CREDIT_TOKEN_ADDRESS: VALID_ENV.CARBON_CREDIT_TOKEN_ADDRESS,
            JWT_SECRET: VALID_ENV.JWT_SECRET,
        });
        assert.equal(parsed.PORT, 4000);
        assert.equal(parsed.CORS_ORIGIN, "http://localhost:3000");
        assert.deepEqual(parsed.CORS_ORIGINS, ["http://localhost:3000"]);
        assert.equal(parsed.MARKETPLACE_ADDRESS, undefined);

        const customParsed = validateEnv({ ...VALID_ENV, PORT: "4555" });
        assert.equal(customParsed.PORT, 4555);
        assert.deepEqual(customParsed.CORS_ORIGINS, [
            "http://localhost:3000",
            "https://app.carbocred.io",
        ]);

        const badCases = [
            { field: "MONGO_URI", override: { MONGO_URI: "" } },
            { field: "RPC_URL", override: { RPC_URL: "ftp://invalid.local" } },
            { field: "RPC_URL", override: { RPC_URL: "not-a-url" } },
            { field: "BACKEND_PRIVATE_KEY", override: { BACKEND_PRIVATE_KEY: "0x1234" } },
            { field: "BACKEND_PRIVATE_KEY", override: { BACKEND_PRIVATE_KEY: `0x${"0".repeat(64)}` } },
            { field: "CARBON_CREDIT_TOKEN_ADDRESS", override: { CARBON_CREDIT_TOKEN_ADDRESS: "0xdead" } },
            { field: "MARKETPLACE_ADDRESS", override: { MARKETPLACE_ADDRESS: "bad-address" } },
            { field: "JWT_SECRET", override: { JWT_SECRET: "short" } },
            { field: "JWT_SECRET", override: { JWT_SECRET: "REPLACE_WITH_A_LONG_RANDOM_SECRET" } },
            { field: "JWT_SECRET", override: { JWT_SECRET: "carbocred-local-docker-dev-jwt-secret-change-me" } },
            { field: "TRUST_PROXY", override: { TRUST_PROXY: "true" } },
            { field: "TRUST_PROXY", override: { TRUST_PROXY: "-1" } },
        ];

        for (const { field, override } of badCases) {
            assert.throws(
                () => validateEnv({ ...VALID_ENV, ...override }),
                /Invalid environment configuration/,
                `Expected validateEnv to reject invalid ${field}`
            );
        }
    });

    it("boot() awaits DB before listening and exits cleanly on invalid env or DB failure", async () => {
        const callOrder = [];
        const exitCodes = [];

        const invalidRes = await boot({
            rawEnv: { MONGO_URI: "" },
            connectDbFn: async () => {
                callOrder.push("connect");
            },
            startServerFn: () => {
                callOrder.push("listen");
            },
            exitFn: (code) => exitCodes.push(code),
        });
        assert.equal(invalidRes, null);
        assert.deepEqual(exitCodes, [1]);
        assert.deepEqual(callOrder, []);

        // DB failure prevents server from starting
        exitCodes.length = 0;
        const dbFailRes = await boot({
            rawEnv: VALID_ENV,
            connectDbFn: async () => {
                callOrder.push("connect-fail");
                throw new Error("ECONNREFUSED");
            },
            startServerFn: () => {
                callOrder.push("listen-should-not-run");
            },
            exitFn: (code) => exitCodes.push(code),
        });
        assert.equal(dbFailRes, null);
        assert.deepEqual(exitCodes, [1]);
        assert.deepEqual(callOrder, ["connect-fail"]);

        // Happy path orders DB connect strictly before startServer
        exitCodes.length = 0;
        callOrder.length = 0;
        const fakeServer = { listening: true };
        const okRes = await boot({
            rawEnv: VALID_ENV,
            connectDbFn: async (uri) => {
                assert.equal(uri, VALID_ENV.MONGO_URI);
                await new Promise((r) => setTimeout(r, 15));
                callOrder.push("connect-ok");
            },
            startServerFn: (port) => {
                assert.equal(port, 4000);
                callOrder.push("listen-ok");
                return fakeServer;
            },
            exitFn: (code) => exitCodes.push(code),
        });
        assert.equal(okRes, fakeServer);
        assert.deepEqual(exitCodes, []);
        assert.deepEqual(callOrder, ["connect-ok", "listen-ok"]);
    });

    it("boot() trusts no proxy by default and the configured number of hops when set", async () => {
        const start = (extra) => boot({
            rawEnv: { ...VALID_ENV, ...extra },
            connectDbFn: async () => {},
            startServerFn: () => ({}),
            exitFn: () => assert.fail("boot should not exit"),
        });
        const clientIp = async () => {
            const probe = express();
            probe.set("trust proxy", app.get("trust proxy"));
            probe.get("/ip", (req, res) => res.json({ ip: req.ip }));
            const srv = await startTempServer(probe);
            try {
                const res = await fetch(`${srv.baseUrl}/ip`, {
                    headers: { "X-Forwarded-For": "203.0.113.7" },
                });
                return (await res.json()).ip;
            } finally {
                await srv.close();
            }
        };

        try {
            await start({});
            assert.notEqual(await clientIp(), "203.0.113.7", "a client must not choose its own IP");

            await start({ TRUST_PROXY: "1" });
            assert.equal(await clientIp(), "203.0.113.7");
        } finally {
            app.set("trust proxy", false);
        }
    });

    it("spawning node index.js with invalid env exits non-zero cleanly", async () => {
        const child = spawn(process.execPath, ["index.js"], {
            cwd: backendDir,
            env: {
                ...process.env,
                MONGO_URI: "",
                RPC_URL: "invalid",
                BACKEND_PRIVATE_KEY: "bad",
                CARBON_CREDIT_TOKEN_ADDRESS: "bad",
                JWT_SECRET: "short",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });

        const exitCode = await new Promise((resolve) => {
            child.on("close", resolve);
        });
        assert.notEqual(exitCode, 0);
    });

    it("unified error middleware masks 500 errors, logs internally, and returns 400 on invalid JSON", async () => {
        const loggedErrors = [];
        const fakeLogger = {
            warn: () => {},
            error: (meta, msg) => loggedErrors.push({ meta, msg }),
        };

        const testApp = express();
        testApp.use(express.json({ limit: "100kb" }));
        testApp.post("/echo", (req, res) => res.json({ ok: true, body: req.body }));
        testApp.get("/boom", (_req, _res, next) => {
            next(new Error("mongodb+srv://secret-user:secret-pass@cluster.invalid/db"));
        });
        testApp.use(createErrorHandler({ log: fakeLogger }));

        const srv = await startTempServer(testApp);
        try {
            // Malformed JSON -> 400
            const badJsonRes = await fetch(`${srv.baseUrl}/echo`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{not valid json",
            });
            assert.equal(badJsonRes.status, 400);
            const badJsonBody = await badJsonRes.json();
            assert.deepEqual(badJsonBody, { success: false, error: "Invalid JSON payload." });

            // Internal error -> masked 500 with no internal string or stack trace leaked
            const boomRes = await fetch(`${srv.baseUrl}/boom`);
            assert.equal(boomRes.status, 500);
            const boomText = await boomRes.text();
            assert.equal(boomText.includes("secret-pass"), false);
            assert.equal(boomText.includes("mongodb+srv"), false);
            assert.deepEqual(JSON.parse(boomText), {
                success: false,
                error: "Internal server error.",
            });
            assert.equal(loggedErrors.length, 1);
            assert.match(loggedErrors[0].meta.err.message, /secret-pass/);
        } finally {
            await srv.close();
        }
    });

    it("GET /position/:address masks upstream RPC failures via unified error middleware", async () => {
        process.env.RPC_URL = "ws://127.0.0.1:8545";
        process.env.CARBON_CREDIT_TOKEN_ADDRESS = VALID_ENV.CARBON_CREDIT_TOKEN_ADDRESS;
        setSignerForTest({
            provider: {
                call: async () => {
                    throw new Error("internal alchemy key abc123 leaked");
                },
            },
        });

        const srv = await startTempServer(app);
        try {
            const res = await fetch(`${srv.baseUrl}/position/${VALID_ENV.CARBON_CREDIT_TOKEN_ADDRESS}`);
            assert.equal(res.status, 500);
            const body = await res.json();
            assert.deepEqual(body, { success: false, error: "Internal server error." });
        } finally {
            await srv.close();
        }
    });

    it("getReadCreditTokenContract() caches module-scoped Contract instance across calls", () => {
        process.env.RPC_URL = "ws://127.0.0.1:8545";
        process.env.CARBON_CREDIT_TOKEN_ADDRESS = VALID_ENV.CARBON_CREDIT_TOKEN_ADDRESS;
        setSignerForTest({ provider: {} });

        const c1 = getReadCreditTokenContract();
        const c2 = getReadCreditTokenContract();
        assert.equal(c1, c2);
        assert.equal(c1.target, VALID_ENV.CARBON_CREDIT_TOKEN_ADDRESS);
    });

    it("rate limiters return 429 once request limit is exceeded", async () => {
        const testApp = express();
        testApp.use("/auth", createAuthRateLimiter({ limit: 2, windowMs: 60_000 }), (_req, res) =>
            res.json({ ok: true })
        );
        testApp.use("/api/requests", createApiRateLimiter({ limit: 3, windowMs: 60_000 }), (_req, res) =>
            res.json({ ok: true })
        );

        const srv = await startTempServer(testApp);
        try {
            assert.equal((await fetch(`${srv.baseUrl}/auth/ping`)).status, 200);
            assert.equal((await fetch(`${srv.baseUrl}/auth/ping`)).status, 200);
            const authLimited = await fetch(`${srv.baseUrl}/auth/ping`);
            assert.equal(authLimited.status, 429);
            const authBody = await authLimited.json();
            assert.equal(authBody.success, false);

            assert.equal((await fetch(`${srv.baseUrl}/api/requests/ping`)).status, 200);
            assert.equal((await fetch(`${srv.baseUrl}/api/requests/ping`)).status, 200);
            assert.equal((await fetch(`${srv.baseUrl}/api/requests/ping`)).status, 200);
            const apiLimited = await fetch(`${srv.baseUrl}/api/requests/ping`);
            assert.equal(apiLimited.status, 429);
        } finally {
            await srv.close();
        }
    });

    it("GET /ready reports 200 when DB + RPC are healthy and 503 when either is down", async () => {
        let dbHealthy = true;
        let rpcBehavior = async () => 128;

        const testApp = express();
        testApp.get(
            "/ready",
            createReadinessHandler({
                checkDb: () => dbHealthy,
                getBlockNumber: () => rpcBehavior(),
                timeoutMs: 80,
                log: { warn: () => {} },
            })
        );

        const srv = await startTempServer(testApp);
        try {
            // Both up -> 200
            const okRes = await fetch(`${srv.baseUrl}/ready`);
            assert.equal(okRes.status, 200);
            assert.deepEqual(await okRes.json(), {
                status: "ready",
                db: "up",
                rpc: "up",
                blockNumber: 128,
            });

            // DB down -> 503
            dbHealthy = false;
            const dbDownRes = await fetch(`${srv.baseUrl}/ready`);
            assert.equal(dbDownRes.status, 503);
            assert.deepEqual(await dbDownRes.json(), {
                status: "not_ready",
                db: "down",
                rpc: "up",
            });

            // RPC error -> 503
            dbHealthy = true;
            rpcBehavior = async () => {
                throw new Error("RPC offline");
            };
            const rpcDownRes = await fetch(`${srv.baseUrl}/ready`);
            assert.equal(rpcDownRes.status, 503);
            assert.deepEqual(await rpcDownRes.json(), {
                status: "not_ready",
                db: "up",
                rpc: "down",
            });

            // RPC timeout -> 503
            rpcBehavior = () => new Promise(() => {});
            const rpcTimeoutRes = await fetch(`${srv.baseUrl}/ready`);
            assert.equal(rpcTimeoutRes.status, 503);
            assert.deepEqual(await rpcTimeoutRes.json(), {
                status: "not_ready",
                db: "up",
                rpc: "down",
            });
        } finally {
            await srv.close();
        }

        // Also test /ready mounted directly on app from index.js when DB is disconnected
        setSignerForTest({ provider: { getBlockNumber: async () => 99 } });
        const appSrv = await startTempServer(app);
        try {
            assert.notEqual(mongoose.connection.readyState, 1);
            const realReadyRes = await fetch(`${appSrv.baseUrl}/ready`);
            assert.equal(realReadyRes.status, 503);
            assert.deepEqual(await realReadyRes.json(), {
                status: "not_ready",
                db: "down",
                rpc: "up",
            });
        } finally {
            await appSrv.close();
        }
    });

    it("shutdown() is idempotent and stops listeners cleanly", async () => {
        let stopCalls = 0;
        let wsClosed = 0;
        const exits = [];
        const fakeWss = {
            clients: [],
            close(cb) {
                wsClosed += 1;
                cb();
            },
        };
        const fakeHttpServer = { listening: false };

        await Promise.all([
            shutdown("SIGINT", {
                stopListenersFn: async () => {
                    stopCalls += 1;
                },
                disconnectDbFn: async () => {},
                exitFn: (code) => exits.push(code),
                wsServer: fakeWss,
                httpServer: fakeHttpServer,
            }),
            shutdown("SIGTERM", {
                stopListenersFn: async () => {
                    stopCalls += 1;
                },
                disconnectDbFn: async () => {},
                exitFn: (code) => exits.push(code),
                wsServer: fakeWss,
                httpServer: fakeHttpServer,
            }),
        ]);

        assert.equal(stopCalls, 1);
        assert.equal(wsClosed, 1);
        assert.deepEqual(exits, [0]);
    });
});
