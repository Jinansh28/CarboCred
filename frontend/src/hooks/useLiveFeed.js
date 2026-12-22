/**
 * hooks/useLiveFeed.js
 * WebSocket connection to the backend — streams real-time contract events
 * with automatic exponential-backoff reconnection and clean unmount teardown.
 */
import { useEffect, useState } from 'react'

const MAX_EVENTS = 50
const DEFAULT_WS_URL = import.meta.env.VITE_BACKEND_WS_URL ?? 'ws://localhost:4000'
const DEFAULT_BASE_DELAY_MS = 1000
const DEFAULT_MAX_DELAY_MS = 30_000

export function useLiveFeed({
    wsUrl = DEFAULT_WS_URL,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
} = {}) {
    const [events, setEvents] = useState([])
    const [connected, setConnected] = useState(false)

    useEffect(() => {
        let disposed = false
        let ws = null
        let reconnectTimer = null
        let attempt = 0

        function scheduleReconnect() {
            if (disposed || reconnectTimer) return
            const delay = Math.min(baseDelayMs * (2 ** attempt), maxDelayMs)
            attempt += 1
            reconnectTimer = setTimeout(() => {
                reconnectTimer = null
                if (!disposed) connect()
            }, delay)
        }

        function connect() {
            if (disposed) return
            ws = new WebSocket(wsUrl)

            ws.onopen = () => {
                if (disposed) return
                attempt = 0
                setConnected(true)
            }

            ws.onclose = () => {
                if (disposed) return
                setConnected(false)
                scheduleReconnect()
            }

            ws.onerror = () => {
                if (disposed) return
                setConnected(false)
                scheduleReconnect()
            }

            ws.onmessage = (msg) => {
                if (disposed) return
                try {
                    const data = JSON.parse(msg.data)
                    if (data.type === 'connected') return
                    setEvents(prev => [data, ...prev].slice(0, MAX_EVENTS))
                } catch {
                    // ignore malformed messages
                }
            }
        }

        connect()

        return () => {
            disposed = true
            if (reconnectTimer) {
                clearTimeout(reconnectTimer)
                reconnectTimer = null
            }
            if (ws) {
                ws.onopen = null
                ws.onclose = null
                ws.onerror = null
                ws.onmessage = null
                ws.close()
                ws = null
            }
        }
    }, [wsUrl, baseDelayMs, maxDelayMs])

    return { events, connected }
}
