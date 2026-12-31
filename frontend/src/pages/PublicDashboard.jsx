/**
 * pages/PublicDashboard.jsx
 *
 * Fully public, read-only emissions dashboard.
 * NO wallet connection required. All data from blockchain.
 * Accessible at: http://localhost:3000/public-dashboard.html (dev)
 */

import { useState, useEffect } from 'react'
// eslint-disable-next-line no-unused-vars
import { motion } from 'framer-motion'
import { usePublicCarbonData } from '../hooks/usePublicCarbonData'
import { GlobalStats } from '../components/GlobalStats'
import { FirmTable } from '../components/FirmTable'
import '../styles/dashboard.css'

const REFRESH_INTERVAL_S = 30

export default function PublicDashboard() {
    const { firms, globalStats, loading, error, lastRefresh, refresh } =
        usePublicCarbonData()
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        if (!lastRefresh) return
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
    }, [lastRefresh])

    const nextRefreshIn = lastRefresh
        ? Math.max(0, REFRESH_INTERVAL_S - Math.floor((now - lastRefresh.getTime()) / 1000))
        : null

    return (
        <motion.div
            className="pd-root"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.6 }}
        >
            {/* ── Header ─────────────────────────────────────────────────────── */}
            <motion.header
                className="pd-header"
                initial={{ y: -50, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 100, damping: 20 }}
            >
                <div className="pd-header-left">
                    <span className="pd-logo">🌿</span>
                    <div>
                        <h1 className="pd-title">CarboCred — Public Emissions Dashboard</h1>
                        <p className="pd-subtitle">
                            Read-only. Balances are added up from public blockchain events.
                        </p>
                    </div>
                </div>

                <div className="pd-header-right">
                    {/* Auto-refresh indicator */}
                    <div className="pd-refresh-info">
                        {loading && <span className="pd-spinner" />}
                        {lastRefresh && !loading && (
                            <span className="pd-refresh-time">
                                Updated {lastRefresh.toLocaleTimeString()}
                                {nextRefreshIn !== null && ` · next in ${nextRefreshIn}s`}
                            </span>
                        )}
                    </div>
                    <motion.button
                        whileHover={{ scale: 1.05 }}
                        whileTap={{ scale: 0.95 }}
                        className="pd-btn pd-btn--outline"
                        onClick={refresh}
                        disabled={loading}
                    >
                        {loading ? 'Loading…' : '⟳ Refresh'}
                    </motion.button>
                    <a href="/verify" className="pd-btn pd-btn--outline">🔍 Verify Tx / QR</a>
                    <a href="/" className="pd-btn pd-btn--ghost">← Back to App</a>
                </div>
            </motion.header>

            <main className="pd-main">
                {/* ── Error banner ─────────────────────────────────────────────── */}
                {error && (
                    <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        className="pd-error-banner"
                    >
                        <strong>The data could not be loaded.</strong> {error}
                        <button className="pd-btn pd-btn--sm pd-btn--outline" onClick={refresh}>Retry</button>
                    </motion.div>
                )}

                {/* ── Global Stats ──────────────────────────────────────────────── */}
                <section className="pd-section">
                    <h2 className="pd-section-title">Global Summary</h2>
                    <GlobalStats stats={globalStats} loading={loading} />
                </section>

                {/* ── Firm Table ────────────────────────────────────────────────── */}
                <section className="pd-section">
                    <div className="pd-section-header">
                        <h2 className="pd-section-title">Participating Firms</h2>
                        <span className="pd-pill">
                            {loading ? '…' : firms.length < (globalStats?.firmCount ?? 0) ? `First ${firms.length} of ${globalStats.firmCount}` : firms.length} addresses
                        </span>
                    </div>
                    <FirmTable firms={firms} loading={loading} />
                </section>
            </main>

            <footer className="pd-footer">
                <span>CarboCred. Events are copied from the blockchain into a database, so new ones can take a moment to appear.</span>
            </footer>
        </motion.div>
    )
}
