/**
 * pages/AdminDashboard.jsx
 *
 * Two sections for admins:
 *  1. Reports waiting for review — components/ReportQueue.jsx
 *  2. Network wallets            — indexed blockchain data via usePublicCarbonData()
 *
 * Role enforcement is done server-side (requireAdmin middleware).
 * Only rendered in App.jsx when user.role === 'ADMIN'.
 */

import { useState } from 'react'
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence } from 'framer-motion'
import { useAccount } from 'wagmi'
import { usePublicCarbonData } from '../hooks/usePublicCarbonData'
import { SpotlightCard } from '../components/SpotlightCard'
import { ReportQueue } from '../components/ReportQueue'
import { shortenAddr } from '../utils/formatters'

const PAGE_SIZE = 8

// ── Helpers ────────────────────────────────────────────────────────────────
function truncate(addr) {
    if (!addr) return ''
    return shortenAddr(addr, 8, 6)
}

function fmt(value) {
    return value.toLocaleString()
}

function signedNet(net) {
    return (net > 0n ? '+' : '') + fmt(net)
}

function netStatus(net) {
    if (net > 0n) return { label: '🟢 Net-Positive', badge: s.badgeGreen }
    if (net < 0n) return { label: '🔴 Net-Emitter', badge: s.badgeRed }
    return { label: '⚪ Neutral', badge: s.badgeNeutral }
}

function timeAgo(dateStr) {
    const s = Math.floor((Date.now() - new Date(dateStr)) / 1000)
    if (s < 60) return `${s}s ago`
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    return `${Math.floor(s / 86400)}d ago`
}

// ── Section 1: Business Registry ──────────────────────────────────────────
function BusinessRegistry() {
    const { firms, globalStats, loading, error, lastRefresh, refresh } = usePublicCarbonData()
    const [page, setPage] = useState(0)
    const [search, setSearch] = useState('')

    const filtered = firms.filter(f =>
        (f.businessName ?? f.address).toLowerCase().includes(search.toLowerCase())
    )
    const totalPages = Math.ceil(filtered.length / PAGE_SIZE)
    const page_firms = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

    return (
        <motion.section
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true }}
            style={s.section}
        >
            {/* Section header */}
            <div style={s.secHeader}>
                <div>
                    <h2 style={s.secTitle}>🌐 Network wallets</h2>
                    <p style={s.secSub}>
                        All wallet addresses that have interacted with the CarboCred token contract on-chain.
                        Balances auto-refresh every 30 seconds.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {lastRefresh && (
                        <span style={s.refreshNote}>
                            Updated {timeAgo(lastRefresh)}
                        </span>
                    )}
                    <motion.button
                        whileHover={{ scale: 1.05 }}
                        whileTap={{ scale: 0.95 }}
                        style={s.iconBtn}
                        onClick={refresh}
                        disabled={loading}
                        title="Refresh"
                    >
                        {loading ? '⟳' : '↻'} Refresh
                    </motion.button>
                </div>
            </div>

            {/* Global stats strip */}
            {globalStats && (
                <div style={s.statsRow}>
                    {[
                        { label: 'Total Entities', value: globalStats.firmCount, icon: '🏢' },
                        { label: 'Total Credits', value: fmt(globalStats.activeCredits), icon: '🟢' },
                        { label: 'Total Debt', value: fmt(globalStats.activeDebt), icon: '🔴' },
                        { label: 'Net Position', value: signedNet(globalStats.activeCredits - globalStats.activeDebt), icon: '⚖️' },
                    ].map(({ label, value, icon }, idx) => (
                        <motion.div
                            key={label}
                            initial={{ opacity: 0, y: 10 }}
                            whileInView={{ opacity: 1, y: 0 }}
                            viewport={{ once: true }}
                            transition={{ delay: idx * 0.1 }}
                            style={{ flex: '1 1 160px' }}
                        >
                            <SpotlightCard style={s.statCard}>
                                <span style={s.statIcon}>{icon}</span>
                                <p style={s.statLabel}>{label}</p>
                                <p style={s.statValue}>{value}</p>
                            </SpotlightCard>
                        </motion.div>
                    ))}
                </div>
            )}

            {error && <div style={s.errorBanner}>⚠ {error}</div>}

            {/* Search + table */}
            <SpotlightCard style={s.tableCard}>
                <div style={s.tableToolbar}>
                    <input
                        style={s.search}
                        placeholder="Search by name or address…"
                        value={search}
                        onChange={e => { setSearch(e.target.value); setPage(0) }}
                    />
                    <span style={s.pill}>{filtered.length} entities</span>
                </div>

                {loading && firms.length === 0 ? (
                    <p style={s.muted}>Loading blockchain data…</p>
                ) : firms.length === 0 ? (
                    <div style={s.empty}>
                        <span style={{ fontSize: '2rem' }}>🔍</span>
                        <p>No entities found on-chain yet.</p>
                    </div>
                ) : (
                    <>
                        <div style={s.tableWrap}>
                            <table style={s.table}>
                                <thead>
                                    <tr>
                                        {['Business', 'Wallet', 'Credits', 'Debt', 'Net Position', 'Status'].map(h => (
                                            <th key={h} style={s.th}>{h}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    <AnimatePresence mode='popLayout'>
                                        {page_firms.map((firm, idx) => {
                                            const net = firm.net ?? (firm.credits - firm.debt)
                                            const { label, badge } = netStatus(net)
                                            return (
                                                <motion.tr
                                                    key={firm.address}
                                                    initial={{ opacity: 0 }}
                                                    animate={{ opacity: 1 }}
                                                    transition={{ delay: idx * 0.05 }}
                                                    style={s.tr}
                                                >
                                                    <td style={s.td}>
                                                        {firm.businessName
                                                            ? <span style={{ fontWeight: 600, color: 'var(--obs-text-1)' }}>{firm.businessName}</span>
                                                            : <span style={{ color: 'var(--obs-text-3)', fontStyle: 'italic' }}>— unregistered —</span>
                                                        }
                                                    </td>
                                                    <td style={s.td}>
                                                        <code style={s.code}>{truncate(firm.address)}</code>
                                                    </td>
                                                    <td style={{ ...s.td, color: 'var(--obs-green)', fontWeight: 700, fontFamily: 'monospace' }}>
                                                        {fmt(firm.credits)}
                                                    </td>
                                                    <td style={{ ...s.td, color: 'var(--obs-red)', fontWeight: 700, fontFamily: 'monospace' }}>
                                                        {fmt(firm.debt)}
                                                    </td>
                                                    <td style={{ ...s.td, fontFamily: 'monospace', fontWeight: 700, color: badge.color }}>
                                                        {signedNet(net)}
                                                    </td>
                                                    <td style={s.td}>
                                                        <span style={badge}>
                                                            {label}
                                                        </span>
                                                    </td>
                                                </motion.tr>
                                            )
                                        })}
                                    </AnimatePresence>
                                </tbody>
                            </table>
                        </div>

                        {/* Pagination */}
                        {totalPages > 1 && (
                            <div style={s.pagination}>
                                <button style={s.pageBtn} onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}>
                                    ‹ Prev
                                </button>
                                <span style={s.pageInfo}>Page {page + 1} of {totalPages}</span>
                                <button style={s.pageBtn} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>
                                    Next ›
                                </button>
                            </div>
                        )}
                    </>
                )}
            </SpotlightCard>
        </motion.section>
    )
}

// ── Main Component ─────────────────────────────────────────────────────────
export default function AdminDashboard({ token }) {
    const { address } = useAccount()

    return (
        <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 100, damping: 20 }}
            style={s.page}
        >
            {/* Page Header */}
            <div style={s.pageHeader}>
                <div>
                    <h1 style={s.pageTitle}>🏛 Admin</h1>
                    <p style={s.pageSub}>
                        Review activity reports and see the balances of every wallet.
                        {address && <span style={{ marginLeft: '0.5rem', color: 'var(--obs-text-3)', fontSize: '0.8rem', fontFamily: 'monospace' }}>({truncate(address)})</span>}
                    </p>
                </div>
            </div>

            {token && <ReportQueue key={token} token={token} />}
            <BusinessRegistry />
        </motion.div>
    )
}

// ── Styles (CSS-variable aware) ────────────────────────────────────────────
const s = {
    page: {
        maxWidth: '1280px',
        margin: '0 auto',
        padding: '2rem 1.5rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '2.5rem',
        animation: 'caFadeIn 0.5s cubic-bezier(0.16,1,0.3,1)',
    },
    pageHeader: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '1rem',
        flexWrap: 'wrap',
    },
    pageTitle: {
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: '2rem',
        fontWeight: 800,
        letterSpacing: '-0.03em',
        margin: '0 0 0.4rem',
        background: 'linear-gradient(135deg, var(--obs-text-1) 30%, var(--obs-green) 100%)',
        WebkitBackgroundClip: 'text',
        WebkitTextFillColor: 'transparent',
        backgroundClip: 'text',
    },
    pageSub: {
        color: 'var(--obs-text-2)',
        fontSize: '0.95rem',
        margin: 0,
    },
    section: {
        display: 'flex',
        flexDirection: 'column',
        gap: '1.25rem',
    },
    secHeader: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '1rem',
        flexWrap: 'wrap',
    },
    secTitle: {
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: '1.35rem',
        fontWeight: 700,
        letterSpacing: '-0.025em',
        color: 'var(--obs-text-1)',
        margin: '0 0 0.25rem',
    },
    secSub: {
        color: 'var(--obs-text-3)',
        fontSize: '0.875rem',
        margin: 0,
        maxWidth: '620px',
        lineHeight: 1.6,
    },
    statsRow: {
        display: 'flex',
        gap: '1rem',
        flexWrap: 'wrap',
    },
    statCard: {
        background: 'var(--obs-surface)',
        border: '1px solid var(--obs-border)',
        borderRadius: '0.85rem',
        padding: '1rem 1.25rem',
        minWidth: '160px',
        flex: '1 1 160px',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.25rem',
        transition: 'background 0.25s',
    },
    statIcon: { fontSize: '1.25rem' },
    statLabel: {
        fontSize: '0.7rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.08em',
        color: 'var(--obs-text-3)',
        margin: 0,
    },
    statValue: {
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: '1.5rem',
        fontWeight: 700,
        color: 'var(--obs-text-1)',
        margin: 0,
    },
    tableCard: {
        background: 'var(--obs-surface)',
        border: '1px solid var(--obs-border)',
        borderRadius: '1rem',
        padding: '1.25rem',
        overflow: 'hidden',
        transition: 'background 0.25s',
    },
    tableToolbar: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '0.75rem',
        marginBottom: '1rem',
        flexWrap: 'wrap',
    },
    search: {
        background: 'var(--obs-surface-2)',
        border: '1px solid var(--obs-border)',
        borderRadius: '0.5rem',
        padding: '0.45rem 0.85rem',
        color: 'var(--obs-text-1)',
        fontSize: '0.875rem',
        fontFamily: 'inherit',
        outline: 'none',
        width: '260px',
        transition: 'border-color 0.2s, background 0.25s',
    },
    pill: {
        fontSize: '0.7rem',
        background: 'var(--obs-surface-2)',
        border: '1px solid var(--obs-border)',
        color: 'var(--obs-text-2)',
        padding: '0.2rem 0.65rem',
        borderRadius: '9999px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
    },
    tableWrap: { overflowX: 'auto' },
    table: { width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' },
    th: {
        padding: '0.6rem 0.85rem',
        textAlign: 'left',
        fontSize: '0.68rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.08em',
        color: 'var(--obs-text-3)',
        borderBottom: '1px solid var(--obs-border)',
        whiteSpace: 'nowrap',
    },
    tr: { borderBottom: '1px solid var(--obs-border)', transition: 'background 0.12s' },
    td: { padding: '0.75rem 0.85rem', color: 'var(--obs-text-1)', verticalAlign: 'middle' },
    code: {
        fontFamily: 'monospace',
        fontSize: '0.8rem',
        color: 'var(--obs-text-2)',
        background: 'var(--obs-surface-2)',
        padding: '0.1rem 0.4rem',
        borderRadius: '0.3rem',
    },
    badgeGreen: {
        display: 'inline-block', fontSize: '0.7rem', fontWeight: 700,
        padding: '0.18rem 0.6rem', borderRadius: '9999px',
        background: 'var(--obs-green-dim)', color: 'var(--obs-green)',
        border: '1px solid rgba(16,185,129,0.25)',
    },
    badgeNeutral: {
        display: 'inline-block', fontSize: '0.7rem', fontWeight: 700,
        padding: '0.18rem 0.6rem', borderRadius: '9999px',
        background: 'var(--obs-surface-2)', color: 'var(--obs-text-2)',
        border: '1px solid var(--obs-border)',
    },
    badgeRed: {
        display: 'inline-block', fontSize: '0.7rem', fontWeight: 700,
        padding: '0.18rem 0.6rem', borderRadius: '9999px',
        background: 'var(--obs-red-dim)', color: 'var(--obs-red)',
        border: '1px solid rgba(248,113,113,0.25)',
    },
    pagination: {
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        gap: '1rem', marginTop: '1rem', paddingTop: '1rem',
        borderTop: '1px solid var(--obs-border)',
    },
    pageBtn: {
        background: 'var(--obs-surface-2)', border: '1px solid var(--obs-border)',
        color: 'var(--obs-text-2)', borderRadius: '0.45rem',
        padding: '0.35rem 0.85rem', fontSize: '0.8rem', fontWeight: 600,
        cursor: 'pointer', fontFamily: 'inherit', transition: 'all 0.15s',
    },
    pageInfo: { color: 'var(--obs-text-3)', fontSize: '0.8rem' },
    iconBtn: {
        background: 'var(--obs-surface-2)', border: '1px solid var(--obs-border)',
        color: 'var(--obs-text-2)', borderRadius: '0.5rem',
        padding: '0.4rem 0.85rem', fontSize: '0.8rem', fontWeight: 600,
        cursor: 'pointer', fontFamily: 'inherit', transition: 'all 0.15s',
    },
    refreshNote: { color: 'var(--obs-text-3)', fontSize: '0.75rem' },
    errorBanner: {
        background: 'var(--obs-red-dim)', border: '1px solid rgba(248,113,113,0.2)',
        borderRadius: '0.75rem', padding: '0.75rem 1rem',
        color: 'var(--obs-red)', fontSize: '0.85rem',
    },
    muted: { color: 'var(--obs-text-3)', fontSize: '0.875rem', padding: '1rem 0' },
    empty: { textAlign: 'center', color: 'var(--obs-text-3)', padding: '3rem 1rem' },
}
