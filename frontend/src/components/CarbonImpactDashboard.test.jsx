import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CarbonImpactDashboard } from './CarbonImpactDashboard'
import { CarbonTrendChart } from './CarbonTrendChart'

vi.mock('wagmi', () => ({
    useAccount: () => ({ address: 'wallet', isConnected: true }),
    useReadContract: () => ({ data: [30n, 10n] }),
}))
vi.mock('../hooks/useUserTransactions', () => ({
    useUserTransactions: () => ({ balanceLogs: [], address: 'wallet' }),
}))
vi.mock('recharts', async importOriginal => ({
    ...await importOriginal(),
    ResponsiveContainer: ({ children }) => children,
    LineChart: ({ data, children }) => <div data-testid="trend" data-points={JSON.stringify(data)}>{children}</div>,
    Line: ({ dataKey }) => <span>{dataKey}</span>,
    PieChart: () => null, RadialBarChart: () => null,
    XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null, Legend: () => null,
}))

afterEach(cleanup)

it('shows an empty history and plots only the supplied on-chain observations', () => {
    const { rerender } = render(<CarbonTrendChart transactions={[]} address="wallet" />)
    expect(screen.getByText('No on-chain activity recorded yet.')).toBeInTheDocument()
    expect(screen.queryByTestId('trend')).toBeNull()
    rerender(<CarbonTrendChart address="wallet" transactions={[{
        eventName: 'TransferSingle', args: { from: 'sender', to: 'wallet', id: 0n, value: 12n },
        timestamp: Date.UTC(2026, 0, 5), blockNumber: 12n,
    }]} />)
    expect(JSON.parse(screen.getByTestId('trend').dataset.points)).toEqual([
        { name: '2026-01-05', Credits: 12, Debt: 0, Net: 12 },
    ])
    for (const label of ['Credits', 'Debt', 'Net']) expect(screen.getByText(label)).toBeInTheDocument()
})

it('starts at zero, previews a local scenario alongside the wallet, and resets', () => {
    render(<CarbonImpactDashboard />)
    fireEvent.click(screen.getByRole('button', { name: 'Open What-If Simulator' }))
    expect(screen.getByRole('heading', { name: 'What-If Scenario Simulator' })).toBeInTheDocument()
    const inputs = screen.getAllByRole('spinbutton')
    expect(inputs).toHaveLength(4)
    inputs.forEach(input => expect(input).toHaveValue(0))
    fireEvent.change(screen.getByLabelText('Direct Scope 1 (kg CO₂e)'), { target: { value: '125' } })
    expect(screen.getByText('Gross Emissions').parentElement).toHaveTextContent('135')
    expect(screen.getByText('On-Chain Net Position').parentElement).toHaveTextContent('20')
    expect(screen.getByText('No on-chain activity recorded yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to 0' }))
    inputs.forEach(input => expect(input).toHaveValue(0))
    expect(screen.getByText('Gross Emissions').parentElement).toHaveTextContent('10')
})
