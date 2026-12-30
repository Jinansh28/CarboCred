/**
 * hooks/useMarketplace.js
 * Hooks for reading listings and writing list/buy/cancel transactions
 * with receipt confirmation before resolving.
 */
import { useReadContract, useWriteContract, useWaitForTransactionReceipt, usePublicClient } from 'wagmi'
import { parseEther } from 'viem'
import { CONTRACT_ADDRESSES, CARBON_MARKETPLACE_ABI, ListingStatus } from '../lib/contracts'
import { targetChainId } from '../lib/chainConfig'

// ── Read: all active listings ─────────────────────────────────────────────

export function useActiveListings() {
    const { data: nextId } = useReadContract({
        address: CONTRACT_ADDRESSES.marketplace,
        abi: CARBON_MARKETPLACE_ABI,
        functionName: 'nextListingId',
    })

    const total = Number(nextId ?? 0n)

    const { data: listings, isLoading, refetch } = useReadContract({
        address: CONTRACT_ADDRESSES.marketplace,
        abi: CARBON_MARKETPLACE_ABI,
        functionName: 'getListings',
        args: [0n, BigInt(total)],
        query: { enabled: total > 0 },
    })

    const all = listings ?? []
    const open = all.filter(l => Number(l.status) === ListingStatus.Open)

    return { listings: open, allListings: all, isLoading, refetch }
}

// ── Write: list credits ───────────────────────────────────────────────────

export function useListCredits() {
    const publicClient = usePublicClient({ chainId: targetChainId })
    const { writeContractAsync, data: hash, isPending, error } = useWriteContract()
    const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash })

    async function listCredits(amount, pricePerCreditEth) {
        const txHash = await writeContractAsync({
            address: CONTRACT_ADDRESSES.marketplace,
            abi: CARBON_MARKETPLACE_ABI,
            functionName: 'listCredits',
            args: [amount, parseEther(pricePerCreditEth)],
        })
        if (publicClient && txHash) {
            await publicClient.waitForTransactionReceipt({ hash: txHash })
        }
        return txHash
    }

    return { listCredits, hash, isPending, isConfirming, isSuccess, error }
}

// ── Write: purchase listing ───────────────────────────────────────────────

export function usePurchaseListing() {
    const publicClient = usePublicClient({ chainId: targetChainId })
    const { writeContractAsync, data: hash, isPending, error } = useWriteContract()
    const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash })

    async function purchase(listingId, totalWei, partialAmount = null) {
        const usePartial = partialAmount != null
        const txHash = await writeContractAsync({
            address: CONTRACT_ADDRESSES.marketplace,
            abi: CARBON_MARKETPLACE_ABI,
            functionName: usePartial ? 'purchasePartial' : 'purchaseListing',
            args: usePartial ? [listingId, BigInt(partialAmount)] : [listingId],
            value: totalWei,
        })
        if (publicClient && txHash) {
            await publicClient.waitForTransactionReceipt({ hash: txHash })
        }
        return txHash
    }

    return { purchase, hash, isPending, isConfirming, isSuccess, error }
}

// ── Write: cancel listing ─────────────────────────────────────────────────

export function useCancelListing() {
    const publicClient = usePublicClient({ chainId: targetChainId })
    const { writeContractAsync, data: hash, isPending, error } = useWriteContract()
    const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash })

    async function cancel(listingId) {
        const txHash = await writeContractAsync({
            address: CONTRACT_ADDRESSES.marketplace,
            abi: CARBON_MARKETPLACE_ABI,
            functionName: 'cancelListing',
            args: [listingId],
        })
        if (publicClient && txHash) {
            await publicClient.waitForTransactionReceipt({ hash: txHash })
        }
        return txHash
    }

    return { cancel, hash, isPending, isConfirming, isSuccess, error }
}
