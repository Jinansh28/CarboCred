import { expect } from "chai";
import pkg from "hardhat";

const { ethers } = pkg;

/**
 * Runs long random sequences of actions and checks, after each one, rules that must always hold.
 * A failure prints its seed. Repeat it with: INVARIANT_SEED=<seed> npx hardhat test test/invariants.test.js
 */
const SEEDS = process.env.INVARIANT_SEED ? [Number(process.env.INVARIANT_SEED)] : [1, 2, 3, 4, 5];
const STEPS = 80;

// mulberry32: a tiny random generator that always gives the same numbers for the same seed.
function createRandom(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
}

describe("Rules that must hold after any sequence of actions", function () {
    this.timeout(60_000);

    for (const seed of SEEDS) {
        it(`seed ${seed}`, async function () {
            const random = createRandom(seed);
            const below = (n) => Math.floor(random() * n);
            const pick = (items) => items[below(items.length)];

            const [admin, backend, ...rest] = await ethers.getSigners();
            const users = rest.slice(0, 4);

            const token = await (await ethers.getContractFactory("CarbonCreditToken")).deploy(admin.address, "");
            const market = await (await ethers.getContractFactory("CarbonMarketplace")).deploy(await token.getAddress());
            await token.grantRole(await token.BACKEND_ROLE(), backend.address);
            await token.grantRole(await token.MARKETPLACE_ROLE(), await market.getAddress());

            const issued = { credits: 0n, debt: 0n };
            const retired = { credits: 0n, debt: 0n };
            let accepted = 0;

            const actions = {
                async award() {
                    const amount = BigInt(1 + below(200));
                    await token.connect(backend).awardCredits(pick(users).address, amount, "");
                    issued.credits += amount;
                },
                async debt() {
                    const amount = BigInt(1 + below(80));
                    await token.connect(backend).recordDebt(pick(users).address, amount, "");
                    issued.debt += amount;
                },
                async list() {
                    const seller = pick(users);
                    const amount = random() < 0.2
                        ? pick([2n ** 255n, 2n ** 255n + 1000n, 2n ** 256n - 1n])
                        : BigInt(1 + below(150));
                    await market.connect(seller).listCredits(amount, 1n);
                    // Calculated here because the contract's own view would overflow on an oversized lock.
                    const { credits, debt } = await token.getPosition(seller.address);
                    expect(await market.lockedCredits(seller.address), "seller listed more than it can sell")
                        .to.be.lte(credits - debt);
                },
                async cancel() {
                    const id = BigInt(below(Number(await market.nextListingId()) + 1));
                    const { seller } = await market.getListing(id);
                    await market.connect(users.find((u) => u.address === seller) ?? pick(users)).cancelListing(id);
                },
                async buy() {
                    const id = BigInt(below(Number(await market.nextListingId()) + 1));
                    const amount = BigInt(1 + below(60));
                    await market.connect(pick(users)).purchasePartial(id, amount, { value: amount });
                },
                async transfer() {
                    const from = pick(users);
                    await token.connect(from)
                        .safeTransferFrom(from.address, pick(users).address, 0n, BigInt(1 + below(100)), "0x");
                    expect(await token.netCredits(from.address), "a net emitter moved credits away").to.be.gte(0n);
                },
                async retire() {
                    await token.connect(pick(users)).retireOwnCredits(BigInt(1 + below(60)));
                },
            };

            for (let step = 0; step < STEPS; step++) {
                const name = pick(Object.keys(actions));
                const label = `seed ${seed}, step ${step} (${name})`;
                const block = await ethers.provider.getBlockNumber();
                try {
                    await actions[name]();
                    accepted++;
                } catch (err) {
                    // A refused action is normal. A broken rule is not.
                    if (err.name === "AssertionError") throw new Error(`${label}: ${err.message}`);
                    if (!/revert/i.test(err.message)) throw err;
                }

                for (const [event, key] of [["CreditsRetired", "credits"], ["DebtCleared", "debt"]]) {
                    for (const log of await token.queryFilter(event, block + 1)) retired[key] += log.args.amount;
                }

                const open = new Map(users.map((u) => [u.address, 0n]));
                for (let id = 0n; id < await market.nextListingId(); id++) {
                    const listing = await market.getListing(id);
                    if (listing.status === 0n) open.set(listing.seller, open.get(listing.seller) + listing.amount);
                }

                let credits = 0n;
                let debt = 0n;
                for (const user of users) {
                    const position = await token.getPosition(user.address);
                    credits += position.credits;
                    debt += position.debt;
                    expect(await market.lockedCredits(user.address), `${label}: lock differs from open listings`)
                        .to.equal(open.get(user.address));
                }
                expect(credits, `${label}: credits do not add up`).to.equal(issued.credits - retired.credits);
                expect(debt, `${label}: debt does not add up`).to.equal(issued.debt - retired.debt);
                expect(await ethers.provider.getBalance(await market.getAddress()), `${label}: ETH left behind`)
                    .to.equal(0n);
            }

            expect(accepted, "too few actions succeeded for this test to mean anything").to.be.gt(STEPS / 4);
        });
    }
});
