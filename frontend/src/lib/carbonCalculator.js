/**
 * lib/carbonCalculator.js
 *
 * Works out the preview shown while a report is typed. 1 token = 1 kg CO₂e.
 *
 * The amounts that count are calculated by the backend (backend/src/services/reportCalculator.js).
 * This follows the same steps with the same factors, and the backend flags any difference.
 */

export function nonNegativeAmount(value) {
    if (!['string', 'number', 'bigint'].includes(typeof value)) return 0
    const amount = Number(value)
    return Number.isFinite(amount) && amount > 0 ? amount : 0
}

// Used by the "what if" sliders on the analytics page. They match factor set in-2026.1.
export const GRID_KG_PER_KWH = 0.716
export const TREE_KG_PER_YEAR = 20

const HUNDREDTHS_OF_GRAMS_PER_KG = 100_000n

/**
 * @param {Record<string, string | null>} activities  null means "not reported"
 * @param {{ factors: Record<string, { kind: string, gramsPerUnit: number }> } | null} factorSet
 * @returns {{ debtKg: number, creditKg: number } | null} null if a value is not a valid number yet
 */
export function previewReport(activities, factorSet) {
    if (!factorSet) return null
    const totals = { DEBT: 0n, CREDIT: 0n }

    for (const [name, { kind, gramsPerUnit }] of Object.entries(factorSet.factors)) {
        const value = activities[name]
        if (value == null) continue
        const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value)
        if (!match) return null
        const hundredths = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
        totals[kind] += hundredths * BigInt(gramsPerUnit)
    }

    return {
        debtKg: Number((totals.DEBT + HUNDREDTHS_OF_GRAMS_PER_KG - 1n) / HUNDREDTHS_OF_GRAMS_PER_KG),
        creditKg: Number(totals.CREDIT / HUNDREDTHS_OF_GRAMS_PER_KG),
    }
}
