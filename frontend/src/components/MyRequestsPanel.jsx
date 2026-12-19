/**
 * components/MyRequestsPanel.jsx
 * Displays the authenticated user's submitted credit/debt validation requests
 * and their approval/on-chain status from GET /api/requests/mine.
 */

import { shortenAddr } from '../utils/formatters'

const STATUS_STYLES = {
    PENDING: { color: '#eab308', bg: 'rgba(234, 179, 8, 0.14)', border: 'rgba(234, 179, 8, 0.3)' },
    PROCESSING: { color: 'var(--obs-blue)', bg: 'var(--obs-blue-dim)', border: 'rgba(59, 130, 246, 0.3)' },
    APPROVED: { color: 'var(--obs-green)', bg: 'var(--obs-green-dim)', border: 'rgba(16, 185, 129, 0.3)' },
    REJECTED: { color: 'var(--obs-red)', bg: 'var(--obs-red-dim)', border: 'rgba(248, 113, 113, 0.3)' },
    FAILED: { color: 'var(--obs-red)', bg: 'var(--obs-red-dim)', border: 'rgba(248, 113, 113, 0.3)' },
}

export function MyRequestsPanel({ requests = [], loading = false, error = null, onRefresh }) {
    return (
        <div style={s.card}>
            <div style={s.header}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <h2 style={s.title}>My Requests</h2>
                    <span style={s.countPill}>{requests.length}</span>
                </div>
                {onRefresh && (
                    <button
                        type="button"
                        style={s.btnRefresh}
                        onClick={onRefresh}
                        disabled={loading}
                        aria-label="Refresh My Requests"
                    >
                        {loading ? '⟳' : '↻'}
                    </button>
                )}
            </div>

            {error && <p style={s.errorText}>⚠ {error}</p>}

            {loading && requests.length === 0 ? (
                <p style={s.muted}>Loading your requests…</p>
            ) : requests.length === 0 ? (
                <p style={s.muted}>No credit or debt requests submitted yet.</p>
            ) : (
                <ul style={s.list}>
                    {requests.map((req) => {
                        const statusStyle = STATUS_STYLES[req.status] ?? STATUS_STYLES.PENDING
                        const isCredit = req.type === 'CREDIT'
                        return (
                            <li key={req._id ?? `${req.type}-${req.amount}-${req.createdAt}`} style={s.item}>
                                <div style={s.itemTop}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        <span style={{
                                            ...s.typePill,
                                            color: isCredit ? 'var(--obs-green)' : 'var(--obs-red)',
                                            background: isCredit ? 'var(--obs-green-dim)' : 'var(--obs-red-dim)',
                                        }}>
                                            {isCredit ? '🌱 CREDIT' : '🏭 DEBT'}
                                        </span>
                                        <strong style={s.amount}>{req.amount?.toLocaleString?.() ?? req.amount} credits</strong>
                                    </div>
                                    <span style={{
                                        ...s.statusBadge,
                                        color: statusStyle.color,
                                        background: statusStyle.bg,
                                        borderColor: statusStyle.border,
                                    }}>
                                        {req.status}
                                    </span>
                                </div>

                                {req.reason && <p style={s.reason}>{req.reason}</p>}

                                {req.txHash && (
                                    <p style={s.meta}>
                                        Tx: <code style={s.code} title={req.txHash}>{shortenAddr(req.txHash)}</code>
                                    </p>
                                )}

                                {req.rejectionReason && (
                                    <p style={s.rejection}>Reason: {req.rejectionReason}</p>
                                )}
                            </li>
                        )
                    })}
                </ul>
            )}
        </div>
    )
}

const s = {
    card: {
        background: 'var(--obs-surface)',
        border: '1px solid var(--obs-border)',
        borderRadius: '1rem',
        padding: '1.25rem',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
    },
    header: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: '0.9rem',
    },
    title: {
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: '1rem',
        fontWeight: 700,
        color: 'var(--obs-text-1)',
        margin: 0,
        letterSpacing: '-0.02em',
    },
    countPill: {
        fontSize: '0.7rem',
        fontWeight: 700,
        background: 'var(--obs-surface-2)',
        color: 'var(--obs-text-2)',
        border: '1px solid var(--obs-border)',
        borderRadius: '9999px',
        padding: '0.1rem 0.55rem',
    },
    btnRefresh: {
        background: 'transparent',
        border: '1px solid var(--obs-border)',
        borderRadius: '0.45rem',
        padding: '0.25rem 0.6rem',
        color: 'var(--obs-text-2)',
        fontSize: '0.95rem',
        cursor: 'pointer',
        fontFamily: 'inherit',
    },
    list: {
        listStyle: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.65rem',
    },
    item: {
        background: 'var(--obs-surface-2)',
        border: '1px solid var(--obs-border)',
        borderRadius: '0.75rem',
        padding: '0.75rem 0.9rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.35rem',
    },
    itemTop: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '0.5rem',
        flexWrap: 'wrap',
    },
    typePill: {
        fontSize: '0.68rem',
        fontWeight: 700,
        padding: '0.12rem 0.5rem',
        borderRadius: '9999px',
    },
    amount: {
        fontSize: '0.88rem',
        color: 'var(--obs-text-1)',
        fontFamily: 'monospace',
    },
    statusBadge: {
        fontSize: '0.68rem',
        fontWeight: 700,
        padding: '0.14rem 0.55rem',
        borderRadius: '9999px',
        border: '1px solid',
        letterSpacing: '0.03em',
    },
    reason: {
        fontSize: '0.8rem',
        color: 'var(--obs-text-2)',
        margin: 0,
    },
    meta: {
        fontSize: '0.74rem',
        color: 'var(--obs-text-3)',
        margin: 0,
    },
    code: {
        fontFamily: 'monospace',
        fontSize: '0.72rem',
        color: 'var(--obs-text-2)',
        background: 'var(--obs-surface)',
        padding: '0.08rem 0.3rem',
        borderRadius: '0.25rem',
    },
    rejection: {
        fontSize: '0.76rem',
        color: 'var(--obs-red)',
        margin: 0,
    },
    errorText: {
        color: 'var(--obs-red)',
        fontSize: '0.8rem',
        marginBottom: '0.5rem',
    },
    muted: {
        color: 'var(--obs-text-3)',
        fontSize: '0.85rem',
        margin: 0,
    },
}
