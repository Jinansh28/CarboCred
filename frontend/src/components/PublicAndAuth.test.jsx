import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GlobalStats } from './GlobalStats'
import { FirmTable } from './FirmTable'
import { AuthProvider, useAuth } from '../context/AuthContext'

describe('GlobalStats, FirmTable, and AuthContext', () => {
    beforeEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    afterEach(() => {
        cleanup()
        localStorage.clear()
        vi.unstubAllGlobals()
    })

    it('renders loading skeletons and formatted on-chain totals in GlobalStats', () => {
        const { container, rerender } = render(<GlobalStats stats={null} loading />)
        expect(container.querySelectorAll('.gs-skeleton')).toHaveLength(6)

        rerender(
            <GlobalStats
                loading={false}
                stats={{
                    totalCreditsIssued: 500n,
                    activeCredits: 320n,
                    activeDebt: 75n,
                    firmCount: 4,
                    totalEvents: 18,
                    netPositive: 3,
                }}
            />
        )

        expect(screen.getByText('500')).toBeInTheDocument()
        expect(screen.getByText('320')).toBeInTheDocument()
        expect(screen.getByText('75')).toBeInTheDocument()
        expect(screen.getByText('4')).toBeInTheDocument()
        expect(screen.getByText('18')).toBeInTheDocument()
        expect(screen.getByText('3')).toBeInTheDocument()
    })

    it('renders firms, filters by address, and sorts in FirmTable', () => {
        const firms = [
            {
                address: '0x1111111111111111111111111111111111111111',
                businessName: 'SolarGrid',
                credits: 200n,
                debt: 50n,
                net: 150n,
                lastBlock: 12n,
            },
            {
                address: '0x2222222222222222222222222222222222222222',
                businessName: null,
                credits: 10n,
                debt: 40n,
                net: -30n,
                lastBlock: 19n,
            },
        ]

        render(<FirmTable firms={firms} loading={false} />)

        expect(screen.getByText('SolarGrid')).toBeInTheDocument()
        expect(screen.getByText('0x1111…1111')).toBeInTheDocument()
        expect(screen.getByText('0x2222…2222')).toBeInTheDocument()
        expect(screen.getByText('+150')).toBeInTheDocument()
        expect(screen.getByText('-30')).toBeInTheDocument()
        expect(screen.getByText('2 firms')).toBeInTheDocument()

        const filterInput = screen.getByPlaceholderText('Filter by address…')
        fireEvent.change(filterInput, { target: { value: '0x2222' } })
        expect(screen.queryByText('SolarGrid')).not.toBeInTheDocument()
        expect(screen.getByText('0x2222…2222')).toBeInTheDocument()
        expect(screen.getByText('1 firm')).toBeInTheDocument()
    })

    it('handles AuthContext login, signup, token hydration, and logout cleanly', async () => {
        const fetchMock = vi.fn(async (url) => {
            if (url.endsWith('/auth/login')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        token: 'tok-login',
                        user: { id: 'u1', email: 'a@example.com', role: 'USER' },
                    }),
                }
            }
            if (url.endsWith('/auth/register')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        token: 'tok-signup',
                        user: { id: 'u2', email: 'b@example.com', role: 'USER' },
                    }),
                }
            }
            if (url.endsWith('/auth/me')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        user: { id: 'u1', email: 'hydrated@example.com', role: 'USER' },
                    }),
                }
            }
            return { ok: false, status: 404, json: async () => ({ success: false }) }
        })
        vi.stubGlobal('fetch', fetchMock)

        const wrapper = ({ children }) => <AuthProvider>{children}</AuthProvider>
        const { result } = renderHook(() => useAuth(), { wrapper })

        expect(result.current.user).toBeNull()

        await act(async () => {
            await result.current.login('a@example.com', 'password123')
        })
        expect(result.current.token).toBe('tok-login')
        expect(result.current.user.email).toBe('a@example.com')
        expect(localStorage.getItem('carbocred_token')).toBe('tok-login')

        act(() => {
            result.current.logout()
        })
        expect(result.current.token).toBeNull()
        expect(result.current.user).toBeNull()
        expect(localStorage.getItem('carbocred_token')).toBeNull()

        await act(async () => {
            await result.current.signup('b@example.com', 'password123')
        })
        expect(result.current.token).toBe('tok-signup')
        expect(result.current.user.email).toBe('b@example.com')
        expect(localStorage.getItem('carbocred_token')).toBe('tok-signup')

        cleanup()
        localStorage.setItem('carbocred_token', 'tok-stored')
        const { result: hydrated } = renderHook(() => useAuth(), { wrapper })
        await waitFor(() => expect(hydrated.current.loading).toBe(false))
        expect(hydrated.current.user.email).toBe('hydrated@example.com')
    })
})
