const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const CREDIT_TOKEN_ID = 0n;

function directTransfer(log, user, marketplace) {
    const { from, to, operator, id, value, ids, values } = log.args;
    const sender = from?.toLowerCase();
    const recipient = to?.toLowerCase();
    if (!sender || !recipient || sender === ZERO_ADDRESS || recipient === ZERO_ADDRESS) return;
    if (marketplace && operator?.toLowerCase() === marketplace) return;
    if (sender !== user && recipient !== user) return;

    let amount = 0n;
    if (log.eventName === 'TransferBatch') {
        if (!ids || ids.length !== values?.length) return;
        ids.forEach((tokenId, i) => {
            if (BigInt(tokenId) === CREDIT_TOKEN_ID) amount += BigInt(values[i]);
        });
    } else if (id != null && BigInt(id) === CREDIT_TOKEN_ID && value != null) {
        amount = BigInt(value);
    }
    if (amount === 0n) return;
    const direction = sender === recipient ? 'SELF' : recipient === user ? 'IN' : 'OUT';
    return { type: 'TRANSFER', direction, amount, counterparty: recipient === user ? from : to };
}

function historyRow(log, details) {
    return {
        id: `${log.transactionHash}-${log.logIndex}`,
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        eventName: log.eventName,
        timestamp: null,
        counterparty: null,
        ...details,
    };
}

function normalizeGroup(logs, user, marketplace) {
    const rows = [];
    const transfers = [];
    const retirements = [];
    const clearances = [];
    const hasBalanceUpdate = logs.some(log => log.eventName === 'BalanceUpdated' &&
        [log.args.buyer, log.args.seller].some(address => address?.toLowerCase() === user));

    for (const log of logs) {
        const { eventName, args } = log;
        if (eventName === 'TransferSingle' || eventName === 'TransferBatch') {
            const transfer = directTransfer(log, user, marketplace);
            if (transfer) transfers.push(historyRow(log, transfer));
            continue;
        }
        if (args.amount == null || BigInt(args.amount) <= 0n) continue;
        const amount = BigInt(args.amount);
        if (eventName === 'BalanceUpdated' || eventName === 'TradeExecuted') {
            if (eventName === 'TradeExecuted' && hasBalanceUpdate) continue;
            if (args.buyer?.toLowerCase() === user) {
                rows.push(historyRow(log, { type: 'BUY', amount, counterparty: args.seller }));
            } else if (args.seller?.toLowerCase() === user) {
                rows.push(historyRow(log, { type: 'SELL', amount, counterparty: args.buyer }));
            }
        } else if (args.entity?.toLowerCase() === user) {
            switch (eventName) {
                case 'CreditIssued':
                case 'CreditsAwarded':
                    rows.push(historyRow(log, { type: 'MINT', amount }));
                    break;
                case 'DebtRecorded':
                    rows.push(historyRow(log, { type: 'DEBT', amount, counterparty: 'Emissions' }));
                    break;
                case 'CreditsRetired':
                    retirements.push(log);
                    break;
                case 'DebtCleared':
                    clearances.push(log);
                    break;
            }
        }
    }

    // Retirement also emits DebtCleared for the portion applied to outstanding debt.
    const offsets = retirements.length ? retirements : clearances;
    if (offsets.length) {
        const amount = offsets.reduce((total, log) => total + BigInt(log.args.amount), 0n);
        const purchase = rows.find(row => row.type === 'BUY');
        if (purchase) purchase.retiredAmount = amount;
        else rows.push(historyRow(offsets[0], { type: 'RETIRE', amount, counterparty: 'Offset' }));
    }
    return rows.length ? rows : transfers;
}

export function normalizeTransactions(rawLogs, userAddress, { marketplaceAddress } = {}) {
    const groups = new Map();
    for (const log of rawLogs) {
        if (!log.transactionHash || !log.args) continue;
        if (!groups.has(log.transactionHash)) groups.set(log.transactionHash, []);
        groups.get(log.transactionHash).push(log);
    }
    const user = userAddress.toLowerCase();
    const marketplace = marketplaceAddress?.toLowerCase();
    return Array.from(groups.values()).flatMap(logs => normalizeGroup(logs, user, marketplace));
}

export function computeTransactionSummary(transactions) {
    const summary = { totalReceived: 0n, totalSent: 0n, totalMinted: 0n, totalRetired: 0n, totalDebt: 0n };
    for (const tx of transactions) {
        switch (tx.type) {
            case 'MINT': summary.totalMinted += tx.amount; break;
            case 'DEBT': summary.totalDebt += tx.amount; break;
            case 'RETIRE': summary.totalRetired += tx.amount; break;
            case 'BUY':
                summary.totalReceived += tx.amount;
                summary.totalRetired += tx.retiredAmount ?? 0n;
                break;
            case 'SELL': summary.totalSent += tx.amount; break;
            case 'TRANSFER':
                if (tx.direction === 'IN' || tx.direction === 'SELF') summary.totalReceived += tx.amount;
                if (tx.direction === 'OUT' || tx.direction === 'SELF') summary.totalSent += tx.amount;
                break;
        }
    }
    return summary;
}
