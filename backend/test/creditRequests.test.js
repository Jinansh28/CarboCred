import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import request from "supertest";
import * as signer from "../signer.js";
import User from "../src/models/User.js";
import CreditRequest from "../src/models/CreditRequest.js";
import errorHandler from "../src/middleware/errorHandler.js";
import { createCreditRequestRouter } from "../src/routes/creditRequest.routes.js";
import { parseSubmission } from "../src/services/reportInput.js";
import { createApprovalService } from "../src/services/approvalService.js";
import { runReportCheck } from "../src/services/reportCheck/index.js";
import { createFakeChain } from "./helpers/fakeChain.js";
import { createFakeCreditRequestModel } from "./helpers/fakeCreditRequestModel.js";
import { reportBody, WALLET } from "./helpers/reports.js";

const silent = { info() {}, warn() {}, error() {} };
const newId = () => new mongoose.Types.ObjectId().toString();
const LONG_REASON = "I compared the figures with the paper bill.";

const ACCOUNTS = {
    user: { _id: newId(), role: "USER", walletAddress: WALLET.toLowerCase() },
    other: { _id: newId(), role: "USER", walletAddress: "0x1111111111111111111111111111111111111111" },
    unlinked: { _id: newId(), role: "USER" },
    admin: { _id: newId(), role: "ADMIN" },
    linkedAdmin: { _id: newId(), role: "ADMIN", walletAddress: "0x2222222222222222222222222222222222222222" },
};

describe("/api/requests", () => {
    const savedSecret = process.env.JWT_SECRET;
    let app;
    let model;
    let chain;
    let checkFn;

    before(() => { process.env.JWT_SECRET = "credit-request-test-secret"; });
    after(() => {
        if (savedSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = savedSecret;
    });

    beforeEach(() => {
        mock.method(User, "findById", async (id) => Object.values(ACCOUNTS).find((user) => user._id === id) ?? null);
        chain = createFakeChain();
        signer.resetSigner();
        signer.setSignerForTest(chain.install);
        model = createFakeCreditRequestModel();
        checkFn = undefined;

        app = express();
        app.use(express.json());
        app.use("/api/requests", createCreditRequestRouter({
            CreditRequestModel: model,
            approvalService: createApprovalService({ CreditRequestModel: model, log: silent, waitMs: 5 }),
            runCheck: (doc, trigger) => runReportCheck(doc, trigger, { CreditRequestModel: model, log: silent, ...(checkFn && { checkFn }) }),
            log: silent,
        }));
        app.use(errorHandler);
    });
    afterEach(() => { mock.restoreAll(); signer.resetSigner(); });

    const as = (who, method, path, body) => {
        const call = request(app)[method](`/api/requests${path}`);
        if (who) call.set("Authorization", `Bearer ${jwt.sign({ id: ACCOUNTS[who]._id }, process.env.JWT_SECRET)}`);
        return call.send(body);
    };
    const submit = async (body = reportBody(), who = "user") => {
        const res = await as(who, "post", "", body);
        assert.equal(res.status, 201, res.body.error);
        return model.store.get(String(res.body.requestId));
    };
    const approve = (doc, body = {}, who = "admin") =>
        as(who, "post", `/${doc._id}/approve`, { checkId: doc.checks?.at(-1)?.checkId, ...body });

    describe("submitting", () => {
        it("calculates one debt and one credit from the raw values, whatever amount the browser claims", async () => {
            const doc = await submit({ ...reportBody(), preview: { debtKg: 1, creditKg: 999999 } });
            // 1200.50 x 0.716 + 340 x 0.185 = 922.458 -> 923 up; 400 x 0.716 = 286.4 -> 286 down
            assert.deepEqual(doc.legs.map(({ type, amount }) => [type, amount]), [["DEBT", 923], ["CREDIT", 286]]);
            assert.equal(doc.report.activities.gridElectricityKwh, "1200.50");
            assert.equal(doc.report.activities.dieselLitres, null);
            assert.equal(doc.calculation.factorSetVersion, "in-2026.1");
            assert.equal(doc.checks[0].reasons.find(({ rule }) => rule === "R1").level, "MEDIUM");
        });

        it("the real database schema accepts what the route stores", async () => {
            const doc = await submit();
            const document = new CreditRequest({ ...doc });
            await document.validate();
            assert.equal(document.legs[0].state, "PENDING");
            await new CreditRequest({ entityAddress: WALLET, type: "DEBT", amount: 5, reason: "old" }).validate();
            await assert.rejects(new CreditRequest({ entityAddress: WALLET }).validate(), /type/);
        });

        it("needs a login, a linked wallet, and that wallet only", async () => {
            assert.equal((await as(null, "post", "", reportBody())).status, 401);
            assert.equal((await as("unlinked", "post", "", reportBody())).status, 403);
            assert.equal((await as("other", "post", "", { ...reportBody(), entityAddress: WALLET })).status, 403);
            assert.equal(model.store.size, 0);
        });

        const month = (offset) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
        it("accepts a month only once its last day is over", () => {
            const october = reportBody();
            const errorAt = (now) => {
                mock.timers.enable({ apis: ["Date"], now: new Date(now) });
                try { return parseSubmission(october).error; } finally { mock.timers.reset(); }
            };
            assert.match(errorAt("2025-10-31T00:00:00.001Z"), /not over yet/);
            assert.match(errorAt("2025-10-31T23:59:59.999Z"), /not over yet/);
            assert.ok(!errorAt("2025-11-01T00:00:00Z"));
        });

        for (const [name, body] of Object.entries({
            "the old format": { type: "CREDIT", amount: 10, reason: "Solar" },
            "no body": undefined,
            "a negative value": reportBody({ activities: { gridElectricityKwh: "-5" } }),
            "a number instead of text": reportBody({ activities: { gridElectricityKwh: 5 } }),
            "scientific notation": reportBody({ activities: { gridElectricityKwh: "1e9" } }),
            "three decimals": reportBody({ activities: { gridElectricityKwh: "1.234" } }),
            "half a tree": reportBody({ activities: { treesPlanted: "1.5" } }),
            "an unknown activity": reportBody({ activities: { magic: "5" } }),
            "a period that ends before it starts": reportBody({ fromMonth: "2025-10", toMonth: "2025-09" }),
            "a month that is not over": reportBody({ fromMonth: month(0), toMonth: month(0) }),
            "more than 12 months": reportBody({ fromMonth: "2024-01", toMonth: "2025-03" }),
            "a month that does not exist": reportBody({ fromMonth: "2025-13", toMonth: "2025-13" }),
            "solar output without a capacity": reportBody({ activities: { solarCapacityKw: null } }),
            "an unexplained CO2e figure": reportBody({ activities: { otherDirectCo2eKg: "5" } }),
            "nothing reported": reportBody({ activities: { gridElectricityKwh: null, vehicleKm: null, solarKwh: null } }),
            "a made-up file fingerprint": reportBody({ evidence: { reference: "", sha256: "abc" } }),
        })) {
            it(`refuses ${name}`, async () => {
                const res = await as("user", "post", "", body);
                assert.equal(res.status, 400);
                assert.equal(model.store.size, 0);
            });
        }

        it("keeps the report when the check crashes, and never calls that low risk", async () => {
            checkFn = () => { throw new Error("broken rule"); };
            const doc = await submit();
            assert.equal(doc.checks[0].level, "NOT_CHECKED");
        });

        it("notices when another company already used the same evidence file, but not the same bill number", async () => {
            const sha256 = "a".repeat(64);
            await submit(reportBody({ evidence: { reference: "Bill 1", sha256 } }), "other");
            const level = async (evidence) => (await submit(reportBody({ evidence }))).checks[0];
            const ruleR5 = (check) => check.reasons.some(({ rule }) => rule === "R5");
            assert.equal(ruleR5(await level({ reference: "Bill 1", sha256: "b".repeat(64) })), false);
            assert.equal(ruleR5(await level({ reference: "Renamed", sha256: sha256.toUpperCase() })), true);
        });

        it("does not tell the reporter the risk level", async () => {
            const res = await as("user", "post", "", reportBody());
            assert.deepEqual(Object.keys(res.body).sort(), ["creditKg", "debtKg", "requestId", "success"]);
            const opened = await as("user", "get", `/${res.body.requestId}`);
            assert.equal(opened.status, 200);
            assert.equal(opened.body.request.checks, undefined);
        });
    });

    describe("reading", () => {
        it("only the submitter and admins can open a request", async () => {
            const doc = await submit();
            assert.equal((await as("other", "get", `/${doc._id}`)).status, 403);
            const opened = await as("admin", "get", `/${doc._id}`);
            assert.equal(opened.status, 200);
            assert.equal(opened.body.request.checks.length, 1);
            assert.equal((await as("admin", "get", `/${newId()}`)).status, 404);
            assert.equal((await as("admin", "get", "/not-an-id")).status, 400);
        });

        it("never sends a signed transaction to the browser", async () => {
            chain.autoMine = false;
            const doc = await submit();
            await approve(doc);
            assert.ok(model.store.get(String(doc._id)).legs[0].rawTx, "the test needs a stored transaction");
            const pages = [["admin", "/attention"], ["user", "/mine"], ["user", `/${doc._id}`], ["admin", `/${doc._id}`]];
            for (const [who, path] of pages) {
                const res = await as(who, "get", path);
                assert.equal(res.status, 200);
                assert.ok(JSON.stringify(res.body).includes(String(doc._id)));
                assert.ok(!JSON.stringify(res.body).includes("rawTx"), path);
            }
        });

        it("the admin lists refuse ordinary users", async () => {
            for (const path of ["/pending", "/attention"]) assert.equal((await as("user", "get", path)).status, 403);
        });

        it("the queue shows the oldest 20 of 60 first", async () => {
            for (let i = 59; i >= 0; i--) await model.create({ entityAddress: WALLET, amount: i, createdAt: new Date(2026, 0, 1, 0, i) });
            const res = await as("admin", "get", "/pending?page=1");
            assert.equal(res.body.total, 60);
            assert.deepEqual(res.body.requests.map(({ amount }) => amount), [...Array(20).keys()]);
        });

        it("/mine shows only my requests, newest first, in pages", async () => {
            for (const [amount, submittedBy] of [[10, "user"], [99, "other"], [20, "user"], [30, "user"]]) {
                await model.create({ amount, submittedBy: ACCOUNTS[submittedBy]._id, createdAt: new Date(2026, 0, 1, 0, amount) });
            }
            const first = await as("user", "get", "/mine?page=1&limit=2");
            assert.equal(first.body.total, 3);
            assert.deepEqual(first.body.requests.map(({ amount }) => amount), [30, 20]);
            assert.deepEqual((await as("user", "get", "/mine?page=2&limit=2")).body.requests.map(({ amount }) => amount), [10]);
        });
    });

    describe("deciding", () => {
        it("approving issues both amounts once and records who decided what", async () => {
            const doc = await submit();
            const res = await approve(doc);
            assert.equal(res.status, 200, res.body.error);
            assert.deepEqual(chain.mints.map(({ type, amount }) => [type, amount]), [["DEBT", 923n], ["CREDIT", 286n]]);

            const stored = model.store.get(doc._id);
            assert.equal(stored.status, "APPROVED");
            assert.equal(stored.decision.by, ACCOUNTS.admin._id);
            assert.equal(stored.decision.checkId, stored.checks[1].checkId);
            assert.deepEqual(stored.checks.map(({ trigger }) => trigger), ["SUBMIT", "APPROVE"]);
        });

        it("two admins clicking at once issue tokens once", async () => {
            const doc = await submit();
            const answers = await Promise.all([approve(doc), approve(doc, {}, "linkedAdmin")]);
            assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
            assert.equal(chain.count("CREDIT"), 1);
        });

        it("ordinary users can neither approve nor reject", async () => {
            const doc = await submit();
            assert.equal((await approve(doc, {}, "other")).status, 403);
            assert.equal((await as("other", "post", `/${doc._id}/reject`, { reason: "no" })).status, 403);
            assert.equal(model.store.get(doc._id).status, "PENDING");
        });

        it("an admin cannot approve their own report", async () => {
            const doc = await submit(reportBody(), "linkedAdmin");
            assert.equal((await approve(doc, {}, "linkedAdmin")).status, 403);
            assert.equal((await approve(doc)).status, 200);
        });

        it("a high-risk report needs a written reason, enforced by the server", async () => {
            const doc = await submit(reportBody({ activities: { solarKwh: "10000" } }));
            assert.equal(doc.checks[0].level, "HIGH");
            for (const reason of [undefined, "looks ok", " ".repeat(40)]) {
                assert.equal((await approve(doc, { reason })).status, 400);
            }
            assert.equal(chain.mints.length, 0);
            assert.equal((await approve(doc, { reason: LONG_REASON })).status, 200);
            assert.equal(model.store.get(doc._id).decision.reason, LONG_REASON);
        });

        it("asks the admin to look again when a duplicate arrived after they opened the report", async () => {
            const doc = await submit(reportBody({ evidence: { reference: "", sha256: null } }));
            await submit(reportBody({ evidence: { reference: "", sha256: null } }));
            const res = await approve(doc, { reason: LONG_REASON });
            assert.equal(res.status, 409);
            assert.equal(res.body.check.level, "HIGH");
            assert.equal(chain.mints.length, 0);

            // After seeing the new result, they can decide.
            assert.equal((await approve(model.store.get(doc._id), { reason: LONG_REASON })).status, 200);
        });

        it("approving without naming the check that was seen is refused", async () => {
            const doc = await submit();
            assert.equal((await approve(doc, { checkId: undefined })).status, 409);
        });

        it("an older request counts as not checked and needs a reason", async () => {
            const doc = await model.create({ entityAddress: WALLET, type: "DEBT", amount: 40, reason: "old" });
            assert.equal((await approve(doc)).status, 400);
            assert.equal((await approve(doc, { reason: LONG_REASON })).status, 200);
            assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 0]);
        });

        it("says so when nothing was issued, and the request can be approved again", async () => {
            const doc = await submit();
            chain.revertTypes.add("DEBT");
            const res = await approve(doc);
            assert.equal(res.status, 502);
            assert.equal(model.store.get(doc._id).status, "PENDING");
            chain.revertTypes.clear();
            assert.equal((await approve(model.store.get(doc._id))).status, 200);
        });

        it("answers 202 while the network is slow and lists the request under attention", async () => {
            const doc = await submit();
            chain.autoMine = false;
            assert.equal((await approve(doc)).status, 202);
            const list = await as("admin", "get", "/attention");
            assert.equal(list.body.requests[0].status, "NEEDS_CHECK");
            assert.equal((await as("admin", "post", `/${doc._id}/reject`, { reason: "too late" })).status, 409);
        });

        it("rejecting needs a reason and happens once", async () => {
            const doc = await submit();
            const reject = (reason) => as("admin", "post", `/${doc._id}/reject`, { reason });
            assert.equal((await reject("  ")).status, 400);
            assert.equal((await reject("  Missing meter photo  ")).status, 200);
            assert.equal(model.store.get(doc._id).rejectionReason, "Missing meter photo");
            assert.equal((await reject("again")).status, 409);
        });

        it("answers 404 for unknown and 400 for malformed IDs", async () => {
            for (const action of ["approve", "reject"]) {
                assert.equal((await as("admin", "post", `/${newId()}/${action}`, {})).status, 404);
                assert.equal((await as("admin", "post", `/nope/${action}`, {})).status, 400);
            }
        });
    });
});
