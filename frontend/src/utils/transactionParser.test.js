import { describe, expect, it } from 'vitest';
import { computeTransactionSummary, normalizeTransactions } from './transactionParser';

const zero = '0x' + '0'.repeat(40);
const buyer = '0x' + 'b'.repeat(40);
const seller = '0x' + 'a'.repeat(40);
const market = '0x' + 'c'.repeat(40);
const empty = { totalReceived: 0n, totalSent: 0n, totalRetired: 0n, totalMinted: 0n, totalDebt: 0n };

function transfer(from, to, value, id = 0n, operator = seller) {
    return { eventName: 'TransferSingle', args: { from, to, value, id, operator } };
}
function entityEvent(eventName, amount) {
    return { eventName, args: { entity: buyer, amount } };
}
const trade = { eventName: 'BalanceUpdated', args: { buyer, seller, amount: 10n } };

function check(logs, wallet, expectedRow, totals) {
    const rows = normalizeTransactions(logs.map((log, logIndex) => ({
        transactionHash: '0x123', blockNumber: 42n, logIndex, ...log,
    })), wallet, { marketplaceAddress: market.toUpperCase() });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(expectedRow);
    expect(computeTransactionSummary(rows)).toEqual({ ...empty, ...totals });
}

describe('wallet history', () => {
    it.each(['CreditsAwarded', 'CreditIssued'])('counts %s once as minted credits', name => {
        check([transfer(zero, buyer, 7n), entityEvent(name, 7n)], buyer,
            { type: 'MINT', amount: 7n }, { totalMinted: 7n });
    });
    it('records issued debt separately from credits', () => {
        check([entityEvent('DebtRecorded', 8n), transfer(zero, buyer, 8n, 1n)], buyer,
            { type: 'DEBT', counterparty: 'Emissions' }, { totalDebt: 8n });
    });
    it.each(['BalanceUpdated', 'TradeExecuted'])('classifies both sides of %s', eventName => {
        const logs = [transfer(seller, buyer, 10n, 0n, market), { ...trade, eventName }];
        check(logs, buyer, { type: 'BUY', counterparty: seller }, { totalReceived: 10n });
        check(logs, seller, { type: 'SELL', counterparty: buyer }, { totalSent: 10n });
    });
    it('records a gross purchase and its offset once, only for the buyer', () => {
        const logs = [transfer(seller, buyer, 6n, 0n, market), transfer(seller, zero, 4n),
            transfer(buyer, zero, 4n, 1n), entityEvent('CreditsRetired', 4n),
            entityEvent('DebtCleared', 4n), trade, { ...trade, eventName: 'TradeExecuted' }];
        check(logs, buyer, { type: 'BUY', amount: 10n, retiredAmount: 4n }, { totalReceived: 10n, totalRetired: 4n });
        check(logs, seller, { type: 'SELL', amount: 10n }, { totalSent: 10n });
    });
    it('uses credits retired even when the accompanying debt burn is smaller', () => {
        check([transfer(buyer, zero, 10n), entityEvent('DebtCleared', 3n),
            transfer(buyer, zero, 3n, 1n), entityEvent('CreditsRetired', 10n)], buyer,
            { type: 'RETIRE', amount: 10n }, { totalRetired: 10n });
    });
    it('counts a standalone debt clearance once', () => {
        check([entityEvent('DebtCleared', 3n), transfer(buyer, zero, 3n, 1n)], buyer,
            { type: 'RETIRE', amount: 3n }, { totalRetired: 3n });
    });
    it('preserves the direction of a direct credit transfer', () => {
        const logs = [transfer(seller, buyer, 9n)];
        check(logs, buyer, { type: 'TRANSFER', direction: 'IN', counterparty: seller }, { totalReceived: 9n });
        check(logs, seller, { type: 'TRANSFER', direction: 'OUT', counterparty: buyer }, { totalSent: 9n });
    });
    it('ignores marketplace transfers, unpaired mints and burns, and debt transfers', () => {
        const logs = [transfer(seller, buyer, 10n, 0n, market), transfer(zero, buyer, 1n),
            transfer(buyer, zero, 2n), transfer(seller, buyer, 3n, 1n)];
        expect(normalizeTransactions(logs.map(log => ({ ...log, transactionHash: '0x1' })),
            buyer, { marketplaceAddress: market.toUpperCase() })).toEqual([]);
    });
    it('includes only credit tokens from a direct batch', () => {
        check([{ eventName: 'TransferBatch', args: {
            operator: seller, from: seller, to: buyer, ids: [1n, 0n], values: [20n, 5n],
        } }], buyer, { type: 'TRANSFER', amount: 5n }, { totalReceived: 5n });
    });
    it('suppresses a direct transfer only within the matching semantic transaction', () => {
        const logs = [transfer(seller, buyer, 5n), trade, transfer(seller, buyer, 6n)];
        const rows = normalizeTransactions(logs.map((log, index) => ({
            ...log, transactionHash: index === 2 ? '0x2' : '0x1', logIndex: index,
        })), buyer);
        expect(rows.map(row => row.type)).toEqual(['BUY', 'TRANSFER']);
        expect(computeTransactionSummary(rows)).toEqual({ ...empty, totalReceived: 16n });
    });
});
