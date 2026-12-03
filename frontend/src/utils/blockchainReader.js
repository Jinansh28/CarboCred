/**
 * utils/blockchainReader.js
 *
 * Read-only, trustless blockchain data layer.
 * Uses viem (already in project) — NO signer, NO writes, NO database.
 *
 */

import { parseAbiItem } from 'viem'

// ── Event signatures ────────────────────────────────────────────────────────
const CREDITS_AWARDED_ABI = parseAbiItem('event CreditsAwarded(address indexed entity, uint256 amount, string reason)')
const DEBT_RECORDED_ABI = parseAbiItem('event DebtRecorded(address indexed entity, uint256 amount, string reason)')
const DEBT_CLEARED_ABI = parseAbiItem('event DebtCleared(address indexed entity, uint256 amount)')
const CREDITS_RETIRED_ABI = parseAbiItem('event CreditsRetired(address indexed entity, uint256 amount)')
const BALANCE_UPDATED_ABI = parseAbiItem('event BalanceUpdated(address indexed seller, address indexed buyer, uint256 amount, uint256 sellerCreditBalance, uint256 buyerCreditBalance)')

// Compact read-only ERC-1155 ABI surface
const TOKEN_ABI = [
    { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }, { name: 'id', type: 'uint256' }], outputs: [{ name: '', type: 'uint256' }] },
    { type: 'function', name: 'netCredits', stateMutability: 'view', inputs: [{ name: 'entity', type: 'address' }], outputs: [{ name: '', type: 'int256' }] },
    { type: 'function', name: 'getPosition', stateMutability: 'view', inputs: [{ name: 'entity', type: 'address' }], outputs: [{ name: 'credits', type: 'uint256' }, { name: 'debt', type: 'uint256' }] },
]

// Maximum block range per getLogs call (avoids RPC limits)
const BLOCK_CHUNK = 2000n

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Retry a promise-returning fn up to `times` times with exponential backoff */
async function withRetry(fn, times = 3) {
    let lastErr
    for (let i = 0; i < times; i++) {
        try { return await fn() }
        catch (err) {
            lastErr = err
            await new Promise(r => setTimeout(r, 300 * (i + 1)))
        }
    }
    throw lastErr
}

/**
 * Fetch logs in chunks across the full block range to avoid RPC limits.
 * @param {import('viem').PublicClient} client
 * @param {{ address: `0x${string}`, event: any, latest: bigint }} params
 */
async function getLogs(client, { address, event, latest }) {
    const allLogs = []

    for (let from = 0n; from <= latest; from += BLOCK_CHUNK) {
        const to = from + BLOCK_CHUNK - 1n < latest ? from + BLOCK_CHUNK - 1n : latest
        const chunk = await withRetry(() =>
            client.getLogs({ address, event, fromBlock: from, toBlock: to })
        )
        allLogs.push(...chunk)
    }
    return allLogs
}

// ── Exported readers ─────────────────────────────────────────────────────────

/** Include both counterparties when a marketplace trade changes balances. */
export function getParticipatingAddresses(allEvents) {
    const seen = new Set()
    for (const event of allEvents) {
        seen.add(event.entity.toLowerCase())
        if (event.buyer) seen.add(event.buyer.toLowerCase())
    }
    return [...seen]
}

export async function getAllParticipatingAddresses(client, tokenAddress) {
    return getParticipatingAddresses(await getAllTokenEvents(client, tokenAddress))
}

/**
 * Returns full on-chain position for one address.
 *
 * @param {import('viem').PublicClient} client
 * @param {`0x${string}`} tokenAddress
 * @param {string} address
 * @returns {Promise<{ address: string, credits: bigint, debt: bigint, net: bigint }>}
 */
export async function getFirmBalance(client, tokenAddress, address) {
    const addr = address
    const [credits, debt] = await withRetry(() =>
        client.readContract({
            address: tokenAddress,
            abi: TOKEN_ABI,
            functionName: 'getPosition',
            args: [addr],
        })
    )
    return { address: addr, credits, debt, net: BigInt(credits) - BigInt(debt) }
}

/**
 * Returns all carbon accounting events sorted newest-first.
 *
 * @param {import('viem').PublicClient} client
 * @param {`0x${string}`} tokenAddress
 * @returns {Promise<Array>}
 */
export async function getAllTokenEvents(client, tokenAddress) {
    const latest = await client.getBlockNumber()
    const [awards, debts, clears, trades, retirements] = await Promise.all([
        getLogs(client, { address: tokenAddress, latest, event: CREDITS_AWARDED_ABI }),
        getLogs(client, { address: tokenAddress, latest, event: DEBT_RECORDED_ABI }),
        getLogs(client, { address: tokenAddress, latest, event: DEBT_CLEARED_ABI }),
        getLogs(client, { address: tokenAddress, latest, event: BALANCE_UPDATED_ABI }),
        getLogs(client, { address: tokenAddress, latest, event: CREDITS_RETIRED_ABI }),
    ])

    const normalise = (logs, type) =>
        logs.map(l => ({
            type,
            blockNumber: l.blockNumber,
            txHash: l.transactionHash,
            entity: l.args.entity ?? l.args.seller,
            buyer: l.args.buyer,
            amount: l.args.amount,
            reason: l.args.reason ?? null,
        }))

    return [
        ...normalise(awards, 'CREDIT_AWARDED'),
        ...normalise(debts, 'DEBT_RECORDED'),
        ...normalise(clears, 'DEBT_CLEARED'),
        ...normalise(trades, 'TRADE'),
        ...normalise(retirements, 'CREDITS_RETIRED'),
    ]
        .sort((a, b) => Number(b.blockNumber - a.blockNumber))
}

export async function getRecentTransfers(client, tokenAddress, limit = 20) {
    return (await getAllTokenEvents(client, tokenAddress)).slice(0, limit)
}

/**
 * Computes global stats from on-chain events + current balances.
 *
 * @param {string[]} addresses
 * @param {{ credits: bigint, debt: bigint, net: bigint }[]} balances
 * @param {Array} allEvents — complete normalized token history
 * @returns {object}
 */
export function computeGlobalStats(addresses, balances, allEvents) {
    const totalCreditsIssued = allEvents
        .filter(e => e.type === 'CREDIT_AWARDED')
        .reduce((s, e) => s + e.amount, 0n)

    const totalDebtIssued = allEvents
        .filter(e => e.type === 'DEBT_RECORDED')
        .reduce((s, e) => s + e.amount, 0n)

    const activeCredits = balances.reduce((s, b) => s + b.credits, 0n)
    const activeDebt = balances.reduce((s, b) => s + b.debt, 0n)

    const totalEvents = allEvents.length
    const firmCount = addresses.length
    const netPositive = balances.filter(b => b.net > 0n).length
    const netNegative = balances.filter(b => b.net < 0n).length

    return {
        totalCreditsIssued,
        totalDebtIssued,
        activeCredits,
        activeDebt,
        totalEvents,
        firmCount,
        netPositive,
        netNegative,
    }
}
