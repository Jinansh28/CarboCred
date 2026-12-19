/**
 * hooks/useMyRequests.js
 * Fetches the authenticated user's submitted credit/debt requests from GET /api/requests/mine.
 */

import { useState, useEffect, useCallback } from 'react'
import { apiGet } from '../lib/apiClient'

export function useMyRequests(token) {
    const [requests, setRequests] = useState([])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState(null)

    const refetch = useCallback(async () => {
        if (!token) {
            setRequests([])
            setError(null)
            setLoading(false)
            return
        }
        setLoading(true)
        setError(null)
        try {
            const data = await apiGet('/api/requests/mine', { token })
            setRequests(Array.isArray(data?.requests) ? data.requests : [])
        } catch (err) {
            setError(err.message || 'Failed to load your requests')
        } finally {
            setLoading(false)
        }
    }, [token])

    useEffect(() => {
        if (!token) return
        const timer = setTimeout(() => {
            refetch()
        }, 0)
        return () => clearTimeout(timer)
    }, [token, refetch])

    return {
        requests: token ? requests : [],
        loading,
        error,
        refetch,
    }
}
