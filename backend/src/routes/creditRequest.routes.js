/**
 * routes/creditRequest.routes.js
 *
 * All routes need a login:
 *   POST   /api/requests              submit an activity report for your own linked wallet
 *   GET    /api/requests/mine         your own requests
 *   GET    /api/requests/pending      admin: waiting for a decision, oldest first
 *   GET    /api/requests/attention    admin: approved, but not finished on-chain
 *   GET    /api/requests/:id          the full history of one request, for its submitter and admins
 *   POST   /api/requests/:id/approve  admin
 *   POST   /api/requests/:id/reject   admin
 */

import express from 'express';
import mongoose from 'mongoose';
import CreditRequest from '../models/CreditRequest.js';
import requireAuth from '../middleware/requireAuth.js';
import requireAdmin from '../middleware/requireAdmin.js';
import currentFactors from '../factors/index.js';
import { calculateReport } from '../services/reportCalculator.js';
import { parseSubmission } from '../services/reportInput.js';
import { runReportCheck, SEVERITY } from '../services/reportCheck/index.js';
import defaultApprovalService, { newLeg } from '../services/approvalService.js';
import logger from '../utils/logger.js';

const MIN_OVERRIDE_REASON = 20;
const NEEDS_REASON = new Set(['HIGH', 'NOT_CHECKED']);
const NEVER_SENT = '-legs.rawTx';

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

function parsePaging(query) {
    const page = Number.parseInt(query.page, 10);
    const limit = Number.parseInt(query.limit, 10);
    return {
        page: page >= 1 ? page : 1,
        limit: limit >= 1 ? Math.min(limit, 50) : 20,
    };
}

function parseReason(body) {
    const raw = body?.reason ?? body?.rejectionReason;
    return typeof raw === 'string' ? raw.trim() : '';
}

export function createCreditRequestRouter({
    CreditRequestModel = CreditRequest,
    approvalService = defaultApprovalService,
    runCheck = runReportCheck,
    log = logger,
} = {}) {
    const router = express.Router();
    router.use(requireAuth);

    const fail = (res, status, error, extra = {}) => res.status(status).json({ success: false, error, ...extra });

    async function sendPage(req, res, filter, sort, fields) {
        const { page, limit } = parsePaging(req.query);
        const [requests, total] = await Promise.all([
            CreditRequestModel.find(filter).select(fields).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
            CreditRequestModel.countDocuments(filter),
        ]);
        res.json({ success: true, requests, page, limit, total });
    }

    router.param('id', (req, res, next, id) =>
        mongoose.isValidObjectId(id) ? next() : fail(res, 400, 'Invalid request ID.'));

    router.post('/', async (req, res, next) => {
        try {
            const wallet = req.user.walletAddress?.toLowerCase();
            if (!wallet) return fail(res, 403, 'Link your wallet to your account before submitting a report.');

            const input = parseSubmission(req.body);
            if (input.error) return fail(res, 400, input.error);
            if (input.entityAddress && input.entityAddress.toLowerCase() !== wallet) {
                return fail(res, 403, 'entityAddress does not match your linked wallet.');
            }

            const calculation = calculateReport(input.report.activities, currentFactors);
            // DEBT first: see approvalService.
            const legs = [['DEBT', calculation.debtKg], ['CREDIT', calculation.creditKg]]
                .filter(([, amount]) => amount > 0)
                .map(([type, amount]) => newLeg(type, amount));
            if (!legs.length) return fail(res, 400, 'The report adds up to less than 1 kg CO2e. Enter at least one value.');

            const request = await CreditRequestModel.create({
                schemaVersion: 2,
                entityAddress: wallet,
                submittedBy: req.user._id,
                report: input.report,
                preview: input.preview,
                calculation,
                legs,
            });

            // The report is already saved, so a failing check can never lose it.
            const check = await runCheck(request, 'SUBMIT');
            await CreditRequestModel.findOneAndUpdate({ _id: request._id }, { $push: { checks: check } });

            log.info({ requestId: String(request._id), level: check.level }, '[Requests] Report received');
            // The risk level is not returned: it would show how to adjust a report until it looks normal.
            res.status(201).json({
                success: true,
                requestId: request._id,
                debtKg: calculation.debtKg,
                creditKg: calculation.creditKg,
            });
        } catch (err) {
            next(err);
        }
    });

    router.get('/mine', (req, res, next) =>
        sendPage(req, res, { submittedBy: req.user._id }, { createdAt: -1 }, `${NEVER_SENT} -checks`).catch(next));

    // Oldest first, so nobody waits forever behind newer requests.
    router.get('/pending', requireAdmin, (req, res, next) =>
        sendPage(req, res, { status: 'PENDING' }, { createdAt: 1 }, NEVER_SENT).catch(next));

    router.get('/attention', requireAdmin, (req, res, next) =>
        sendPage(req, res, { status: { $in: ['PROCESSING', 'NEEDS_CHECK', 'FAILED'] } }, { createdAt: 1 }, NEVER_SENT).catch(next));

    router.get('/:id', async (req, res, next) => {
        try {
            const [found] = await CreditRequestModel.find({ _id: req.params.id }).select(NEVER_SENT).limit(1).lean();
            if (!found) return fail(res, 404, 'Request not found.');

            const isAdmin = req.user.role === 'ADMIN';
            if (!isAdmin && !sameId(found.submittedBy, req.user._id)) {
                return fail(res, 403, 'You can only open your own requests.');
            }
            const undecided = !found.decision;
            res.json({ success: true, request: !isAdmin && undecided ? { ...found, checks: undefined } : found });
        } catch (err) {
            next(err);
        }
    });

    /** Loads a request that this admin may decide on, or answers with the reason why not. */
    async function loadForDecision(req, res) {
        const request = await CreditRequestModel.findById(req.params.id);
        if (!request) {
            fail(res, 404, 'Request not found.');
            return null;
        }
        if (request.status !== 'PENDING') {
            fail(res, 409, `This request is already ${request.status}.`);
            return null;
        }
        return request;
    }

    router.post('/:id/approve', requireAdmin, async (req, res, next) => {
        try {
            const request = await loadForDecision(req, res);
            if (!request) return;
            if (sameId(request.submittedBy, req.user._id)) {
                return fail(res, 403, 'You cannot approve your own request. Ask another admin.');
            }

            // Another report may have arrived since the admin opened this one, so check again and
            // compare with the result they actually saw.
            const check = await runCheck(request, 'APPROVE');
            await CreditRequestModel.findOneAndUpdate({ _id: request._id }, { $push: { checks: check } });

            if (request.schemaVersion === 2) {
                const seen = request.checks.find((item) => item.checkId === req.body?.checkId);
                if (!seen || SEVERITY[check.level] > SEVERITY[seen.level]) {
                    return fail(res, 409, 'The check result has changed. Look at it again before deciding.', { check });
                }
            }

            const reason = parseReason(req.body).slice(0, 500);
            if (NEEDS_REASON.has(check.level) && reason.length < MIN_OVERRIDE_REASON) {
                return fail(res, 400, `Explain in at least ${MIN_OVERRIDE_REASON} characters why you approve this.`, { check });
            }

            const now = new Date();
            const result = await approvalService.approve(request, {
                reviewedBy: req.user._id,
                reviewedAt: now,
                decision: {
                    action: 'APPROVE', by: String(req.user._id), at: now, reason: reason || null,
                    checkId: check.checkId, level: check.level,
                },
            });

            if (!result) return fail(res, 409, 'Someone else is already working on this request.');
            const answer = { requestId: request._id, status: result.status, txHash: result.txHash };
            if (result.status === 'APPROVED') return res.json({ success: true, ...answer });
            if (result.status === 'NEEDS_CHECK') {
                return res.status(202).json({ success: true, ...answer, message: result.lastError });
            }
            return fail(res, 502, `Nothing was issued. ${result.lastError ?? ''}`.trim(), answer);
        } catch (err) {
            next(err);
        }
    });

    router.post('/:id/reject', requireAdmin, async (req, res, next) => {
        try {
            const request = await loadForDecision(req, res);
            if (!request) return;
            const reason = parseReason(req.body).slice(0, 500);
            if (!reason) return fail(res, 400, 'Give a reason, so the reporter knows what to correct.');

            const now = new Date();
            const seen = request.checks?.at(-1);
            const updated = await CreditRequestModel.findOneAndUpdate(
                { _id: request._id, status: 'PENDING' },
                {
                    $set: {
                        status: 'REJECTED',
                        reviewedBy: req.user._id,
                        reviewedAt: now,
                        rejectionReason: reason,
                        decision: {
                            action: 'REJECT', by: String(req.user._id), at: now, reason,
                            checkId: seen?.checkId ?? null, level: seen?.level ?? null,
                        },
                    },
                },
                { returnDocument: 'after' }
            );
            if (!updated) return fail(res, 409, 'Someone else is already working on this request.');
            return res.json({ success: true, requestId: request._id });
        } catch (err) {
            next(err);
        }
    });

    return router;
}

export default createCreditRequestRouter();
