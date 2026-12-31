import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkReport } from "../src/services/reportCheck/checkReport.js";
import { runReportCheck } from "../src/services/reportCheck/index.js";
import config from "../src/services/reportCheck/config.json" with { type: "json" };
import currentFactors from "../src/factors/index.js";
import { calculateReport, toHundredths } from "../src/services/reportCalculator.js";
import { toFacilityKey } from "../src/services/reportInput.js";

const NOTHING = {
    gridElectricityKwh: null, dieselLitres: null, vehicleKm: null, otherDirectCo2eKg: null,
    solarKwh: null, solarCapacityKw: null, recycledKg: null, treesPlanted: null,
};

/** A report for one month of 2025. All months used here have 31 days, so per-day values stay simple. */
function report(month, activities = {}, extra = {}) {
    return {
        id: `m${month}`,
        approved: true,
        periodStart: new Date(Date.UTC(2025, month - 1, 1)),
        periodEnd: new Date(Date.UTC(2025, month, 0)),
        activities: { ...NOTHING, ...activities },
        debtKg: 1000,
        creditKg: 0,
        evidence: { reference: "bill", sha256: null },
        preview: null,
        ...extra,
    };
}

const check = (current, facilityReports = [], evidenceMatches = []) =>
    checkReport(current, { facilityReports, evidenceMatches }, config);
const fired = (result, rule) => result.reasons.find((reason) => reason.rule === rule)?.level ?? null;
const usual = { gridElectricityKwh: "1200" };
const past = (activities = usual, extra) => [1, 3, 5].map((month) => report(month, activities, extra));

describe("calculateReport", () => {
    const calculate = (activities) => calculateReport({ ...NOTHING, ...activities }, currentFactors);

    it("matches a calculation by hand, rounding debt up and credit down", () => {
        // 100 x 0.716 = 71.6; 10 x 2.698 = 26.98; together 98.58 -> 99
        assert.equal(calculate({ gridElectricityKwh: "100", dieselLitres: "10" }).debtKg, 99);
        // 100 x 0.716 = 71.6; 3 x 0.5 = 1.5; together 73.1 -> 73
        assert.equal(calculate({ solarKwh: "100", recycledKg: "3" }).creditKg, 73);
    });

    it("counts even the smallest emission, and does not round exact results", () => {
        assert.equal(calculate({ vehicleKm: "0.01" }).debtKg, 1);
        assert.equal(calculate({ otherDirectCo2eKg: "7" }).debtKg, 7);
        assert.equal(calculate({ treesPlanted: "2" }).creditKg, 40);
    });

    it("treats zero as reported and null as not reported", () => {
        const result = calculate({ gridElectricityKwh: "0" });
        assert.equal(result.debtKg, 0);
        assert.deepEqual(Object.keys(result.factorsUsed), ["gridElectricityKwh"]);
    });

    it("stays exact at the largest values the API accepts", () => {
        const most = "999999999.99";
        const { debtKg } = calculate({ gridElectricityKwh: most, dieselLitres: most, vehicleKm: most, otherDirectCo2eKg: most });
        assert.equal(debtKg, 4599000000); // 999999999.99 x (0.716 + 2.698 + 0.185 + 1) = 4598999999.95, rounded up
        assert.ok(Number.isSafeInteger(debtKg));
        assert.equal(toHundredths("0.1") + toHundredths("0.2"), toHundredths("0.3"));
    });

    it("every factor names its unit, year and source", () => {
        for (const [name, factor] of Object.entries(currentFactors.factors)) {
            assert.ok(Number.isInteger(factor.gramsPerUnit) && factor.unit && factor.year && factor.source, name);
        }
    });

    it("recognises the same facility despite spacing and capitals", () => {
        assert.equal(toFacilityKey("  Pune   Workshop "), toFacilityKey("pune workshop"));
    });
});

describe("checkReport", () => {
    it("an ordinary report with enough history is low risk, with no reasons", () => {
        const result = check(report(7, { gridElectricityKwh: "1250" }), [...past(), report(6, usual)]);
        assert.deepEqual([result.level, result.reasons], ["LOW", []]);
    });

    it("R1: a preview that differs from the server's result", () => {
        const current = report(7, usual, { preview: { debtKg: 1000, creditKg: 0 } });
        assert.equal(fired(check(current), "R1"), null);
        assert.equal(fired(check({ ...current, debtKg: 1001 }), "R1"), "MEDIUM");
    });

    it("R2 and R3: 5 kW in 31 days can give at most 3720 kWh, and plausibly 1116", () => {
        const solar = (kwh) => check(report(7, { solarKwh: kwh, solarCapacityKw: "5" }));
        const both = (kwh) => [fired(solar(kwh), "R2"), fired(solar(kwh), "R3")];
        assert.deepEqual(both("1116"), [null, null]);
        assert.deepEqual(both("1116.01"), [null, "MEDIUM"]);
        assert.deepEqual(both("3720"), [null, "MEDIUM"]);
        assert.deepEqual(both("3720.01"), ["HIGH", null]);
    });

    it("R4: overlapping periods, even by one month, also when the other report is not approved yet", () => {
        const spring = report(3, usual, { approved: false, periodEnd: new Date(Date.UTC(2025, 5, 0)) }); // March to May
        assert.equal(fired(check(report(5, usual), [spring]), "R4"), "HIGH");
        assert.equal(fired(check(report(6, usual), [spring]), "R4"), null);
    });

    it("R5: evidence used before", () => {
        assert.equal(fired(check(report(7, usual), [], [report(1)]), "R5"), "HIGH");
        assert.equal(fired(check(report(7, usual)), "R5"), null);
    });

    it("R6: half or double the usual debt is still accepted, anything beyond is not", () => {
        const level = (debtKg) => fired(check(report(7, usual, { debtKg }), past()), "R6");
        assert.deepEqual([500, 499, 2000, 2001].map(level), [null, "HIGH", null, "MEDIUM"]);
    });

    it("R6: compares per day, so a longer period is not suspicious by itself", () => {
        const quarter = report(7, usual, { debtKg: 3000, periodEnd: new Date(Date.UTC(2025, 9, 0)) });
        assert.equal(fired(check(quarter, past()), "R6"), null);
    });

    it("R6: reports that were never approved cannot change what is usual", () => {
        const planted = [2, 4, 6].map((month) => report(month, usual, { debtKg: 100, approved: false }));
        assert.equal(fired(check(report(7, usual, { debtKg: 100 }), [...past(), ...planted]), "R6"), "HIGH");
    });

    it("R7: values about 1,000 times off, in either direction", () => {
        const level = (kwh) => fired(check(report(7, { gridElectricityKwh: kwh }), past()), "R7");
        assert.deepEqual(["1.2", "1200000"].map(level), ["HIGH", "HIGH"]);
        assert.deepEqual(["1.75", "0.85", "120"].map(level), [null, null, null]); // 686, 1412 and 10 times
    });

    it("R8: something usually reported is blank or zero", () => {
        for (const value of [null, "0"]) {
            assert.equal(fired(check(report(7, { gridElectricityKwh: value, vehicleKm: "5" }), past()), "R8"), "HIGH");
        }
        const rarely = [report(1, { vehicleKm: "5" }), report(3, usual), report(5, usual)];
        assert.equal(fired(check(report(7, usual), rarely), "R8"), null);
    });

    it("R9: a missing month before this report", () => {
        assert.equal(fired(check(report(7, usual), [report(5)]), "R9"), "MEDIUM");
        assert.equal(fired(check(report(7, usual), [report(6)]), "R9"), null);
    });

    it("R10: credits without any emissions", () => {
        assert.equal(fired(check(report(7, {}, { creditKg: 5, debtKg: 0 })), "R10"), "MEDIUM");
        assert.equal(fired(check(report(7, {}, { creditKg: 5, debtKg: 1 })), "R10"), null);
    });

    it("R11: values copied from an earlier period", () => {
        const both = { gridElectricityKwh: "1200", vehicleKm: "50" };
        assert.equal(fired(check(report(7, both), [report(6, { ...both, gridElectricityKwh: "1200.00" })]), "R11"), "MEDIUM");
        assert.equal(fired(check(report(7, both), [report(6, { ...both, vehicleKm: "51" })]), "R11"), null);
    });

    it("R12: figures nobody can confirm", () => {
        assert.equal(fired(check(report(7, { otherDirectCo2eKg: "5" })), "R12"), "LOW");
        assert.equal(fired(check(report(7, usual, { evidence: { reference: null, sha256: null } })), "R12"), "LOW");
    });

    it("R13: says openly when there is too little history", () => {
        assert.equal(fired(check(report(7, usual), past().slice(0, 2)), "R13"), "INFO");
        assert.equal(fired(check(report(7, usual), past()), "R13"), null);
    });

    it("R14: trees claimed again", () => {
        assert.equal(fired(check(report(7, { treesPlanted: "50" }), [report(1, { treesPlanted: "50" })]), "R14"), "MEDIUM");
    });

    it("the level is the highest rule that fired, and the most serious reason comes first", () => {
        const result = check(report(7, { ...usual, solarKwh: "9999", solarCapacityKw: "5" }, { debtKg: 5000 }), past());
        assert.equal(result.level, "HIGH");
        assert.equal(result.reasons[0].rule, "R2");
    });

    it("never calls a report fraudulent, verified or safe", () => {
        const everything = check(
            report(7, { solarKwh: "9999", solarCapacityKw: "5", treesPlanted: "1", otherDirectCo2eKg: "1" }, { debtKg: 1, creditKg: 9, preview: {} }),
            [...past({ ...usual, treesPlanted: "1" }), report(7)], [report(1)]);
        assert.ok(everything.reasons.length >= 7);
        assert.doesNotMatch(JSON.stringify(everything), /fraud|verified|\bsafe\b|passed/i);
    });
});

describe("runReportCheck", () => {
    const silent = { error() {} };
    const request = { _id: "1", schemaVersion: 2, status: "PENDING", report: report(7, usual), calculation: { debtKg: 1, creditKg: 0 } };
    const modelThat = (lean) => {
        const chain = { sort: () => chain, limit: () => chain, lean };
        return { find: () => chain };
    };

    it("gives NOT_CHECKED when a rule, the database or the time limit fails", async () => {
        const working = modelThat(async () => []);
        const cases = [
            { CreditRequestModel: working, checkFn: () => { throw new Error("bug"); } },
            { CreditRequestModel: modelThat(async () => { throw new Error("down"); }) },
            { CreditRequestModel: modelThat(() => new Promise(() => {})), timeoutMs: 5 },
        ];
        for (const options of cases) {
            assert.equal((await runReportCheck(request, "SUBMIT", { log: silent, ...options })).level, "NOT_CHECKED");
        }
        const fine = await runReportCheck(request, "SUBMIT", { log: silent, CreditRequestModel: working });
        assert.equal(fine.level, "LOW");
        assert.equal(fine.checkVersion, config.version);
    });

    it("gives NOT_CHECKED for older requests without activity data", async () => {
        assert.equal((await runReportCheck({ _id: "1", type: "DEBT", amount: 5 }, "SUBMIT", { log: silent })).level, "NOT_CHECKED");
    });
});
