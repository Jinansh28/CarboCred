/**
 * index.js — CarboCred Backend Server
 *
 * Architecture:
 *   ┌─────────────────────────────────────────────────┐
 *   │  Ethereum RPC (Alchemy/Infura WSS)              │
 *   │         ↓  contract events                      │
 *   │  listener.js  ──→  broadcast()                  │
 *   │                        ↓                        │
 *   │  WebSocket Server  (ws://:4000)                 │
 *   │    → all connected frontend clients             │
 *   │                                                 │
 *   │  HTTP REST API  (http://:4000)                  │
 *   │    POST /auth/register    → create account      │
 *   │    POST /auth/login       → returns JWT         │
 *   │    GET  /auth/me          → current user        │
 *   │    GET  /position/:address → on-chain read      │
 *   │    POST /api/requests      → queue (auth)       │
 *   │    GET  /api/requests/pending → admin only      │
 *   │    POST /api/requests/:id/approve → admin only  │
 *   │    GET  /health           → liveness probe      │
 *   │    GET  /ready            → DB + RPC readiness  │
 *   └─────────────────────────────────────────────────┘
 *
 * No mutable state is stored locally for balances.
 * All reads go directly to the blockchain.
 */

import dotenv from "dotenv";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { WebSocketServer } from "ws";
import { ethers } from "ethers";
import mongoose from "mongoose";
import helmet from "helmet";
import cors from "cors";
import logger from "./src/utils/logger.js";
import { parseCorsOrigins, validateEnv } from "./src/config/env.js";
import { createAuthRateLimiter, createApiRateLimiter } from "./src/middleware/rateLimiters.js";
import errorHandler from "./src/middleware/errorHandler.js";
import { createReadinessHandler } from "./src/middleware/readiness.js";
import { startListeners, stopListeners } from "./listener.js";
import { getProvider } from "./signer.js";
import authRoutes from "./src/routes/auth.routes.js";
import entityProfileRoutes from "./src/routes/entityProfile.routes.js";
import creditRequestRoutes from "./src/routes/creditRequest.routes.js";
import eventsRoutes from "./src/routes/events.routes.js";
import currentFactors from "./src/factors/index.js";
import approvalService from "./src/services/approvalService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, ".env") });

const DEFAULT_PORT = process.env.PORT || 4000;

const CREDIT_TOKEN_READ_ABI = [
    "function getPosition(address) view returns (uint256 credits, uint256 debt)",
    "function netCredits(address) view returns (int256)",
];

let readCreditTokenContract = null;
let readContractKey = null;

/**
 * Returns a module-scoped read-only CarbonCreditToken Contract instance,
 * initialized lazily so importing index.js in tests does not require env vars.
 */
export function getReadCreditTokenContract() {
    const tokenAddress = process.env.CARBON_CREDIT_TOKEN_ADDRESS;
    if (!tokenAddress || !ethers.isAddress(tokenAddress)) {
        throw new Error("CARBON_CREDIT_TOKEN_ADDRESS must be a valid Ethereum address");
    }
    const rpcUrl = process.env.RPC_URL || "";
    const cacheKey = `${tokenAddress.toLowerCase()}::${rpcUrl}`;

    if (!readCreditTokenContract || readContractKey !== cacheKey) {
        readCreditTokenContract = new ethers.Contract(
            tokenAddress,
            CREDIT_TOKEN_READ_ABI,
            getProvider()
        );
        readContractKey = cacheKey;
    }

    return readCreditTokenContract;
}

export function resetReadCreditTokenContract() {
    readCreditTokenContract = null;
    readContractKey = null;
}

export function createCorsOptions(getAllowedOrigins = () => parseCorsOrigins(process.env.CORS_ORIGIN)) {
    return {
        origin(requestOrigin, callback) {
            if (!requestOrigin) {
                return callback(null, true);
            }
            const allowed = getAllowedOrigins();
            if (allowed.includes("*") || allowed.includes(requestOrigin)) {
                return callback(null, true);
            }
            return callback(null, false);
        },
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
    };
}

// ── Express HTTP server ───────────────────────────────────────────────────
export const app = express();
export const server = http.createServer(app);

// ── Database ──────────────────────────────────────────────────────────────
export async function connectDatabase(uri = process.env.MONGO_URI) {
    if (!uri) {
        throw new Error("MONGO_URI is required to connect to MongoDB");
    }
    const conn = await mongoose.connect(uri);
    logger.info("[DB] Connected to MongoDB");
    return conn;
}

app.use(helmet());
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: "100kb" }));

// ── WebSocket server ──────────────────────────────────────────────────────
// Clients only listen, so anything they send can be tiny.
export const WS_MAX_PAYLOAD_BYTES = 1024;
const WS_MAX_CLIENTS = 500;

export const wss = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD_BYTES });
const clients = new Set();

export function handleWsConnection(ws, { maxClients = WS_MAX_CLIENTS } = {}) {
    // Without this listener, one malformed frame is an uncaught error that stops the process.
    // The ws library closes the bad connection itself, which then triggers "close" below.
    ws.on("error", (err) => {
        logger.warn({ code: err.code, message: err.message }, "[WS] Client error");
    });

    if (clients.size >= maxClients) {
        ws.close(1013, "Server is at capacity");
        return;
    }

    clients.add(ws);
    logger.info({ clients: clients.size }, "[WS] Client connected");

    ws.send(JSON.stringify({ type: "connected", message: "CarboCred live feed active" }));

    ws.on("close", () => {
        clients.delete(ws);
        logger.info({ clients: clients.size }, "[WS] Client disconnected");
    });
}

wss.on("connection", (ws) => handleWsConnection(ws));

/**
 * Broadcast a parsed blockchain event to all connected WebSocket clients.
 * @param {object} eventData  Structured event object from listener.js.
 */
export function broadcast(eventData) {
    const payload = JSON.stringify(eventData);
    for (const client of clients) {
        if (client.readyState === 1 /* OPEN */) {
            client.send(payload);
        }
    }
}

// ── REST API ──────────────────────────────────────────────────────────────

/**
 * GET /position/:address
 * Read the on-chain credit/debt position of an entity.
 * Returns: { credits, debt, netCredits }
 * No local database — reads directly from CarbonCreditToken.
 */
app.get("/position/:address", async (req, res, next) => {
    try {
        const { address } = req.params;
        if (!ethers.isAddress(address)) {
            return res.status(400).json({ error: "Invalid Ethereum address" });
        }

        const contract = getReadCreditTokenContract();
        const [credits, debt] = await contract.getPosition(address);
        const net = await contract.netCredits(address);

        res.json({
            address,
            credits: credits.toString(),
            debt: debt.toString(),
            netCredits: net.toString(),
        });
    } catch (err) {
        return next(err);
    }
});

// ── Auth Routes (rate-limited) ────────────────────────────────────────────
app.use("/auth", createAuthRateLimiter(), authRoutes);

// ── Identity Routes ───────────────────────────────────────────────────────
app.use("/entity", entityProfileRoutes);

// ── Credit Request Routes (rate-limited) ──────────────────────────────────
app.use("/api/requests", createApiRateLimiter(), creditRequestRoutes);

// ── Emission factors (public) ─────────────────────────────────────────────
// The page uses them for its preview. The amounts that count are calculated on the server.
app.get("/api/factors/current", (_req, res) => res.json({ success: true, factorSet: currentFactors }));

// ── Indexed Event Query Routes (public, read-only) ────────────────────────
// Public and polled by every open page, so it allows more calls than the other limits.
app.use("/api/events", createApiRateLimiter({ windowMs: 60_000, limit: 120 }), eventsRoutes);

// ── Liveness & Readiness Probes ───────────────────────────────────────────
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get("/ready", createReadinessHandler());

// ── 404 & Unified Error Middleware ────────────────────────────────────────
app.use((_req, res) => {
    res.status(404).json({ success: false, error: "Not found." });
});
app.use(errorHandler);

// ── Lifecycle & Graceful Shutdown ─────────────────────────────────────────
let signalsAttached = false;
let shutdownPromise = null;
let recoveryTimer = null;

const RECOVERY_INTERVAL_MS = 60_000;

/** Finishes approvals that an earlier stop or a slow network left behind, now and every minute. */
export function startApprovalRecovery(service = approvalService, intervalMs = RECOVERY_INTERVAL_MS) {
    const recover = () => service.recoverAll().catch((err) => {
        logger.error({ err: err.message }, "[Approvals] Recovery could not run; will retry");
    });
    clearInterval(recoveryTimer);
    recoveryTimer = setInterval(recover, intervalMs);
    recoveryTimer.unref();
    return recover();
}

export function shutdown(
    signal = "SIGTERM",
    {
        timeoutMs = 10_000,
        exitFn = (code) => process.exit(code),
        stopListenersFn = stopListeners,
        waitForApprovalsFn = () => approvalService.whenIdle(),
        disconnectDbFn = () => mongoose.disconnect(),
        wsServer = wss,
        httpServer = server,
    } = {}
) {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    shutdownPromise = (async () => {
        logger.info({ signal }, "[Server] Graceful shutdown initiated");
        const forceTimer = setTimeout(() => {
            logger.error({ signal }, "[Server] Shutdown timed out; forcing exit");
            exitFn(1);
        }, timeoutMs);
        if (typeof forceTimer.unref === "function") forceTimer.unref();

        try {
            clearInterval(recoveryTimer);
            // Cutting an approval off is safe, but finishing it saves the admin a wait.
            await waitForApprovalsFn();
            await stopListenersFn().catch((err) => {
                logger.warn({ err }, "[Server] Error stopping blockchain listeners");
            });

            if (wsServer) {
                for (const client of wsServer.clients) {
                    try {
                        client.close(1001, "Server shutting down");
                    } catch {
                        client.terminate();
                    }
                }
                await new Promise((resolve) => wsServer.close(() => resolve()));
            }

            if (httpServer?.listening) {
                await new Promise((resolve, reject) => {
                    httpServer.close((err) => (err ? reject(err) : resolve()));
                });
            }

            if (mongoose.connection.readyState !== 0) {
                await disconnectDbFn();
            }

            clearTimeout(forceTimer);
            logger.info("[Server] Shutdown complete");
            exitFn(0);
        } catch (err) {
            clearTimeout(forceTimer);
            logger.error({ err }, "[Server] Error during shutdown");
            exitFn(1);
        }
    })();

    return shutdownPromise;
}

export function resetShutdownForTest() {
    shutdownPromise = null;
}

function attachShutdownSignals() {
    if (signalsAttached) return;
    signalsAttached = true;
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
}

export function startServer(port = DEFAULT_PORT) {
    attachShutdownSignals();

    server.listen(port, () => {
        logger.info({ port }, "CarboCred backend running");
        startApprovalRecovery();
        if (process.env.MARKETPLACE_ADDRESS) {
            startListeners(broadcast);
        } else {
            logger.warn("[Listener] MARKETPLACE_ADDRESS not set; skipping contract event listeners");
        }
    });

    return server;
}

export async function boot({
    rawEnv = process.env,
    validateEnvFn = validateEnv,
    connectDbFn = connectDatabase,
    startServerFn = startServer,
    exitFn = (code) => process.exit(code),
} = {}) {
    let env;
    try {
        env = validateEnvFn(rawEnv);
    } catch (err) {
        logger.fatal({ err }, "Invalid environment configuration — aborting startup");
        exitFn(1);
        return null;
    }

    try {
        // Rate limits are counted per IP, so Express must know how many proxies to look behind.
        app.set("trust proxy", env.TRUST_PROXY);
        await connectDbFn(env.MONGO_URI);
        return startServerFn(env.PORT);
    } catch (err) {
        logger.fatal({ err }, "Backend startup failed — aborting");
        await mongoose.disconnect().catch(() => {});
        exitFn(1);
        return null;
    }
}

const isMain = (() => {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
    } catch {
        return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
    }
})();

if (isMain) {
    await boot();
}
