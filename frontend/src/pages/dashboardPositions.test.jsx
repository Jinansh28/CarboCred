import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AdminDashboard from './AdminDashboard'
import MarketplacePage from './MarketplacePage'
import { usePublicCarbonData } from '../hooks/usePublicCarbonData'

vi.mock('wagmi', () => ({ useAccount: () => ({}) }))
vi.mock('../hooks/usePublicCarbonData', () => ({ usePublicCarbonData: vi.fn() }))

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

it('shows active totals and distinguishes positive, neutral, and emitting firms', () => {
    const firms = [
        { address: '0x1', credits: 120n, debt: 20n },
        { address: '0x2', credits: 5n, debt: 5n },
        { address: '0x3', credits: 10n, debt: 60n },
    ]
    usePublicCarbonData.mockReturnValue({
        firms, globalStats: { firmCount: 3, activeCredits: 135n, activeDebt: 85n },
    })
    render(<AdminDashboard />)
    for (const [label, value] of Object.entries({
        'Total Entities': '3', 'Total Credits': '135', 'Total Debt': '85', 'Net Position': '+50',
    })) {
        expect(screen.getByText(label, { selector: 'p' }).nextElementSibling).toHaveTextContent(value)
    }
    for (const [label, net, color] of [
        ['🟢 Net-Positive', '+100', 'var(--obs-green)'],
        ['⚪ Neutral', '0', 'var(--obs-text-2)'],
        ['🔴 Net-Emitter', '-50', 'var(--obs-red)'],
    ]) {
        const badge = screen.getByText(label)
        expect(badge.style.color).toBe(color)
        expect(within(badge.closest('tr')).getByText(net).style.color).toBe(color)
    }
})

it('loads the queue after commit and retries a failed request when the token changes', async () => {
    usePublicCarbonData.mockReturnValue({ firms: [] })
    const fetchPending = vi.fn(async () => ({
        json: async () => ({ success: false, error: 'Queue unavailable' }),
    }))
    vi.stubGlobal('fetch', fetchPending)
    renderToString(<AdminDashboard token="first" />)
    expect(fetchPending).not.toHaveBeenCalled()
    const { rerender } = render(<AdminDashboard />)
    expect(fetchPending).not.toHaveBeenCalled()
    rerender(<AdminDashboard token="first" />)
    await screen.findByText(/Queue unavailable/)
    rerender(<AdminDashboard token="first" />)
    expect(fetchPending).toHaveBeenCalledTimes(1)
    rerender(<AdminDashboard token="second" />)
    await screen.findByText(/Queue unavailable/)
    expect(fetchPending).toHaveBeenCalledTimes(2)
    expect(fetchPending).toHaveBeenLastCalledWith(expect.stringMatching(/\/api\/requests\/pending$/),
        { headers: { Authorization: 'Bearer second' } })
})

it.each([
    [100n, '+100', 'var(--obs-green)'],
    [0n, '+0', 'var(--obs-green)'],
    [-50n, '-50', 'var(--obs-red)'],
])('colors both marketplace positions for net %s', (net, display, color) => {
    render(<MarketplacePage isConnected credits={150n} debt={150n - net} netCredits={net}
        listings={[]} events={[]} calcInputs={{}} calcResult={{ emissions: 0, reductions: 0, net: 0 }} />)
    const values = screen.getAllByText(display)
    expect(values).toHaveLength(2)
    for (const value of values) expect(value.style.color).toBe(color)
})
