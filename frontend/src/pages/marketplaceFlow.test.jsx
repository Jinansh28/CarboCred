import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SELLER = '0x1111111111111111111111111111111111111111'
const BUYER = '0x2222222222222222222222222222222222222222'
const ENTITY = '0x3333333333333333333333333333333333333333'

const {
    mockRefetchPos,
    mockRefetchListings,
    mockListCredits,
    mockPurchase,
    mockCancel,
    mockSubmitActivity,
    mockRefetchMyRequests,
    mockPositionState,
    mockMyRequestsState,
    mockWallet,
    mockListings,
} = vi.hoisted(() => ({
    mockWallet: { chainId: 11155111 },
    mockListings: [],
    mockRefetchPos: vi.fn(async () => {}),
    mockRefetchListings: vi.fn(async () => {}),
    mockListCredits: vi.fn(),
    mockPurchase: vi.fn(),
    mockCancel: vi.fn(),
    mockSubmitActivity: vi.fn(),
    mockRefetchMyRequests: vi.fn(async () => {}),
    mockPositionState: {
        credits: 100n,
        debt: 0n,
        netCredits: 100n,
        availableNetCredits: 40n,
    },
    mockMyRequestsState: {
        requests: [],
        loading: false,
        error: null,
    },
}))

vi.mock('../lib/chainConfig', () => ({
    targetChain: { id: 11155111, name: 'Sepolia' },
    targetChainId: 11155111,
    rpcUrl: 'https://sepolia.example.invalid',
}))

vi.mock('../context/AuthContext', () => ({
    useAuth: () => ({
        user: { email: 'firm@example.com', role: 'USER' },
        token: 'jwt-token',
        loading: false,
        logout: vi.fn(),
    }),
}))

vi.mock('wagmi', () => ({
    useAccount: () => ({ address: ENTITY, isConnected: true, chainId: mockWallet.chainId }),
    useConnect: () => ({ connect: vi.fn(), error: null }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
    useSwitchChain: () => ({ switchChain: vi.fn() }),
    useConnectors: () => ([]),
    useSignMessage: () => ({ signMessageAsync: vi.fn() }),
}))

vi.mock('../hooks/useEntityPosition', () => ({
    useEntityPosition: () => ({
        ...mockPositionState,
        isLoading: false,
        refetch: mockRefetchPos,
    }),
}))

vi.mock('../hooks/useMarketplace', () => ({
    useActiveListings: () => ({ listings: mockListings, isLoading: false, refetch: mockRefetchListings }),
    useListCredits: () => ({ listCredits: mockListCredits, isPending: false }),
    usePurchaseListing: () => ({ purchase: mockPurchase, isPending: false }),
    useCancelListing: () => ({ cancel: mockCancel, isPending: false }),
}))

vi.mock('../hooks/useLiveFeed', () => ({
    useLiveFeed: () => ({ events: [], connected: true }),
}))

vi.mock('../hooks/useCarbonAward', () => ({
    useCarbonAward: () => ({
        isSubmitting: false,
        result: null,
        error: null,
        submitReport: mockSubmitActivity,
    }),
}))

vi.mock('../hooks/useFactorSet', () => ({ useFactorSet: () => null }))

vi.mock('../hooks/useEntityProfile', () => ({
    useEntityProfile: () => ({
        accountId: 'abc',
        businessName: 'EcoFirm',
        needsOnboarding: false,
        createProfile: vi.fn(),
        loading: false,
        error: null,
    }),
}))

vi.mock('../hooks/useMyRequests', async (importOriginal) => {
    const actual = await importOriginal()
    return {
        ...actual,
        useMyRequests: () => ({
            ...mockMyRequestsState,
            refetch: mockRefetchMyRequests,
        }),
    }
})

vi.mock('./UserTransactions', () => ({ default: () => <div>UserTransactions</div> }))
vi.mock('./BusinessAnalytics', () => ({ default: () => <div>BusinessAnalytics</div> }))
vi.mock('./AdminDashboard', () => ({ default: () => <div>AdminDashboard</div> }))
vi.mock('./PurchaseSuccess', () => ({ default: () => <div>PurchaseSuccess</div> }))
vi.mock('./VerifyTransaction', () => ({ default: () => <div>VerifyTransaction</div> }))
vi.mock('./LoginPage', () => ({ default: () => <div>LoginPage</div> }))
vi.mock('./SignupPage', () => ({ default: () => <div>SignupPage</div> }))

import MarketplacePage from './MarketplacePage'
import App from '../App'

describe('MarketplacePage FeedItem, My Requests, and App tx confirmation flow', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockPositionState.credits = 100n
        mockPositionState.debt = 0n
        mockPositionState.netCredits = 100n
        mockPositionState.availableNetCredits = 40n
        mockMyRequestsState.requests = []
        mockWallet.chainId = 11155111
        mockListings.length = 0
    })

    afterEach(() => {
        cleanup()
        vi.unstubAllGlobals()
    })

    it('renders all 8 live FeedItem event types accurately including seller -> buyer', () => {
        const events = [
            { type: 'CreditsAwarded', entity: ENTITY, amount: '120' },
            { type: 'DebtRecorded', entity: ENTITY, amount: '45' },
            { type: 'DebtCleared', entity: ENTITY, amount: '30' },
            { type: 'CreditsRetired', entity: ENTITY, amount: '20' },
            { type: 'TradeExecuted', seller: SELLER, buyer: BUYER, amount: '50', totalPrice: '500000000000000000' },
            { type: 'BalanceUpdated', seller: SELLER, buyer: BUYER, amount: '50' },
            { type: 'ListingCreated', seller: SELLER, amount: '75' },
            { type: 'ListingCancelled', id: '3', seller: SELLER },
        ]

        render(
            <MarketplacePage
                isConnected
                credits={100n}
                debt={0n}
                netCredits={100n}
                availableNetCredits={100n}
                listings={[]}
                events={events}
                wsConnected
            />
        )

        expect(screen.getByText(/🌱 CreditsAwarded/)).toBeInTheDocument()
        expect(screen.getByText(/\+120 credits/)).toBeInTheDocument()
        expect(screen.getByText(/🏭 DebtRecorded/)).toBeInTheDocument()
        expect(screen.getByText(/\+45 debt/)).toBeInTheDocument()
        expect(screen.getByText(/⚖️ DebtCleared/)).toBeInTheDocument()
        expect(screen.getByText(/30 debt cleared/)).toBeInTheDocument()
        expect(screen.getByText(/🔥 CreditsRetired/)).toBeInTheDocument()
        expect(screen.getByText(/20 credits retired/)).toBeInTheDocument()
        expect(screen.getByText(/💱 TradeExecuted/)).toBeInTheDocument()
        expect(screen.getByText(/0\.5 ETH/)).toBeInTheDocument()
        expect(screen.getByText(/💱 BalanceUpdated/)).toBeInTheDocument()
        expect(screen.getAllByText(/0x1111…1111 → 0x2222…2222/)).toHaveLength(2)
        expect(screen.getByText(/📋 ListingCreated/)).toBeInTheDocument()
        expect(screen.getByText(/75 credits listed/)).toBeInTheDocument()
        expect(screen.getByText(/✖️ ListingCancelled/)).toBeInTheDocument()
        expect(screen.getByText(/listing #3 cancelled/)).toBeInTheDocument()
    })

    it('fetches and renders My Requests statuses, txHash, and rejectionReason', async () => {
        const requestsFixture = [
            {
                _id: 'req-1',
                type: 'CREDIT',
                amount: 80,
                reason: 'Solar roof',
                status: 'APPROVED',
                txHash: '0x' + 'a'.repeat(64),
            },
            {
                _id: 'req-2',
                type: 'DEBT',
                amount: 25,
                reason: 'Fleet diesel',
                status: 'REJECTED',
                rejectionReason: 'Duplicate report',
            },
            {
                _id: 'req-3',
                type: 'CREDIT',
                amount: 10,
                reason: 'Recycling',
                status: 'PENDING',
            },
        ]

        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({ success: true, requests: requestsFixture }),
        })))

        const { useMyRequests: realUseMyRequests } = await vi.importActual('../hooks/useMyRequests')
        const { result } = renderHook(() => realUseMyRequests('jwt-token'))
        await waitFor(() => expect(result.current.requests).toHaveLength(3))

        render(
            <MarketplacePage
                isConnected
                credits={100n}
                debt={0n}
                netCredits={100n}
                listings={[]}
                events={[]}
                myRequests={result.current.requests}
                myRequestsLoading={result.current.loading}
                onRefreshRequests={result.current.refetch}
            />
        )

        expect(screen.getByText('My Requests')).toBeInTheDocument()
        expect(screen.getByText('Approved and issued')).toBeInTheDocument()
        expect(screen.getByText('Rejected')).toBeInTheDocument()
        expect(screen.getByText('Waiting for review')).toBeInTheDocument()
        expect(screen.getByText('80 kg credits')).toBeInTheDocument()
        expect(screen.getByText('25 kg debt')).toBeInTheDocument()
        expect(screen.getByText(/Duplicate report/)).toBeInTheDocument()
        expect(screen.getByText('0xaaaa…aaaa')).toBeInTheDocument()
    })

    it('enforces availableNetCredits and awaits listCredits confirmation before clearing inputs and refetching', async () => {
        let resolveTx
        mockListCredits.mockImplementation(() => new Promise((resolve) => {
            resolveTx = () => resolve('0x' + 'c'.repeat(64))
        }))

        render(<App />)

        // Switch to List Credits tab (wait for AnimatePresence mode="wait" transition)
        fireEvent.click(screen.getByRole('button', { name: /List Credits/i }))
        expect(await screen.findByText(/40 credits/)).toBeInTheDocument()

        const amountInput = screen.getByPlaceholderText('e.g. 100')
        const priceInput = screen.getByPlaceholderText('e.g. 0.01')

        // Exceeding availableNetCredits (40) when netCredits is 100 must be blocked
        fireEvent.change(amountInput, { target: { value: '60' } })
        fireEvent.change(priceInput, { target: { value: '0.01' } })
        fireEvent.click(screen.getByRole('button', { name: /^List Credits$/i }))

        expect(screen.getByText(/Insufficient available net credits\. You only have 40 available to sell\./i)).toBeInTheDocument()
        expect(mockListCredits).not.toHaveBeenCalled()

        // Valid amount (25 <= 40): inputs must NOT clear until tx resolves
        fireEvent.change(amountInput, { target: { value: '25' } })
        fireEvent.click(screen.getByRole('button', { name: /^List Credits$/i }))

        await waitFor(() => expect(mockListCredits).toHaveBeenCalledWith(25n, '0.01'))
        expect(amountInput).toHaveValue(25)
        expect(mockRefetchListings).not.toHaveBeenCalled()
        expect(mockRefetchPos).not.toHaveBeenCalled()

        await act(async () => {
            resolveTx()
        })

        await waitFor(() => {
            expect(mockRefetchListings).toHaveBeenCalledTimes(1)
            expect(mockRefetchPos).toHaveBeenCalledTimes(1)
        })
        expect(amountInput).toHaveValue(null)
        expect(priceInput).toHaveValue('')
    })

    describe('buying from the App', () => {
        const listing = { id: 7n, seller: SELLER, amount: 100n, pricePerCredit: 10_000_000_000_000_000n, status: 0, isCovered: true }

        it('blocks buying and listing while the wallet is on another network', async () => {
            mockWallet.chainId = 1
            mockListings.push(listing)
            render(<App />)

            expect(screen.getByRole('button', { name: /Switch to Sepolia/ })).toBeInTheDocument()
            expect(screen.getByRole('alert')).toHaveTextContent('Your wallet is on another network')
            expect(screen.getByRole('button', { name: /Buy · 1 ETH/ })).toBeDisabled()
            fireEvent.click(screen.getByRole('button', { name: /List Credits/ }))
            await screen.findByText(/40 credits/)
            expect(screen.getByRole('button', { name: /^List Credits$/ })).toBeDisabled()
        })

        it('shows a failed purchase on the page, never the success page', async () => {
            mockListings.push(listing)
            mockPurchase.mockRejectedValue(new Error('The transaction failed on the blockchain.'))
            render(<App />)

            fireEvent.click(screen.getByRole('button', { name: /Buy · 1 ETH/ }))
            expect(await screen.findByRole('alert')).toHaveTextContent('The purchase did not go through. The transaction failed')
            expect(screen.queryByText('PurchaseSuccess')).not.toBeInTheDocument()
        })
    })

    it('supports both 1-click full purchase and custom partial-fill quantity in ListingCard', () => {
        const onBuy = vi.fn()
        const listing = {
            id: 7n,
            seller: SELLER,
            amount: 100n,
            pricePerCredit: 10_000_000_000_000_000n, // 0.01 ETH
            status: 0,
        }

        render(
            <MarketplacePage
                isConnected
                address={BUYER}
                credits={0n}
                debt={0n}
                netCredits={0n}
                listings={[listing]}
                events={[]}
                onBuy={onBuy}
            />
        )

        // Default 1-click full purchase
        fireEvent.click(screen.getByRole('button', { name: /Buy · 1 ETH/i }))
        expect(onBuy).toHaveBeenCalledWith(7n, 100n, 10_000_000_000_000_000n, false)

        // Custom partial fill quantity (25 of 100)
        const qtyInput = screen.getByLabelText('Buy quantity for listing 7')
        fireEvent.change(qtyInput, { target: { value: '25' } })
        fireEvent.click(screen.getByRole('button', { name: /Buy 25 · 0\.25 ETH/i }))
        expect(onBuy).toHaveBeenCalledWith(7n, 25n, 10_000_000_000_000_000n, true)
    })
})
