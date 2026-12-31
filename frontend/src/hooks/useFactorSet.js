/**
 * hooks/useFactorSet.js
 * Loads the emission factors that the backend uses, so the preview matches its result.
 */

import { useEffect, useState } from 'react'
import { apiGet } from '../lib/apiClient'

export function useFactorSet() {
    const [factorSet, setFactorSet] = useState(null)

    useEffect(() => {
        let active = true
        apiGet('/api/factors/current')
            .then(data => { if (active) setFactorSet(data?.factorSet ?? null) })
            .catch(() => { /* Only the preview is missing. Reports can still be sent. */ })
        return () => { active = false }
    }, [])

    return factorSet
}
