/**
 * hooks/useLinkWallet.js
 *
 * Proves to the backend that the user controls the connected wallet:
 *   1. The backend creates a random, single-use text.
 *   2. The wallet signs it. This is free and is not a transaction.
 *   3. The backend works out which address signed it and links that address to the account.
 */

import { useState } from 'react'
import { useSignMessage } from 'wagmi'
import { useAuth } from '../context/AuthContext'
import { apiGet, apiPost } from '../lib/apiClient'

export function useLinkWallet() {
    const { token, updateUser } = useAuth()
    const { signMessageAsync } = useSignMessage()
    const [isLinking, setIsLinking] = useState(false)
    const [error, setError] = useState(null)

    async function linkWallet(walletAddress) {
        setIsLinking(true)
        setError(null)
        try {
            const { message } = await apiGet('/auth/nonce', { token })
            const signature = await signMessageAsync({ account: walletAddress, message })
            const { user } = await apiPost('/auth/link-wallet', { walletAddress, signature }, { token })
            updateUser(user)
            return true
        } catch (err) {
            setError(err.shortMessage || err.message)
            return false
        } finally {
            setIsLinking(false)
        }
    }

    return { linkWallet, isLinking, error }
}
