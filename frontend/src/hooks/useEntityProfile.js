/**
 * hooks/useEntityProfile.js
 *
 * Manages the connection between the wallet address and the anonymous
 * business identity stored in the backend.
 * Saving a profile requires JWT authentication and an EIP-191 wallet signature
 * over `CarboCred Profile: <accountId> -> <trimmedBusinessName>`.
 */

import { useState, useEffect, useCallback } from 'react'
import { useAccount, useSignMessage } from 'wagmi'
import { useAuth } from '../context/AuthContext'
import { hashAccountId } from '../utils/hashAccountId'
import { apiGet, apiPost } from '../lib/apiClient'

export function useEntityProfile() {
    const { address, isConnected } = useAccount()
    const { signMessageAsync } = useSignMessage()
    const { token } = useAuth()

    const [accountId, setAccountId] = useState(null)
    const [businessName, setBusinessName] = useState(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState(null)
    const [exists, setExists] = useState(false)
    const [isKnown, setIsKnown] = useState(false) // false until the backend has answered

    const checkProfile = useCallback(async (id) => {
        setLoading(true)
        setIsKnown(false)
        setError(null)
        try {
            const data = await apiGet(`/entity/profile/${id}`)
            if (data?.exists) {
                setBusinessName(data.businessName)
                setExists(true)
            } else {
                setBusinessName(null)
                setExists(false)
            }
            setIsKnown(true)
        } catch (err) {
            console.error('[useEntityProfile] checkProfile error:', err)
            setError('Failed to load profile')
        } finally {
            setLoading(false)
        }
    }, [])

    const createProfile = async (name) => {
        if (!accountId || !address) {
            setError('Wallet not connected.')
            return false
        }
        if (!token) {
            setError('Authentication required to save profile.')
            return false
        }
        const trimmedName = typeof name === 'string' ? name.trim() : ''
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            setError('Business name must be between 2 and 100 characters.')
            return false
        }

        setLoading(true)
        setError(null)
        try {
            const message = `CarboCred Profile: ${accountId.toLowerCase()} -> ${trimmedName}`
            const signature = await signMessageAsync({ message })

            const data = await apiPost('/entity/profile', {
                accountId,
                businessName: trimmedName,
                walletAddress: address,
                signature,
            }, { token })

            setBusinessName(data?.profile?.businessName ?? trimmedName)
            setExists(true)
            return true
        } catch (err) {
            setError(err.message)
            return false
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        if (isConnected && address) {
            hashAccountId(address).then(id => {
                setAccountId(id)
                checkProfile(id)
            })
        } else {
            setAccountId(null)
            setBusinessName(null)
            setExists(false)
        }
    }, [address, isConnected, checkProfile])

    return {
        accountId,
        businessName,
        exists,
        needsOnboarding: isConnected && !loading && isKnown && !exists && accountId,
        loading,
        error,
        createProfile,
        refreshKey: accountId,
    }
}
