/**
 * context/AuthContext.jsx
 *
 * Provides: user, token, login(), signup(), logout(), updateUser()
 * JWT is persisted to localStorage so sessions survive page refreshes.
 */

import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { apiGet, apiPost } from '../lib/apiClient'

const STORAGE_KEY = 'carbocred_token'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
    const [token, setToken] = useState(() => localStorage.getItem(STORAGE_KEY))
    const [user, setUser] = useState(null)
    const [loading, setLoading] = useState(!!localStorage.getItem(STORAGE_KEY))

    const _clear = useCallback(() => {
        localStorage.removeItem(STORAGE_KEY)
        setToken(null)
        setUser(null)
    }, [])

    // On mount, validate stored token and hydrate user
    useEffect(() => {
        const storedToken = localStorage.getItem(STORAGE_KEY)
        if (!storedToken) return
        apiGet('/auth/me', { token: storedToken })
            .then(json => {
                setUser(json.user)
            })
            .catch(err => {
                // Only a 401 means the token is bad. After an outage or rate limit, a refresh logs back in.
                if (err.status === 401) _clear()
            })
            .finally(() => setLoading(false))
    }, [_clear])

    function _save(tk, usr) {
        localStorage.setItem(STORAGE_KEY, tk)
        setToken(tk)
        setUser(usr)
    }

    async function login(email, password) {
        const json = await apiPost('/auth/login', { email, password })
        _save(json.token, json.user)
        return json.user
    }

    async function signup(email, password) {
        const json = await apiPost('/auth/register', { email, password })
        _save(json.token, json.user)
        return json.user
    }

    function logout() { _clear() }

    return (
        <AuthContext.Provider value={{ user, token, loading, login, signup, logout, updateUser: setUser }}>
            {children}
        </AuthContext.Provider>
    )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
    const ctx = useContext(AuthContext)
    if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
    return ctx
}
