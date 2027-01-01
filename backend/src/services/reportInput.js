/**
 * services/reportInput.js
 *
 * Decides what a valid report looks like. Everything else in the backend can trust its result.
 */

import { z } from 'zod';

// Up to 999,999,999.99, which keeps every total far below the largest exact JavaScript integer.
const amount = z
    .string()
    .trim()
    .regex(/^\d{1,9}(\.\d{1,2})?$/, 'Use a positive number with at most two decimals')
    .nullable()
    .default(null);

const wholeAmount = z
    .string()
    .trim()
    .regex(/^\d{1,9}$/, 'Use a whole number')
    .nullable()
    .default(null);

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use the form YYYY-MM');

const isPositive = (value) => value !== null && Number(value) > 0;
const DAY_MS = 24 * 60 * 60 * 1000;
const firstDay = (yearMonth) => new Date(`${yearMonth}-01T00:00:00Z`);
const lastDay = (yearMonth) => {
    const [year, monthNumber] = yearMonth.split('-').map(Number);
    return new Date(Date.UTC(year, monthNumber, 0)); // day 0 of the next month
};

const reportSchema = z
    .object({
        facilityName: z.string().trim().min(2).max(100),
        // Whole months make overlaps and gaps between reports easy to find.
        fromMonth: month,
        toMonth: month,
        activities: z.strictObject({
            gridElectricityKwh: amount,
            dieselLitres: amount,
            vehicleKm: amount,
            otherDirectCo2eKg: amount,
            solarKwh: amount,
            solarCapacityKw: amount,
            recycledKg: amount,
            treesPlanted: wholeAmount,
        }),
        otherDirectNote: z.string().trim().max(200).default(''),
        evidence: z
            .object({
                reference: z.string().trim().max(200).default(''),
                sha256: z.string().toLowerCase().regex(/^[0-9a-f]{64}$/, 'Not a SHA-256 value').nullable().default(null),
            })
            .default({ reference: '', sha256: null }),
    })
    .superRefine((report, ctx) => {
        const problem = (path, message) => ctx.addIssue({ code: 'custom', path, message });
        const { activities } = report;

        if (report.toMonth < report.fromMonth) problem(['toMonth'], 'The last month is before the first');
        // lastDay is that day at 00:00, so the day itself still has to pass.
        else if (lastDay(report.toMonth).getTime() + DAY_MS > Date.now()) problem(['toMonth'], 'The period is not over yet');
        else if (lastDay(report.toMonth) - firstDay(report.fromMonth) > 366 * 86_400_000) {
            problem(['toMonth'], 'A report can cover at most 12 months');
        }
        if (isPositive(activities.solarKwh) && !isPositive(activities.solarCapacityKw)) {
            problem(['activities', 'solarCapacityKw'], 'Solar output needs the installed capacity in kW');
        }
        if (isPositive(activities.otherDirectCo2eKg) && !report.otherDirectNote) {
            problem(['otherDirectNote'], 'Explain where this figure comes from');
        }
    });

const submissionSchema = z.object({
    entityAddress: z.string().optional(),
    report: reportSchema,
    // What the page showed the user. Only compared with our own result, never used as the amount.
    preview: z.object({ debtKg: z.number(), creditKg: z.number() }).nullable().default(null),
});

/** Different spelling of the same name should still count as the same facility. */
export function toFacilityKey(name) {
    return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** @returns {{ error: string } | { entityAddress?: string, report: object, preview: object | null }} */
export function parseSubmission(body) {
    if (body && typeof body === 'object' && ('amount' in body || 'type' in body)) {
        return { error: 'This request format is no longer accepted. Send the raw activity values in "report".' };
    }
    const result = submissionSchema.safeParse(body);
    if (!result.success) {
        const issue = result.error.issues[0];
        return { error: `${issue.path.join('.') || 'request'}: ${issue.message}` };
    }
    const { report, preview, entityAddress } = result.data;
    return {
        entityAddress,
        preview,
        report: {
            facilityName: report.facilityName,
            facilityKey: toFacilityKey(report.facilityName),
            periodStart: firstDay(report.fromMonth),
            periodEnd: lastDay(report.toMonth),
            activities: report.activities,
            otherDirectNote: report.otherDirectNote || null,
            evidence: { reference: report.evidence.reference || null, sha256: report.evidence.sha256 },
        },
    };
}
