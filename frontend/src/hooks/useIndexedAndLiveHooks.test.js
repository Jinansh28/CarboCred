import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const USER_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const { mockClient } = vi.hoisted(() => ({
    mockClient: {
        getBlockNumber: vi.fn(),
        getLogs: vi.fn(),
        readContract: vi.fn(),
        getBlock: vi.fn(),
    },
}))

vi.mock('viem', async (importOriginal) => ({
    ...(await importOriginal()),
    createPublicClient: () => mockClient,
}))

vi.mock('wagmi', () => ({
    useAccount: () => ({ address: USER_ADDR, isConnected: true }),
}))

import { useLiveFeed } from './useLiveFeed'
import { usePublicCarbonData } from './usePublicCarbonData'
import { useUserTransactions } from './useUserTransactions'

describe('M4.2 Frontend Indexed Hooks & WebSocket Reconnect', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    afterEach(() => {
        cleanup()
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it('useLiveFeed reconnects with exponential backoff and cleans up timers on unmount', () => {
        vi.useFakeTimers()
        const instances = []

        class MockWebSocket {
            constructor(url) {
                this.url = url
                this.closed = false
                instances.push(this)
            }
            close() {
                this.closed = true
            }
        }
        vi.stubGlobal('WebSocket', MockWebSocket)

        const { result, unmount } = renderHook(() =>
            useLiveFeed({ wsUrl: 'ws://test:4000', baseDelayMs: 1000, maxDelayMs: 4000 })
        )

        expect(instances).toHaveLength(1)
        expect(result.current.connected).toBe(false)

        // Open first socket and receive message
        act(() => {
            instances[0].onopen()
            instances[0].onmessage({ data: JSON.stringify({ type: 'connected' }) })
            instances[0].onmessage({ data: JSON.stringify({ type: 'CreditsAwarded', amount: '10' }) })
        })
        expect(result.current.connected).toBe(true)
        expect(result.current.events).toHaveLength(1)

        // Drop connection -> should wait 1000ms before reconnecting
        act(() => {
            instances[0].onclose()
        })
        expect(result.current.connected).toBe(false)
        expect(instances).toHaveLength(1)

        act(() => {
            vi.advanceTimersByTime(999)
        })
        expect(instances).toHaveLength(1)

        act(() => {
            vi.advanceTimersByTime(1)
        })
        expect(instances).toHaveLength(2)

        // Second drop without opening -> backoff doubles to 2000ms
        act(() => {
            instances[1].onclose()
        })
        act(() => {
            vi.advanceTimersByTime(1999)
        })
        expect(instances).toHaveLength(2)
        act(() => {
            vi.advanceTimersByTime(1)
        })
        expect(instances).toHaveLength(3)

        // Third drop -> schedule 4000ms, then unmount before timer fires
        act(() => {
            instances[2].onclose()
        })
        unmount()
        act(() => {
            vi.advanceTimersByTime(10000)
        })
        expect(instances).toHaveLength(3)
        expect(instances[2].closed).toBe(true)
    })

    it('usePublicCarbonData loads firms and stats from indexed API without scanning RPC logs', async () => {
        const fetchMock = vi.fn(async (url) => {
            if (url.includes('/api/events/firms')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        firms: [
                            {
                                address: USER_ADDR,
                                credits: '200',
                                debt: '50',
                                net: '150',
                                lastBlock: 42,
                                businessName: 'SolarGrid',
                            },
                        ],
                    }),
                }
            }
            if (url.includes('/api/events/global-stats')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        stats: {
                            totalCreditsIssued: '200',
                            totalDebtIssued: '50',
                            activeCredits: '200',
                            activeDebt: '50',
                            totalEvents: 2,
                            firmCount: 1,
                            netPositive: 1,
                            netNegative: 0,
                        },
                    }),
                }
            }
            return { ok: false, status: 404, json: async () => ({ success: false }) }
        })
        vi.stubGlobal('fetch', fetchMock)

        const { result } = renderHook(() => usePublicCarbonData())
        await waitFor(() => expect(result.current.loading).toBe(false))

        expect(result.current.error).toBeNull()
        expect(mockClient.getLogs).not.toHaveBeenCalled()
        expect(result.current.firms).toEqual([
            {
                address: USER_ADDR,
                credits: 200n,
                debt: 50n,
                net: 150n,
                lastBlock: 42n,
                businessName: 'SolarGrid',
            },
        ])
        expect(result.current.globalStats).toEqual({
            totalCreditsIssued: 200n,
            totalDebtIssued: 50n,
            activeCredits: 200n,
            activeDebt: 50n,
            totalEvents: 2,
            firmCount: 1,
            netPositive: 1,
            netNegative: 0,
        })
    })

    it('useUserTransactions loads transactions, balanceLogs, and summary from indexed API with BigInt hydration', async () => {
        const fetchMock = vi.fn(async (url) => {
            if (url.includes(`/api/events/history/${USER_ADDR}`)) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        address: USER_ADDR,
                        transactions: [
                            {
                                id: '0x1-1',
                                txHash: '0x1',
                                blockNumber: 10,
                                eventName: 'CreditsAwarded',
                                type: 'MINT',
                                amount: '75',
                                timestamp: 1700000000000,
                                counterparty: null,
                            },
                        ],
                        balanceLogs: [
                            {
                                eventName: 'TransferSingle',
                                transactionHash: '0x1',
                                blockNumber: '10',
                                logIndex: 0,
                                timestamp: 1700000000000,
                                args: {
                                    from: '0x0000000000000000000000000000000000000000',
                                    to: USER_ADDR,
                                    id: '0',
                                    value: '75',
                                },
                            },
                        ],
                        summary: {
                            totalReceived: '0',
                            totalSent: '0',
                            totalMinted: '75',
                            totalRetired: '0',
                            totalDebt: '0',
                        },
                    }),
                }
            }
            return { ok: false, status: 404, json: async () => ({ success: false }) }
        })
        vi.stubGlobal('fetch', fetchMock)

        const { result } = renderHook(() => useUserTransactions())
        await waitFor(() => expect(result.current.loading).toBe(false))

        expect(result.current.error).toBeNull()
        expect(mockClient.getLogs).not.toHaveBeenCalled()
        expect(result.current.transactions[0]).toMatchObject({
            type: 'MINT',
            amount: 75n,
            blockNumber: 10n,
        })
        expect(result.current.balanceLogs[0]).toMatchObject({
            eventName: 'TransferSingle',
            blockNumber: 10n,
            args: { id: 0n, value: 75n },
        })
        expect(result.current.summary).toEqual({
            totalReceived: 0n,
            totalSent: 0n,
            totalMinted: 75n,
            totalRetired: 0n,
            totalDebt: 0n,
        })
    })
})
