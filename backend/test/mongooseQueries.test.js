/**
 * The other tests use a fake model. This one uses the real Mongoose model and only replaces the
 * driver underneath it. Mongoose silently drops fields that the schema does not know, so this shows
 * that everything the services write really reaches the database.
 */

import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import * as signer from "../signer.js";
import CreditRequest from "../src/models/CreditRequest.js";
import { createApprovalService } from "../src/services/approvalService.js";
import { runReportCheck } from "../src/services/reportCheck/index.js";
import { createFakeChain } from "./helpers/fakeChain.js";

const silent = { info() {}, warn() {}, error() {} };
const adminId = new mongoose.Types.ObjectId();

function newRequest() {
    return new CreditRequest({
        schemaVersion: 2,
        entityAddress: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
        report: {
            facilityName: "Pune", facilityKey: "pune",
            periodStart: new Date("2025-10-01"), periodEnd: new Date("2025-10-31"),
            activities: { gridElectricityKwh: "1200.50" },
            evidence: { reference: "Bill 10", sha256: "a".repeat(64) },
        },
        calculation: { factorSetVersion: "in-2026.1", factorsUsed: { gridElectricityKwh: { gramsPerUnit: 716 } }, debtKg: 860, creditKg: 5 },
        legs: [{ type: "DEBT", amount: 860 }, { type: "CREDIT", amount: 5 }],
    });
}

describe("queries of the real Mongoose model", () => {
    afterEach(() => { mock.restoreAll(); signer.resetSigner(); });

    it("saves every step of an approval, and removes the signed transactions at the end", async () => {
        const request = newRequest();
        await request.validate();
        let stored = plain(request.toObject());
        const writes = [];
        mock.method(CreditRequest.collection, "findOneAndUpdate", async (filter, update) => {
            const { createdAt, ...onInsert } = update.$setOnInsert ?? {};
            assert.deepEqual(onInsert, {});
            const allowed = filter.status?.$in ?? [filter.status ?? stored.status];
            if (!allowed.includes(stored.status)) return null;
            writes.push(update);
            stored = applySet(stored, update.$set);
            return structuredClone(plain(stored));
        });
        const chain = createFakeChain();
        signer.setSignerForTest(chain.install);

        const decision = { action: "APPROVE", by: String(adminId), at: new Date(), reason: "checked", checkId: "c1", level: "LOW" };
        const result = await createApprovalService({ CreditRequestModel: CreditRequest, log: silent, waitMs: 5 })
            .approve(request, { reviewedBy: adminId, reviewedAt: new Date(), decision });

        assert.equal(result.status, "APPROVED");
        assert.deepEqual({ ...stored.decision, at: new Date(stored.decision.at) }, decision);
        assert.ok(writes.some(({ $set }) => $set["legs.0.state"] === "SENT" && $set["legs.0.rawTx"] && $set["legs.0.nonce"] !== null));
        assert.deepEqual(stored.legs.map(({ state, rawTx }) => [state, rawTx]), [["CONFIRMED", null], ["CONFIRMED", null]]);
        assert.ok(stored.legs.every(({ txHash }) => /^0x/.test(txHash)));
    });

    it("stores complete check results", async () => {
        let update;
        mock.method(CreditRequest.collection, "findOneAndUpdate", async (_filter, value) => { update = value; return null; });
        const cursor = { toArray: async () => [] };
        const filters = [];
        mock.method(CreditRequest.collection, "find", (filter) => { filters.push(filter); return cursor; });

        const check = await runReportCheck(newRequest(), "SUBMIT", { log: silent });
        assert.equal(check.error, null);
        await CreditRequest.findOneAndUpdate({ _id: adminId }, { $push: { checks: check } });
        assert.deepEqual(update.$push.checks, check);

        assert.equal(filters[0]["report.facilityKey"], "pune");
        assert.deepEqual(filters[1].$or.map((part) => Object.keys(part)), [["report.evidence.sha256"], ["entityAddress", "report.evidence.reference"]]);
    });
});

/** Turns IDs into text, so documents can be copied and compared. Mongoose turns them back into IDs. */
function plain(doc) {
    return JSON.parse(JSON.stringify(doc), (key, value) => (/(At|Start|End)$/.test(key) && value ? new Date(value) : value));
}

/** Applies { status: "X", "legs.0.state": "SENT" } the way MongoDB does. */
function applySet(doc, fields = {}) {
    const next = structuredClone(doc);
    for (const [path, value] of Object.entries(plain(fields))) {
        const parts = path.split(".");
        const last = parts.pop();
        parts.reduce((target, part) => target[part], next)[last] = value;
    }
    return next;
}
