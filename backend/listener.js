/**
 * backend/listener.js
 *
 * Thin lifecycle wrapper around src/services/chainSync.js preserving the
 * startListeners / stopListeners exports expected by index.js and tests.
 */

import 'dotenv/config';
import { createChainIndexer } from './src/services/chainSync.js';

let activeIndexer = null;

export function startListeners(onEvent, options = {}) {
    if (!process.env.RPC_URL) {
        throw new Error('RPC_URL environment variable is required');
    }
    if (!process.env.CARBON_CREDIT_TOKEN_ADDRESS || !process.env.MARKETPLACE_ADDRESS) {
        throw new Error('Contract addresses are required to start listeners');
    }

    console.log('[Listener] Attaching incremental chain indexer & listeners...');

    activeIndexer = createChainIndexer({
        rpcUrl: process.env.RPC_URL,
        tokenAddress: process.env.CARBON_CREDIT_TOKEN_ADDRESS,
        marketplaceAddress: process.env.MARKETPLACE_ADDRESS,
        startBlock: Number(process.env.START_BLOCK) || 0,
        onEvent,
        ...options,
    });
    activeIndexer.start();

    console.log('[Listener] All listeners active ✓');
    return activeIndexer;
}

export async function stopListeners() {
    console.log('[Listener] Removing listeners...');
    if (activeIndexer) {
        const indexer = activeIndexer;
        activeIndexer = null;
        await indexer.stop();
    }
}
