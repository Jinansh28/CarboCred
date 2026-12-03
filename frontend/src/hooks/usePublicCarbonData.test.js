import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { computeGlobalStats } from '../utils/blockchainReader'

const client = vi.hoisted(() => ({
    getBlockNumber: vi.fn(), getLogs: vi.fn(), readContract: vi.fn(),
}))
vi.mock('viem', async importOriginal => ({
    ...await importOriginal(), createPublicClient: () => client,
}))
vi.mock('../utils/hashAccountId', () => ({ hashAccountId: async address => address }))

afterEach(() => {
    cleanup()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
})

it('includes older issuance as well as non-issuance events in lifetime statistics', () => {
    const events = [
        ...Array.from({ length: 50 }, () => ({ type: 'DEBT_CLEARED', amount: 1n })),
        { type: 'CREDIT_AWARDED', amount: 100n }, { type: 'DEBT_RECORDED', amount: 50n },
    ]
    expect(computeGlobalStats([], [], events)).toMatchObject({
        totalCreditsIssued: 100n, totalDebtIssued: 50n, totalEvents: 52,
    })
})

it('scans each event type once and retains older activity for both trade participants', async () => {
    vi.stubEnv('VITE_CARBON_CREDIT_TOKEN_ADDRESS', '0x123')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
    const { usePublicCarbonData } = await import('./usePublicCarbonData')
    const log = (block, args) => ({ blockNumber: BigInt(block), args })
    const history = {
        CreditsAwarded: [log(1, { entity: '0xA', amount: 200n })],
        DebtRecorded: [log(2, { entity: '0xB', amount: 75n })],
        BalanceUpdated: [log(3, { seller: '0xA', buyer: '0xC', amount: 5n })],
        CreditsRetired: [log(4, { entity: '0xA', amount: 1n })],
        DebtCleared: Array.from({ length: 50 }, (_, i) => log(i + 5, { entity: '0xB', amount: 1n })),
    }
    client.getBlockNumber.mockResolvedValue(54n)
    client.getLogs.mockImplementation(async ({ event }) => history[event.name])
    client.readContract.mockResolvedValue([5n, 1n])
    const { result } = renderHook(usePublicCarbonData)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).toBeNull()
    expect(result.current.globalStats).toMatchObject({
        firmCount: 3, totalCreditsIssued: 200n, totalDebtIssued: 75n, totalEvents: 54,
    })
    expect(Object.fromEntries(result.current.firms.map(firm => [firm.address, firm.lastBlock])))
        .toEqual({ '0xa': 4n, '0xb': 54n, '0xc': 3n })
    expect(client.getLogs).toHaveBeenCalledTimes(5)
})
