import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import factorSet from '../../../backend/src/factors/in-2026.1.json'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), sign: vi.fn(), updateUser: vi.fn() }))
vi.mock('../lib/apiClient', () => ({ apiGet: mocks.apiGet, apiPost: mocks.apiPost }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ token: 'jwt', updateUser: mocks.updateUser }) }))
vi.mock('wagmi', () => ({ useSignMessage: () => ({ signMessageAsync: mocks.sign }) }))

import { ActivityReportForm } from './ActivityReportForm'
import { ReportQueue } from './ReportQueue'
import { RequestTrail } from './RequestTrail'
import { useLinkWallet } from '../hooks/useLinkWallet'

const WALLET = '0x3333333333333333333333333333333333333333'
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

describe('ActivityReportForm', () => {
    const renderForm = props => render(
        <ActivityReportForm address={WALLET} linkedWallet={WALLET} factorSet={factorSet} onSubmit={vi.fn()} {...props} />)

    it('sends raw values, and tells empty apart from zero', async () => {
        const onSubmit = vi.fn(async () => true)
        renderForm({ onSubmit })
        type('Facility name', 'Pune workshop')
        type('First month', '2025-10')
        type('Last month', '2025-10')
        type('Grid electricity (kWh)', '1200.5')
        type('Diesel (litres)', '0')
        type(/Bill or meter/, 'Bill 10')
        fireEvent.submit(screen.getByRole('button', { name: 'Send report' }).closest('form'))

        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
        expect(onSubmit).toHaveBeenCalledWith({
            entityAddress: WALLET,
            report: {
                facilityName: 'Pune workshop', fromMonth: '2025-10', toMonth: '2025-10', otherDirectNote: '',
                activities: {
                    gridElectricityKwh: '1200.5', dieselLitres: '0', vehicleKm: null, otherDirectCo2eKg: null,
                    solarKwh: null, solarCapacityKw: null, recycledKg: null, treesPlanted: null,
                },
                evidence: { reference: 'Bill 10', sha256: null },
            },
            preview: { debtKg: 860, creditKg: 0 },
        })
        await waitFor(() => expect(screen.getByLabelText('Grid electricity (kWh)')).toHaveValue(''))
    })

    it('keeps what was typed when sending fails', async () => {
        renderForm({ onSubmit: vi.fn(async () => false), error: 'The period is not over yet' })
        type('Grid electricity (kWh)', '5')
        await act(async () => fireEvent.submit(screen.getByRole('button', { name: 'Send report' }).closest('form')))
        expect(screen.getByLabelText('Grid electricity (kWh)')).toHaveValue('5')
        expect(screen.getByRole('alert')).toHaveTextContent('not over yet')
    })

    it('calculates the fingerprint of the evidence file in the browser', async () => {
        const onSubmit = vi.fn(async () => true)
        renderForm({ onSubmit })
        const file = { name: 'bill.pdf', arrayBuffer: async () => new TextEncoder().encode('abc').buffer }
        fireEvent.change(screen.getByLabelText('Evidence file (optional)'), { target: { files: [file] } })
        await screen.findByText(/Fingerprint of bill.pdf/)
        type('Trees planted', '1')
        fireEvent.submit(screen.getByRole('button', { name: 'Send report' }).closest('form'))
        await waitFor(() => expect(onSubmit).toHaveBeenCalled())
        // The published SHA-256 test value for "abc"
        expect(onSubmit.mock.calls[0][0].report.evidence.sha256)
            .toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    })

    it.each([null, '0x1111111111111111111111111111111111111111'])('asks to link the wallet first (linked: %s)', linkedWallet => {
        const onLinkWallet = vi.fn()
        renderForm({ linkedWallet, onLinkWallet })
        expect(screen.queryByLabelText('Facility name')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /^Link 0x3333/ }))
        expect(onLinkWallet).toHaveBeenCalledWith(WALLET)
    })
})

describe('useLinkWallet', () => {
    it('signs the text from the server and updates the user', async () => {
        mocks.apiGet.mockResolvedValue({ message: 'Link wallet\nNonce: 1' })
        mocks.sign.mockResolvedValue('0xsigned')
        mocks.apiPost.mockResolvedValue({ user: { walletAddress: WALLET } })
        const { result } = renderHook(() => useLinkWallet())
        await act(() => result.current.linkWallet(WALLET))
        expect(mocks.sign).toHaveBeenCalledWith({ account: WALLET, message: 'Link wallet\nNonce: 1' })
        expect(mocks.apiPost).toHaveBeenCalledWith('/auth/link-wallet', { walletAddress: WALLET, signature: '0xsigned' }, { token: 'jwt' })
        expect(mocks.updateUser).toHaveBeenCalledWith({ walletAddress: WALLET })
    })

    it('shows a refused signature and links nothing', async () => {
        mocks.apiGet.mockResolvedValue({ message: 'text' })
        mocks.sign.mockRejectedValue(new Error('User rejected the request.'))
        const { result } = renderHook(() => useLinkWallet())
        await act(() => result.current.linkWallet(WALLET))
        expect(result.current.error).toBe('User rejected the request.')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
})

const check = (level, extra) => ({
    checkId: `check-${level}`, checkVersion: 'rules-1.0.0', level, trigger: 'SUBMIT', ranAt: '2026-01-01T00:00:00Z',
    reasons: [], skipped: [], error: null, ...extra,
})
const report = (extra) => ({
    _id: 'r1', status: 'PENDING', entityAddress: WALLET, createdAt: '2026-01-01T00:00:00Z',
    legs: [{ type: 'DEBT', amount: 860, state: 'PENDING' }, { type: 'CREDIT', amount: 286, state: 'PENDING' }],
    calculation: { factorSetVersion: 'in-2026.1' },
    report: {
        facilityName: 'Pune workshop', periodStart: '2025-10-01T00:00:00Z', periodEnd: '2025-10-31T00:00:00Z',
        activities: { gridElectricityKwh: '1200.5', dieselLitres: '0', vehicleKm: null }, evidence: { reference: 'Bill 10', sha256: null },
    },
    checks: [check('LOW')], ...extra,
})

describe('ReportQueue', () => {
    function serve(requests, attention = [], total = requests.length) {
        mocks.apiGet.mockImplementation(async path => path.startsWith('/api/requests/pending')
            ? { requests, total } : { requests: attention, total: attention.length })
    }
    const button = name => screen.getByRole('button', { name })

    it('shows the values, both amounts with their own label, and the limits of the check', async () => {
        serve([report()])
        render(<ReportQueue token="jwt" />)
        expect(await screen.findByText('860 kg debt · 286 kg credits')).toBeInTheDocument()
        expect(screen.getByText('1200.5 kWh')).toBeInTheDocument()
        expect(screen.getByText('0 litres')).toBeInTheDocument()
        expect(screen.queryByText('Car travel')).not.toBeInTheDocument()
        expect(screen.getByText(/does not prove that a report is true/)).toBeInTheDocument()
        expect(button('Approve and issue')).toBeEnabled()
        expect(button('Reject')).toBeDisabled()
    })

    it('needs a written reason for a report that needs review, and sends the check that was seen', async () => {
        serve([report({ checks: [check('HIGH', { reasons: [{ rule: 'R4', level: 'HIGH', message: 'Same days twice.', values: { usualPerDay: 30.32, creditKg: 5 } }] })] })])
        mocks.apiPost.mockResolvedValue({ status: 'APPROVED' })
        render(<ReportQueue token="jwt" />)
        expect(await screen.findByText('Same days twice.')).toBeInTheDocument()
        expect(button('Approve and issue')).toBeDisabled()
        const reason = 'Compared with the paper bill.'
        type(/Your reason/, reason)
        fireEvent.click(button('Approve and issue'))
        expect(await screen.findByRole('status')).toHaveTextContent('the tokens were issued')
        expect(mocks.apiPost).toHaveBeenCalledWith('/api/requests/r1/approve', { reason, checkId: 'check-HIGH' }, { token: 'jwt' })
    })

    it('shows a check that changed while the admin was reading, and lets them decide again', async () => {
        serve([report()])
        const changed = check('HIGH', { reasons: [{ rule: 'R4', level: 'HIGH', message: 'A duplicate arrived.', values: {} }] })
        mocks.apiPost.mockRejectedValueOnce(Object.assign(new Error('The check result has changed.'), { data: { check: changed } }))
        render(<ReportQueue token="jwt" />)
        fireEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }))
        expect(await screen.findByText('A duplicate arrived.')).toBeInTheDocument()
        expect(screen.getByRole('alert')).toHaveTextContent('has changed')
        expect(button('Approve and issue')).toBeDisabled()
        type(/Your reason/, 'Not needed twice')
        expect(button('Reject')).toBeEnabled()
    })

    it('does not call a slow approval finished', async () => {
        serve([report()])
        mocks.apiPost.mockResolvedValue({ status: 'NEEDS_CHECK' })
        render(<ReportQueue token="jwt" />)
        fireEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }))
        expect(await screen.findByRole('status')).toHaveTextContent('has not confirmed it yet')
    })

    it('shows a missing check as not checked, and older requests by their reason', async () => {
        serve([report({ report: undefined, legs: [], checks: [], type: 'DEBT', amount: 40, reason: 'Fleet diesel' })])
        render(<ReportQueue token="jwt" />)
        expect(await screen.findByText('Not checked: review by hand')).toBeInTheDocument()
        expect(screen.getByText('40 kg debt')).toBeInTheDocument()
        expect(screen.getByText('Fleet diesel')).toBeInTheDocument()
        expect(button('Approve and issue')).toBeDisabled()
    })

    it('turns pages and lists unfinished approvals', async () => {
        serve([report()], [report({ _id: 'r2', status: 'NEEDS_CHECK', lastError: 'Not confirmed yet.' })], 25)
        render(<ReportQueue token="jwt" />)
        expect(await screen.findByText('Page 1 of 3, oldest first')).toBeInTheDocument()
        expect(screen.getByText('Waiting for the blockchain')).toBeInTheDocument()
        fireEvent.click(button('Next'))
        await waitFor(() => expect(mocks.apiGet).toHaveBeenCalledWith('/api/requests/pending?page=2&limit=10', { token: 'jwt' }))
    })
})

it('RequestTrail shows the path from report to transaction', async () => {
    mocks.apiGet.mockResolvedValue({
        request: report({
            status: 'APPROVED',
            decision: { action: 'APPROVE', at: '2026-01-02T00:00:00Z', reason: 'Bill checked' },
            legs: [{ type: 'DEBT', amount: 860, state: 'CONFIRMED', txHash: '0x' + 'a'.repeat(64) }],
        }),
    })
    const { container } = render(<RequestTrail requestId="r1" token="jwt" />)
    expect(mocks.apiGet).not.toHaveBeenCalled()
    const details = container.querySelector('details')
    details.open = true
    fireEvent(details, new Event('toggle'))
    const steps = await screen.findAllByRole('listitem')
    expect(steps.map(step => within(step).getByText(/./, { selector: 'strong' }).textContent)).toEqual([
        'Report received', 'Checked: No issues found by the automatic check', 'Approved by an admin', '860 kg debt: confirmed',
    ])
    expect(screen.getByRole('link')).toHaveAttribute('href', `/verify?tx=0x${'a'.repeat(64)}`)
})
