/**
 * models/CreditRequest.js
 *
 * One activity report waiting for an admin's decision.
 *
 * Version 2 (now): `report` holds what the user entered, `calculation` what the server worked out
 * from it, `checks` what the automatic check said, `decision` what an admin decided, and `legs` the
 * blockchain transactions that followed. It is one document so that each step is one atomic update.
 *
 * Version 1 (older documents, no schemaVersion): only `type`, `amount` and `reason`. They stay
 * readable and can still be decided by hand.
 */

import mongoose from 'mongoose';

const isVersion1 = function () {
    return this.schemaVersion !== 2;
};
const amountText = { type: String, default: null }; // decimal text, so "12.10" stays exactly that

const ReportSchema = new mongoose.Schema(
    {
        facilityName: { type: String, required: true },
        facilityKey: { type: String, required: true },
        periodStart: { type: Date, required: true },
        periodEnd: { type: Date, required: true },
        // null means "not reported"; "0" means "reported as zero"
        activities: {
            gridElectricityKwh: amountText,
            dieselLitres: amountText,
            vehicleKm: amountText,
            otherDirectCo2eKg: amountText,
            solarKwh: amountText,
            solarCapacityKw: amountText,
            recycledKg: amountText,
            treesPlanted: amountText,
        },
        otherDirectNote: { type: String, default: null },
        evidence: {
            reference: { type: String, default: null },
            sha256: { type: String, default: null },
        },
    },
    { _id: false }
);

const LegSchema = new mongoose.Schema(
    {
        type: { type: String, enum: ['DEBT', 'CREDIT'], required: true },
        amount: { type: Number, required: true, min: 1 },
        state: { type: String, enum: ['PENDING', 'SENT', 'CONFIRMED'], default: 'PENDING' },
        txHash: { type: String, default: null },
        nonce: { type: Number, default: null },
        rawTx: { type: String, default: null }, // the signed transaction, kept only until it is confirmed
    },
    { _id: false }
);

const CreditRequestSchema = new mongoose.Schema(
    {
        schemaVersion: { type: Number, default: 1, immutable: true },
        entityAddress: { type: String, required: true, lowercase: true, trim: true },

        report: { type: ReportSchema, default: undefined, immutable: true },
        calculation: {
            type: new mongoose.Schema(
                {
                    factorSetVersion: String,
                    factorsUsed: mongoose.Schema.Types.Mixed,
                    debtKg: Number,
                    creditKg: Number,
                },
                { _id: false }
            ),
            default: undefined,
            immutable: true,
        },
        preview: { type: mongoose.Schema.Types.Mixed, default: null, immutable: true },
        checks: { type: [mongoose.Schema.Types.Mixed], default: [] },
        decision: { type: mongoose.Schema.Types.Mixed, default: null }, // { action, by, at, reason, checkId, level }
        legs: { type: [LegSchema], default: [] },

        // Version 1 only
        type: { type: String, enum: ['CREDIT', 'DEBT'], required: isVersion1 },
        amount: { type: Number, required: isVersion1, min: 1 },
        reason: { type: String, required: isVersion1, trim: true, maxlength: 500 },

        status: {
            type: String,
            // FAILED is no longer set. It exists on older documents.
            enum: ['PENDING', 'PROCESSING', 'NEEDS_CHECK', 'APPROVED', 'REJECTED', 'FAILED'],
            default: 'PENDING',
        },
        lastError: { type: String, default: null },
        submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        reviewedAt: { type: Date, default: null },
        rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
        txHash: { type: String, default: null },
    },
    { timestamps: true }
);

// Queue, "my requests", facility history and evidence lookups
CreditRequestSchema.index({ status: 1, createdAt: 1 });
CreditRequestSchema.index({ submittedBy: 1, createdAt: -1 });
CreditRequestSchema.index({ entityAddress: 1, 'report.facilityKey': 1, 'report.periodStart': -1 });
CreditRequestSchema.index({ 'report.evidence.sha256': 1 }, { sparse: true });

export default mongoose.model('CreditRequest', CreditRequestSchema);
