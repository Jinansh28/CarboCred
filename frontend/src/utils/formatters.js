/**
 * utils/formatters.js
 * Shared UI formatting utilities.
 */

/**
 * Shortens an Ethereum address or transaction hash while preserving
 * non-0x descriptive labels (e.g. "Emissions", "Offset").
 *
 * @param {string|null|undefined} addr
 * @param {number} [startChars=6]
 * @param {number} [endChars=4]
 * @returns {string}
 */
export function shortenAddr(addr, startChars = 6, endChars = 4) {
    if (!addr) return '—'
    if (typeof addr !== 'string') return String(addr)
    if (!addr.startsWith('0x')) return addr
    if (addr.length <= startChars + endChars + 1) return addr
    return `${addr.slice(0, startChars)}…${addr.slice(-endChars)}`
}
