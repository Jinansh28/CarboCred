import { expect, it } from 'vitest'
import { calculateCredits } from './carbonCalculator'

const zero = { emissions: 0, reductions: 0, net: 0, credits: 0 }

it('defaults omitted activities to zero', () => {
    expect(calculateCredits()).toEqual(zero)
})

it.each([0, '', '  ', 'invalid', -4, NaN, Infinity, -Infinity, true])(
    'ignores invalid or zero activity %s', value => {
        expect(calculateCredits({
            energyKwh: value, carbonEmittedKg: value, vehicleKm: value,
            recycleKg: value, treesPlanted: value, cleanEnergyKwh: value,
        })).toEqual(zero)
    })

it('converts all six activity inputs to kg and rounds down only earned tokens', () => {
    expect(calculateCredits({
        energyKwh: '100', carbonEmittedKg: 10, vehicleKm: 100,
        recycleKg: 5, treesPlanted: 6, cleanEnergyKwh: 100,
    })).toEqual({ emissions: 113, reductions: 204.5, net: 91.5, credits: 91 })
})
