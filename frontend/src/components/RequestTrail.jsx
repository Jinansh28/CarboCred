/**
 * components/RequestTrail.jsx
 *
 * The full history of one request: report, automatic checks, decision and transactions.
 * Loaded only when opened.
 */

import { useState } from 'react'
import { apiGet } from '../lib/apiClient'
import { LEVEL_TEXT, formatDateTime } from '../utils/reportText'
import '../styles/reports.css'

const LEG_STATE = { PENDING: 'not sent', SENT: 'sent, waiting for confirmation', CONFIRMED: 'confirmed' }

function buildSteps(request) {
    const steps = [{
        key: 'received',
        title: 'Report received',
        at: request.createdAt,
        text: request.calculation && `Calculated with factor set ${request.calculation.factorSetVersion}.`,
    }]
    for (const check of request.checks ?? []) {
        steps.push({
            key: check.checkId,
            title: `${check.trigger === 'APPROVE' ? 'Checked again before approval' : 'Checked'}: ${LEVEL_TEXT[check.level]}`,
            at: check.ranAt,
            text: [`Version ${check.checkVersion}.`, ...check.reasons.map(({ message }) => message), check.error]
                .filter(Boolean).join(' '),
        })
    }
    if (request.decision) {
        const { action, at, reason } = request.decision
        steps.push({ key: 'decision', title: action === 'APPROVE' ? 'Approved by an admin' : 'Rejected by an admin', at, text: reason })
    }
    for (const leg of request.legs ?? []) {
        if (!request.decision && leg.state === 'PENDING') continue
        if (request.status === 'REJECTED') continue
        steps.push({
            key: leg.type,
            title: `${leg.amount.toLocaleString()} kg ${leg.type === 'DEBT' ? 'debt' : 'credits'}: ${LEG_STATE[leg.state]}`,
            txHash: leg.txHash,
        })
    }
    return steps
}

export function RequestTrail({ requestId, token }) {
    const [request, setRequest] = useState(null)
    const [error, setError] = useState(null)

    async function load(event) {
        if (!event.currentTarget.open) return
        setError(null)
        try {
            setRequest((await apiGet(`/api/requests/${requestId}`, { token })).request)
        } catch (err) {
            setError(err.message)
        }
    }

    return (
        <details className="rp-trail" onToggle={load}>
            <summary>History</summary>
            {error && <p className="rp-error" role="alert">{error}</p>}
            {!request && !error && <p className="rp-note">Loading…</p>}
            {request && (
                <ol>
                    {buildSteps(request).map(({ key, title, at, text, txHash }) => (
                        <li key={key}>
                            <strong>{title}</strong>{' '}
                            {at && <span className="rp-note"> {formatDateTime(at)}</span>}
                            {text && <p className="rp-note">{text}</p>}
                            {txHash && <a className="rp-note" href={`/verify?tx=${txHash}`}>Verify transaction {txHash.slice(0, 10)}…</a>}
                        </li>
                    ))}
                </ol>
            )}
        </details>
    )
}
