import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as realSigner from "../signer.js";
import { createApprovalService } from "../src/services/approvalService.js";
import { createFakeCreditRequestModel } from "./helpers/fakeCreditRequestModel.js";
import { createFakeChain } from "./helpers/fakeChain.js";

const ENTITY = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const silent = { info() {}, warn() {}, error() {} };
const leg = (type, amount) => ({ type, amount, state: "PENDING", txHash: null, nonce: null, rawTx: null });

describe("Approvals mint exactly once", () => {
    let chain;
    let model;
    let request;

    const service = (signer = realSigner) =>
        createApprovalService({ CreditRequestModel: model, signer, log: silent, waitMs: 5 });
    const stored = () => model.store.get(request._id);

    beforeEach(async () => {
        realSigner.resetSigner();
        chain = createFakeChain();
        realSigner.setSignerForTest(chain.install);
        model = createFakeCreditRequestModel();
        request = await model.create({ entityAddress: ENTITY, legs: [leg("DEBT", 1056), leg("CREDIT", 328)] });
    });
    afterEach(() => realSigner.resetSigner());

    it("records the debt first, then mints the credit, and puts only the request ID on-chain", async () => {
        await service().approve(request, { reviewedBy: "admin" });

        assert.equal(stored().status, "APPROVED");
        assert.deepEqual(chain.mints.map(({ type, amount, reason }) => [type, amount, reason]), [
            ["DEBT", 1056n, `report:${request._id}`],
            ["CREDIT", 328n, `report:${request._id}`],
        ]);
        assert.deepEqual(stored().legs.map((l) => [l.state, l.rawTx]), [["CONFIRMED", null], ["CONFIRMED", null]]);
    });

    it("an older DEBT request records debt and never mints credits", async () => {
        request = await model.create({ entityAddress: ENTITY, type: "DEBT", amount: 40, reason: "old" });
        await service().approve(request, {});
        assert.equal(stored().status, "APPROVED");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 0]);
    });

    it("two simultaneous approvals mint once", async () => {
        const approvals = service();
        const results = await Promise.all([approvals.approve(request, {}), approvals.approve(request, {})]);
        assert.equal(results.filter(Boolean).length, 1);
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
    });

    it("the hash is saved before anything is sent", async () => {
        const seen = [];
        await service({
            ...realSigner,
            broadcastTx: async (rawTx) => {
                seen.push(stored().legs.find((l) => l.state === "SENT")?.rawTx === rawTx);
                return realSigner.broadcastTx(rawTx);
            },
        }).approve(request, {});
        assert.deepEqual(seen, [true, true]);
    });

    // The central promise. The database dies at the Nth write, before or after that write is stored,
    // and stays dead until the "restart".
    for (const moment of ["beforeWrite", "afterWrite"]) {
        for (let step = 1; step <= 7; step++) {
            it(`a crash ${moment === "beforeWrite" ? "before" : "after"} write ${step} still gives one mint each`, async () => {
                let writes = 0;
                let dead = false;
                const crash = () => {
                    if (dead || ++writes === step) {
                        dead = true;
                        throw new Error("database is gone");
                    }
                };
                model.hooks[moment] = crash;
                if (moment === "afterWrite") model.hooks.beforeWrite = () => { if (dead) crash(); };
                await service().approve(request, { reviewedBy: "admin" }).catch(() => {});
                model.hooks.beforeWrite = null;
                model.hooks.afterWrite = null;

                const afterRestart = service();
                await afterRestart.recoverAll();
                if (stored().status === "PENDING") {
                    assert.equal(chain.mints.length, 0, "a request with tokens on-chain must not be pending again");
                    await afterRestart.approve(await model.findById(request._id), {});
                }

                assert.equal(stored().status, "APPROVED");
                assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
            });
        }
    }

    it("a stop between saving and sending is finished by sending the same transaction", async () => {
        const stopped = service({ ...realSigner, broadcastTx: async () => { throw new Error("process killed"); } });
        await stopped.approve(request, {});
        assert.equal(stored().status, "NEEDS_CHECK");
        assert.equal(chain.mints.length, 0);
        const { txHash } = stored().legs[0];

        await service().recoverAll();
        assert.equal(stored().status, "APPROVED");
        assert.equal(stored().legs[0].txHash, txHash);
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
    });

    it("a slow transaction does not block the next approval, and recovery finishes it later", async () => {
        const other = await model.create({ entityAddress: ENTITY, legs: [leg("DEBT", 5)] });
        chain.autoMine = false;

        const approvals = service();
        await approvals.approve(request, {});
        assert.equal(stored().status, "NEEDS_CHECK");
        assert.ok(stored().legs[0].txHash);

        await approvals.approve(other, {});
        assert.ok(model.store.get(other._id).legs[0].txHash, "the second request was sent as well");

        chain.autoMine = true;
        chain.mine();
        await approvals.recoverAll();
        assert.equal(stored().status, "APPROVED");
        assert.equal(model.store.get(other._id).status, "APPROVED");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [2, 1]);
    });

    it("a request waiting on the network cannot be approved again", async () => {
        chain.autoMine = false;
        await service().approve(request, {});
        assert.equal(await service().approve(await model.findById(request._id), {}), null);
    });

    it("an RPC that refuses connections releases the request", async () => {
        const offline = async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); };
        await service({ ...realSigner, signMint: offline }).approve(request, { reviewedBy: "admin" });
        assert.equal(stored().status, "PENDING");
        assert.equal(stored().reviewedBy, null);
    });

    it("a refused debt transaction releases the request without minting credit", async () => {
        chain.revertTypes.add("DEBT");
        await service().approve(request, {});
        assert.equal(stored().status, "PENDING");
        assert.equal(stored().legs[0].txHash, null);
        assert.equal(chain.mints.length, 0);
    });

    it("if only the credit fails, the debt stays, and recovery completes the credit once", async () => {
        chain.revertTypes.add("CREDIT");
        await service().approve(request, {});
        assert.equal(stored().status, "NEEDS_CHECK");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 0]);

        chain.revertTypes.clear();
        await service().recoverAll();
        assert.equal(stored().status, "APPROVED");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
    });

    it("a transaction whose nonce was used elsewhere is released, not waited for forever", async () => {
        chain.autoMine = false;
        await service().approve(request, {});
        chain.dropMempool();
        chain.useNonceElsewhere();

        await service().recoverAll();
        assert.equal(stored().status, "PENDING");
        assert.equal(stored().legs[0].txHash, null);
    });

    it("two recovery runs at the same time still mint once", async () => {
        chain.autoMine = false;
        const approvals = service();
        await approvals.approve(request, {});
        chain.autoMine = true;
        chain.mine();
        await Promise.all([approvals.recoverAll(), approvals.recoverAll()]);
        assert.equal(stored().status, "APPROVED");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
    });

    it("recovery ignores its list if a request was finished in the meantime", async () => {
        chain.autoMine = false;
        const approvals = service();
        await approvals.approve(request, {});
        const outdated = await model.findById(request._id);
        chain.autoMine = true;
        chain.mine();
        await approvals.recoverAll();

        await approvals.reconcile(outdated._id);
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [1, 1]);
    });

    it("recovery never reopens a request that was rejected after its list was made", async () => {
        const approvals = service();
        await model.findOneAndUpdate({ _id: request._id }, { $set: { status: "REJECTED" } });

        assert.equal(await approvals.reconcile(request._id), null);
        assert.equal(stored().status, "REJECTED");
        assert.deepEqual([chain.count("DEBT"), chain.count("CREDIT")], [0, 0]);
    });

    it("recovery leaves requests alone that are still running", async () => {
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const approvals = service({ ...realSigner, waitForTx: () => gate });
        chain.autoMine = false;

        const running = approvals.approve(request, {});
        while (!stored().legs[0].txHash) await new Promise((r) => setTimeout(r, 1));
        await approvals.recoverAll();
        assert.equal(stored().status, "PROCESSING");
        assert.equal(await approvals.whenIdle(10), false);

        chain.autoMine = true;
        chain.mine();
        release();
        await running;
        assert.equal(stored().status, "APPROVED");
        assert.equal(await approvals.whenIdle(10), true);
    });
});
