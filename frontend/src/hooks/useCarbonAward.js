/**
 * hooks/useCarbonAward.js
 *
 * Posts carbon activity to the admin validation queue via POST /api/requests.
 * Attaches the JWT Authorization header via apiClient.
 */

import { useState } from 'react'
import { apiPost } from '../lib/apiClient'

export function useCarbonAward(token) {
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [result, setResult] = useState(null)
    const [error, setError] = useState(null)

    /**
     * @param {string} walletAddress  from useAccount().address
     * @param {number} rawEmissions   raw float kg CO₂ from calculator
     * @param {number} rawReductions  raw float offset points from calculator
     */
    async function submitActivity(walletAddress, rawEmissions, rawReductions) {
        if (!walletAddress) { setError('Wallet not connected.'); return false }
        if (!token) { setError('Not authenticated. Please log in.'); return false }

        const debtAmount = Math.max(0, Math.floor(rawEmissions))
        const creditAmount = Math.max(0, Math.floor(rawReductions))

        if (debtAmount === 0 && creditAmount === 0) {
            setError('Enter at least one non-zero value.')
            return false
        }

        setIsSubmitting(true)
        setResult(null)
        setError(null)

        try {
            const submissions = await Promise.allSettled([
                creditAmount > 0
                    ? apiPost('/api/requests', {
                        entityAddress: walletAddress,
                        type: 'CREDIT',
                        amount: creditAmount,
                        reason: 'Auto-calculated carbon offset',
                    }, { token })
                    : Promise.resolve(null),

                debtAmount > 0
                    ? apiPost('/api/requests', {
                        entityAddress: walletAddress,
                        type: 'DEBT',
                        amount: debtAmount,
                        reason: 'Auto-calculated carbon emissions',
                    }, { token })
                    : Promise.resolve(null),
            ])

            const errors = []
            const requestIds = []

            submissions.forEach(s => {
                if (s.status === 'fulfilled' && s.value) requestIds.push(s.value.requestId)
                else if (s.status === 'rejected') errors.push(s.reason.message)
            })

            if (errors.length) setError(errors.join(' · '))
            if (requestIds.length) {
                setResult({ requestIds })
                return true
            }
            return false
        } catch (err) {
            setError(err.message ?? 'Network error — please try again.')
            return false
        } finally {
            setIsSubmitting(false)
        }
    }

    function reset() { setResult(null); setError(null) }

    return { isSubmitting, result, error, submitActivity, reset }
}
