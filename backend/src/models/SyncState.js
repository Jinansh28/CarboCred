/**
 * backend/src/models/SyncState.js
 *
 * Persists incremental block-sync watermarks per chain & contract key.
 */

import mongoose from 'mongoose';

const SyncStateSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            required: true,
            unique: true,
            trim: true,
        },
        chainId: {
            type: Number,
            required: true,
        },
        lastSyncedBlock: {
            type: Number,
            default: -1,
        },
        // Tells a restarted local chain apart from the one that was read before
        lastSyncedHash: {
            type: String,
            default: null,
        },
    },
    { timestamps: true }
);

export default mongoose.model('SyncState', SyncStateSchema);
