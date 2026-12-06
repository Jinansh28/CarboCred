import { expect, it } from 'vitest'
import { calculateCredits } from '../lib/carbonCalculator'
import { aggregateCarbonTrends, computeCarbonAnalytics } from './carbonAnalyticsEngine'

const neutral = {
    breakdown: { electricityCO2: 0, waterCO2: 0, directCO2: 0, onChainDebt: 0 },
    totals: { emissions: 0, removals: 0, creditsOwned: 0, mitigation: 0 },
    position: { netCO2: 0, carbonDeficit: 0, carbonSurplus: 0 },
    insight: { netZeroProgress: 0, progressPercentage: 0, statusLabel: 'Neutral', hotspot: 'None' },
}

it('starts neutral and safely ignores invalid inputs', () => {
    expect(computeCarbonAnalytics({})).toEqual(neutral)
    expect(computeCarbonAnalytics({ creditsOwned: 0n, emissionsDebt: 0n })).toEqual(neutral)
    expect(computeCarbonAnalytics({ electricityKWh: -1, waterKL: NaN, directCO2Kg: Infinity,
        treesPlanted: 'invalid', creditsOwned: -2n, emissionsDebt: -Infinity })).toEqual(neutral)
})

it('combines activity with on-chain balances at one kg per token', () => {
    const metrics = computeCarbonAnalytics({ electricityKWh: 1000, waterKL: 100, directCO2Kg: 15,
        treesPlanted: 5, creditsOwned: 40n, emissionsDebt: 20n })
    expect(metrics.breakdown).toEqual({ electricityCO2: 820, waterCO2: 34.4, directCO2: 15, onChainDebt: 20 })
    expect(metrics.totals).toEqual({ emissions: 889.4, removals: 100, creditsOwned: 40, mitigation: 140 })
    expect(metrics.position).toEqual({ netCO2: 749.4, carbonDeficit: 749.4, carbonSurplus: 0 })
    const activity = calculateCredits({ energyKwh: 1000, carbonEmittedKg: 15, treesPlanted: 5 })
    expect(metrics.breakdown.electricityCO2 + metrics.breakdown.directCO2).toBe(activity.emissions)
    expect(metrics.totals.removals).toBe(activity.reductions)
})

const wallet = '0xAB'
const zero = '0x0000000000000000000000000000000000000000'
function transfer(blockNumber, day, from, to, id, value) {
    return { blockNumber, timestamp: day && Date.parse(day), eventName: 'TransferSingle',
        args: { from, to, id, value } }
}

it('groups shuffled mint, debt, purchase, burn and outgoing logs by UTC day', () => {
    const logs = [
        transfer(10n, '2026-02-03', wallet, 'seller', 0n, 2n),
        transfer(1n, '2026-02-01', zero, wallet, 0n, 10n),
        transfer(2n, '2026-02-01', zero, wallet, 1n, 8n),
        transfer(3n, '2026-02-02', 'seller', wallet, 0n, 6n),
        transfer(3n, '2026-02-02', wallet, zero, 1n, 4n),
        transfer(3n, '2026-02-02', 'seller', zero, 0n, 4n),
        transfer(4n, '2026-02-02', wallet, zero, 0n, 1n),
    ]
    expect(aggregateCarbonTrends(logs, '0xab')).toEqual([
        { name: '2026-02-01', Credits: 10, Debt: 8, Net: 2 },
        { name: '2026-02-02', Credits: 15, Debt: 4, Net: 11 },
        { name: '2026-02-03', Credits: 13, Debt: 4, Net: 9 },
    ])
    expect(aggregateCarbonTrends([], wallet)).toEqual([])
})

it('falls back to ordered block buckets and handles batches and self-transfers', () => {
    const logs = [
        transfer(10n, null, wallet, wallet, 0n, 3n),
        { blockNumber: 2n, timestamp: 1000, eventName: 'TransferBatch',
            args: { from: zero, to: wallet, ids: [0n, 1n], values: [5n, 7n] } },
    ]
    expect(aggregateCarbonTrends(logs, wallet)).toEqual([
        { name: 'Block 2', Credits: 5, Debt: 7, Net: -2 },
        { name: 'Block 10', Credits: 5, Debt: 7, Net: -2 },
    ])
})
