/**
 * src/hooks/useTxVerification.js
 *
 * Reads a transaction directly from the blockchain.
 * Queries an EVM RPC directly via viem (no login or wallet connection required),
 * validates that the transaction targeted a configured CarboCred contract,
 * and decodes protocol event logs into structured proof data.
 */

import { useState, useCallback, useEffect, useMemo } from 'react';
import { createPublicClient, decodeEventLog, http } from 'viem';
import { targetChain, rpcUrl as defaultRpcUrl } from '../lib/chainConfig';
import {
    CARBON_CREDIT_TOKEN_ABI,
    CARBON_MARKETPLACE_ABI,
    CONTRACT_ADDRESSES,
} from '../lib/contracts';

const TX_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const EVENT_LABELS = {
    CreditsAwarded: 'Credits Awarded',
    DebtRecorded: 'Debt Recorded',
    DebtCleared: 'Debt Cleared',
    CreditsRetired: 'Credits Retired',
    BalanceUpdated: 'Balance Updated',
    ListingCreated: 'Listing Created',
    ListingCancelled: 'Listing Cancelled',
    TradeExecuted: 'Trade Executed',
};

const EVENT_PRIORITY = [
    'TradeExecuted',
    'ListingCreated',
    'ListingCancelled',
    'CreditsAwarded',
    'DebtRecorded',
    'CreditsRetired',
    'DebtCleared',
    'BalanceUpdated',
];

const CARBOCRED_EVENT_NAMES = new Set(EVENT_PRIORITY);

const INITIAL_STATE = {
    loading: false,
    exists: false,
    confirmed: false,
    valid: false,
    contractType: null,
    receipt: null,
    decodedEvents: [],
    primaryEvent: null,
    error: null,
    timestamp: null,
};

function isConfiguredAddress(address) {
    if (!address || typeof address !== 'string') return false;
    const normalized = address.trim().toLowerCase();
    return normalized !== '0x0' && normalized !== ZERO_ADDRESS;
}

function resolveClient(optionsOrClient) {
    if (!optionsOrClient) return null;
    if (typeof optionsOrClient.getTransactionReceipt === 'function') {
        return optionsOrClient;
    }
    if (optionsOrClient.client && typeof optionsOrClient.client.getTransactionReceipt === 'function') {
        return optionsOrClient.client;
    }
    return null;
}

function collectParticipants(args) {
    const participants = [];
    const seen = new Set();
    for (const candidate of [args.entity, args.seller, args.buyer]) {
        if (typeof candidate === 'string' && candidate) {
            const key = candidate.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                participants.push(candidate);
            }
        }
    }
    return participants;
}

function formatDecodedEvent(eventName, args = {}, contractType) {
    return {
        eventName,
        actionLabel: EVENT_LABELS[eventName] || eventName,
        contractType,
        amount: args.amount != null ? args.amount.toString() : null,
        reason: typeof args.reason === 'string' && args.reason.length > 0 ? args.reason : null,
        entity: args.entity ?? null,
        seller: args.seller ?? null,
        buyer: args.buyer ?? null,
        listingId: args.id != null ? args.id.toString() : null,
        totalPrice: args.totalPrice != null ? args.totalPrice.toString() : null,
        pricePerCredit: args.pricePerCredit != null ? args.pricePerCredit.toString() : null,
        participants: collectParticipants(args),
    };
}

function selectPrimaryEvent(decodedEvents) {
    if (!decodedEvents.length) return null;
    for (const eventName of EVENT_PRIORITY) {
        const match = decodedEvents.find((ev) => ev.eventName === eventName);
        if (match) return match;
    }
    return decodedEvents[0];
}

function decodeCarboCredLogs(logs, tokenAddress, marketplaceAddress) {
    if (!Array.isArray(logs)) return [];

    const hasToken = isConfiguredAddress(tokenAddress);
    const hasMarket = isConfiguredAddress(marketplaceAddress);
    const tokenLower = hasToken ? tokenAddress.toLowerCase() : null;
    const marketLower = hasMarket ? marketplaceAddress.toLowerCase() : null;

    const decodedEvents = [];

    for (const log of logs) {
        const logAddr = typeof log?.address === 'string' ? log.address.toLowerCase() : '';
        let abi = null;
        let sourceContract = null;

        if (tokenLower && logAddr === tokenLower) {
            abi = CARBON_CREDIT_TOKEN_ABI;
            sourceContract = 'CarbonCreditToken';
        } else if (marketLower && logAddr === marketLower) {
            abi = CARBON_MARKETPLACE_ABI;
            sourceContract = 'CarbonMarketplace';
        } else {
            continue;
        }

        try {
            const decoded = decodeEventLog({
                abi,
                data: log.data,
                topics: log.topics,
            });
            if (decoded?.eventName && CARBOCRED_EVENT_NAMES.has(decoded.eventName)) {
                decodedEvents.push(formatDecodedEvent(decoded.eventName, decoded.args, sourceContract));
            }
        } catch {
            // Ignore non-CarboCred or standard ERC-1155 logs (e.g., TransferSingle)
        }
    }

    return decodedEvents;
}

export function useTxVerification(txHash = null, options = null) {
    const overrideClient = resolveClient(options);

    const publicClient = useMemo(() => {
        if (overrideClient) return overrideClient;
        const rpcUrl = import.meta.env.VITE_RPC_URL ?? defaultRpcUrl;
        return createPublicClient({
            chain: targetChain,
            transport: http(rpcUrl),
        });
    }, [overrideClient]);

    const [state, setState] = useState(INITIAL_STATE);

    const verifyTransaction = useCallback(async (hashToVerify) => {
        const rawHash = hashToVerify ?? txHash;
        const targetHash = typeof rawHash === 'string' ? rawHash.trim() : '';

        if (!TX_HASH_REGEX.test(targetHash)) {
            setState({
                ...INITIAL_STATE,
                error: 'Invalid transaction hash format. Expected a 0x-prefixed 64-character hex hash.',
            });
            return;
        }

        if (!publicClient) {
            setState({
                ...INITIAL_STATE,
                error: 'Blockchain RPC client is not available',
            });
            return;
        }

        setState({
            ...INITIAL_STATE,
            loading: true,
        });

        try {
            let receipt = null;
            try {
                receipt = await publicClient.getTransactionReceipt({ hash: targetHash });
            } catch (receiptErr) {
                if (
                    receiptErr?.name !== 'TransactionReceiptNotFoundError' &&
                    receiptErr?.name !== 'TransactionNotFoundError'
                ) {
                    throw receiptErr;
                }
            }

            if (!receipt) {
                const tx = await publicClient.getTransaction({ hash: targetHash }).catch((txErr) => {
                    if (
                        txErr?.name === 'TransactionNotFoundError' ||
                        txErr?.name === 'TransactionReceiptNotFoundError'
                    ) {
                        return null;
                    }
                    throw txErr;
                });

                if (tx) {
                    setState({
                        ...INITIAL_STATE,
                        exists: true,
                        confirmed: false,
                        valid: false,
                    });
                    return;
                }

                setState({
                    ...INITIAL_STATE,
                    error: 'Transaction hash does not exist on-chain',
                });
                return;
            }

            const isSuccess = receipt.status === 'success';
            const formattedReceipt = {
                blockNumber: receipt.blockNumber != null ? Number(receipt.blockNumber) : 0,
                from: receipt.from ?? null,
                to: receipt.to ?? null,
                gasUsed: receipt.gasUsed != null ? Number(receipt.gasUsed) : 0,
                status: isSuccess ? 'success' : 'reverted',
            };

            let timestamp = null;
            try {
                if (receipt.blockNumber != null && typeof publicClient.getBlock === 'function') {
                    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
                    timestamp = block ? new Date(Number(block.timestamp) * 1000).toLocaleString() : null;
                }
            } catch (blockErr) {
                console.warn('Could not fetch block timestamp', blockErr);
            }

            const tokenAddress = CONTRACT_ADDRESSES.carbonCreditToken;
            const marketplaceAddress = CONTRACT_ADDRESSES.marketplace;
            const toLower = typeof receipt.to === 'string' ? receipt.to.toLowerCase() : '';

            const isTokenTx = isConfiguredAddress(tokenAddress) && toLower === tokenAddress.toLowerCase();
            const isMarketplaceTx = isConfiguredAddress(marketplaceAddress) && toLower === marketplaceAddress.toLowerCase();
            const contractType = isTokenTx
                ? 'CarbonCreditToken'
                : isMarketplaceTx
                    ? 'CarbonMarketplace'
                    : null;

            if (!isSuccess) {
                setState({
                    loading: false,
                    exists: true,
                    confirmed: false,
                    valid: false,
                    contractType,
                    receipt: formattedReceipt,
                    decodedEvents: [],
                    primaryEvent: null,
                    timestamp,
                    error: 'Transaction was reverted on-chain',
                });
                return;
            }

            if (!contractType) {
                setState({
                    loading: false,
                    exists: true,
                    confirmed: false,
                    valid: false,
                    contractType: null,
                    receipt: formattedReceipt,
                    decodedEvents: [],
                    primaryEvent: null,
                    timestamp,
                    error: 'Transaction is not a CarboCred contract transaction',
                });
                return;
            }

            const decodedEvents = decodeCarboCredLogs(receipt.logs, tokenAddress, marketplaceAddress);
            if (decodedEvents.length === 0) {
                setState({
                    loading: false,
                    exists: true,
                    confirmed: false,
                    valid: false,
                    contractType,
                    receipt: formattedReceipt,
                    decodedEvents: [],
                    primaryEvent: null,
                    timestamp,
                    error: 'Transaction did not emit any verifiable CarboCred events',
                });
                return;
            }

            const primaryEvent = selectPrimaryEvent(decodedEvents);

            setState({
                loading: false,
                exists: true,
                confirmed: true,
                valid: true,
                contractType,
                receipt: formattedReceipt,
                decodedEvents,
                primaryEvent,
                timestamp,
                error: null,
            });
        } catch (err) {
            console.error('Verification Error:', err);
            if (err?.name === 'TransactionNotFoundError' || err?.name === 'TransactionReceiptNotFoundError') {
                setState({
                    ...INITIAL_STATE,
                    error: 'Transaction hash does not exist on-chain',
                });
            } else {
                setState({
                    ...INITIAL_STATE,
                    error: err?.message || 'Failed to verify transaction with RPC node',
                });
            }
        }
    }, [publicClient, txHash]);

    useEffect(() => {
        if (!txHash) return;
        const timer = setTimeout(() => {
            verifyTransaction(txHash);
        }, 0);
        return () => clearTimeout(timer);
    }, [txHash, verifyTransaction]);

    return {
        ...state,
        verifyTransaction,
    };
}
