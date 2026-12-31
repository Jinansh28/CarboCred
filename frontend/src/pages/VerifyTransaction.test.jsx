import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockVerifyFn, mockUseTxVerification } = vi.hoisted(() => ({
    mockVerifyFn: vi.fn(),
    mockUseTxVerification: vi.fn(),
}));

vi.mock('../hooks/useTxVerification', () => ({
    useTxVerification: (...args) => mockUseTxVerification(...args),
}));

vi.mock('../utils/hashAccountId', () => ({
    hashAccountId: vi.fn(async (addr) => `hash-${addr.toLowerCase()}`),
}));

vi.mock('../hooks/usePublicCarbonData', () => ({
    usePublicCarbonData: () => ({
        firms: [],
        globalStats: null,
        loading: false,
        error: null,
        lastRefresh: null,
        refresh: vi.fn(),
    }),
}));

vi.mock('../context/AuthContext', () => ({
    useAuth: () => ({ user: null, token: null, loading: false, logout: vi.fn() }),
}));

vi.mock('wagmi', () => ({
    useAccount: () => ({ address: undefined, isConnected: false }),
    useConnect: () => ({ connect: vi.fn(), error: null }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
    useSignMessage: () => ({ signMessageAsync: vi.fn() }),
    useSwitchChain: () => ({ switchChain: vi.fn() }),
    useConnectors: () => ([]),
}));

vi.mock('../hooks/useEntityPosition', () => ({
    useEntityPosition: () => ({ credits: 0n, debt: 0n, netCredits: 0n, isLoading: false, refetch: vi.fn() }),
}));

vi.mock('../hooks/useMarketplace', () => ({
    useActiveListings: () => ({ listings: [], isLoading: false, refetch: vi.fn() }),
    useListCredits: () => ({ listCredits: vi.fn(), isPending: false, error: null }),
    usePurchaseListing: () => ({ purchase: vi.fn(), isPending: false, error: null }),
    useCancelListing: () => ({ cancel: vi.fn(), isPending: false }),
}));

vi.mock('../hooks/useLiveFeed', () => ({
    useLiveFeed: () => ({ events: [], connected: false }),
}));

vi.mock('../hooks/useCarbonAward', () => ({
    useCarbonAward: () => ({ isSubmitting: false, result: null, error: null, submitActivity: vi.fn(), reset: vi.fn() }),
}));

vi.mock('../hooks/useEntityProfile', () => ({
    useEntityProfile: () => ({
        accountId: null,
        businessName: null,
        needsOnboarding: false,
        createProfile: vi.fn(),
        loading: false,
        error: null,
    }),
}));

vi.mock('./UserTransactions', () => ({ default: () => <div>UserTransactions</div> }));
vi.mock('./BusinessAnalytics', () => ({ default: () => <div>BusinessAnalytics</div> }));
vi.mock('./AdminDashboard', () => ({ default: () => <div>AdminDashboard</div> }));
vi.mock('./MarketplacePage', () => ({ default: () => <div>MarketplacePage</div> }));
vi.mock('./PurchaseSuccess', () => ({ default: () => <div>PurchaseSuccess</div> }));
vi.mock('./LoginPage', () => ({ default: () => <div>Welcome back</div> }));
vi.mock('./SignupPage', () => ({ default: () => <div>Create account</div> }));

import VerifyTransaction from './VerifyTransaction';
import PublicDashboard from './PublicDashboard';
import App from '../App';

const VALID_TX_HASH = '0x' + 'b'.repeat(64);
const ENTITY_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SELLER_ADDR = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const BUYER_ADDR = '0xcccccccccccccccccccccccccccccccccccccccc';

describe('VerifyTransaction, PublicDashboard link, and public /verify route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('IntersectionObserver', class {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        window.history.pushState({}, '', '/');
    });

    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        window.history.pushState({}, '', '/');
    });

    it('renders decoded action type, credit amount, contract badge, and participating business name on valid tx', async () => {
        mockUseTxVerification.mockReturnValue({
            loading: false,
            exists: true,
            confirmed: true,
            valid: true,
            contractType: 'CarbonCreditToken',
            receipt: {
                blockNumber: 120,
                from: ENTITY_ADDR,
                to: '0x1111111111111111111111111111111111111111',
                gasUsed: 50000,
                status: 'success',
            },
            decodedEvents: [{
                eventName: 'CreditsAwarded',
                actionLabel: 'Credits Awarded',
                amount: '250',
                reason: 'Hydroelectric offset',
                entity: ENTITY_ADDR,
                participants: [ENTITY_ADDR],
            }],
            primaryEvent: {
                eventName: 'CreditsAwarded',
                actionLabel: 'Credits Awarded',
                amount: '250',
                reason: 'Hydroelectric offset',
                entity: ENTITY_ADDR,
                participants: [ENTITY_ADDR],
            },
            error: null,
            timestamp: '12/19/2026, 1:00:00 PM',
            verifyTransaction: mockVerifyFn,
        });

        vi.stubGlobal('fetch', vi.fn(async (url) => {
            if (url.includes(`hash-${ENTITY_ADDR}`)) {
                return {
                    ok: true,
                    json: async () => ({ exists: true, businessName: 'GreenGrid Corp' }),
                };
            }
            return { ok: false };
        }));

        render(<VerifyTransaction initialHash={VALID_TX_HASH} />);

        expect(screen.getByText('Verified CarboCred Proof')).toBeInTheDocument();
        expect(screen.getByText('CarbonCreditToken')).toBeInTheDocument();
        expect(screen.getByText('Credits Awarded')).toBeInTheDocument();
        expect(screen.getByText('CreditsAwarded')).toBeInTheDocument();
        expect(screen.getByText('250 credits')).toBeInTheDocument();
        expect(screen.getByText('Hydroelectric offset')).toBeInTheDocument();
        expect(screen.getByText(ENTITY_ADDR)).toBeInTheDocument();

        await waitFor(() => {
            expect(screen.getByText('GreenGrid Corp')).toBeInTheDocument();
        });
    });

    it('renders seller and buyer business names and totalPrice on TradeExecuted tx', async () => {
        mockUseTxVerification.mockReturnValue({
            loading: false,
            exists: true,
            confirmed: true,
            valid: true,
            contractType: 'CarbonMarketplace',
            receipt: {
                blockNumber: 205,
                from: BUYER_ADDR,
                to: '0x2222222222222222222222222222222222222222',
                gasUsed: 110000,
                status: 'success',
            },
            decodedEvents: [{
                eventName: 'TradeExecuted',
                actionLabel: 'Trade Executed',
                listingId: '4',
                seller: SELLER_ADDR,
                buyer: BUYER_ADDR,
                amount: '50',
                totalPrice: '500000000000000000',
                participants: [SELLER_ADDR, BUYER_ADDR],
            }],
            primaryEvent: {
                eventName: 'TradeExecuted',
                actionLabel: 'Trade Executed',
                listingId: '4',
                seller: SELLER_ADDR,
                buyer: BUYER_ADDR,
                amount: '50',
                totalPrice: '500000000000000000',
                participants: [SELLER_ADDR, BUYER_ADDR],
            },
            error: null,
            timestamp: '12/19/2026, 2:00:00 PM',
            verifyTransaction: mockVerifyFn,
        });

        vi.stubGlobal('fetch', vi.fn(async (url) => {
            if (url.includes(`hash-${SELLER_ADDR}`)) {
                return { ok: true, json: async () => ({ exists: true, businessName: 'Solaris Energy' }) };
            }
            if (url.includes(`hash-${BUYER_ADDR}`)) {
                return { ok: true, json: async () => ({ exists: true, businessName: 'AeroLogistics' }) };
            }
            return { ok: false };
        }));

        render(<VerifyTransaction initialHash={VALID_TX_HASH} />);

        expect(screen.getByText('CarbonMarketplace')).toBeInTheDocument();
        expect(screen.getByText('TradeExecuted')).toBeInTheDocument();
        expect(screen.getByText('50 credits')).toBeInTheDocument();
        expect(screen.getByText('0.5 ETH')).toBeInTheDocument();
        expect(screen.getByText('#4')).toBeInTheDocument();

        await waitFor(() => {
            expect(screen.getByText('Solaris Energy')).toBeInTheDocument();
            expect(screen.getByText('AeroLogistics')).toBeInTheDocument();
        });
    });

    it('renders clear non-CarboCred rejection message on unrelated transaction', () => {
        mockUseTxVerification.mockReturnValue({
            loading: false,
            exists: true,
            confirmed: false,
            valid: false,
            contractType: null,
            receipt: {
                blockNumber: 300,
                from: ENTITY_ADDR,
                to: '0x9999999999999999999999999999999999999999',
                gasUsed: 21000,
                status: 'success',
            },
            decodedEvents: [],
            primaryEvent: null,
            error: 'Transaction is not a CarboCred contract transaction',
            timestamp: null,
            verifyTransaction: mockVerifyFn,
        });

        render(<VerifyTransaction initialHash={VALID_TX_HASH} />);

        expect(screen.getByText('Not a CarboCred Proof')).toBeInTheDocument();
        expect(screen.getByText(/not a verified CarboCred contract transaction/i)).toBeInTheDocument();
        expect(screen.getByText('Transaction is not a CarboCred contract transaction')).toBeInTheDocument();
        expect(screen.queryByText(/could not be located on the blockchain/i)).not.toBeInTheDocument();
    });

    it('renders reverted transaction message accurately when tx reverted on-chain', () => {
        mockUseTxVerification.mockReturnValue({
            loading: false,
            exists: true,
            confirmed: false,
            valid: false,
            contractType: 'CarbonMarketplace',
            receipt: {
                blockNumber: 301,
                from: ENTITY_ADDR,
                to: '0x2222222222222222222222222222222222222222',
                gasUsed: 30000,
                status: 'reverted',
            },
            decodedEvents: [],
            primaryEvent: null,
            error: 'Transaction was reverted on-chain',
            timestamp: null,
            verifyTransaction: mockVerifyFn,
        });

        render(<VerifyTransaction initialHash={VALID_TX_HASH} />);

        expect(screen.getByText('Transaction Reverted')).toBeInTheDocument();
        expect(screen.getByText(/execution reverted/i)).toBeInTheDocument();
        expect(screen.getByText('Transaction was reverted on-chain')).toBeInTheDocument();
    });

    it('exposes VerifyTransaction in App.jsx at /verify even when unauthenticated (user === null)', async () => {
        window.history.pushState({}, '', `/verify?tx=${VALID_TX_HASH}`);

        mockUseTxVerification.mockReturnValue({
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
            verifyTransaction: mockVerifyFn,
        });

        render(<App />);

        expect(await screen.findByText('Verify a transaction')).toBeInTheDocument();
        expect(screen.queryByText('Welcome back')).not.toBeInTheDocument();

        await waitFor(() => {
            expect(mockVerifyFn).toHaveBeenCalledWith(VALID_TX_HASH);
        });
    });

    it('renders a link to /verify on PublicDashboard', () => {
        render(<PublicDashboard />);

        const verifyLink = screen.getByRole('link', { name: /Verify Tx \/ QR/i });
        expect(verifyLink).toHaveAttribute('href', '/verify');
    });
});
