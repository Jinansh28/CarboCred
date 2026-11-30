/**
 * backend/src/middleware/readiness.js
 *
 * Readiness probe handler verifying both MongoDB connection state and RPC liveness.
 */

import mongoose from 'mongoose';
import { getProvider } from '../../signer.js';
import logger from '../utils/logger.js';

function withTimeout(promise, timeoutMs) {
    let timerId;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(
            () => reject(new Error(`Readiness RPC check timed out after ${timeoutMs}ms`)),
            timeoutMs
        );
        if (typeof timerId.unref === 'function') timerId.unref();
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
        clearTimeout(timerId);
    });
}

export function createReadinessHandler({
    checkDb = () => mongoose.connection.readyState === 1,
    getBlockNumber = () => getProvider().getBlockNumber(),
    timeoutMs = 3000,
    log = logger,
} = {}) {
    return async function readinessHandler(_req, res) {
        let dbUp = false;
        try {
            dbUp = Boolean(await checkDb());
        } catch (err) {
            log.warn({ err }, '[Ready] Database readiness check failed');
            dbUp = false;
        }

        let rpcUp = false;
        let blockNumber = null;
        try {
            const rawBlock = await withTimeout(Promise.resolve().then(() => getBlockNumber()), timeoutMs);
            const parsedBlock = typeof rawBlock === 'bigint' ? Number(rawBlock) : rawBlock;
            if (typeof parsedBlock === 'number' && Number.isFinite(parsedBlock)) {
                blockNumber = parsedBlock;
                rpcUp = true;
            }
        } catch (err) {
            log.warn({ err }, '[Ready] RPC readiness check failed');
            rpcUp = false;
        }

        if (dbUp && rpcUp) {
            return res.status(200).json({
                status: 'ready',
                db: 'up',
                rpc: 'up',
                blockNumber,
            });
        }

        return res.status(503).json({
            status: 'not_ready',
            db: dbUp ? 'up' : 'down',
            rpc: rpcUp ? 'up' : 'down',
        });
    };
}
