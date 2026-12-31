/**
 * components/ActivityReportForm.jsx
 *
 * One report: which facility, which months, and the raw values measured there.
 * An empty field means "not reported" and is sent as null. A zero is sent as "0".
 */

import { useState } from 'react'
import { previewReport } from '../lib/carbonCalculator'
import { shortenAddr } from '../utils/formatters'
import '../styles/reports.css'

const DECIMAL = '\\d{1,9}(\\.\\d{1,2})?'

const EMISSIONS = [
    { name: 'gridElectricityKwh', label: 'Grid electricity (kWh)' },
    { name: 'dieselLitres', label: 'Diesel (litres)' },
    { name: 'vehicleKm', label: 'Car travel (km)' },
    { name: 'otherDirectCo2eKg', label: 'Other direct emissions (kg CO₂e)' },
]
const REDUCTIONS = [
    { name: 'solarKwh', label: 'Solar power generated (kWh)' },
    { name: 'solarCapacityKw', label: 'Solar panel capacity (kW)' },
    { name: 'recycledKg', label: 'Waste recycled (kg)' },
    { name: 'treesPlanted', label: 'Trees planted', pattern: '\\d{1,9}' },
]
const EMPTY = Object.fromEntries([...EMISSIONS, ...REDUCTIONS].map(({ name }) => [name, '']))

function lastMonth() {
    const now = new Date()
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
}

async function sha256(file) {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function Field({ label, ...input }) {
    return (
        <label className="rp-field">
            {label}
            <input className="rp-input" {...input} />
        </label>
    )
}

export function ActivityReportForm({
    address, linkedWallet, onLinkWallet, isLinking, linkError,
    factorSet, onSubmit, isSubmitting, error, result,
}) {
    const [details, setDetails] = useState(() => ({
        facilityName: '', fromMonth: lastMonth(), toMonth: lastMonth(), otherDirectNote: '', reference: '',
    }))
    const [values, setValues] = useState(EMPTY)
    const [file, setFile] = useState(null) // { name, sha256 }
    const [fileError, setFileError] = useState(null)

    if (linkedWallet?.toLowerCase() !== address?.toLowerCase()) {
        return (
            <div className="rp-stack">
                <p className="rp-text">
                    {linkedWallet
                        ? `Your account is linked to ${shortenAddr(linkedWallet)}. Switch to it in your wallet, or link this one instead.`
                        : 'Link this wallet to your account first. Your wallet will ask you to sign a short text. It is free and is not a transaction.'}
                </p>
                {linkError && <p className="rp-error" role="alert">{linkError}</p>}
                <button type="button" className="btn btn-primary" onClick={() => onLinkWallet(address)} disabled={isLinking}>
                    {isLinking ? 'Waiting for your signature…' : `Link ${shortenAddr(address)}`}
                </button>
            </div>
        )
    }

    const activities = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.trim() || null]))
    const isEmpty = Object.values(activities).every(value => value === null)
    const preview = previewReport(activities, factorSet)

    const setDetail = name => event => setDetails(prev => ({ ...prev, [name]: event.target.value }))
    const setValue = name => event => setValues(prev => ({ ...prev, [name]: event.target.value }))

    async function chooseFile(event) {
        const chosen = event.target.files?.[0]
        setFile(null)
        setFileError(null)
        if (!chosen) return
        try {
            setFile({ name: chosen.name, sha256: await sha256(chosen) })
        } catch {
            setFileError('The fingerprint could not be calculated. You can still send the report without it.')
        }
    }

    async function handleSubmit(event) {
        event.preventDefault()
        const ok = await onSubmit({
            entityAddress: address,
            report: {
                facilityName: details.facilityName,
                fromMonth: details.fromMonth,
                toMonth: details.toMonth,
                activities,
                otherDirectNote: details.otherDirectNote,
                evidence: { reference: details.reference, sha256: file?.sha256 ?? null },
            },
            preview,
        })
        if (ok) setValues(EMPTY)
    }

    const renderNumbers = fields => (
        <div className="rp-grid">
            {fields.map(({ name, label, pattern = DECIMAL }) => (
                <Field key={name} label={label} type="text" inputMode="decimal" pattern={pattern}
                    title="A positive number without commas, with at most two decimals"
                    placeholder="Not reported" value={values[name]} onChange={setValue(name)} />
            ))}
        </div>
    )

    return (
        <form className="rp-stack" onSubmit={handleSubmit}>
            <Field label="Facility name" required minLength={2} maxLength={100}
                value={details.facilityName} onChange={setDetail('facilityName')} />
            <div className="rp-grid">
                <Field label="First month" type="month" required max={lastMonth()} placeholder="YYYY-MM"
                    value={details.fromMonth} onChange={setDetail('fromMonth')} />
                <Field label="Last month" type="month" required max={lastMonth()} placeholder="YYYY-MM"
                    value={details.toMonth} onChange={setDetail('toMonth')} />
            </div>
            <p className="rp-note">Leave a field empty if you are not reporting it. Enter 0 if it really was zero.</p>

            <h3 className="rp-heading">Emissions (recorded as debt)</h3>
            {renderNumbers(EMISSIONS)}
            {values.otherDirectCo2eKg.trim() && (
                <Field label="Where does the other emissions figure come from?" required maxLength={200}
                    value={details.otherDirectNote} onChange={setDetail('otherDirectNote')} />
            )}

            <h3 className="rp-heading">Reductions (earn credits)</h3>
            {renderNumbers(REDUCTIONS)}

            <h3 className="rp-heading">Evidence</h3>
            <Field label="Bill or meter reference (optional)" maxLength={200}
                value={details.reference} onChange={setDetail('reference')} />
            <Field label="Evidence file (optional)" type="file" onChange={chooseFile} />
            <p className="rp-note">
                The file stays on your computer. Only its fingerprint is sent, which shows whether the same file was used before.
            </p>
            {file && <p className="rp-note">Fingerprint of {file.name}: <code>{file.sha256.slice(0, 16)}…</code></p>}
            {fileError && <p className="rp-error" role="alert">{fileError}</p>}

            <div className="rp-box">
                <strong>Estimate</strong>
                {preview
                    ? <span>{preview.debtKg.toLocaleString()} kg debt · {preview.creditKg.toLocaleString()} kg credits</span>
                    : <span>Not available yet</span>}
                <span className="rp-note">The server calculates the final amounts. An admin decides before anything is issued.</span>
            </div>

            {error && <p className="rp-error" role="alert">{error}</p>}
            {result && (
                <p className="rp-success" role="status">
                    Report received and waiting for review: {result.debtKg.toLocaleString()} kg debt
                    and {result.creditKg.toLocaleString()} kg credits.
                </p>
            )}
            <button type="submit" className="btn btn-primary" disabled={isSubmitting || isEmpty}>
                {isSubmitting ? 'Sending…' : 'Send report'}
            </button>
        </form>
    )
}
