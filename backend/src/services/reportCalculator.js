/**
 * services/reportCalculator.js
 *
 * Turns raw activity values into whole kilograms of debt and credit. 1 token = 1 kg CO2e.
 *
 * It uses whole numbers only: values in hundredths of a unit, factors in grams per unit. Decimal
 * fractions such as 0.1 cannot be stored exactly as floating-point numbers, and money-like amounts
 * should not depend on rounding noise.
 *
 * Debt is rounded up and credit is rounded down, so rounding never favours the reporter.
 */

const HUNDREDTHS_OF_GRAMS_PER_KG = 100_000n;

/** "12.5" -> 1250n */
export function toHundredths(value) {
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
    if (!match) throw new Error(`Not a number with at most two decimals: ${value}`);
    return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

/**
 * @param {Record<string, string | null>} activities  null means "not reported"
 * @param {{ version: string, factors: Record<string, { kind: string, gramsPerUnit: number }> }} factorSet
 */
export function calculateReport(activities, factorSet) {
    const totals = { DEBT: 0n, CREDIT: 0n };
    const factorsUsed = {};

    for (const [name, factor] of Object.entries(factorSet.factors)) {
        const value = activities[name];
        if (value === null || value === undefined) continue;
        totals[factor.kind] += toHundredths(value) * BigInt(factor.gramsPerUnit);
        factorsUsed[name] = factor;
    }

    return {
        factorSetVersion: factorSet.version,
        factorsUsed,
        debtKg: Number((totals.DEBT + HUNDREDTHS_OF_GRAMS_PER_KG - 1n) / HUNDREDTHS_OF_GRAMS_PER_KG),
        creditKg: Number(totals.CREDIT / HUNDREDTHS_OF_GRAMS_PER_KG),
    };
}
