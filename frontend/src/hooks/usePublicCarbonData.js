/**
 * hooks/usePublicCarbonData.js
 *
 * Fetches participating firms, balances, and global stats from the backend
 * indexed API (GET /api/events/firms & /api/events/global-stats) in 2 HTTP calls,
 * with graceful fallback to direct on-chain RPC scanning if the indexer is unavailable.
 */

import { useState, useEffect, useCallback } from 'react'
import { createPublicClient, http } from 'viem'
import { targetChain, rpcUrl } from '../lib/chainConfig'
import { apiGet } from '../lib/apiClient'
import {
    getParticipatingAddresses,
    getFirmBalance,
    getAllTokenEvents,
    computeGlobalStats,
} from '../utils/blockchainReader'
import { hashAccountId } from '../utils/hashAccountId'

const TOKEN_ADDR = /** @type {`0x${string}`} */ (
    import.meta.env.VITE_CARBON_CREDIT_TOKEN_ADDRESS ?? '0x0'
)
const REFRESH_MS = 30_000

/** Singleton public client — read-only, no signer */
const publicClient = createPublicClient({
    chain: targetChain,
    transport: http(rpcUrl),
})

function hydrateIndexedFirms(rawFirms = []) {
    return rawFirms.map(f => ({
        address: f.address,
        credits: BigInt(f.credits ?? 0),
        debt: BigInt(f.debt ?? 0),
        net: BigInt(f.net ?? 0),
        lastBlock: f.lastBlock != null ? BigInt(f.lastBlock) : null,
        businessName: f.businessName ?? null,
    }))
}

function hydrateIndexedStats(rawStats = {}, fallbackFirmCount = 0) {
    return {
        totalCreditsIssued: BigInt(rawStats.totalCreditsIssued ?? 0),
        totalDebtIssued: BigInt(rawStats.totalDebtIssued ?? 0),
        activeCredits: BigInt(rawStats.activeCredits ?? 0),
        activeDebt: BigInt(rawStats.activeDebt ?? 0),
        totalEvents: Number(rawStats.totalEvents ?? 0),
        firmCount: Number(rawStats.firmCount ?? fallbackFirmCount),
        netPositive: Number(rawStats.netPositive ?? 0),
        netNegative: Number(rawStats.netNegative ?? 0),
    }
}

/**
 * @returns {{
 *   firms: Array<{ address: string, credits: bigint, debt: bigint, net: bigint, lastBlock: bigint|null }>,
 *   globalStats: object | null,
 *   loading: boolean,
 *   error: string | null,
 *   lastRefresh: Date | null,
 *   refresh: () => void,
 * }}
 */
export function usePublicCarbonData() {
    const [firms, setFirms] = useState([])
    const [globalStats, setGlobalStats] = useState(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState(null)
    const [lastRefresh, setLastRefresh] = useState(null)
    const [tick, setTick] = useState(0)

    const fetchAll = useCallback(async () => {
        setLoading(true)
        setError(null)

        const useIndexer = import.meta.env.VITE_USE_INDEXER !== 'false'

        if (useIndexer) {
            try {
                const [firmsRes, statsRes] = await Promise.all([
                    apiGet('/api/events/firms?limit=200'),
                    apiGet('/api/events/global-stats'),
                ])

                if (firmsRes?.success && statsRes?.success) {
                    const hydratedFirms = hydrateIndexedFirms(firmsRes.firms)
                    const hydratedStats = hydrateIndexedStats(statsRes.stats, hydratedFirms.length)

                    // Optional on-chain balance spot-check for the top firm when configured
                    if (
                        import.meta.env.VITE_SPOT_CHECK === 'true' &&
                        TOKEN_ADDR !== '0x0' &&
                        hydratedFirms.length > 0
                    ) {
                        try {
                            const live = await getFirmBalance(publicClient, TOKEN_ADDR, hydratedFirms[0].address)
                            hydratedFirms[0] = { ...hydratedFirms[0], ...live }
                        } catch {
                            // Keep indexed balances if RPC spot-check fails
                        }
                    }

                    setFirms(hydratedFirms)
                    setGlobalStats(hydratedStats)
                    setLastRefresh(new Date())
                    setLoading(false)
                    return
                }
            } catch {
                // Fall back to direct RPC scanning when indexed API is unavailable
            }
        }

        if (TOKEN_ADDR === '0x0') {
            setError('Contract address not configured (VITE_CARBON_CREDIT_TOKEN_ADDRESS missing).')
            setLoading(false)
            return
        }

        try {
            const allEvents = await getAllTokenEvents(publicClient, TOKEN_ADDR)
            const addresses = getParticipatingAddresses(allEvents)

            const balances = await Promise.all(
                addresses.map(addr => getFirmBalance(publicClient, TOKEN_ADDR, addr)
                    .catch(() => ({ address: addr, credits: 0n, debt: 0n, net: 0n }))
                )
            )

            const lastBlockMap = new Map()
            for (const event of allEvents) {
                for (const address of [event.entity, event.buyer]) {
                    const key = address?.toLowerCase()
                    if (key && !lastBlockMap.has(key)) lastBlockMap.set(key, event.blockNumber)
                }
            }

            const profileMap = new Map()
            await Promise.all(
                addresses.map(async (addr) => {
                    try {
                        const hash = await hashAccountId(addr)
                        const data = await apiGet(`/entity/profile/${hash}`)
                        if (data?.exists) profileMap.set(addr.toLowerCase(), data.businessName)
                    } catch {
                        // ignore errors to avoid breaking the dashboard if backend is down
                    }
                })
            )

            const enriched = balances.map(b => ({
                ...b,
                lastBlock: lastBlockMap.get(b.address.toLowerCase()) ?? null,
                businessName: profileMap.get(b.address.toLowerCase()) ?? null,
            }))

            const stats = computeGlobalStats(addresses, balances, allEvents)

            setFirms(enriched)
            setGlobalStats(stats)
            setLastRefresh(new Date())
        } catch (err) {
            console.error('[usePublicCarbonData]', err)
            setError(err?.message ?? 'Failed to load blockchain data.')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        fetchAll()
        const interval = setInterval(() => setTick(t => t + 1), REFRESH_MS)
        return () => clearInterval(interval)
    }, [fetchAll])

    useEffect(() => {
        if (tick > 0) fetchAll()
    }, [tick, fetchAll])

    const refresh = useCallback(() => setTick(t => t + 1), [])

    return { firms, globalStats, loading, error, lastRefresh, refresh }
}
