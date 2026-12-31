/**
 * services/approvalService.js
 *
 * Turns an approved request into tokens exactly once, whatever fails in between.
 *
 * A request has one or two "legs": DEBT first, then CREDIT. Each leg goes through
 *
 *     sign  ->  save hash, nonce and signed transaction  ->  send  ->  wait  ->  CONFIRMED
 *
 * The order matters. Saving before sending means any transaction that could be on-chain is known to
 * the database. After a crash we ask the chain about the saved hash instead of guessing.
 * DEBT comes first so that a request stuck halfway has debt without credit, never the reverse.
 *
 * Request status:
 *   PENDING      nothing sent; an admin can approve or reject
 *   PROCESSING   being worked on right now
 *   NEEDS_CHECK  something was sent or half finished; recovery completes it, nobody can reject it
 *   APPROVED     every leg is confirmed on-chain
 */

import CreditRequest from '../models/CreditRequest.js';
import * as defaultSigner from '../../signer.js';
import logger from '../utils/logger.js';

const DEFAULT_WAIT_MS = 15_000;
const UNFINISHED = ['PROCESSING', 'NEEDS_CHECK'];

export const newLeg = (type, amount) => ({ type, amount, state: 'PENDING', txHash: null, nonce: null, rawTx: null });

/** Requests from before reports existed have a single type and amount. */
export function buildLegs(request) {
    if (request.legs?.length) return request.legs;
    return [newLeg(request.type, request.amount)];
}

export function createApprovalService({
    CreditRequestModel = CreditRequest,
    signer = defaultSigner,
    log = logger,
    waitMs = DEFAULT_WAIT_MS,
} = {}) {
    // Requests this process is working on, so the timer never picks up one that is still running.
    const active = new Set();

    function update(id, fields) {
        return CreditRequestModel.findOneAndUpdate({ _id: id }, { $set: fields }, { returnDocument: 'after' });
    }

    /** Claims a PENDING request. Returns null if someone else was faster or it is not pending. */
    function claim(request, fields = {}) {
        return CreditRequestModel.findOneAndUpdate(
            { _id: request._id, status: 'PENDING' },
            { $set: { ...fields, legs: buildLegs(request), status: 'PROCESSING', lastError: null } },
            { returnDocument: 'after' }
        );
    }

    /** Stops work on a request. It becomes PENDING again only if nothing can be on-chain. */
    async function stop(request, message) {
        const legs = buildLegs(request);
        const untouched = legs.every((leg) => leg.state === 'PENDING' && !leg.txHash);
        const fields = untouched
            ? { status: 'PENDING', reviewedBy: null, reviewedAt: null, decision: null, lastError: message }
            : { status: 'NEEDS_CHECK', lastError: message };
        return update(request._id, fields);
    }

    async function signSaveAndSend(request, index) {
        const leg = request.legs[index];
        // Only this part is queued. Waiting happens outside, so one slow transaction blocks nobody.
        return signer.enqueueTx(async () => {
            const signed = await signer.signMint({
                type: leg.type,
                entity: request.entityAddress,
                amount: BigInt(leg.amount),
                // On-chain text is public forever, so it holds only an ID and never what a user typed.
                reason: `report:${request._id}`,
            });
            const saved = await update(request._id, {
                [`legs.${index}.txHash`]: signed.txHash,
                [`legs.${index}.nonce`]: signed.nonce,
                [`legs.${index}.rawTx`]: signed.rawTx,
                [`legs.${index}.state`]: 'SENT',
            });
            await send(signed.rawTx, request._id);
            return saved;
        });
    }

    async function send(rawTx, id) {
        try {
            await signer.broadcastTx(rawTx);
        } catch (err) {
            // The network may have accepted it anyway, so the saved hash decides, not this error.
            // shortMessage leaves out the signed transaction, which does not belong in a log.
            log.warn({ err: err.shortMessage ?? err.message, requestId: String(id) }, '[Approvals] Sending was not confirmed');
        }
    }

    async function outcomeOf(leg) {
        const before = await signer.getTxOutcome(leg);
        if (before !== 'UNKNOWN') return before;
        try {
            await signer.waitForTx(leg.txHash, waitMs);
        } catch {
            // A timeout or a failed transaction: the check below tells them apart.
        }
        return signer.getTxOutcome(leg);
    }

    /** Works through the legs until the request is finished or cannot continue for now. */
    async function run(request) {
        let current = request;
        for (let index = 0; index < current.legs.length; index++) {
            if (current.legs[index].state === 'CONFIRMED') continue;

            if (!current.legs[index].txHash) {
                current = await signSaveAndSend(current, index);
            }

            const outcome = await outcomeOf(current.legs[index]);
            if (outcome === 'CONFIRMED') {
                current = await update(current._id, {
                    [`legs.${index}.state`]: 'CONFIRMED',
                    [`legs.${index}.rawTx`]: null,
                });
            } else if (outcome === 'UNKNOWN') {
                return stop(current, 'Waiting for the network to confirm the transaction.');
            } else {
                // It can never take effect, so forgetting it is safe.
                current = await update(current._id, {
                    [`legs.${index}.state`]: 'PENDING',
                    [`legs.${index}.txHash`]: null,
                    [`legs.${index}.nonce`]: null,
                    [`legs.${index}.rawTx`]: null,
                });
                return stop(current, outcome === 'REVERTED'
                    ? 'The contract refused the transaction.'
                    : 'The transaction was replaced and never took effect.');
            }
        }
        return update(current._id, {
            status: 'APPROVED',
            txHash: current.legs.at(-1).txHash,
            lastError: null,
        });
    }

    async function runGuarded(request) {
        const id = String(request._id);
        active.add(id);
        try {
            return await run(request);
        } catch (err) {
            log.error({ err: err.message, requestId: id }, '[Approvals] Approval was interrupted');
            // Read again: the failure may have happened after something was saved.
            const latest = await CreditRequestModel.findById(id);
            return await stop(latest, 'The approval was interrupted. See the server log.');
        } finally {
            active.delete(id);
        }
    }

    /**
     * Approves a request that an admin has decided on.
     * @returns the updated request, or null if it was no longer pending
     */
    async function approve(request, fields) {
        const id = String(request._id);
        if (active.has(id)) return null;
        // Marked before the claim, so the timer cannot see PROCESSING without also seeing it here.
        active.add(id);
        try {
            const claimed = await claim(request, fields);
            return claimed ? await runGuarded(claimed) : null;
        } finally {
            active.delete(id);
        }
    }

    /** Finishes or releases one request that was interrupted. */
    async function reconcile(requestId) {
        const id = String(requestId);
        if (active.has(id)) return null;
        active.add(id);
        try {
            // Read only after marking it active. An older copy could still show a leg as unsent
            // that has been minted since, and acting on that would mint it twice.
            const request = await CreditRequestModel.findById(id);
            return UNFINISHED.includes(request?.status) ? await finish(request) : null;
        } finally {
            active.delete(id);
        }
    }

    async function finish(request) {
        const legs = buildLegs(request);
        if (legs.every((leg) => leg.state === 'PENDING' && !leg.txHash)) {
            return stop(request, 'The server stopped before anything was sent. Approve it again.');
        }
        const sent = legs.find((leg) => leg.state === 'SENT');
        if (sent?.rawTx && (await signer.getTxOutcome(sent)) === 'UNKNOWN') {
            await send(sent.rawTx, request._id);
        }
        return runGuarded(request);
    }

    /** Runs at startup and on a timer. */
    async function recoverAll() {
        const unfinished = await CreditRequestModel
            .find({ status: { $in: UNFINISHED } })
            .sort({ createdAt: 1 })
            .lean();
        for (const request of unfinished) {
            try {
                const result = await reconcile(request._id);
                if (result) log.info({ requestId: String(request._id), status: result?.status }, '[Approvals] Recovered request');
            } catch (err) {
                log.error({ err: err.message, requestId: String(request._id) }, '[Approvals] Recovery failed; will retry');
            }
        }
    }

    /** Lets shutdown wait for the current step instead of cutting it off. */
    async function whenIdle(timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        while (active.size && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return active.size === 0;
    }

    return { approve, reconcile, recoverAll, whenIdle };
}

export default createApprovalService();
