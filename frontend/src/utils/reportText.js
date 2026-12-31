/** Shared wording for reports. The check only advises, so the words must not accuse or reassure too much. */

export const LEVEL_TEXT = {
    HIGH: 'Needs review before approval',
    MEDIUM: 'Needs a closer look',
    LOW: 'No issues found by the automatic check',
    NOT_CHECKED: 'Not checked: review by hand',
}

export const STATUS_TEXT = {
    PENDING: 'Waiting for review',
    PROCESSING: 'Being issued',
    NEEDS_CHECK: 'Waiting for the blockchain',
    APPROVED: 'Approved and issued',
    REJECTED: 'Rejected',
    FAILED: 'Failed',
}

export const ACTIVITY_TEXT = {
    gridElectricityKwh: ['Grid electricity', 'kWh'],
    dieselLitres: ['Diesel', 'litres'],
    vehicleKm: ['Car travel', 'km'],
    otherDirectCo2eKg: ['Other direct emissions', 'kg CO₂e'],
    solarKwh: ['Solar power', 'kWh'],
    solarCapacityKw: ['Solar capacity', 'kW'],
    recycledKg: ['Waste recycled', 'kg'],
    treesPlanted: ['Trees planted', ''],
}

/** Turns a value's name into words: usualPerDay becomes "usual per day", creditKg "credit (kg)". */
export function toWords(name) {
    const [, words, unit] = name.match(/^(.*?)(Kwh|Kg)?$/)
    const suffix = { Kwh: ' (kWh)', Kg: ' (kg)' }[unit] ?? ''
    return words.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`) + suffix
}

export function formatDateTime(value) {
    return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function formatPeriod({ periodStart, periodEnd }) {
    const month = value => new Date(value).toLocaleString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
    const [from, to] = [month(periodStart), month(periodEnd)]
    return from === to ? from : `${from} to ${to}`
}

/** Debt and credit amounts of a request, including those from before reports existed. */
export function describeAmounts(request) {
    const legs = request.legs?.length ? request.legs : [{ type: request.type, amount: request.amount }]
    return legs.map(({ type, amount }) => `${amount?.toLocaleString()} kg ${type === 'DEBT' ? 'debt' : 'credits'}`).join(' · ')
}
