/**
 * services/reportCheck/index.js
 *
 * Loads what the rules need, runs them and packs the result for storage.
 * Any failure becomes NOT_CHECKED. No path turns an error into a low risk level.
 */

import crypto from 'node:crypto';
import CreditRequest from '../../models/CreditRequest.js';
import logger from '../../utils/logger.js';
import { checkReport } from './checkReport.js';
import config from './config.json' with { type: 'json' };

const TIMEOUT_MS = 5000;
const HISTORY_LIMIT = 60;

/** Used to tell whether a second check is worse than the first. */
export const SEVERITY = { LOW: 0, MEDIUM: 1, HIGH: 2, NOT_CHECKED: 3 };

function toRuleInput(request) {
    return {
        id: String(request._id),
        approved: request.status === 'APPROVED',
        ...request.report,
        debtKg: request.calculation.debtKg,
        creditKg: request.calculation.creditKg,
        preview: request.preview ?? null,
    };
}

async function loadHistory(request, CreditRequestModel) {
    const { facilityKey, evidence } = request.report;
    const others = { _id: { $ne: request._id }, schemaVersion: 2, status: { $ne: 'REJECTED' } };

    const facilityReports = await CreditRequestModel
        .find({ ...others, entityAddress: request.entityAddress, 'report.facilityKey': facilityKey })
        .sort({ 'report.periodStart': -1 })
        .limit(HISTORY_LIMIT)
        .lean();

    // A file fingerprint is compared across all companies. A written reference such as
    // "Bill 2026-10" is only meaningful within one company.
    const sameEvidence = [];
    if (evidence?.sha256) sameEvidence.push({ 'report.evidence.sha256': evidence.sha256 });
    if (evidence?.reference) {
        sameEvidence.push({ entityAddress: request.entityAddress, 'report.evidence.reference': evidence.reference });
    }
    const evidenceMatches = sameEvidence.length
        ? await CreditRequestModel.find({ ...others, $or: sameEvidence }).sort({ createdAt: 1 }).limit(1).lean()
        : [];

    return {
        facilityReports: facilityReports.map(toRuleInput),
        evidenceMatches: evidenceMatches.map(toRuleInput),
    };
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The check took longer than ${ms} ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** @param {'SUBMIT' | 'APPROVE'} trigger */
export async function runReportCheck(requestOrDocument, trigger, {
    CreditRequestModel = CreditRequest,
    checkFn = checkReport,
    timeoutMs = TIMEOUT_MS,
    log = logger,
} = {}) {
    // A Mongoose document hides its values behind getters, and copying it with ... would lose them.
    const request = requestOrDocument.toObject?.() ?? requestOrDocument;
    const base = {
        checkId: crypto.randomUUID(),
        checkVersion: config.version,
        factorSetVersion: request.calculation?.factorSetVersion ?? null,
        ranAt: new Date(),
        trigger,
    };
    const notChecked = (message) => ({ ...base, level: 'NOT_CHECKED', reasons: [], skipped: [], error: message });

    if (request.schemaVersion !== 2) return notChecked('Older request without activity data.');
    try {
        const history = await withTimeout(loadHistory(request, CreditRequestModel), timeoutMs);
        return { ...base, ...checkFn(toRuleInput(request), history, config), error: null };
    } catch (err) {
        log.error({ err: err.message, requestId: String(request._id) }, '[Check] The report check failed');
        return notChecked('The automatic check failed. See the server log.');
    }
}
