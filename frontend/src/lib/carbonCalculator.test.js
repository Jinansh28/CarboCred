import { describe, expect, it } from 'vitest'
import { nonNegativeAmount, previewReport } from './carbonCalculator'
import factorSet from '../../../backend/src/factors/in-2026.1.json'

// Same examples as backend/test/reportCheck.test.js. If the two calculators drift apart, one test fails.
describe('previewReport', () => {
    it.each([
        [{ gridElectricityKwh: '100', dieselLitres: '10' }, { debtKg: 99, creditKg: 0 }],
        [{ solarKwh: '100', recycledKg: '3' }, { debtKg: 0, creditKg: 73 }],
        [{ vehicleKm: '0.01', treesPlanted: '2' }, { debtKg: 1, creditKg: 40 }],
        [{ gridElectricityKwh: null, solarCapacityKw: '5' }, { debtKg: 0, creditKg: 0 }],
    ])('%j', (activities, expected) => {
        expect(previewReport(activities, factorSet)).toEqual(expected)
    })

    it.each(['-1', '1,5', '1e3', '1.234', 'abc'])('shows no estimate for %s', value => {
        expect(previewReport({ gridElectricityKwh: value }, factorSet)).toBeNull()
    })

    it('shows no estimate before the factors are loaded', () => {
        expect(previewReport({ gridElectricityKwh: '1' }, null)).toBeNull()
    })
})

it('nonNegativeAmount ignores everything that is not a positive number', () => {
    expect(['', 'invalid', -4, NaN, Infinity, true, null, undefined].map(nonNegativeAmount)).toEqual(Array(8).fill(0))
    expect(['2.5', 3n, 4].map(nonNegativeAmount)).toEqual([2.5, 3, 4])
})
