/**
 * backend/src/models/ChainEvent.js
 *
 * Idempotently indexed on-chain events from CarbonCreditToken and CarbonMarketplace.
 * Unique compound index { chainId, txHash, logIndex } prevents duplicates across
 * overlapping backfill ranges and WebSocket reconnects.
 */

import mongoose from 'mongoose';

const ChainEventSchema = new mongoose.Schema(
    {
        chainId: {
            type: Number,
            required: true,
        },
        contractAddress: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
        },
        eventName: {
            type: String,
            required: true,
            index: true,
            trim: true,
        },
        txHash: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
        },
        logIndex: {
            type: Number,
            required: true,
        },
        blockNumber: {
            type: Number,
            required: true,
            index: true,
        },
        blockTimestamp: {
            type: Number,
            default: null,
        },
        args: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        participants: {
            type: [String],
            default: [],
        },
    },
    { timestamps: true }
);

ChainEventSchema.index({ chainId: 1, txHash: 1, logIndex: 1 }, { unique: true });
ChainEventSchema.index({ chainId: 1, participants: 1, blockNumber: -1 });
ChainEventSchema.index({ chainId: 1, blockNumber: -1 });

export default mongoose.model('ChainEvent', ChainEventSchema);
