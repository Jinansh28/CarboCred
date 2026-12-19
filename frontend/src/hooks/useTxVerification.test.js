import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseAbiItem } from 'viem';
import { CARBON_CREDIT_TOKEN_ABI, CARBON_MARKETPLACE_ABI } from '../lib/contracts';

const { TOKEN_ADDR, MARKET_ADDR, mockDefaultClient } = vi.hoisted(() => ({
    TOKEN_ADDR: '0x1111111111111111111111111111111111111111',
    MARKET_ADDR: '0x2222222222222222222222222222222222222222',
    mockDefaultClient: {
        getTransactionReceipt: vi.fn(),
        getTransaction: vi.fn(),
        getBlock: vi.fn(),
    },
}));

vi.mock('viem', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        createPublicClient: () => mockDefaultClient,
    };
});

vi.mock('../lib/contracts', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        CONTRACT_ADDRESSES: {
            carbonCreditToken: TOKEN_ADDR,
            marketplace: MARKET_ADDR,
        },
    };
});

import { useTxVerification } from './useTxVerification';

const OTHER_ADDR = '0x9999999999999999999999999999999999999999';
const ENTITY_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SELLER_ADDR = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const BUYER_ADDR = '0xcccccccccccccccccccccccccccccccccccccccc';
const VALID_TX_HASH = '0x' + 'a'.repeat(64);

function buildEventLog(address, abi, eventName, args) {
    const item = abi.find((x) => x.type === 'event' && x.name === eventName);
    const indexedArgs = {};
    const nonIndexedInputs = [];
    const nonIndexedValues = [];

    for (const input of item.inputs) {
        if (input.indexed) {
            indexedArgs[input.name] = args[input.name];
        } else {
            nonIndexedInputs.push(input);
            nonIndexedValues.push(args[input.name]);
        }
    }

    const topics = encodeEventTopics({ abi, eventName, args: indexedArgs });
    const data = nonIndexedInputs.length > 0
        ? encodeAbiParameters(nonIndexedInputs, nonIndexedValues)
        : '0x';

    return { address, topics, data };
}

function buildTransferSingleLog(address, operator, from, to, id, value) {
    const transferAbi = [parseAbiItem('event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)')];
    return buildEventLog(address, transferAbi, 'TransferSingle', {
        operator,
        from,
        to,
        id,
        value,
    });
}

describe('useTxVerification', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockDefaultClient.getBlock.mockResolvedValue({ timestamp: 1700000000n });
    });

    afterEach(() => {
        cleanup();
    });

    it('verifies a valid CarbonCreditToken CreditsAwarded transaction and ignores standard ERC-1155 TransferSingle logs', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn().mockResolvedValue({
                status: 'success',
                blockNumber: 42n,
                from: ENTITY_ADDR,
                to: TOKEN_ADDR.toUpperCase().replace('0X', '0x'),
                gasUsed: 55000n,
                logs: [
                    buildTransferSingleLog(TOKEN_ADDR, ENTITY_ADDR, '0x0000000000000000000000000000000000000000', ENTITY_ADDR, 0n, 150n),
                    buildEventLog(TOKEN_ADDR, CARBON_CREDIT_TOKEN_ABI, 'CreditsAwarded', {
                        entity: ENTITY_ADDR,
                        amount: 150n,
                        reason: 'Solar microgrid generation',
                    }),
                ],
            }),
            getTransaction: vi.fn(),
            getBlock: vi.fn().mockResolvedValue({ timestamp: 1700000000n }),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.loading).toBe(false);
        expect(result.current.exists).toBe(true);
        expect(result.current.confirmed).toBe(true);
        expect(result.current.valid).toBe(true);
        expect(result.current.contractType).toBe('CarbonCreditToken');
        expect(result.current.error).toBeNull();
        expect(result.current.decodedEvents).toHaveLength(1);
        expect(result.current.primaryEvent).toMatchObject({
            eventName: 'CreditsAwarded',
            actionLabel: 'Credits Awarded',
            entity: expect.stringMatching(new RegExp(`^${ENTITY_ADDR}$`, 'i')),
            amount: '150',
            reason: 'Solar microgrid generation',
        });
        expect(result.current.primaryEvent.participants).toHaveLength(1);
    });

    it('verifies a valid CarbonMarketplace TradeExecuted transaction with seller, buyer, amount, and totalPrice', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn().mockResolvedValue({
                status: 'success',
                blockNumber: 99n,
                from: BUYER_ADDR,
                to: MARKET_ADDR,
                gasUsed: 120000n,
                logs: [
                    buildEventLog(TOKEN_ADDR, CARBON_CREDIT_TOKEN_ABI, 'BalanceUpdated', {
                        seller: SELLER_ADDR,
                        buyer: BUYER_ADDR,
                        amount: 25n,
                        sellerCreditBalance: 75n,
                        buyerCreditBalance: 25n,
                    }),
                    buildEventLog(MARKET_ADDR, CARBON_MARKETPLACE_ABI, 'TradeExecuted', {
                        id: 7n,
                        seller: SELLER_ADDR,
                        buyer: BUYER_ADDR,
                        amount: 25n,
                        totalPrice: 250000000000000000n,
                    }),
                ],
            }),
            getTransaction: vi.fn(),
            getBlock: vi.fn().mockResolvedValue({ timestamp: 1700001000n }),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.confirmed).toBe(true);
        expect(result.current.valid).toBe(true);
        expect(result.current.contractType).toBe('CarbonMarketplace');
        expect(result.current.error).toBeNull();
        expect(result.current.decodedEvents).toHaveLength(2);
        expect(result.current.primaryEvent).toMatchObject({
            eventName: 'TradeExecuted',
            actionLabel: 'Trade Executed',
            listingId: '7',
            seller: expect.stringMatching(new RegExp(`^${SELLER_ADDR}$`, 'i')),
            buyer: expect.stringMatching(new RegExp(`^${BUYER_ADDR}$`, 'i')),
            amount: '25',
            totalPrice: '250000000000000000',
        });
        expect(result.current.primaryEvent.participants).toHaveLength(2);
    });

    it('decodes DebtRecorded, DebtCleared, CreditsRetired, ListingCreated, and ListingCancelled events', async () => {
        const cases = [
            {
                to: TOKEN_ADDR,
                abi: CARBON_CREDIT_TOKEN_ABI,
                eventName: 'DebtRecorded',
                args: { entity: ENTITY_ADDR, amount: 40n, reason: 'Diesel fleet' },
                expected: { eventName: 'DebtRecorded', amount: '40', reason: 'Diesel fleet' },
            },
            {
                to: TOKEN_ADDR,
                abi: CARBON_CREDIT_TOKEN_ABI,
                eventName: 'DebtCleared',
                args: { entity: ENTITY_ADDR, amount: 40n },
                expected: { eventName: 'DebtCleared', amount: '40' },
            },
            {
                to: TOKEN_ADDR,
                abi: CARBON_CREDIT_TOKEN_ABI,
                eventName: 'CreditsRetired',
                args: { entity: ENTITY_ADDR, amount: 15n },
                expected: { eventName: 'CreditsRetired', amount: '15' },
            },
            {
                to: MARKET_ADDR,
                abi: CARBON_MARKETPLACE_ABI,
                eventName: 'ListingCreated',
                args: { id: 3n, seller: SELLER_ADDR, amount: 50n, pricePerCredit: 10000000000000000n },
                expected: { eventName: 'ListingCreated', listingId: '3', amount: '50', pricePerCredit: '10000000000000000' },
            },
            {
                to: MARKET_ADDR,
                abi: CARBON_MARKETPLACE_ABI,
                eventName: 'ListingCancelled',
                args: { id: 3n, seller: SELLER_ADDR },
                expected: { eventName: 'ListingCancelled', listingId: '3' },
            },
        ];

        for (const c of cases) {
            const mockClient = {
                getTransactionReceipt: vi.fn().mockResolvedValue({
                    status: 'success',
                    blockNumber: 10n,
                    from: ENTITY_ADDR,
                    to: c.to,
                    gasUsed: 40000n,
                    logs: [buildEventLog(c.to, c.abi, c.eventName, c.args)],
                }),
                getTransaction: vi.fn(),
                getBlock: vi.fn().mockResolvedValue({ timestamp: 1700000000n }),
            };

            const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));
            await act(async () => {
                await result.current.verifyTransaction(VALID_TX_HASH);
            });

            expect(result.current.valid).toBe(true);
            expect(result.current.primaryEvent).toMatchObject(c.expected);
        }
    });

    it('rejects an unrelated contract or EOA ETH transfer where receipt.to does not match CarboCred contracts', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn().mockResolvedValue({
                status: 'success',
                blockNumber: 50n,
                from: ENTITY_ADDR,
                to: OTHER_ADDR,
                gasUsed: 21000n,
                logs: [],
            }),
            getTransaction: vi.fn(),
            getBlock: vi.fn().mockResolvedValue({ timestamp: 1700000000n }),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.exists).toBe(true);
        expect(result.current.confirmed).toBe(false);
        expect(result.current.valid).toBe(false);
        expect(result.current.contractType).toBeNull();
        expect(result.current.primaryEvent).toBeNull();
        expect(result.current.error).toMatch(/not a carbocred contract transaction/i);
    });

    it('rejects a CarboCred contract call that emits no verifiable CarboCred events', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn().mockResolvedValue({
                status: 'success',
                blockNumber: 51n,
                from: ENTITY_ADDR,
                to: TOKEN_ADDR,
                gasUsed: 30000n,
                logs: [
                    buildTransferSingleLog(TOKEN_ADDR, ENTITY_ADDR, ENTITY_ADDR, BUYER_ADDR, 0n, 10n),
                ],
            }),
            getTransaction: vi.fn(),
            getBlock: vi.fn().mockResolvedValue({ timestamp: 1700000000n }),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.confirmed).toBe(false);
        expect(result.current.valid).toBe(false);
        expect(result.current.error).toMatch(/did not emit any verifiable carbocred events/i);
    });

    it('rejects a reverted CarboCred transaction', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn().mockResolvedValue({
                status: 'reverted',
                blockNumber: 60n,
                from: ENTITY_ADDR,
                to: MARKET_ADDR,
                gasUsed: 35000n,
                logs: [],
            }),
            getTransaction: vi.fn(),
            getBlock: vi.fn().mockResolvedValue({ timestamp: 1700000000n }),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.exists).toBe(true);
        expect(result.current.confirmed).toBe(false);
        expect(result.current.valid).toBe(false);
        expect(result.current.error).toBe('Transaction was reverted on-chain');
    });

    it('rejects missing/non-existent transaction hashes cleanly', async () => {
        const notFoundErr = new Error('Receipt not found');
        notFoundErr.name = 'TransactionReceiptNotFoundError';

        const mockClient = {
            getTransactionReceipt: vi.fn().mockRejectedValue(notFoundErr),
            getTransaction: vi.fn().mockResolvedValue(null),
            getBlock: vi.fn(),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction(VALID_TX_HASH);
        });

        expect(result.current.exists).toBe(false);
        expect(result.current.confirmed).toBe(false);
        expect(result.current.valid).toBe(false);
        expect(result.current.error).toMatch(/does not exist on-chain/i);
    });

    it('rejects malformed transaction hashes without querying RPC', async () => {
        const mockClient = {
            getTransactionReceipt: vi.fn(),
            getTransaction: vi.fn(),
            getBlock: vi.fn(),
        };

        const { result } = renderHook(() => useTxVerification(null, { client: mockClient }));

        await act(async () => {
            await result.current.verifyTransaction('not-a-hash');
        });

        expect(mockClient.getTransactionReceipt).not.toHaveBeenCalled();
        expect(result.current.exists).toBe(false);
        expect(result.current.valid).toBe(false);
        expect(result.current.error).toMatch(/invalid transaction hash format/i);
    });

    it('works standalone with default viem publicClient when no WagmiProvider is mounted', async () => {
        mockDefaultClient.getTransactionReceipt.mockResolvedValue({
            status: 'success',
            blockNumber: 12n,
            from: ENTITY_ADDR,
            to: TOKEN_ADDR,
            gasUsed: 45000n,
            logs: [
                buildEventLog(TOKEN_ADDR, CARBON_CREDIT_TOKEN_ABI, 'CreditsAwarded', {
                    entity: ENTITY_ADDR,
                    amount: 88n,
                    reason: 'Wind farm',
                }),
            ],
        });

        const { result } = renderHook(() => useTxVerification(VALID_TX_HASH));

        await waitFor(() => expect(result.current.valid).toBe(true));
        expect(result.current.confirmed).toBe(true);
        expect(result.current.primaryEvent.amount).toBe('88');
    });
});
