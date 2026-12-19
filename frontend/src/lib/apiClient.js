/**
 * lib/apiClient.js
 * Shared backend HTTP client with base URL, JSON headers, optional Bearer token,
 * and normalized error handling.
 */

export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:4000'

export async function apiRequest(path, { method = 'GET', body, token, headers = {} } = {}) {
    const url = path.startsWith('http') ? path : `${BACKEND_URL}${path}`
    const requestHeaders = { ...headers }

    if (body !== undefined && !requestHeaders['Content-Type']) {
        requestHeaders['Content-Type'] = 'application/json'
    }
    if (token) {
        requestHeaders.Authorization = `Bearer ${token}`
    }

    const fetchInit = { headers: requestHeaders }
    if (method && method !== 'GET') {
        fetchInit.method = method
    }
    if (body !== undefined) {
        fetchInit.body = typeof body === 'string' ? body : JSON.stringify(body)
    }

    const res = await fetch(url, fetchInit)

    let data = null
    if (typeof res?.json === 'function') {
        try {
            data = await res.json()
        } catch {
            data = null
        }
    }

    if (res?.ok === false) {
        const message = data?.error || data?.message || `Server error ${res.status}`
        const err = new Error(message)
        err.status = res.status
        err.data = data
        throw err
    }

    if (data && data.success === false) {
        const err = new Error(data.error || 'Request failed')
        err.status = res?.status
        err.data = data
        throw err
    }

    return data
}

export function apiGet(path, options = {}) {
    return apiRequest(path, { ...options, method: 'GET' })
}

export function apiPost(path, body, options = {}) {
    return apiRequest(path, { ...options, method: 'POST', body })
}
