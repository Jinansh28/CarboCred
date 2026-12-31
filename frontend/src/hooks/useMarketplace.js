/**
 * hooks/useMarketplace.js
 * Hooks for reading listings and sending list, buy and cancel transactions.
 */
import { useState } from 'react'
import { useAccount, usePublicClient, useReadContract, useReadContracts, useWriteContract } from 'wagmi'
import { parseEther } from 'viem'
import { CONTRACT_ADDRESSES, CARBON_MARKETPLACE_ABI, ListingStatus } from '../lib/contracts'
import { targetChainId } from '../lib/chainConfig'

const market = { address: CONTRACT_ADDRESSES.marketplace, abi: CARBON_MARKETPLACE_ABI, chainId: targetChainId }

/**
 * Marks listings that cannot be bought, because the seller moved credits away or received new debt
 * after listing. The contract then refuses every purchase from that seller (available < 0), so
 * buyers should not be offered one. While the value is unknown the listing is shown.
 */
export function markCovered(openListings, availableBySeller) {
    return openListings.map(listing => ({ ...listing, isCovered: (availableBySeller[listing.seller] ?? 0n) >= 0n }))
}

// ── Read: all active listings ─────────────────────────────────────────────

export function useActiveListings() {
    const { address } = useAccount()
    const { data: nextId, refetch: refetchNextId } = useReadContract({ ...market, functionName: 'nextListingId' })
    const total = nextId ?? 0n

    const { data, isLoading, refetch: refetchAll } = useReadContract({
        ...market,
        functionName: 'getListings',
        args: [0n, total],
        query: { enabled: total > 0n },
    })

    const allListings = data ?? []
    const open = allListings.filter(l => Number(l.status) === ListingStatus.Open)

    const sellers = [...new Set(open.map(l => l.seller))]
    const { data: available, refetch: refetchAvailable } = useReadContracts({
        contracts: sellers.map(seller => ({ ...market, functionName: 'availableNetCredits', args: [seller] })),
        query: { enabled: sellers.length > 0 },
    })
    const availableBySeller = Object.fromEntries(sellers.map((seller, i) => [seller, available?.[i]?.result]))

    // Sellers still see their own uncovered listings, so that they can cancel them.
    const listings = markCovered(open, availableBySeller)
        .filter(l => l.isCovered || l.seller.toLowerCase() === address?.toLowerCase())

    async function refetch() {
        // A new listing only shows up once the count has been read again.
        await refetchNextId()
        await Promise.all([refetchAll(), refetchAvailable()])
    }

    return { listings, allListings, isLoading, refetch }
}

// ── Write ─────────────────────────────────────────────────────────────────

/** Sends one marketplace transaction and resolves only after it succeeded on the right network. */
function useMarketWrite() {
    const publicClient = usePublicClient({ chainId: targetChainId })
    const { writeContractAsync } = useWriteContract()
    const [isPending, setIsPending] = useState(false)

    async function send(functionName, args, value) {
        setIsPending(true)
        try {
            // `market` includes the chain ID, so the wallet refuses to sign for another network.
            const hash = await writeContractAsync({ ...market, functionName, args, ...(value != null && { value }) })
            const receipt = await publicClient.waitForTransactionReceipt({ hash })
            // A transaction can be included in a block and still have failed.
            if (receipt.status !== 'success') {
                throw new Error('The transaction failed on the blockchain. Nothing was changed, but the network fee was used.')
            }
            return hash
        } finally {
            setIsPending(false)
        }
    }

    return { send, isPending }
}

export function useListCredits() {
    const { send, isPending } = useMarketWrite()
    return {
        listCredits: (amount, pricePerCreditEth) => send('listCredits', [amount, parseEther(pricePerCreditEth)]),
        isPending,
    }
}

export function usePurchaseListing() {
    const { send, isPending } = useMarketWrite()
    return {
        purchase: (listingId, totalWei, partialAmount = null) => partialAmount == null
            ? send('purchaseListing', [listingId], totalWei)
            : send('purchasePartial', [listingId, BigInt(partialAmount)], totalWei),
        isPending,
    }
}

export function useCancelListing() {
    const { send, isPending } = useMarketWrite()
    return { cancel: listingId => send('cancelListing', [listingId]), isPending }
}
