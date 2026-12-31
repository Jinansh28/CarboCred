/**
 * services/reportCheck/checkReport.js
 *
 * Compares one report with simple rules and with the same facility's earlier reports.
 * It only advises: nothing here can approve, reject or mint.
 *
 * This is a pure function. It reads no database and no clock, so the same input always gives the
 * same answer and every rule can be tested with plain objects. Rule numbers match ML_CHECK_DESIGN.md.
 */

const DAY_MS = 86_400_000;
const LEVELS = ['INFO', 'LOW', 'MEDIUM', 'HIGH'];
const EMISSIONS = ['gridElectricityKwh', 'dieselLitres', 'vehicleKm', 'otherDirectCo2eKg'];
const MEASURED = [...EMISSIONS, 'solarKwh', 'recycledKg'];

const LABELS = {
    gridElectricityKwh: 'grid electricity',
    dieselLitres: 'diesel',
    vehicleKm: 'vehicle distance',
    otherDirectCo2eKg: 'other direct emissions',
    solarKwh: 'solar output',
    recycledKg: 'recycled waste',
};

const num = (value) => (value === null || value === undefined ? 0 : Number(value));
const time = (date) => new Date(date).getTime();
const day = (date) => new Date(date).toISOString().slice(0, 10);
const daysIn = (report) => Math.round((time(report.periodEnd) - time(report.periodStart)) / DAY_MS) + 1;
const round = (value) => Math.round(value * 100) / 100;

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const skip = (why) => ({ skip: why });
const flag = (level, message, values = {}) => ({ level, message, values });

/** Each rule returns flag(...), skip(...) or null when there is nothing to say. */
const RULES = {
    R1({ report }) {
        if (!report.preview) return skip('The page sent no preview');
        const { preview, debtKg, creditKg } = report;
        if (preview.debtKg === debtKg && preview.creditKg === creditKg) return null;
        return flag('MEDIUM', 'The amounts shown to the user differ from the server\'s result.', {
            shownDebt: preview.debtKg, serverDebt: debtKg, shownCredit: preview.creditKg, serverCredit: creditKg,
        });
    },

    R2({ report, solarLimit }) {
        if (!num(report.activities.solarKwh)) return skip('No solar output reported');
        const output = num(report.activities.solarKwh);
        if (output <= solarLimit) return null;
        return flag('HIGH', 'Solar output is more than the panels could produce running day and night.', {
            reportedKwh: output, maximumKwh: round(solarLimit),
        });
    },

    R3({ report, solarLimit, config }) {
        if (!num(report.activities.solarKwh)) return skip('No solar output reported');
        const output = num(report.activities.solarKwh);
        const plausible = solarLimit * config.solarPlausibleShare;
        if (output <= plausible || output > solarLimit) return null; // R2 covers the impossible case
        return flag('MEDIUM', 'Solar output is higher than panels of this size usually produce.', {
            reportedKwh: output, plausibleKwh: round(plausible),
        });
    },

    R4({ report, facilityReports }) {
        const overlap = facilityReports.find((other) =>
            time(other.periodStart) <= time(report.periodEnd) && time(other.periodEnd) >= time(report.periodStart));
        if (!overlap) return null;
        return flag('HIGH', 'Another report for this facility covers some of the same days.', {
            otherReport: overlap.id, from: day(overlap.periodStart), to: day(overlap.periodEnd),
        });
    },

    R5({ report, evidenceMatches }) {
        if (!report.evidence?.reference && !report.evidence?.sha256) return skip('No evidence given');
        if (!evidenceMatches.length) return null;
        return flag('HIGH', 'The same evidence was used in another report.', { otherReport: evidenceMatches[0].id });
    },

    R6({ report, recent, config }) {
        if (recent.length < config.historyMin) return skip('Too few earlier approved reports');
        const usual = median(recent.map((other) => other.debtKg / daysIn(other)));
        if (!usual) return skip('Earlier reports recorded no debt');
        const current = report.debtKg / daysIn(report);
        const values = { currentPerDay: round(current), usualPerDay: round(usual), reportsUsed: recent.length };
        const change = Math.round(Math.abs(current / usual - 1) * 100);
        if (current < usual * config.debtLowRatio) {
            return flag('HIGH', `Debt per day is ${change}% below this facility's usual level.`, values);
        }
        if (current > usual * config.debtHighRatio) {
            return flag('MEDIUM', `Debt per day is ${change}% above this facility's usual level.`, values);
        }
        return null;
    },

    R7({ report, recent, config }) {
        if (!recent.length) return skip('No earlier approved reports');
        for (const name of MEASURED) {
            const current = num(report.activities[name]) / daysIn(report);
            const earlier = recent.map((other) => num(other.activities[name]) / daysIn(other)).filter(Boolean);
            if (!current || !earlier.length) continue;
            const usual = median(earlier);
            const factor = Math.max(current / usual, usual / current);
            if (factor < config.unitErrorMin || factor > config.unitErrorMax) continue;
            const direction = current > usual ? 'larger' : 'smaller';
            return flag('HIGH', `The ${LABELS[name]} value is about 1,000 times ${direction} than usual. Check the unit.`, {
                currentPerDay: round(current), usualPerDay: round(usual),
            });
        }
        return null;
    },

    R8({ report, recent, config }) {
        if (recent.length < config.historyMin) return skip('Too few earlier approved reports');
        const missing = EMISSIONS.filter((name) =>
            !num(report.activities[name])
            && recent.filter((other) => num(other.activities[name]) > 0).length > recent.length / 2);
        if (!missing.length) return null;
        return flag('HIGH', `Usually reported, but missing or zero this time: ${missing.map((n) => LABELS[n]).join(', ')}.`, {
            reportsUsed: recent.length,
        });
    },

    R9({ report, facilityReports }) {
        const earlier = facilityReports.filter((other) => time(other.periodEnd) < time(report.periodStart));
        if (!earlier.length) return skip('No earlier reports');
        const lastEnd = Math.max(...earlier.map((other) => time(other.periodEnd)));
        const missingDays = Math.round((time(report.periodStart) - lastEnd) / DAY_MS) - 1;
        if (missingDays <= 0) return null;
        return flag('MEDIUM', 'There is a period without a report before this one.', {
            lastReportEnded: day(lastEnd), thisReportStarts: day(report.periodStart), missingDays,
        });
    },

    R10({ report }) {
        if (!report.creditKg) return skip('No credits claimed');
        if (report.debtKg) return null;
        return flag('MEDIUM', 'Credits are claimed, but no emissions are reported for the period.', { creditKg: report.creditKg });
    },

    R11({ report, facilityReports }) {
        const used = MEASURED.filter((name) => num(report.activities[name]) > 0);
        if (!used.length) return skip('No measured values');
        const copy = facilityReports.find((other) =>
            time(other.periodEnd) < time(report.periodStart)
            && MEASURED.every((name) => num(report.activities[name]) === num(other.activities[name])));
        if (!copy) return null;
        return flag('MEDIUM', 'All values are identical to an earlier report.', {
            otherReport: copy.id, from: day(copy.periodStart), to: day(copy.periodEnd),
        });
    },

    R12({ report }) {
        const why = [];
        if (num(report.activities.otherDirectCo2eKg) > 0) why.push('it uses a CO2e figure that cannot be recalculated');
        if (!report.evidence?.reference && !report.evidence?.sha256) why.push('no evidence is given');
        return why.length ? flag('LOW', `Harder to confirm: ${why.join(', and ')}.`) : null;
    },

    R13({ recent, config }) {
        if (recent.length >= config.historyMin) return null;
        return flag('INFO', 'Too few earlier approved reports to compare with. An unusual value would not be noticed.', {
            available: recent.length, needed: config.historyMin,
        });
    },

    R14({ report, facilityReports }) {
        if (!num(report.activities.treesPlanted)) return skip('No trees reported');
        const earlier = facilityReports.find((other) => num(other.activities.treesPlanted) > 0);
        if (!earlier) return null;
        return flag('MEDIUM', 'This facility already claimed credits for trees. They may be the same trees.', {
            otherReport: earlier.id, treesThen: num(earlier.activities.treesPlanted), treesNow: num(report.activities.treesPlanted),
        });
    },
};

/**
 * @param {object} report   activities, periodStart, periodEnd, debtKg, creditKg, evidence, preview
 * @param {{ facilityReports: object[], evidenceMatches: object[] }} history
 *        facilityReports: reports of the same facility that were not rejected, in the same shape plus id and approved
 * @param {object} config   thresholds, see config.json
 */
export function checkReport(report, history, config) {
    // Only approved reports define what is "usual". Otherwise someone could submit a few low
    // reports first, just to make the next low one look normal.
    const recent = history.facilityReports
        .filter((other) => other.approved && time(other.periodEnd) < time(report.periodStart))
        .sort((a, b) => time(b.periodEnd) - time(a.periodEnd))
        .slice(0, config.historyMax);

    const context = {
        ...history,
        report,
        config,
        recent,
        solarLimit: num(report.activities.solarCapacityKw) * 24 * daysIn(report),
    };

    const reasons = [];
    const skipped = [];
    for (const [rule, run] of Object.entries(RULES)) {
        const result = run(context);
        if (result?.skip) skipped.push({ rule, why: result.skip });
        else if (result) reasons.push({ rule, ...result });
    }

    const rank = Math.max(LEVELS.indexOf('LOW'), ...reasons.map(({ level }) => LEVELS.indexOf(level)));
    reasons.sort((a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level));
    return { level: LEVELS[rank], reasons, skipped };
}
