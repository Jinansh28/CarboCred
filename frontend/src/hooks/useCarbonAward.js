/**
 * hooks/useCarbonAward.js
 *
 * Sends one activity report to the review queue. The backend calculates the amounts itself.
 */

import { useState } from 'react'
import { apiPost } from '../lib/apiClient'

export function useCarbonAward(token) {
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [result, setResult] = useState(null)
    const [error, setError] = useState(null)

    async function submitReport(body) {
        setIsSubmitting(true)
        setResult(null)
        setError(null)
        try {
            const { requestId, debtKg, creditKg } = await apiPost('/api/requests', body, { token })
            setResult({ requestId, debtKg, creditKg })
            return true
        } catch (err) {
            setError(err.message)
            return false
        } finally {
            setIsSubmitting(false)
        }
    }

    return { isSubmitting, result, error, submitReport }
}
