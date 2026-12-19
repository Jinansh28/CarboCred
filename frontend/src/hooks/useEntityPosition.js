/**
 * hooks/useEntityPosition.js
 * Reads credits, debt, and marketplace availableNetCredits from on-chain contracts.
 */
import { useAccount, useReadContracts } from 'wagmi'
import {
    CONTRACT_ADDRESSES,
    CARBON_CREDIT_TOKEN_ABI,
    CARBON_MARKETPLACE_ABI,
    CREDIT_TOKEN_ID,
    DEBT_TOKEN_ID,
} from '../lib/contracts'

export function useEntityPosition() {
    const { address } = useAccount()

    const { data, isLoading, refetch } = useReadContracts({
        contracts: [
            {
                address: CONTRACT_ADDRESSES.carbonCreditToken,
                abi: CARBON_CREDIT_TOKEN_ABI,
                functionName: 'balanceOf',
                args: [address, CREDIT_TOKEN_ID],
            },
            {
                address: CONTRACT_ADDRESSES.carbonCreditToken,
                abi: CARBON_CREDIT_TOKEN_ABI,
                functionName: 'balanceOf',
                args: [address, DEBT_TOKEN_ID],
            },
            {
                address: CONTRACT_ADDRESSES.marketplace,
                abi: CARBON_MARKETPLACE_ABI,
                functionName: 'availableNetCredits',
                args: [address],
            },
        ],
        query: { enabled: !!address },
    })

    const credits = data?.[0]?.result ?? 0n
    const debt = data?.[1]?.result ?? 0n
    const netCredits = BigInt(credits) - BigInt(debt)
    const availableNetCredits =
        data?.[2]?.result != null ? BigInt(data[2].result) : netCredits

    return { credits, debt, netCredits, availableNetCredits, isLoading, refetch }
}
