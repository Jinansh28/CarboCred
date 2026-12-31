/**
 * components/ReportQueue.jsx
 *
 * Where an admin reads a report, sees what the automatic check noticed and decides.
 * The rules about reasons and changed checks are enforced by the backend; this page only helps.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiGet, apiPost } from '../lib/apiClient'
import { shortenAddr } from '../utils/formatters'
import { ACTIVITY_TEXT, LEVEL_TEXT, STATUS_TEXT, describeAmounts, formatDateTime, formatPeriod, toWords } from '../utils/reportText'
import { RequestTrail } from './RequestTrail'
import '../styles/reports.css'

const PAGE_SIZE = 10
const MIN_REASON = 20
const LEVEL_CLASS = { HIGH: 'rp-badge rp-badge--high', MEDIUM: 'rp-badge rp-badge--medium', LOW: 'rp-badge', NOT_CHECKED: 'rp-badge rp-badge--high' }

function CheckResult({ check }) {
    const level = check?.level ?? 'NOT_CHECKED'
    return (
        <div className="rp-box">
            <span className={LEVEL_CLASS[level]}>{LEVEL_TEXT[level]}</span>
            {level === 'NOT_CHECKED' && <p className="rp-text">{check?.error ?? 'There is no check result.'} Compare the values with the evidence yourself.</p>}
            {check?.reasons.length > 0 && (
                <ul>
                    {check.reasons.map(({ rule, message, values }) => (
                        <li key={rule}>
                            {message}
                            {Object.keys(values).length > 0 && (
                                <span className="rp-note"> {Object.entries(values).map(([name, value]) => `${toWords(name)}: ${value}`).join(', ')}</span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {check && <p className="rp-note">Rules {check.checkVersion}, {check.skipped.length} of 14 did not apply.</p>}
        </div>
    )
}

function ReportValues({ report }) {
    const entered = Object.entries(ACTIVITY_TEXT).filter(([name]) => report.activities[name] != null)
    return (
        <>
            <p className="rp-text"><strong>{report.facilityName}</strong>, {formatPeriod(report)}</p>
            <dl className="rp-values">
                {entered.map(([name, [label, unit]]) => (
                    <div key={name}><dt>{label}</dt><dd>{report.activities[name]} {unit}</dd></div>
                ))}
            </dl>
            {report.otherDirectNote && <p className="rp-note">Source of the other emissions: {report.otherDirectNote}</p>}
            <p className="rp-note">
                Evidence: {report.evidence?.reference || 'no reference'}
                {report.evidence?.sha256 && <>, file fingerprint <code>{report.evidence.sha256.slice(0, 16)}…</code></>}
            </p>
        </>
    )
}

function ReportCard({ request, token, onDecided }) {
    const [checks, setChecks] = useState(request.checks ?? [])
    const [reason, setReason] = useState('')
    const [working, setWorking] = useState(null)
    const [error, setError] = useState(null)

    const check = checks.at(-1)
    const level = check?.level ?? 'NOT_CHECKED'
    const needsReason = level === 'HIGH' || level === 'NOT_CHECKED'
    const length = reason.trim().length

    async function decide(action) {
        setWorking(action)
        setError(null)
        try {
            const answer = await apiPost(`/api/requests/${request._id}/${action}`, { reason, checkId: check?.checkId }, { token })
            onDecided(action === 'reject' ? 'The report was rejected.'
                : answer.status === 'APPROVED' ? 'The report was approved and the tokens were issued.'
                    : 'The report was approved. The blockchain has not confirmed it yet; it will finish by itself.')
        } catch (err) {
            // The server checked again and found something new. Show it before the admin decides.
            if (err.data?.check) setChecks(prev => [...prev, err.data.check])
            setError(err.message)
            setWorking(null)
        }
    }

    return (
        <li className="rp-card">
            <div className="rp-row">
                <strong>{describeAmounts(request)}</strong>
                <span className="rp-note">{shortenAddr(request.entityAddress)}, sent {formatDateTime(request.createdAt)}</span>
            </div>
            {request.report ? <ReportValues report={request.report} /> : <p className="rp-text">{request.reason}</p>}
            <CheckResult check={check} />
            <label className="rp-field">
                {needsReason ? `Your reason (at least ${MIN_REASON} characters to approve)` : 'Your reason (needed to reject)'}
                <textarea className="rp-input" rows={2} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
            </label>
            {error && <p className="rp-error" role="alert">{error}</p>}
            <div className="rp-row">
                <button type="button" className="btn btn-primary" onClick={() => decide('approve')}
                    disabled={working !== null || (needsReason && length < MIN_REASON)}>
                    {working === 'approve' ? 'Issuing…' : 'Approve and issue'}
                </button>
                <button type="button" className="btn btn-outline" onClick={() => decide('reject')} disabled={working !== null || length === 0}>
                    {working === 'reject' ? 'Rejecting…' : 'Reject'}
                </button>
            </div>
        </li>
    )
}

export function ReportQueue({ token }) {
    const [page, setPage] = useState(1)
    const [queue, setQueue] = useState({ requests: [], total: 0 })
    const [attention, setAttention] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState(null)
    const [notice, setNotice] = useState(null)

    const load = useCallback(async () => {
        try {
            const [pending, unfinished] = await Promise.all([
                apiGet(`/api/requests/pending?page=${page}&limit=${PAGE_SIZE}`, { token }),
                apiGet('/api/requests/attention?limit=50', { token }),
            ])
            setError(null)
            setAttention(unfinished.requests)
            setQueue(pending)
            // Deciding the last report on the last page leaves that page empty.
            if (!pending.requests.length && page > 1) setPage(page - 1)
        } catch (err) {
            setError(err.message)
        } finally {
            setLoading(false)
        }
    }, [page, token])

    useEffect(() => {
        const timer = setTimeout(load, 0)
        return () => clearTimeout(timer)
    }, [load])

    const pages = Math.max(1, Math.ceil(queue.total / PAGE_SIZE))

    return (
        <section className="rp-stack" aria-labelledby="queue-title">
            <div className="rp-row">
                <h2 id="queue-title" className="rp-title">Reports waiting for review ({queue.total})</h2>
                <button type="button" className="btn btn-outline" onClick={load}>Refresh</button>
            </div>
            <p className="rp-text">
                The automatic check compares each report with simple rules and with earlier reports from the same facility.
                It cannot see the real meter, panels or trees. &ldquo;{LEVEL_TEXT.LOW}&rdquo; does not prove that a report is true,
                and &ldquo;{LEVEL_TEXT.HIGH}&rdquo; does not prove that anyone did something wrong. You decide.
            </p>
            {notice && <p className="rp-success" role="status">{notice}</p>}
            {error && <p className="rp-error" role="alert">{error}</p>}
            {loading && <p className="rp-text">Loading…</p>}
            {!loading && !error && queue.total === 0 && <p className="rp-text">No reports are waiting.</p>}

            <ul className="rp-list">
                {queue.requests.map(request => (
                    <ReportCard key={request._id} request={request} token={token}
                        onDecided={message => { setNotice(message); load() }} />
                ))}
            </ul>
            {pages > 1 && (
                <div className="rp-row">
                    <button type="button" className="btn btn-outline" onClick={() => setPage(page - 1)} disabled={page <= 1}>Previous</button>
                    <span className="rp-text">Page {page} of {pages}, oldest first</span>
                    <button type="button" className="btn btn-outline" onClick={() => setPage(page + 1)} disabled={page >= pages}>Next</button>
                </div>
            )}

            {attention.length > 0 && (
                <>
                    <h2 className="rp-title">Attention needed ({attention.length})</h2>
                    <p className="rp-text">
                        These were approved but are not finished. The server looks at them again every minute.
                        &ldquo;{STATUS_TEXT.FAILED}&rdquo; is from an older version: check the wallet&rsquo;s history before asking for a new report,
                        because the tokens may have been issued.
                    </p>
                    <ul className="rp-list">
                        {attention.map(request => (
                            <li key={request._id} className="rp-card">
                                <div className="rp-row">
                                    <strong>{describeAmounts(request)}</strong>
                                    <span className="rp-badge rp-badge--medium">{STATUS_TEXT[request.status]}</span>
                                </div>
                                <p className="rp-note">{shortenAddr(request.entityAddress)}. {request.lastError}</p>
                                <RequestTrail requestId={request._id} token={token} />
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </section>
    )
}
