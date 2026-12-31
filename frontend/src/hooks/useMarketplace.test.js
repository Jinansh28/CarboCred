import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ write: vi.fn(), waitForReceipt: vi.fn(), address: '0xSeller2', listings: [], available: [] }))

vi.mock('../lib/chainConfig', () => ({ targetChainId: 11155111 }))
vi.mock('wagmi', () => ({
    useAccount: () => ({ address: mocks.address }),
    usePublicClient: () => ({ waitForTransactionReceipt: mocks.waitForReceipt }),
    useWriteContract: () => ({ writeContractAsync: mocks.write }),
    useReadContract: ({ functionName }) => ({ data: functionName === 'nextListingId' ? 3n : mocks.listings, refetch: vi.fn() }),
    useReadContracts: () => ({ data: mocks.available.map(result => ({ result })), refetch: vi.fn() }),
}))

import { useActiveListings, useCancelListing, useListCredits, usePurchaseListing } from './useMarketplace'

beforeEach(() => {
    vi.clearAllMocks()
    mocks.write.mockResolvedValue('0xhash')
    mocks.waitForReceipt.mockResolvedValue({ status: 'success' })
})
afterEach(cleanup)

const actions = [
    ['listCredits', useListCredits, hook => hook.listCredits(5n, '0.01'), { args: [5n, 10n ** 16n] }],
    ['purchaseListing', usePurchaseListing, hook => hook.purchase(7n, 123n), { args: [7n], value: 123n }],
    ['purchasePartial', usePurchaseListing, hook => hook.purchase(7n, 45n, 2n), { args: [7n, 2n], value: 45n }],
    ['cancelListing', useCancelListing, hook => hook.cancel(7n), { args: [7n] }],
]

it.each(actions)('%s is only valid on the configured network and sends the exact values', async (functionName, useHook, run, expected) => {
    const { result } = renderHook(() => useHook())
    await act(() => run(result.current))
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ functionName, chainId: 11155111, ...expected }))
    if (!('value' in expected)) expect(mocks.write.mock.calls[0][0]).not.toHaveProperty('value')
})

it.each(actions)('%s fails when the transaction was mined but reverted', async (_name, useHook, run) => {
    mocks.waitForReceipt.mockResolvedValue({ status: 'reverted' })
    const { result } = renderHook(() => useHook())
    await act(() => expect(run(result.current)).rejects.toThrow('failed on the blockchain'))
    expect(result.current.isPending).toBe(false)
})

it('hides listings that nobody can buy, except from their seller', () => {
    mocks.listings = [
        { id: 0n, seller: '0xSeller1', amount: 5n, status: 0 },
        { id: 1n, seller: '0xSeller2', amount: 5n, status: 0 },
        { id: 2n, seller: '0xSeller3', amount: 5n, status: 0 },
        { id: 3n, seller: '0xSeller3', amount: 5n, status: 2 },
    ]
    mocks.available = [-1n, -1n, 0n]
    const { result } = renderHook(() => useActiveListings())
    expect(result.current.listings.map(({ id, isCovered }) => [id, isCovered])).toEqual([[1n, false], [2n, true]])
})
